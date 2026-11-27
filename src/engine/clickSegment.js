// ─────────────────────────────────────────────────────────────────────────────
// src/engine/clickSegment.js
// Segmentación por toque (SlimSAM): el usuario señala el sujeto y el modelo
// devuelve su máscara. Complementa al recorte automático para los casos en que
// éste elige mal — dos personas y solo interesa una, un objeto sobre una mesa,
// un fondo que el modelo se traga.
//
// Modelo: Xenova/slimsam-77-uniform (Apache-2.0). SlimSAM es SAM podado: el
// encoder de visión baja de 350 MB a 8,5 MB cuantizado y el decoder a 4,7 MB.
// SAM completo (`facebook/sam-vit-base`, ~350 MB) no es viable en un móvil;
// SlimSAM entero pesa menos que una foto de la cámara.
//
// El coste está en el ENCODER, no en el decoder: cifrar la imagen es lo caro y
// resolver un punto es casi instantáneo. Por eso el encoder se ejecuta UNA vez
// al abrir la imagen y cada toque solo pasa por el decoder, reutilizando los
// embeddings. Sin eso, cada toque volvería a cifrar la imagen entera y la
// interacción sería inusable.
//
// Tamaños verificados contra la API de Hugging Face.
// ─────────────────────────────────────────────────────────────────────────────

import { detectBackend, pickDtype } from './device';
import { getTransformers, downloadProgress } from './transformers';

export const SAM_MODEL = {
  hfModel: 'Xenova/slimsam-77-uniform',
  // Commit fijado: ver la nota de `revision` en backgroundRemoval.js.
  revision: '5850ab45f587c112167512ffef949107115e26a0',
  license: 'Apache-2.0',
  dtypes: ['quantized', 'fp16', 'fp32'],
  // encoder + decoder sumados
  sizeMB: { quantized: 13.2, fp16: 19.8, fp32: 38 },
};

/* Ancho de la franja semitransparente que se le pide al borde, en píxeles de
   la imagen. Dos píxeles y medio no es un gusto estético: es el mínimo para
   que el filtro guiado tenga algo que modelar después. Con franja de cero,
   refinar no refina nada — ese error ya se cometió una vez en el recorte
   automático, donde endurecer antes de descontaminar dejaba exactamente cero
   píxeles semitransparentes sobre los que trabajar. */
const SOFT_BAND_PX = 2.5;

/**
 * Logits de SAM → alfa 0..255 con una franja blanda de ancho conocido.
 *
 * El decoder resuelve a 256². Binarizar ahí y ampliar a 1280 multiplica cada
 * escalón por cinco, y eso es precisamente el borde en escalera. Con
 * `binarize: false` lo que llega son los logits ya interpolados, que cruzan el
 * cero de forma continua: queda convertirlos en alfa sin volver a endurecerlos.
 *
 * No se puede normalizar por min-max como en el recorte automático, porque
 * aquí el cero NO es un extremo del rango sino la frontera que decidió el
 * modelo; reescalarla la movería.
 *
 * La curva es un smoothstep sobre una franja ACOTADA, no una sigmoide. Con
 * sigmoide medido: 329.000 píxeles de fondo pasaron de transparentes a
 * semitransparentes, un velo sobre media imagen. El motivo es que una
 * logística no llega nunca a cero: en todo el fondo donde el logit es
 * ligeramente negativo devuelve un alfa pequeño pero distinto de cero, y al
 * unirlo con `max` ese valor sube desde el cero que había. El smoothstep
 * alcanza el 0 y el 255 exactos y además entra en ellos con pendiente nula,
 * así que no deja costura donde se junta con la zona plana.
 *
 * El ancho de la franja no se elige a ojo. Un valor fijo daría bordes duros en
 * una imagen y borrosos en otra, porque el gradiente de los logits depende de
 * cuánto se amplió la salida del decoder. Se mide el gradiente REAL justo
 * donde el campo cruza la frontera —los píxeles cuyo vecino tiene signo
 * contrario— y de ahí sale la escala que produce la franja pedida.
 */
function softenLogits(plane, w, h) {
  let sum = 0, count = 0;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w - 1; x++) {
      const a = plane[row + x], b = plane[row + x + 1];
      if ((a < 0) !== (b < 0)) { sum += Math.abs(b - a); count++; }
    }
  }
  for (let y = 0; y < h - 1; y++) {
    const row = y * w, next = row + w;
    for (let x = 0; x < w; x++) {
      const a = plane[row + x], b = plane[next + x];
      if ((a < 0) !== (b < 0)) { sum += Math.abs(b - a); count++; }
    }
  }
  /* La franja ocupa ±half en logits. Para que mida B píxeles con un gradiente
     de g logits por píxel: half = g·B/2. */
  const grad = count ? sum / count : 1;
  const half = Math.max(1e-3, (grad * SOFT_BAND_PX) / 2);

  const alpha = new Uint8ClampedArray(w * h);
  for (let i = 0; i < alpha.length; i++) {
    const v = plane[i];
    if (v <= -half) { alpha[i] = 0; continue; }
    if (v >= half)  { alpha[i] = 255; continue; }
    const u = (v / half + 1) / 2;              // 0..1 dentro de la franja
    alpha[i] = 255 * u * u * (3 - 2 * u);      // smoothstep
  }
  return alpha;
}

let _cached = null;   // { model, processor, key }
/* Combinaciones `dispositivo::dtype` que ya se sabe que no cargan en esta
   sesión. Sin esta lista, cada toque reintentaría una descarga condenada. */
const _brokenCombos = new Set();
/* Que SlimSAM cargue en WebGPU no garantiza que corra: los límites del
   adaptador solo se comprueban al compilar los shaders, o sea en la primera
   inferencia. Si revienta ahí, se recuerda para no volver a intentarlo. */
let _webgpuBroken = false;

/** ¿El fallo viene de un límite del adaptador WebGPU y no de la entrada? */
function isWebGpuLimitError(err) {
  const m = String(err?.message || err);
  return /webgpu|storage buffers|shader|OrtRun|adapter|device lost/i.test(m);
}

/** Peso de descarga real (MB) en este dispositivo. */
export async function getSamSizeMB() {
  const backend = await detectBackend();
  return SAM_MODEL.sizeMB[pickDtype(backend, SAM_MODEL)] ?? SAM_MODEL.sizeMB.quantized;
}

async function loadSam(onProgress, forceDevice) {
  const backend = await detectBackend();
  /* El dispositivo se decide ANTES que la precisión, porque la precisión
     depende de él. Mismo prechequeo que en el recorte: SlimSAM compila los
     mismos shaders. */
  const device = forceDevice || (_webgpuBroken || !backend.heavyWebgpu ? 'wasm' : 'webgpu');
  const preferred = pickDtype(backend, SAM_MODEL, device);

  /* Lo que hay que recorrer al fallar es la lista de PRECISIONES, no la de
     dispositivos. El fallback anterior solo cambiaba el dispositivo: en un
     equipo sin WebGPU utilizable `device` ya valía 'wasm', así que el
     reintento repetía literalmente lo que acababa de fallar. Con el encoder
     fp16 de SlimSAM —que ONNX Runtime WASM no sabe cargar— eso dejaba la
     selección por toque inservible sin que nada lo explicara. */
  const order = [preferred, ...SAM_MODEL.dtypes.filter((d) => d !== preferred)];

  for (const dtype of order) {
    const key = `${device}::${dtype}`;
    if (_cached?.key === key) return _cached;
    if (_brokenCombos.has(key)) continue;

    try {
      const { SamModel, AutoProcessor } = await getTransformers();
      const model = await SamModel.from_pretrained(SAM_MODEL.hfModel, {
        device,
        dtype,
        revision: SAM_MODEL.revision,
        progress_callback: downloadProgress(onProgress),
      });
      const processor = await AutoProcessor.from_pretrained(SAM_MODEL.hfModel, { revision: SAM_MODEL.revision });
      /* Si una combinación anterior llegó a cargarse (p. ej. WebGPU y luego
         falló al inferir), se libera antes de sustituirla: sobrescribir
         `_cached` dejaba ese grafo vivo en memoria toda la sesión. */
      if (_cached) { try { await _cached.model?.dispose?.(); } catch { /* noop */ } }
      _cached = { model, processor, key };
      return _cached;
    } catch (err) {
      console.warn(`[sam] ${key} no carga:`, err?.message);
      _brokenCombos.add(key);
      if (device === 'webgpu') {
        _webgpuBroken = true;
        /* Si lo que falla es el ADAPTADOR y no el grafo, probar otra precisión
           aquí sería descargar otro modelo entero para estrellarlo igual. */
        if (isWebGpuLimitError(err)) break;
      }
    }
  }

  /* Agotadas las precisiones en la GPU, queda la CPU. Al revés no tiene
     sentido: si la CPU no puede con un formato, la GPU tampoco. */
  if (device === 'webgpu') return loadSam(onProgress, 'wasm');
  throw new Error('Ningún formato de SlimSAM carga en este dispositivo.');
}

/**
 * Prepara una imagen para segmentar por toque. Ejecuta el encoder una sola vez.
 *
 * @param {string} sourceUrl
 * @param {{onProgress?:(pct:number, phase:string)=>void}} [opts]
 * @returns {Promise<{
 *   width:number, height:number,
 *   segment:(points:Array<{x:number,y:number,positive?:boolean}>)=>Promise<Uint8ClampedArray>,
 *   dispose:()=>void
 * }>}
 *   `segment` recibe puntos en píxeles de la imagen ORIGINAL y devuelve la
 *   máscara como alfa (0..255) del tamaño de la imagen original, con el borde
 *   ya blando — no binarizado. Quien la recibe decide si la suma o la resta a
 *   la máscara que ya tenía; esta función no compone nada.
 */
export async function createClickSegmenter(sourceUrl, { onProgress } = {}) {
  const report = (pct, phase) => onProgress?.(pct, phase);

  report(5, 'Preparando selección por toque…');
  let { model, processor } = await loadSam((dl) =>
    report(5 + Math.round(dl * 0.6), 'Descargando modelo de selección…')
  );

  const { RawImage, Tensor } = await getTransformers();
  const image = await RawImage.fromURL(sourceUrl);

  report(72, 'Analizando la imagen…');
  let inputs = await processor(image);
  let embeddings;
  try {
    embeddings = await model.get_image_embeddings(inputs);
  } catch (err) {
    if (!isWebGpuLimitError(err)) throw err;
    /* Igual que en el recorte: los límites de WebGPU no saltan al cargar el
       modelo sino al compilar los shaders, o sea aquí. El reintento tiene que
       envolver la EJECUCIÓN, no la carga. */
    console.warn('[sam] WebGPU no puede ejecutar el encoder, usando CPU:', err?.message);
    _webgpuBroken = true;
    report(40, 'La GPU no puede con este modelo, usando la CPU…');
    const cpu = await loadSam(onProgress, 'wasm');
    model = cpu.model;
    processor = cpu.processor;
    inputs = await processor(image);
    report(72, 'Analizando la imagen…');
    embeddings = await model.get_image_embeddings(inputs);
  }

  // El procesador redimensiona a la entrada del modelo (1024²); los puntos hay
  // que llevarlos a ESA escala, no a la de la imagen original.
  const [reshapedH, reshapedW] = inputs.reshaped_input_sizes[0];
  const sx = reshapedW / image.width;
  const sy = reshapedH / image.height;

  report(100, 'Listo');

  return {
    width: image.width,
    height: image.height,

    async segment(points) {
      if (!points?.length) return null;

      const flat = points.flatMap((p) => [p.x * sx, p.y * sy]);
      const labels = points.map((p) => BigInt(p.positive === false ? 0 : 1));

      const input_points = new Tensor('float32', flat, [1, 1, points.length, 2]);
      const input_labels = new Tensor('int64', labels, [1, 1, points.length]);

      const { pred_masks, iou_scores } = await model({
        ...embeddings,
        input_points,
        input_labels,
      });

      /* `binarize: false` devuelve los logits interpolados en vez de un
         booleano por píxel. Es la diferencia entre un borde con escalera y un
         borde con franja. */
      const masks = await processor.post_process_masks(
        pred_masks,
        inputs.original_sizes,
        inputs.reshaped_input_sizes,
        { binarize: false }
      );

      // SAM propone 3 máscaras por punto (objeto / parte / subparte). Se toma
      // la de mayor IoU estimado: es la que corresponde a lo que la persona
      // señaló, en lugar de a un detalle suyo.
      const scores = iou_scores.data;
      let best = 0;
      for (let i = 1; i < scores.length; i++) if (scores[i] > scores[best]) best = i;

      const mask = masks[0];
      const [, , h, w] = mask.dims;
      const plane = mask.data.subarray(best * h * w, (best + 1) * h * w);

      return softenLogits(plane, w, h);
    },

    dispose() {
      // Los embeddings son el consumo grande (varios MB por imagen). El modelo
      // se deja en caché a propósito: el siguiente toque en otra imagen no
      // debería volver a descargarlo.
      embeddings.image_embeddings?.dispose?.();
      embeddings.image_positional_embeddings?.dispose?.();
    },
  };
}

/** Libera el modelo SlimSAM de memoria. */
export async function disposeSam() {
  const entry = _cached;
  _cached = null;
  await entry?.model?.dispose?.().catch?.(() => {});
}
