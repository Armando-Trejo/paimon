// ─────────────────────────────────────────────────────────────────────────────
// src/engine/upscale.js
// Motor de super-resolución (upscaling) sobre Transformers.js + ONNX Runtime.
//
// Antes convivían dos backends: ESRGAN (UpscalerJS sobre TensorFlow.js) como
// modelo por defecto y Swin2SR (Transformers.js) como opción de calidad. Se ha
// retirado ESRGAN:
//
//  - UpscalerJS arrastra TensorFlow.js entero — 1,09 MB de JS solo para el
//    modelo que estaba puesto POR DEFECTO, así que casi todo el mundo lo pagaba.
//  - Swin2SR pesa 3,9 MB de pesos, da mejor calidad y ya usaba la misma
//    infraestructura ONNX que el Magic Eraser (un runtime, no dos).
//
// El tiling adaptativo se fue con ESRGAN porque era una opción de UpscalerJS.
// El control de memoria en móvil lo hace ahora el pre-escalado por `maxSide`,
// que es lo que de verdad evitaba los OOM.
// ─────────────────────────────────────────────────────────────────────────────

import { detectBackend, pickDtype } from './device';
import { requestPersistentStorage } from './modelCache';
import { getTransformers, downloadProgress } from './transformers';
import { throwIfAborted } from './abort';
import { compressImageIfNeeded } from '../utils/downloadHelper';

// Tamaños y variantes verificados contra la API de Hugging Face.
// Se muestran al usuario antes de descargar: nunca estimarlos.
export const UPSCALE_MODELS = [
  {
    id: 'swin2sr',
    label: 'Rápido (2×)',
    desc: 'Swin2SR ligero — ideal para móvil y retoques rápidos',
    badge: 'badge-fast',
    scale: 2,
    hfModel: 'Xenova/swin2SR-lightweight-x2-64',
    license: 'Apache-2.0',
    dtypes: ['q4f16', 'quantized', 'uint8', 'q4', 'bnb4', 'fp16', 'fp32'],
    sizeMB: { q4f16: 3.9, uint8: 5.3, bnb4: 5.3, q4: 5.4, quantized: 6.8, fp16: 7.2, fp32: 7.7 },
    // Por encima de este lado mayor se pre-escala: Swin2SR es cuadrático en
    // memoria respecto al lado de la imagen.
    maxSide: 640,
  },
  {
    id: 'swin2sr-4x',
    label: 'Máximo detalle (4×)',
    desc: 'Swin2SR real-world — el mejor para fotos complejas',
    badge: 'badge-ai',
    scale: 4,
    hfModel: 'onnx-community/swin2SR-realworld-sr-x4-64-bsrgan-psnr-ONNX',
    license: 'Apache-2.0',
    dtypes: ['q4f16', 'quantized', 'int8', 'uint8', 'bnb4', 'q4', 'fp16', 'fp32'],
    sizeMB: { q4f16: 14.5, quantized: 18.1, int8: 18.1, uint8: 18.1, bnb4: 20.8, q4: 21.7, fp16: 27, fp32: 51.3 },
    maxSide: 512,
  },
];

const _pipelines = new Map(); // hfModel::device::dtype -> pipeline

/** Peso de descarga real (MB) del modelo en este dispositivo. */
export async function getUpscaleSizeMB(modelId) {
  const model = UPSCALE_MODELS.find((m) => m.id === modelId) || UPSCALE_MODELS[0];
  const backend = await detectBackend();
  const dtype = pickDtype(backend, model);
  return model.sizeMB[dtype] ?? model.sizeMB[model.dtypes[0]];
}

/** Etiquetas de badge con el peso real + licencia. */
export async function getUpscaleBadgeLabels() {
  const entries = await Promise.all(
    UPSCALE_MODELS.map(async (m) => [m.id, `${await getUpscaleSizeMB(m.id)} MB · ${m.license}`])
  );
  return Object.fromEntries(entries);
}

async function getPipeline(model, onDownload) {
  const backend = await detectBackend();
  const dtype = pickDtype(backend, model);
  const key = `${model.hfModel}::${backend.device}::${dtype}`;
  if (_pipelines.has(key)) return _pipelines.get(key);

  const { pipeline } = await getTransformers();
  const opts = {
    device: backend.device,
    dtype,
    progress_callback: downloadProgress(onDownload),
  };

  let pipe;
  try {
    pipe = await pipeline('image-to-image', model.hfModel, opts);
  } catch (err) {
    // Fallback a WASM si WebGPU falla para este modelo/op.
    console.warn(`[upscale] ${backend.device}/${dtype} falló, usando wasm:`, err?.message);
    pipe = await pipeline('image-to-image', model.hfModel, { ...opts, device: 'wasm' });
  }
  _pipelines.set(key, pipe);
  return pipe;
}

/**
 * Escala una imagen con IA.
 * @param {string} sourceUrl
 * @param {object} opts
 * @param {'swin2sr'|'swin2sr-4x'} opts.modelId
 * @param {(pct:number, phase:string)=>void} [opts.onProgress]
 * @param {AbortSignal} [opts.signal]  Cancela entre fases.
 * @returns {Promise<{url:string, width:number, height:number}>}
 */
export async function upscaleImage(sourceUrl, { modelId = 'swin2sr', onProgress, signal } = {}) {
  const model = UPSCALE_MODELS.find((m) => m.id === modelId) || UPSCALE_MODELS[0];
  const backend = await detectBackend();
  const report = (pct, phase) => onProgress?.(pct, phase);

  requestPersistentStorage().catch(() => {});

  // Pre-escalado antes de nada: en móvil es lo que evita quedarse sin memoria.
  report(4, 'Preparando imagen…');
  throwIfAborted(signal);
  const processUrl = await compressImageIfNeeded(sourceUrl, model.maxSide, 0.9);

  report(8, backend.webgpu ? 'Cargando modelo (WebGPU)…' : 'Cargando modelo…');
  throwIfAborted(signal);
  const pipe = await getPipeline(model, (dl) => {
    report(8 + Math.round(dl * 0.5), `Descargando modelo: ${dl}%`);
  });

  report(62, 'Aumentando resolución…');
  throwIfAborted(signal);
  const out = await pipe(processUrl);
  const result = Array.isArray(out) ? out[0] : out;
  throwIfAborted(signal);

  const canvas = document.createElement('canvas');
  canvas.width = result.width;
  canvas.height = result.height;
  const ctx = canvas.getContext('2d');
  if (result.toCanvas) {
    ctx.drawImage(await result.toCanvas(), 0, 0);
  } else if (result.data && result.width && result.height) {
    const data = result.data instanceof Uint8ClampedArray
      ? result.data
      : new Uint8ClampedArray(result.data);
    ctx.putImageData(new ImageData(data, result.width, result.height), 0, 0);
  }

  report(100, 'Listo');
  return { url: canvas.toDataURL('image/png'), width: result.width, height: result.height };
}

/** Precarga un modelo para dejarlo listo sin conexión. */
export async function warmupUpscaler(modelId = 'swin2sr', onProgress) {
  const model = UPSCALE_MODELS.find((m) => m.id === modelId) || UPSCALE_MODELS[0];
  await getPipeline(model, (dl) => onProgress?.(dl));
  return true;
}

/** Libera las sesiones ONNX cargadas (obligatorio en Transformers.js). */
export async function disposeUpscalers() {
  const pipes = [..._pipelines.values()];
  _pipelines.clear();
  await Promise.all(pipes.map((p) => p.dispose?.().catch?.(() => {})));
}
