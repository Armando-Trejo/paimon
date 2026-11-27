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
import { refineAlpha, combineWithGuide } from './matting';
import { fetchModelBytes } from './modelCache';
import { workerOrt, terminateOrtWorker } from './onnxWorkerClient';

// Catálogo de modelos de recorte.
//
// `revision` fija el commit exacto del repo de Hugging Face: con `main`, si el
// autor sube otra versión (o borra la que usamos) la app cambia sola sin pasar
// por una release. Para actualizar un modelo se cambia el sha aquí, a propósito.
//
// `dtypes` lista SOLO las variantes que existen en el repo. `sizeMB` da el peso
// real de cada una, para poder avisar antes de descargar.
export const BG_MODELS = {
  max: {
    id: 'max',
    label: 'Máxima',
    desc: 'ISNet + BiRefNet juntos: BiRefNet decide qué es la figura (sin huecos ni restos) e ISNet dibuja el borde fino.',
    badgeCls: 'badge-ai',
    /* El estado «descargado» se mide por el modelo que se añade; ISNet es el
       mismo de «General». */
    hfModel: 'studioludens/birefnet-lite-512',
    revision: '962e67969ec6acec9c19fab76acee4f5e22e990c',
    license: 'MIT',
    runner: 'onnx',
    /* Modelo base: ISNet 1024² (bordes). Comparado en 6 fotos reales contra
       BiRefNet Lite 512² por separado y combinados: ISNet conserva más pelo,
       BiRefNet acierta más en QUÉ es la figura (estantería de plantas
       completa, sin el suelo bajo un tigre). La combinación gana en todas. */
    onnxUrl: 'https://huggingface.co/xrds/isnet-general-onnx-int8/resolve/71eff2372ec9c8edbc6ca637ded591423d23b65a/onnx/model_quantized.onnx',
    inputSize: 1024,
    mean: [0.5, 0.5, 0.5],
    std: [1, 1, 1],
    twoPass: false,
    guide: {
      // fp16 en disco (98 MB) con entrada float32: en CPU da lo mismo que el
      // fp32 (diferencia máx. 0,004) con la mitad de descarga.
      onnxUrls: [
        'https://huggingface.co/studioludens/birefnet-lite-512/resolve/962e67969ec6acec9c19fab76acee4f5e22e990c/onnx/model_fp16.onnx',
        'https://huggingface.co/studioludens/birefnet-lite-512/resolve/962e67969ec6acec9c19fab76acee4f5e22e990c/onnx/model.onnx',
      ],
      inputSize: 512,
      mean: [0.485, 0.456, 0.406],
      std: [0.229, 0.224, 0.225],
      activation: 'sigmoid',
    },
    dtypes: ['fp16'],
    // 98 MB de BiRefNet + 42 de ISNet si aún no está.
    sizeMB: { fp16: 140 },
    cpuCapable: true,
  },

  general: {
    id: 'general',
    label: 'General',
    desc: 'ISNet a 1024² — el más exacto. Objetos, productos y personas.',
    badgeCls: 'badge-ai',
    hfModel: 'xrds/isnet-general-onnx-int8',
    revision: '71eff2372ec9c8edbc6ca637ded591423d23b65a',
    license: 'MIT',
    runner: 'onnx',
    onnxUrl: 'https://huggingface.co/xrds/isnet-general-onnx-int8/resolve/71eff2372ec9c8edbc6ca637ded591423d23b65a/onnx/model_quantized.onnx',
    /* 1024x1024: diez veces los píxeles de máscara de U²-Netp. Es lo que
       distingue un brazo fino recortado de uno completo.
       Y a diferencia de BiRefNet —que también trabaja a 1024² pero con un
       backbone transformer— ISNet es convolucional, así que sus activaciones
       sí caben en el heap de WASM. Comprobado: 11,2 s en CPU, sin bad_alloc. */
    inputSize: 1024,
    // Normalización de rembg para ISNet: centrado en 0,5 sin escalar.
    mean: [0.5, 0.5, 0.5],
    std: [1, 1, 1],
    /* La segunda pasada no compensa: con la máscara ya a la resolución de la
       imagen no hay detalle que ganar, y duplicaría los 11 s. */
    twoPass: false,
    dtypes: ['quantized'],
    sizeMB: { quantized: 42 },
    cpuCapable: true,
  },

  quick: {
    id: 'quick',
    label: 'Rápido',
    desc: 'U²-Netp — tres veces más rápido, con menos detalle en bordes finos.',
    badgeCls: 'badge-fast',
    hfModel: 'BritishWerewolf/U-2-Netp',
    revision: '7112208dbac3a3642496c8d54e2f0f9bb3dc1dc8',
    license: 'Apache-2.0',
    /* No va por el pipeline de Transformers.js: la arquitectura `u2net` no
       está registrada («Unsupported model type») y su procesador tampoco
       («Unknown image_processor_type: U2NetImageProcessor»). Se ejecuta con
       ONNX Runtime directo, con el preprocesado escrito a mano — está todo
       documentado en el config del repo. */
    runner: 'onnx',
    onnxUrl: 'https://huggingface.co/BritishWerewolf/U-2-Netp/resolve/7112208dbac3a3642496c8d54e2f0f9bb3dc1dc8/onnx/model.onnx',
    inputSize: 320,
    // Normalización ImageNet, la que declara su preprocessor_config.
    mean: [0.485, 0.456, 0.406],
    std: [0.229, 0.224, 0.225],
    // A 320² sí compensa una segunda pasada sobre el sujeto.
    twoPass: true,
    dtypes: ['fp32'],
    sizeMB: { fp32: 4.4 },
    /* 320x320 contra los 1024x1024 de BiRefNet: ~10x menos memoria de
       activaciones. Es el único modelo GENERAL que cabe en el heap de WASM. */
    cpuCapable: true,
  },

  portrait: {
    id: 'portrait',
    label: 'Retrato',
    desc: 'MODNet — personas y retratos, ultraligero',
    badgeCls: 'badge-wasm',
    hfModel: 'Xenova/modnet',
    revision: 'fa2fa546052fba4c08921230a26cc69a333fca12',
    license: 'Apache-2.0',
    // El único repo del catálogo con variantes cuantizadas: en gama baja
    // descarga 6,3 MB en lugar de 12,4.
    dtypes: ['quantized', 'uint8', 'q4f16', 'q4', 'bnb4', 'fp16', 'fp32'],
    sizeMB: { quantized: 6.3, uint8: 6.3, q4f16: 11.3, q4: 22.1, bnb4: 22, fp16: 12.4, fp32: 24.7 },
    // Trabaja a 512x512 y pesa 12 MB: el unico del catalogo que corre sin GPU.
    cpuCapable: true,
  },

  fast: {
    id: 'fast',
    /* No «Rápido»: esa etiqueta ya la lleva U²-Netp desde que se reordenó el
       catálogo, y con las dos iguales el aviso de abajo quedaba absurdo —
       «Rápido necesita una GPU» justo debajo de un chip «Rápido» disponible. */
    label: 'Equilibrado',
    desc: 'BiRefNet Lite a 1024² — con GPU, detalle alto a buena velocidad.',
    badgeCls: 'badge-fast',
    hfModel: 'onnx-community/BiRefNet_lite-ONNX',
    revision: 'de15b22ba131738a16dff04aab8bdf8dc32e3ac1',
    license: 'MIT',
    dtypes: ['fp16', 'fp32'],
    sizeMB: { fp16: 109, fp32: 214 },
    // Grafo ONNX de dimensiones FIJAS a 1024x1024: no se puede bajar la
    // resolucion de entrada, y a ese tamaño no cabe en el heap de WASM.
    // Comprobado: falla con std::bad_alloc incluso en pagina limpia.
    cpuCapable: false,
  },

  quality: {
    id: 'quality',
    label: 'Alta Calidad',
    desc: 'BEN2 — máximo detalle en pelo y bordes finos',
    badgeCls: 'badge-ai',
    hfModel: 'onnx-community/BEN2-ONNX',
    revision: 'c552aa82688edce09f0ac9d2e31ad53d9d629010',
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
  const cfg = BG_MODELS[modelId] || BG_MODELS.general;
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
  /* El dispositivo primero, la precisión después: pedir fp16 (pensado para
     GPU) y acabar ejecutándolo en WASM era descargar el doble de peso para
     correr más lento. `heavyWebgpu` ya descarta los adaptadores que no pueden
     con los shaders de estos modelos. */
  const device = forceDevice
    || (_webgpuBroken.has(modelCfg.hfModel) || !backend.heavyWebgpu ? 'wasm' : 'webgpu');
  const dtype = pickDtype(backend, modelCfg, device);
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
    revision: modelCfg.revision || 'main',
    progress_callback: downloadProgress(onProgress),
  };

  /* Un dtype declarado puede fallar de todas formas: por una op no soportada
     en este backend (típico en WebGPU) o porque el grafo de ese formato no lo
     acepta el runtime. Lo que se recorre entonces son las PRECISIONES que el
     repo publica, no los dispositivos: reintentar en WASM cuando ya se estaba
     en WASM es repetir el mismo fallo. */
  const order = [dtype, ...(modelCfg.dtypes || []).filter((d) => d !== dtype)];
  let lastErr;

  for (const dt of order) {
    const key = `${modelCfg.hfModel}::${device}::${dt}`;
    if (_loaded.has(key)) return _loaded.get(key);
    try {
      const pipe = await pipeline('background-removal', modelCfg.hfModel, { ...opts, dtype: dt });
      _loaded.set(key, pipe);
      return pipe;
    } catch (err) {
      console.warn(`[bg] ${device}/${dt} no carga:`, err?.message);
      lastErr = err;
      if (device === 'webgpu') {
        _webgpuBroken.add(modelCfg.hfModel);
        /* Un límite del adaptador no lo arregla cambiar de precisión: se baja
           a CPU en vez de descargar las otras variantes para nada. */
        if (isWebGpuLimitError(err)) break;
      }
    }
  }

  // Agotadas las precisiones en la GPU, queda la CPU.
  if (device === 'webgpu') return loadPipeline(modelCfg, onProgress, 'wasm');
  throw lastErr || new Error(`${modelCfg.label} no carga en este dispositivo.`);
}

/* Sesiones ONNX crudas: { url: InferenceSession } */
const _sessions = new Map();

/**
 * Sesión ONNX de un modelo `runner: 'onnx'`, con el .onnx guardado en Cache
 * Storage. Una sola sesión residente, igual que con los pipelines: ISNet pesa
 * 42 MB y sumarlo a otro modelo ya cargado es la receta del bad_alloc. La usan
 * tanto la inferencia como la precarga (antes la precarga se saltaba el
 * desalojo y podía dejar dos sesiones vivas).
 */
/* Cargas en curso: la precarga al abrir el Eraser y el botón «Eliminar
   fondo» pueden pedir la misma sesión a la vez; sin esto se creaban dos y se
   duplicaba la memoria. */
const _pending = new Map();
let _generation = 0;

async function getOnnxSession(ort, cfg, onDownload, { url = cfg.onnxUrl, keep = [] } = {}) {
  const cached = _sessions.get(url);
  if (cached) return cached;
  if (_pending.has(url)) return _pending.get(url);
  for (const [u, old] of _sessions) {
    if (u !== url && !keep.includes(u)) { _sessions.delete(u); try { old.release?.(); } catch { /* noop */ } }
  }
  const gen = _generation;
  const p = (async () => {
    const bytes = await fetchModelBytes(url, onDownload);
    /* Sin «arena» ni patrón de memoria: ONNX Runtime reserva por adelantado
       para ir más rápido, y en el teléfono esa reserva fue la diferencia entre
       caber o no (medido: el proceso del WebView llegó a 2,4 GB con «Máxima»
       y Android lo mató). */
    const sess = await ort.InferenceSession.create(bytes, {
      executionProviders: ['wasm'],
      enableCpuMemArena: false,
      enableMemPattern: false,
    });
    /* Si mientras cargaba se liberó todo (el usuario salió de la
       herramienta), no se guarda: quedaría vivo sin que nadie lo use. */
    if (gen === _generation) _sessions.set(url, sess);
    else queueMicrotask(() => { try { sess.release?.(); } catch { /* noop */ } });
    return sess;
  })();
  _pending.set(url, p);
  try { return await p; } finally { _pending.delete(url); }
}

/** Libera una sesión ONNX y la saca de la caché de sesiones. */
function releaseSession(url) {
  const sess = _sessions.get(url);
  if (!sess) return;
  _sessions.delete(url);
  try { sess.release?.(); } catch { /* noop */ }
}

/** Sesión del modelo guía, probando sus variantes en orden (fp16 → fp32). */
const _brokenGuide = new Set();
async function getGuideSession(ort, cfg, onDownload) {
  let lastErr;
  for (const url of cfg.guide.onnxUrls) {
    if (_brokenGuide.has(url)) continue;
    try {
      return await getOnnxSession(ort, cfg, onDownload, { url, keep: [] });
    } catch (err) {
      console.warn('[bg] guía no carga:', url.split('/').pop(), err?.message);
      _brokenGuide.add(url);
      lastErr = err;
    }
  }
  throw lastErr || new Error('El modelo guía no carga en este dispositivo.');
}

/**
 * Carga el runtime ONNX. `getTransformers` ya deja los wasmPaths locales.
 *
 * Tiene que ser EL MISMO build que importa Transformers.js
 * (`onnxruntime-web/webgpu` → `ort.webgpu.bundle.min.mjs`). Antes se pedía
 * `ort.all.bundle.min.mjs`, que es otro módulo con su propio glue y que apunta
 * al binario `jsep` (26 MB) en lugar del `asyncify`: la APK pasó de 21 a 29 MB
 * y en memoria convivían dos runtimes. Al resolver al mismo archivo, Vite lo
 * empaqueta una vez y comparten `env` (y por tanto los wasmPaths locales).
 */
async function getOrt() {
  /* Los modelos «onnx» (ISNet, U²-Netp, BiRefNet) corren en un worker propio
     que se cierra al salir del recorte: es la única forma de que el teléfono
     recupere los ~2 GB que deja ISNet a 1024² (ver onnxWorker.js). */
  return workerOrt;
}

/**
 * Ejecuta un modelo que NO pasa por el pipeline de Transformers.js y devuelve
 * la máscara cruda a la resolución interna del modelo.
 *
 * @returns {Promise<{mask: Float32Array, size: number}>}
 */
async function runOnnxModel(cfg, image, onProgress, signal) {
  const ort = await getOrt();
  /* Las fases van con texto propio: antes la barra decía «Descargando
     modelo (solo la primera vez)» aunque ya estuviera guardado, y se quedaba
     en ese texto mientras el modelo CARGABA, que es lo que de verdad tarda.
     «Descargando» solo aparece si `fetchModelBytes` está bajando algo. */
  onProgress?.(5, 'Preparando el modelo…');
  const sess = await getOnnxSession(
    ort, cfg,
    (dl) => onProgress?.(5 + Math.round(dl * 0.45), `Descargando modelo… ${dl}% (solo la primera vez)`),
    { keep: [] },
  );
  onProgress?.(cfg.guide ? 50 : 60, 'Buscando la figura…');

  const S = cfg.inputSize;
  const W = image.naturalWidth || image.width;
  const H = image.naturalHeight || image.height;

  // ── Pasada 1: imagen completa ────────────────────────────────────────────
  const coarse = await infer(ort, sess, cfg, image, 0, 0, W, H, S);
  onProgress?.(cfg.guide ? 65 : 80, cfg.guide ? 'Revisando la figura con el segundo modelo…' : 'Afinando bordes…');
  throwIfAborted(signal);

  /* ── Pasada 2: solo el sujeto ────────────────────────────────────────────
     El modelo trabaja a 320x320 pase lo que pase, así que en una foto de 1600
     cada píxel de máscara cubre cinco: de ahí el borde escalonado y los trozos
     de fondo que se cuelan en los huecos finos. Recortando al sujeto y
     repitiendo, esos mismos 320x320 cubren bastante menos superficie y el
     detalle sube en proporción.

     Solo compensa si el sujeto ocupa una parte del encuadre: si ya llena la
     foto, la segunda pasada vería lo mismo y sería tiempo tirado. */
  if (cfg.guide) {
    /* La guía se carga DESPUÉS de la pasada base: si no cabe en memoria, ya
       hay un recorte válido (el de ISNet) que devolver. */
    /* De uno en uno: se libera ISNet antes de cargar BiRefNet y BiRefNet al
       terminar. El montón de WebAssembly no se encoge, así que el pico es el
       mayor de los dos en vez de la suma. A cambio, cada recorte vuelve a
       cargar los modelos desde la caché (unos segundos, sin descargar). */
    releaseSession(cfg.onnxUrl);
    let gSessRef = null;
    try {
      const gSess = gSessRef = await getGuideSession(ort, cfg,
        (dl) => onProgress?.(65, `Descargando el segundo modelo… ${dl}% (solo la primera vez)`));
      onProgress?.(72, 'Revisando la figura con el segundo modelo…');
      throwIfAborted(signal);
      const G = cfg.guide.inputSize;
      const gMask = await infer(ort, gSess, cfg.guide, image, 0, 0, W, H, G);
      onProgress?.(92, 'Uniendo los dos modelos…');
      throwIfAborted(signal);
      return { mask: combineWithGuide(coarse, S, gMask, G), size: S, w: S, h: S };
    } catch (err) {
      if (err?.name === 'AbortError') throw err;
      console.warn('[bg] sin guía, se usa solo ISNet:', err?.message);
    } finally {
      if (gSessRef) for (const u of cfg.guide.onnxUrls) releaseSession(u);
    }
  }
  if (cfg.twoPass === false) return { mask: coarse, size: S, w: S, h: S };

  const box = boundingBox(coarse, S, S, 0.5);
  if (!box) return { mask: coarse, size: S, w: S, h: S };

  const area = ((box.x1 - box.x0) * (box.y1 - box.y0)) / (S * S);
  if (area > 0.55) return { mask: coarse, size: S, w: S, h: S };

  // Margen del 8%: sin él, el borde del recorte coincide con el del sujeto y
  // el modelo pierde el contexto que necesita para separarlo del fondo.
  const pad = 0.08;
  const bw = box.x1 - box.x0, bh = box.y1 - box.y0;
  const cx0 = Math.max(0, (box.x0 - bw * pad) / S) * W;
  const cy0 = Math.max(0, (box.y0 - bh * pad) / S) * H;
  const cx1 = Math.min(1, (box.x1 + bw * pad) / S) * W;
  const cy1 = Math.min(1, (box.y1 + bh * pad) / S) * H;

  const fine = await infer(ort, sess, cfg, image, cx0, cy0, cx1 - cx0, cy1 - cy0, S);
  throwIfAborted(signal);
  onProgress?.(100);

  /* Se devuelve la máscara fina EN COORDENADAS DE LA IMAGEN: fuera del recorte
     manda la pasada gruesa (que ahí vale, porque es fondo), y dentro manda la
     fina. */
  return {
    mask: fine,
    size: S,
    crop: { x: cx0, y: cy0, w: cx1 - cx0, h: cy1 - cy0 },
    coarse,
    imageW: W, imageH: H,
  };
}

/** Una inferencia sobre una región de la imagen, reescalada a SxS. */
async function infer(ort, sess, cfg, image, sx, sy, sw, sh, S) {
  const c = document.createElement('canvas');
  c.width = S; c.height = S;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(image, sx, sy, sw, sh, 0, 0, S, S);
  const d = g.getImageData(0, 0, S, S).data;

  const px = S * S;
  const data = new Float32Array(3 * px);
  const [mr, mg, mb] = cfg.mean;
  const [sr, sg, sb] = cfg.std;
  for (let i = 0; i < px; i++) {
    data[i]          = (d[i * 4]     / 255 - mr) / sr;
    data[i + px]     = (d[i * 4 + 1] / 255 - mg) / sg;
    data[i + px * 2] = (d[i * 4 + 2] / 255 - mb) / sb;
  }

  const res = await sess.run({
    [sess.inputNames[0]]: new ort.Tensor('float32', data, [1, 3, S, S]),
  });
  /* U²-Net emite SIETE salidas: la fusionada y seis de supervisión profunda.
     La primera es la buena; las otras son etapas intermedias peores. */
  const raw = res[sess.outputNames[0]].data;

  // BiRefNet devuelve logits: sigmoide, no min-max (que convertiría la duda
  // del modelo en transparencia).
  if (cfg.activation === 'sigmoid') {
    const m = new Float32Array(raw.length);
    for (let i = 0; i < raw.length; i++) m[i] = 1 / (1 + Math.exp(-raw[i]));
    return m;
  }

  // Normalizar a 0..1: la salida no viene acotada.
  let min = Infinity, max = -Infinity;
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] < min) min = raw[i];
    if (raw[i] > max) max = raw[i];
  }
  const span = Math.max(1e-6, max - min);
  const mask = new Float32Array(raw.length);
  for (let i = 0; i < raw.length; i++) mask[i] = (raw[i] - min) / span;
  return mask;
}

/** Caja que encierra lo que la máscara considera sujeto. */
function boundingBox(mask, w, h, thr = 0.5) {
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (mask[y * w + x] >= thr) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  if (x1 < 0) return null;
  return { x0, y0, x1: x1 + 1, y1: y1 + 1 };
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
 * Elimina el fondo de una imagen.
 * @param {string} sourceUrl  URL (blob/data) de la imagen ya cargada/comprimida.
 * @param {object} opts
 * @param {'general'|'quick'|'portrait'|'fast'|'quality'} opts.modelId
 * @param {boolean} [opts.feather=true]  Suavizar bordes.
 * @param {(pct:number, phase:string)=>void} [opts.onProgress]
 * @param {AbortSignal} [opts.signal]  Cancela entre fases.
 * @returns {Promise<Blob>} PNG con transparencia.
 */
export async function removeBackground(sourceUrl, { modelId = 'general', feather = true, onProgress, signal } = {}) {
  const modelCfg = BG_MODELS[modelId] || BG_MODELS.general;
  const report = (pct, phase) => onProgress?.(pct, phase);

  report(5, 'Preparando modelo…');
  throwIfAborted(signal);

  const onDownload = (dl) => {
    // Descarga del modelo mapeada a 5→60%.
    report(5 + Math.round(dl * 0.55), 'Descargando modelo (solo la primera vez)…');
  };

  // La imagen a resolución de trabajo: el alfa se calcula aquí y el usuario lo
  // aplica después sobre su original a resolución completa.
  const image = await loadImage(sourceUrl);
  const W = image.naturalWidth || image.width;
  const H = image.naturalHeight || image.height;

  let rawMask;   // Float32Array 0..1
  let maskW, maskH;
  let twoPass = null;   // { mask, coarse, crop, size } si hubo segunda pasada

  if (modelCfg.runner === 'onnx') {
    // ── Modelo ejecutado con ONNX Runtime directo ──────────────────────────
    report(30, 'Preparando el modelo…');
    throwIfAborted(signal);
    try {
      const r = await runOnnxModel(modelCfg, image, (p, phase) => report(30 + Math.round(p * 0.4), phase), signal);
      rawMask = r.mask; maskW = r.size; maskH = r.size;
      if (r.crop) twoPass = r;
    } catch (err) {
      throwIfAborted(signal);
      if (isOomError(err)) {
        await disposeModels();
        throw new Error(
          `«${modelCfg.label}» no cabe en la memoria de este dispositivo.`,
          { cause: err }
        );
      }
      throw err;
    }
    report(75, 'Refinando bordes…');

  } else {
    // ── Modelo vía pipeline de Transformers.js ────────────────────────────
    const pipe = await loadPipeline(modelCfg, onDownload);
    report(70, 'Detectando sujeto…');
    throwIfAborted(signal);

    /* El fallback a WASM envolvía SOLO la carga del modelo, y los límites de
       WebGPU no se comprueban hasta que se compilan los shaders — es decir, en
       la primera inferencia. Un adaptador con 16 storage buffers cargaba el
       modelo y moría luego con «Too many storage buffers in shader». Ahora el
       reintento envuelve la ejecución, que es donde falla de verdad. */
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
        /* Reintentar no sirve: cuando el heap de WASM se agota queda
           inservible para el resto de la sesión, así que ni el modelo más
           ligero arranca después. Lo único honesto es decir qué pasó. */
        await disposeModels();
        throw new Error(
          `«${modelCfg.label}» no cabe en la memoria de este dispositivo. `
          + 'Recarga la app y prueba con «Rápido», que es mucho más ligero.',
          { cause: err }
        );

      } else {
        throw err;
      }
    }

    // El pipeline entrega RGBA ya compuesto; la máscara es su canal alfa.
    const result = Array.isArray(out) ? out[0] : out;
    maskW = result.width; maskH = result.height;
    rawMask = new Float32Array(maskW * maskH);
    for (let i = 0; i < rawMask.length; i++) rawMask[i] = result.data[i * 4 + 3] / 255;
    report(80, 'Refinando bordes…');
  }

  throwIfAborted(signal);

  /* De aquí en adelante TODOS los modelos comparten camino: la máscara se
     escala a la imagen, se refina y se compone. Antes cada uno hacía lo suyo y
     el post-proceso solo se aplicaba al alfa del pipeline. */
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(image, 0, 0, W, H);
  const img = ctx.getImageData(0, 0, W, H);

  const alpha = twoPass
    ? composeTwoPass(twoPass, W, H)
    : upscaleMask(rawMask, maskW, maskH, W, H);
  /* Cuántos píxeles de imagen cubre uno de máscara. De esto dependen el radio
     del filtro guiado y la anchura de la transición: una máscara de 320² sobre
     una foto de 1600 necesita cinco veces más margen que una de 1024². */
  const scaleFactor = Math.max(1, Math.max(W, H) / Math.max(maskW, maskH));
  const finalAlpha = refineAlpha(img.data, alpha, W, H, { refine: feather, scaleFactor });
  for (let i = 0; i < W * H; i++) img.data[i * 4 + 3] = finalAlpha[i];
  ctx.putImageData(img, 0, 0);

  const blob = await new Promise((r) => canvas.toBlob(r, 'image/png'));
  report(100, 'Listo');
  return blob;
}

function loadImage(url) {
  return new Promise((res, rej) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => res(img);
    img.onerror = () => rej(new Error('La imagen no se pudo leer.'));
    img.src = url;
  });
}

/**
 * Escala la máscara al tamaño de la imagen con interpolación bilineal.
 *
 * Importa más de lo que parece: U²-Netp devuelve 320x320 y, con vecino más
 * cercano, el borde saldría escalonado antes incluso de refinarlo.
 */
/**
 * Pega la máscara fina (segunda pasada, solo el sujeto) sobre la gruesa.
 *
 * Dentro del recorte manda la fina y solo la fina: ahí tiene varias veces más
 * resolución, y mezclarla con la gruesa reintroduciría justo el borde blando
 * que la segunda pasada viene a arreglar. Fuera manda la gruesa, que allí solo
 * tiene que decir «esto es fondo» y para eso le sobra resolución.
 */
function composeTwoPass({ mask, coarse, crop, size }, w, h) {
  const base = upscaleMask(coarse, size, size, w, h);
  const x0 = Math.max(0, Math.floor(crop.x));
  const y0 = Math.max(0, Math.floor(crop.y));
  const x1 = Math.min(w, Math.ceil(crop.x + crop.w));
  const y1 = Math.min(h, Math.ceil(crop.y + crop.h));
  const cw = Math.max(1, x1 - x0), ch = Math.max(1, y1 - y0);
  const fine = upscaleMask(mask, size, size, cw, ch);

  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      base[y * w + x] = fine[(y - y0) * cw + (x - x0)];
    }
  }
  return base;
}

function upscaleMask(mask, mw, mh, w, h) {
  if (mw === w && mh === h) return mask;
  const out = new Float32Array(w * h);
  const sx = (mw - 1) / Math.max(1, w - 1);
  const sy = (mh - 1) / Math.max(1, h - 1);
  for (let y = 0; y < h; y++) {
    const fy = y * sy;
    const y0 = Math.floor(fy), y1 = Math.min(mh - 1, y0 + 1), ty = fy - y0;
    for (let x = 0; x < w; x++) {
      const fx = x * sx;
      const x0 = Math.floor(fx), x1 = Math.min(mw - 1, x0 + 1), tx = fx - x0;
      const a = mask[y0 * mw + x0], b = mask[y0 * mw + x1];
      const c = mask[y1 * mw + x0], d = mask[y1 * mw + x1];
      out[y * w + x] = (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
    }
  }
  return out;
}

/**
 * Precarga (warm-up) un modelo para dejarlo descargado y listo offline,
 * sin procesar ninguna imagen.
 * @param {'general'|'quick'|'portrait'|'fast'|'quality'} modelId
 * @param {(pct:number)=>void} [onProgress]  progreso de descarga 0..100
 */
export async function warmupModel(modelId = 'general', onProgress) {
  const modelCfg = BG_MODELS[modelId] || BG_MODELS.general;
  if (modelCfg.runner === 'onnx') {
    // No pasa por el pipeline: crear la sesión deja el .onnx en Cache Storage.
    const ort = await getOrt();
    await getOnnxSession(ort, modelCfg, (dl) => onProgress?.(dl));
    /* La guía no se precarga: con «Máxima» los dos modelos ya no conviven en
       memoria (ver runOnnxModel). Solo se asegura que esté descargada. */
    if (modelCfg.guide) await fetchModelBytes(modelCfg.guide.onnxUrls[0], (dl) => onProgress?.(dl)).catch(() => {});
    onProgress?.(100);
    return true;
  }
  await loadPipeline(modelCfg, (dl) => onProgress?.(dl));
  return true;
}

/**
 * Libera los pipelines cargados. Transformers.js exige `dispose()` para soltar
 * la sesión ONNX; sin esto, alternar entre los tres modelos deja tres grafos
 * vivos y en móvil eso acaba en OOM.
 */
export async function disposeModels() {
  _generation++;
  _pending.clear();
  // Cerrar el worker devuelve la memoria de WebAssembly al sistema.
  _sessions.clear();
  terminateOrtWorker();
  const sessions = [..._sessions.values()];
  _sessions.clear();
  await Promise.all(sessions.map((x) => Promise.resolve(x.release?.()).catch(() => {})));
  const pipes = [..._loaded.values()];
  _loaded.clear();
  await Promise.all(pipes.map((p) => p.dispose?.().catch?.(() => {})));
}
