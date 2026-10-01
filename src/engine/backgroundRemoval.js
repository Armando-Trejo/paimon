// ─────────────────────────────────────────────────────────────────────────────
// src/engine/backgroundRemoval.js
// Servicio de eliminación de fondos vía @huggingface/transformers.
//
// Todos los modelos son de licencia permisiva (MIT / Apache-2.0) → uso comercial
// permitido. Reemplazan a RMBG-1.4 / RMBG-2.0 (CC BY-NC, no comercial).
// - Elige WebGPU con fallback automático a WASM.
// - Cachea los pipelines ya cargados en memoria (cambiar de modelo es instantáneo).
// - Post-proceso opcional de bordes (feathering) para recortes de calidad pro.
//
// Se usa el pipeline `background-removal` de Transformers.js v4 en lugar de
// AutoModel + AutoProcessor a mano. Antes había que declarar por modelo el
// nombre del tensor de entrada, el de salida y si hacía falta sigmoid, porque
// BiRefNet y MODNet no coinciden; el pipeline resuelve eso por arquitectura.
// Menos código, y añadir un modelo nuevo es una línea de catálogo.
//
// IMPORTANTE — `sizeMB` y `dtypes` están verificados contra la API de Hugging
// Face (`/api/models/<repo>/tree/main`). Se muestran al usuario ANTES de
// descargar: nunca inventarlos ni estimarlos.
// ─────────────────────────────────────────────────────────────────────────────

import { detectBackend, pickDtype } from './device';
import { getTransformers, downloadProgress } from './transformers';
import { throwIfAborted } from './abort';

// Catálogo de modelos de recorte.
//
// `dtypes` lista SOLO las variantes que existen en el repo. `sizeMB` da el peso
// real de cada una, para poder avisar antes de descargar.
export const BG_MODELS = {
  fast: {
    id: 'fast',
    label: 'Rápido',
    desc: 'BiRefNet Lite — equilibrio ideal para móvil',
    badgeCls: 'badge-fast',
    hfModel: 'onnx-community/BiRefNet_lite-ONNX',
    license: 'MIT',
    dtypes: ['fp16', 'fp32'],
    sizeMB: { fp16: 109, fp32: 214 },
    // Grafo ONNX de dimensiones FIJAS a 1024x1024: no se puede bajar la
    // resolucion de entrada, y a ese tamaño no cabe en el heap de WASM.
    // Comprobado: falla con std::bad_alloc incluso en pagina limpia.
    cpuCapable: false,
  },
  portrait: {
    id: 'portrait',
    label: 'Retrato',
    desc: 'MODNet — personas y retratos, ultraligero',
    badgeCls: 'badge-wasm',
    hfModel: 'Xenova/modnet',
    license: 'Apache-2.0',
    // El único repo del catálogo con variantes cuantizadas: en gama baja
    // descarga 6,3 MB en lugar de 12,4.
    dtypes: ['quantized', 'uint8', 'q4f16', 'q4', 'bnb4', 'fp16', 'fp32'],
    sizeMB: { quantized: 6.3, uint8: 6.3, q4f16: 11.3, q4: 22.1, bnb4: 22, fp16: 12.4, fp32: 24.7 },
    // Trabaja a 512x512 y pesa 12 MB: el unico del catalogo que corre sin GPU.
    cpuCapable: true,
  },
  quality: {
    id: 'quality',
    label: 'Alta Calidad',
    desc: 'BEN2 — máximo detalle en pelo y bordes finos',
    badgeCls: 'badge-ai',
    hfModel: 'onnx-community/BEN2-ONNX',
    license: 'MIT',
    // BEN2 sustituye a BiRefNet completo: misma licencia MIT, mejor recorte y
    // 209 MB en lugar de 467 MB. El repo publica solo fp16.
    dtypes: ['fp16'],
    sizeMB: { fp16: 209 },
    heavy: true,
    cpuCapable: false,
  },
};

/**
 * Modelos que este dispositivo puede ejecutar de verdad.
 *
 * BiRefNet y BEN2 tienen el grafo fijado a 1024x1024 y sin GPU no caben en el
 * heap de WASM — fallan con `std::bad_alloc`, y una vez que eso ocurre el heap
 * queda inservible para cualquier otro modelo de la sesion. Por eso se filtran
 * ANTES de ofrecerlos en lugar de dejar que el usuario eliga uno que va a
 * reventar.
 */
export async function getAvailableModels() {
  const backend = await detectBackend();
  const all = Object.values(BG_MODELS);
  if (backend.heavyWebgpu) return all;
  return all.filter((m) => m.cpuCapable);
}

/** ¿Hay modelos ocultos por falta de GPU? Para poder explicarlo en la interfaz. */
export async function getHiddenModelReason() {
  const backend = await detectBackend();
  if (backend.heavyWebgpu) return null;
  const hidden = Object.values(BG_MODELS).filter((m) => !m.cpuCapable);
  if (!hidden.length) return null;
  return backend.webgpu
    ? `${hidden.map((m) => m.label).join(' y ')} necesitan una GPU con 17 búferes por shader; la tuya admite ${backend.maxStorageBuffers}.`
    : `${hidden.map((m) => m.label).join(' y ')} necesitan aceleración por GPU, que este dispositivo no ofrece.`;
}

/** Peso de descarga REAL (MB) del modelo con el backend de este dispositivo. */
export async function getModelSizeMB(modelId) {
  const cfg = BG_MODELS[modelId] || BG_MODELS.fast;
  const backend = await detectBackend();
  const dtype = pickDtype(backend, cfg);
  return cfg.sizeMB[dtype] ?? cfg.sizeMB[cfg.dtypes[0]];
}

/**
 * Etiquetas de badge para el selector: peso real en este dispositivo +
 * licencia. { fast: '109 MB · MIT', ... }
 */
export async function getModelBadgeLabels() {
  const entries = await Promise.all(
    Object.values(BG_MODELS).map(async (m) => [
      m.id,
      `${await getModelSizeMB(m.id)} MB · ${m.license}`,
    ])
  );
  return Object.fromEntries(entries);
}

// Caché en memoria de pipelines ya cargados: { cacheKey: pipeline }
const _loaded = new Map();

/**
 * Modelos cuya ejecución en WebGPU ha fallado en ESTE dispositivo.
 *
 * Que un modelo cargue en WebGPU no garantiza que corra: los límites del
 * adaptador solo se comprueban al compilar los shaders, es decir, durante la
 * primera inferencia. Un caso real:
 *
 *   Too many storage buffers in shader. Current: 17, Max is 16
 *
 * El modelo cargó sin problema y reventó al ejecutarse. Una vez que sabemos
 * que este modelo no corre aquí, se recuerda: reintentar WebGPU en cada
 * imagen significaría pagar la carga del modelo dos veces, siempre.
 */
const _webgpuBroken = new Set();


/** Carga (o reutiliza) el pipeline de recorte con el backend/dtype óptimo. */
async function loadPipeline(modelCfg, onProgress, forceDevice) {
  const backend = await detectBackend();
  const dtype = pickDtype(backend, modelCfg);
  /* `heavyWebgpu` ya descarta los adaptadores que no pueden con los shaders de
     estos modelos, así que normalmente no se llega siquiera a intentarlo. */
  const device = forceDevice
    || (_webgpuBroken.has(modelCfg.hfModel) || !backend.heavyWebgpu ? 'wasm' : 'webgpu');
  const cacheKey = `${modelCfg.hfModel}::${device}::${dtype}`;

  if (_loaded.has(cacheKey)) return _loaded.get(cacheKey);

  /* Solo un modelo residente a la vez.
     `disposeModels()` existía pero no lo llamaba nadie, así que probar
     «Retrato» y luego «Rápido» dejaba los dos en el heap de WASM — pesos,
     sesión ONNX y arena de cada uno. Sin GPU todo comparte ese heap, y el
     resultado era `std::bad_alloc` a mitad de inferencia. Volver a cargar
     cuesta segundos; quedarse sin memoria cuesta el trabajo entero. */
  await disposeOthers(cacheKey);

  const { pipeline } = await getTransformers();
  const opts = {
    device,            // 'webgpu' | 'wasm'
    dtype,
    progress_callback: downloadProgress(onProgress),
  };

  let pipe;
  try {
    pipe = await pipeline('background-removal', modelCfg.hfModel, opts);
  } catch (err) {
    // Un dtype declarado puede fallar de todas formas por una op no soportada
    // en este backend (típico en WebGPU). Se reintenta en WASM antes de rendirse.
    console.warn(`[bg] ${device}/${dtype} no carga, reintentando en wasm:`, err?.message);
    _webgpuBroken.add(modelCfg.hfModel);
    pipe = await pipeline('background-removal', modelCfg.hfModel, { ...opts, device: 'wasm' });
    _loaded.set(`${modelCfg.hfModel}::wasm::${dtype}`, pipe);
    return pipe;
  }

  _loaded.set(cacheKey, pipe);
  return pipe;
}

/** Libera todos los pipelines salvo el que se va a usar. */
async function disposeOthers(keepKey) {
  const victims = [];
  for (const [k, p] of _loaded) {
    if (k !== keepKey) { victims.push(p); _loaded.delete(k); }
  }
  await Promise.all(victims.map((p) => {
    try { return Promise.resolve(p.dispose?.()).catch(() => {}); }
    catch { return Promise.resolve(); }
  }));
}

/** ¿El fallo es por memoria? Reintentar el mismo modelo no va a arreglarlo. */
function isOomError(err) {
  const m = String(err?.message || err);
  return /bad_alloc|out of memory|OOM|allocation failed|ERROR_CODE: 6/i.test(m);
}

/** ¿El fallo viene de un límite del adaptador WebGPU y no de la imagen? */
function isWebGpuLimitError(err) {
  const m = String(err?.message || err);
  return /webgpu|storage buffers|shader|OrtRun|adapter|device lost/i.test(m);
}

/**
 * Convierte el RGBA del pipeline en un canvas, opcionalmente suavizando el
 * borde del alfa (transición pro en lugar de recorte con tijera).
 *
 * El pipeline ya entrega la imagen compuesta con alfa, así que aquí solo se
 * reemplaza ese alfa por una versión difuminada; el color no se toca.
 */
function toCanvas(rgba, width, height, feather) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });

  const data = rgba instanceof Uint8ClampedArray ? rgba : new Uint8ClampedArray(rgba);
  const imgData = new ImageData(data, width, height);

  if (!feather) {
    ctx.putImageData(imgData, 0, 0);
    return canvas;
  }

  // Alfa → escala de grises en un canvas aparte, blur, y de vuelta al alfa.
  const mCanvas = document.createElement('canvas');
  mCanvas.width = width;
  mCanvas.height = height;
  const mCtx = mCanvas.getContext('2d', { willReadFrequently: true });
  const mData = mCtx.createImageData(width, height);
  for (let p = 0; p < width * height; p++) {
    const v = data[p * 4 + 3];
    mData.data[p * 4] = v;
    mData.data[p * 4 + 1] = v;
    mData.data[p * 4 + 2] = v;
    mData.data[p * 4 + 3] = 255;
  }
  mCtx.putImageData(mData, 0, 0);

  const bCanvas = document.createElement('canvas');
  bCanvas.width = width;
  bCanvas.height = height;
  const bCtx = bCanvas.getContext('2d', { willReadFrequently: true });
  // Radio proporcional al tamaño: el feather se percibe igual en cualquier
  // resolución, en lugar de desaparecer en imágenes grandes.
  const radius = Math.max(0.6, Math.min(2, Math.round(Math.max(width, height) / 900)));
  bCtx.filter = `blur(${radius}px)`;
  bCtx.drawImage(mCanvas, 0, 0);
  const blurred = bCtx.getImageData(0, 0, width, height).data;

  for (let p = 0; p < width * height; p++) {
    imgData.data[p * 4 + 3] = blurred[p * 4];
  }
  ctx.putImageData(imgData, 0, 0);
  return canvas;
}

/**
 * Elimina el fondo de una imagen.
 * @param {string} sourceUrl  URL (blob/data) de la imagen ya cargada/comprimida.
 * @param {object} opts
 * @param {'fast'|'quality'|'portrait'} opts.modelId
 * @param {boolean} [opts.feather=true]  Suavizar bordes.
 * @param {(pct:number, phase:string)=>void} [opts.onProgress]
 * @param {AbortSignal} [opts.signal]  Cancela entre fases.
 * @returns {Promise<Blob>} PNG con transparencia.
 */
export async function removeBackground(sourceUrl, { modelId = 'fast', feather = true, onProgress, signal } = {}) {
  const modelCfg = BG_MODELS[modelId] || BG_MODELS.fast;
  const report = (pct, phase) => onProgress?.(pct, phase);

  report(5, 'Preparando modelo…');
  throwIfAborted(signal);

  const onDownload = (dl) => {
    // Descarga del modelo mapeada a 5→60%.
    report(5 + Math.round(dl * 0.55), 'Descargando modelo (solo la primera vez)…');
  };

  const pipe = await loadPipeline(modelCfg, onDownload);

  report(70, 'Detectando sujeto…');
  throwIfAborted(signal);

  // El pipeline devuelve un RawImage RGBA del tamaño del original, con el
  // fondo ya a alfa 0.
  //
  // El fallback a WASM estaba SOLO alrededor de la carga del modelo, y los
  // límites de WebGPU no se comprueban hasta que se compilan los shaders — es
  // decir, en la primera inferencia. Un adaptador con 16 storage buffers
  // cargaba el modelo y después moría con «Too many storage buffers in shader.
  // Current: 17, Max is 16», sin red debajo. Ahora el reintento envuelve la
  // ejecución, que es donde el fallo ocurre de verdad.
  let out;
  try {
    out = await pipe(sourceUrl);
  } catch (err) {
    throwIfAborted(signal);

    if (isWebGpuLimitError(err) && !isOomError(err)) {
      console.warn('[bg] WebGPU no puede ejecutar este modelo, repitiendo en CPU:', err?.message);
      _webgpuBroken.add(modelCfg.hfModel);
      report(40, 'La GPU no puede con este modelo, usando la CPU…');

      const cpuPipe = await loadPipeline(modelCfg, onDownload, 'wasm');
      throwIfAborted(signal);
      report(70, 'Detectando sujeto…');
      out = await cpuPipe(sourceUrl);

    } else if (isOomError(err)) {
      /* Reintentar aquí no sirve de nada: cuando el heap de WASM se agota
         queda inservible para el resto de la sesión, así que ni siquiera el
         modelo más ligero arranca después. Lo comprobé. Lo único honesto es
         decir qué pasó y qué hacer. */
      await disposeModels();
      throw new Error(
        `«${modelCfg.label}» no cabe en la memoria de este dispositivo. `
        + 'Recarga la app y prueba con «Retrato», que es mucho más ligero.',
        { cause: err }
      );

    } else {
      throw err;
    }
  }
  const result = Array.isArray(out) ? out[0] : out;
  throwIfAborted(signal);

  report(90, feather ? 'Refinando bordes…' : 'Componiendo resultado…');
  const canvas = toCanvas(result.data, result.width, result.height, feather);

  const blob = await new Promise((r) => canvas.toBlob(r, 'image/png'));
  report(100, 'Listo');
  return blob;
}

/**
 * Precarga (warm-up) un modelo para dejarlo descargado y listo offline,
 * sin procesar ninguna imagen.
 * @param {'fast'|'quality'|'portrait'} modelId
 * @param {(pct:number)=>void} [onProgress]  progreso de descarga 0..100
 */
export async function warmupModel(modelId = 'fast', onProgress) {
  const modelCfg = BG_MODELS[modelId] || BG_MODELS.fast;
  await loadPipeline(modelCfg, (dl) => onProgress?.(dl));
  return true;
}

/**
 * Libera los pipelines cargados. Transformers.js exige `dispose()` para soltar
 * la sesión ONNX; sin esto, alternar entre los tres modelos deja tres grafos
 * vivos y en móvil eso acaba en OOM.
 */
export async function disposeModels() {
  const pipes = [..._loaded.values()];
  _loaded.clear();
  await Promise.all(pipes.map((p) => p.dispose?.().catch?.(() => {})));
}
