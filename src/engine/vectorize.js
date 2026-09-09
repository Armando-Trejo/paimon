// ─────────────────────────────────────────────────────────────────────────────
// src/engine/vectorize.js
// Motor de vectorización (raster → SVG).
//
// Backend actual: imagetracerjs, ejecutado en un WEB WORKER para no congelar la
// UI (imagetracerjs es 100% síncrono). Si el worker no está disponible, hace
// fallback automático al hilo principal.
//
// NOTA: aquí había una rama muerta que hacía `import('vectortracer')` detrás de
// un flag en false. El `@vite-ignore` no evitaba que Vite intentara resolver el
// especificador, así que el servidor de desarrollo (`npm run dev`) fallaba con
// "Failed to resolve import". Se ha eliminado: la migración real a VTracer /
// potrace WASM se hará instalando el paquete, no dejando el hueco preparado.
//
// Mejoras respecto a la versión anterior:
//  - Preprocesado con reescalado (imágenes grandes → más rápido y limpio en móvil).
//  - Vectorización en Web Worker (UI fluida durante el proceso).
//  - API basada en Promise con callback de progreso.
//  - Optimización del SVG: añade viewBox para escalado responsive y nítido.
// ─────────────────────────────────────────────────────────────────────────────

import ImageTracer from 'imagetracerjs';
import { AbortError, throwIfAborted, isAbortError } from './abort';

function hexToRgba(hex) {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return { r, g, b, a: 255 };
}

// ── Web Worker (lazy) ────────────────────────────────────────────────────────
let _worker = null;
let _workerBroken = false;

function getWorker() {
  if (_worker || _workerBroken) return _worker;
  try {
    _worker = new Worker(new URL('./vectorize.worker.js', import.meta.url), { type: 'module' });
    _worker.addEventListener('error', () => { _workerBroken = true; });
  } catch {
    _workerBroken = true;
    _worker = null;
  }
  return _worker;
}

/** Traza en el worker. Rechaza si no hay worker o falla (para hacer fallback). */
function traceInWorker(imageData, options, signal) {
  return new Promise((resolve, reject) => {
    const worker = getWorker();
    if (!worker) return reject(new Error('worker no disponible'));

    const id = Math.random().toString(36).slice(2);
    const timeout = setTimeout(() => { cleanup(); reject(new Error('worker timeout')); }, 60000);

    // imagetracerjs es síncrono dentro del worker, así que no se puede
    // interrumpir a mitad de trazado. Lo que sí se hace es matar el worker: la
    // pestaña recupera el hilo de inmediato y el siguiente uso crea uno nuevo.
    const onAbort = () => {
      cleanup();
      try { worker.terminate(); } catch { /* noop */ }
      _worker = null;
      reject(new AbortError());
    };

    function cleanup() {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', onAbort);
      worker.removeEventListener('message', onMsg);
      worker.removeEventListener('error', onErr);
    }

    if (signal?.aborted) return onAbort();
    signal?.addEventListener('abort', onAbort);
    function onMsg(e) {
      if (e.data?.id !== id) return;
      cleanup();
      if (e.data.error) reject(new Error(e.data.error));
      else resolve(e.data.svg);
    }
    function onErr(err) { cleanup(); _workerBroken = true; reject(err); }

    worker.addEventListener('message', onMsg);
    worker.addEventListener('error', onErr);
    // Se envía una copia del buffer (structured clone) para poder hacer fallback.
    worker.postMessage({
      id,
      data: imageData.data,
      width: imageData.width,
      height: imageData.height,
      options,
    });
  });
}

/**
 * Carga la imagen y la reescala si supera maxSide (lado más largo).
 * Devuelve ImageData listo para trazar + dimensiones finales.
 */
async function loadImageData(sourceUrl, maxSide = 1600) {
  const img = new Image();
  await new Promise((res, rej) => {
    img.onload = res;
    img.onerror = rej;
    img.src = sourceUrl;
  });

  let w = img.naturalWidth || img.width;
  let h = img.naturalHeight || img.height;
  const longest = Math.max(w, h);
  const scale = longest > maxSide ? maxSide / longest : 1;
  w = Math.round(w * scale);
  h = Math.round(h * scale);

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, w, h);
  return { imageData: ctx.getImageData(0, 0, w, h), width: w, height: h };
}

/** Añade viewBox si falta → SVG escalable y nítido a cualquier tamaño. */
function optimizeSvg(svg, width, height) {
  if (!svg) return svg;
  if (!/viewBox=/.test(svg)) {
    svg = svg.replace(
      /<svg\b/,
      `<svg viewBox="0 0 ${width} ${height}" preserveAspectRatio="xMidYMid meet"`
    );
  }
  return svg;
}

/**
 * Vectoriza una imagen a SVG.
 * @param {string} sourceUrl  URL (blob/data) de la imagen.
 * @param {object} opts
 * @param {'color'|'monochrome'} opts.colorMode
 * @param {number} opts.colors
 * @param {string} opts.monoColor   hex, p. ej. '#000000'
 * @param {number} opts.blurRadius
 * @param {number} opts.ltres
 * @param {number} opts.qtres
 * @param {number} opts.pathomit
 * @param {(pct:number, phase:string)=>void} [opts.onProgress]
 * @param {AbortSignal} [opts.signal]
 * @returns {Promise<{svg:string, width:number, height:number}>}
 */
export async function vectorizeImage(sourceUrl, opts) {
  const {
    colorMode = 'color',
    colors = 16,
    monoColor = '#000000',
    blurRadius = 0,
    ltres = 1,
    qtres = 1,
    pathomit = 8,
    onProgress,
    signal,
  } = opts || {};

  onProgress?.(10, 'Preparando imagen…');
  throwIfAborted(signal);
  const { imageData, width, height } = await loadImageData(sourceUrl);
  throwIfAborted(signal);

  // Backend por defecto: imagetracerjs sobre el ImageData ya preprocesado.
  onProgress?.(40, 'Calculando vectores…');
  const options = {
    colors: colorMode === 'monochrome' ? 2 : colors,
    blurradius: blurRadius,
    ltres,
    qtres,
    pathomit,
    roundcoords: 1,
    desc: false,
    pal: colorMode === 'monochrome'
      ? [{ r: 255, g: 255, b: 255, a: 0 }, hexToRgba(monoColor)]
      : null,
  };

  let svg;
  try {
    // Preferimos el Web Worker (UI fluida).
    svg = await traceInWorker(imageData, options, signal);
  } catch (err) {
    // Una cancelación no debe caer al fallback: eso volvería a trazar la imagen
    // entera en el hilo principal justo después de que el usuario la cancelara.
    if (isAbortError(err)) throw err;
    // Fallback: hilo principal (bloquea brevemente, pero siempre funciona).
    console.warn('[vectorize] worker no disponible, hilo principal:', err?.message);
    svg = ImageTracer.imagedataToSVG(imageData, options);
  }

  onProgress?.(90, 'Optimizando SVG…');
  throwIfAborted(signal);
  return { svg: optimizeSvg(svg, width, height), width, height };
}

/** Estadísticas rápidas del SVG generado. */
export function getSvgStats(svgString) {
  if (!svgString) return null;
  const pathMatches = svgString.match(/<path/g) || [];
  const bytes = new Blob([svgString]).size;
  return {
    paths: pathMatches.length,
    size: bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`,
  };
}
