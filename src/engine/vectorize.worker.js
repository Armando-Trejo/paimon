// ─────────────────────────────────────────────────────────────────────────────
// src/engine/vectorize.worker.js
// Web Worker de vectorización. imagetracerjs es 100% síncrono y, en el hilo
// principal, congela toda la UI mientras traza. Aquí corre en un hilo aparte:
// la interfaz sigue respondiendo (spinner animado, botones) durante el proceso.
//
// Recibe: { id, data (Uint8ClampedArray RGBA), width, height, options }
// Envía:  { id, svg }  ó  { id, error }
// ─────────────────────────────────────────────────────────────────────────────

import ImageTracer from 'imagetracerjs';

self.onmessage = (e) => {
  const { id, data, width, height, options } = e.data || {};
  try {
    const imgd = {
      data: data instanceof Uint8ClampedArray ? data : new Uint8ClampedArray(data),
      width,
      height,
    };
    const svg = ImageTracer.imagedataToSVG(imgd, options);
    self.postMessage({ id, svg });
  } catch (err) {
    self.postMessage({ id, error: (err && err.message) || 'Error de trazado' });
  }
};
