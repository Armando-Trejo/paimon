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
  if (backend.webgpu) return 64;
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
  const instance = new Upscaler({ model: defaultModel });
  _upscalers.set(modelId, instance);
  return instance;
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
  const img = await loadImage(sourceUrl);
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
