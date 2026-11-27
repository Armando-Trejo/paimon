// ─────────────────────────────────────────────────────────────────────────────
// src/engine/upscale.js
// Motor de super-resolución (upscaling), sobre UpscalerJS / TensorFlow.js.
//
// ── Por qué NO hay Swin2SR aquí ──────────────────────────────────────────────
//
// Swin2SR era la apuesta obvia: 3,9 MB de pesos contra el megabyte largo de
// TensorFlow.js, Apache-2.0, y ya usaba el mismo ONNX Runtime que el Magic
// Eraser. Se retiró tras comprobar en el navegador que NO FUNCIONA con el
// onnxruntime-web 1.26 que trae Transformers.js 4.2. Los tres repos fallan
// igual, en WASM y en WebGPU, con cualquier dtype:
//
//   failed to call OrtRun() ... Shape mismatch attempting to re-use buffer.
//   {1,3,120,160} != {1,3,240,320}
//
// El planificador de memoria de ORT reserva para la salida un buffer del
// tamaño de la ENTRADA, y la salida de un modelo 2x es el doble. Probados sin
// éxito: Xenova/swin2SR-lightweight-x2-64, Xenova/swin2SR-classical-sr-x2-64 y
// onnx-community/swin2SR-realworld-sr-x4-64-bsrgan-psnr-ONNX; dtypes fp32,
// fp16, q4f16, quantized y uint8; y las opciones de sesión enable_mem_pattern:
// false y graphOptimizationLevel: 'disabled'.
//
// Es un fallo del export, no de la integración: hasta que se republiquen los
// ONNX no hay Swin2SR utilizable. Conviene reintentarlo al subir de versión
// Transformers.js. Mientras tanto ESRGAN cuesta ~1,09 MB de bundle, pero
// funciona, y un upscaler roto no vale nada por ligero que sea.
// Sus pesos (1,5 MB) van dentro de la app: public/models/esrgan-slim-x2.
// ─────────────────────────────────────────────────────────────────────────────

import { detectBackend } from './device';
import { requestPersistentStorage } from './modelCache';
import { throwIfAborted } from './abort';

export const UPSCALE_MODELS = [
  {
    id: 'default',
    label: 'Rápido (2×)',
    desc: 'ESRGAN ligero — incluido en la app, sin descarga',
    badge: 'badge-fast',
    badgeLabel: 'Incluido · sin descarga',
    scale: 2,
    license: 'MIT',
  },
];

const _upscalers = new Map(); // modelId -> Upscaler

/** Etiquetas de badge. ESRGAN va empaquetado: no hay peso que descargar. */
export async function getUpscaleBadgeLabels() {
  return Object.fromEntries(UPSCALE_MODELS.map((m) => [m.id, m.badgeLabel]));
}

/**
 * Tamaño de tile (patch) según capacidades. Tiles pequeños = menos memoria por
 * paso, que es lo que evita quedarse sin RAM en un móvil; tiles grandes = más
 * rápido donde hay margen.
 */
function pickPatchSize(backend) {
  /* TF.js corre sobre WebGL, no WebGPU: decidir por `webgpu` daba tiles de 64
     a móviles sin margen. Solo un equipo con memoria de sobra los aguanta. */
  if (!backend.isMobile && backend.deviceMemoryGB >= 8) return 64;
  if (backend.isMobile || backend.deviceMemoryGB <= 2) return 24;
  if (backend.deviceMemoryGB <= 4) return 32;
  return 48;
}

/**
 * UpscalerJS arrastra TensorFlow.js entero. Con un import estático entraba en
 * el chunk inicial, así que abrir la app para convertir un PNG descargaba TFJS.
 * Se carga solo al escalar de verdad.
 */
async function getUpscaler(modelId) {
  if (_upscalers.has(modelId)) return _upscalers.get(modelId);
  const [{ default: Upscaler }, { default: defaultModel }] = await Promise.all([
    import('upscaler'),
    import('@upscalerjs/default-model'),
  ]);
  /* Con la definición tal cual, UpscalerJS baja model.json y los pesos de
     jsDelivr/unpkg EN CADA ARRANQUE: el Upscaler nunca funcionó sin conexión
     y dependía de dos CDN de terceros (que además la CSP ya no permite).
     Los archivos van en public/models (1,5 MB, MIT) y se cargan del APK. */
  const model = {
    ...defaultModel,
    path: new URL('./models/esrgan-slim-x2/model.json', document.baseURI).href,
  };
  const instance = new Upscaler({ model });
  _upscalers.set(modelId, instance);
  return instance;
}

/**
 * Píxeles máximos de ENTRADA. Sin tope, una foto de 12 MP salía a 48 MP: pasa
 * el límite de canvas del WebView (~16 MP en muchos Android), se queda sin
 * memoria a mitad de los tiles y además genera un base64 de decenas de MB.
 * Con 2 MP la salida 2× queda en 8 MP (p. ej. 3266×2450), de sobra para
 * imprimir a carta o publicar en cualquier red.
 */
export const MAX_UPSCALE_INPUT_PX = 2_000_000;

/**
 * Tamaño de entrada efectivo (reducido si pasa del tope).
 * `pointless`: la salida (entrada × 2 por lado = ×4 en píxeles) no superaría
 * al original. Pasa a partir de 8 MP: «escalar» una foto de 12 MP devolvía
 * una imagen MÁS PEQUEÑA que la que entró.
 */
export function plannedInputSize(w, h, scale = 2) {
  const px = w * h;
  if (!px || px <= MAX_UPSCALE_INPUT_PX) return { w, h, reduced: false, pointless: false };
  const k = Math.sqrt(MAX_UPSCALE_INPUT_PX / px);
  const out = MAX_UPSCALE_INPUT_PX * scale * scale;
  return { w: Math.round(w * k), h: Math.round(h * k), reduced: true, pointless: out <= px };
}

/** Reduce la imagen al tope de entrada; si ya cabe, la devuelve tal cual. */
function fitInput(img) {
  const { w, h, reduced } = plannedInputSize(img.naturalWidth, img.naturalHeight);
  if (!reduced) return img;
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, w, h);
  return c;
}

async function loadImage(url) {
  const img = new Image();
  img.crossOrigin = 'anonymous';
  await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = url; });
  return img;
}

/**
 * Escala una imagen con IA.
 * @param {string} sourceUrl
 * @param {object} opts
 * @param {string} [opts.modelId]
 * @param {(pct:number, phase:string)=>void} [opts.onProgress]
 * @param {AbortSignal} [opts.signal]
 * @returns {Promise<{url:string, width:number, height:number}>}
 */
export async function upscaleImage(sourceUrl, { modelId = 'default', onProgress, signal } = {}) {
  const backend = await detectBackend();
  const report = (pct, phase) => onProgress?.(pct, phase);

  requestPersistentStorage().catch(() => {});

  report(4, 'Cargando modelo IA…');
  throwIfAborted(signal);
  const upscaler = await getUpscaler(modelId);
  const img = fitInput(await loadImage(sourceUrl));
  const patchSize = pickPatchSize(backend);

  report(6, 'Reconstruyendo píxeles…');
  throwIfAborted(signal);
  const upscaled = await upscaler.upscale(img, {
    output: 'base64',
    patchSize,
    padding: 2,
    // UpscalerJS comprueba el AbortSignal entre tiles: la cancelación es de
    // grano fino, no solo entre fases.
    signal,
    progress: (pct) => report(Math.max(6, Math.round(pct * 100)), 'Aumentando resolución…'),
  });

  const resImg = await loadImage(upscaled);
  report(100, 'Listo');
  return { url: upscaled, width: resImg.naturalWidth, height: resImg.naturalHeight };
}

/** Libera las instancias cargadas. */
export async function disposeUpscalers() {
  const list = [..._upscalers.values()];
  _upscalers.clear();
  await Promise.all(list.map((u) => u.dispose?.().catch?.(() => {})));
}
