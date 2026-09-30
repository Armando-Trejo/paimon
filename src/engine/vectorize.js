// ─────────────────────────────────────────────────────────────────────────────
// src/engine/vectorize.js
// Motor de vectorización (raster → SVG), sobre Potrace compilado a WebAssembly.
//
// ── Por qué se cambió imagetracerjs ─────────────────────────────────────────
//
// imagetracerjs no traza curvas: traza polilíneas. Medido sobre un círculo
// perfecto de 400×400, con el preset «Logo» que la app aplicaba sola:
//
//   imagetracerjs · preset Logo  →   2 curvas, 222 rectas
//   imagetracerjs · mejor ajuste →  24 curvas, 168 rectas
//   potrace                      →  39 curvas,  25 rectas   (64 ms)
//
// Aflojar `qtres` no lo arregla: es el límite del algoritmo. Un círculo hecho
// de 222 segmentos rectos pesa más, se ve facetado al ampliar y es imposible
// de editar en Illustrator o Figma — justo lo contrario de para qué se
// vectoriza un logo.
//
// Potrace es el trazador de referencia (el que usa Inkscape) y emite Béziers
// cúbicas reales. Además resultó ~40× más rápido en la misma imagen, así que
// se ha podido retirar el Web Worker que existía solo porque imagetracerjs es
// síncrono y congelaba la interfaz durante segundos.
//
// VTracer, que era el candidato del roadmap, se descartó tras probarlo: el
// paquete `vtracer-wasm` (0.1.0) lanza un panic «unreachable» con cualquier
// entrada, incluso con la configuración vacía.
// ─────────────────────────────────────────────────────────────────────────────

import { throwIfAborted } from './abort';

let _ready = null;

/** Carga e inicializa el WASM una sola vez. */
async function getPotrace() {
  if (!_ready) {
    _ready = import('esm-potrace-wasm').then(async (mod) => {
      await mod.init();
      return mod;
    }).catch((e) => { _ready = null; throw e; });
  }
  return _ready;
}

/**
 * Tira la instancia de WASM. Tras un panic (típicamente por memoria) el módulo
 * queda con `exit(2)` y TODA llamada posterior falla: sin esto, un solo trazado
 * demasiado grande dejaba la herramienta inservible hasta recargar la app.
 */
function resetPotrace() {
  _ready = null;
}

/**
 * Presupuesto de píxeles × niveles de posterización.
 *
 * Potrace traza una capa binaria por nivel, así que el coste y la memoria
 * escalan con el producto de los dos, no con cada uno por separado. Medido:
 * 1600² con 32 niveles pasa (1,4 s, 2,4 MB de SVG); con 48 revienta con
 * «Out of memory». El presupuesto va por debajo de ese punto porque un móvil
 * tiene bastante menos margen que este escritorio.
 */
const TRACE_BUDGET = 40e6;

/** Lado máximo admisible para un número de niveles dado. */
function maxSideFor(levels) {
  const side = Math.sqrt(TRACE_BUDGET / Math.max(1, levels));
  // Nunca por debajo de 512: preferimos un SVG grande a uno inservible.
  return Math.max(512, Math.min(1600, Math.round(side)));
}

/**
 * Carga la imagen en un canvas, reescalando si es enorme.
 *
 * Potrace trabaja sobre el mapa de bits: a más píxeles, más contornos y más
 * peso de SVG, sin ganancia visible. 1600px de lado mayor es de sobra para
 * cualquier logo o ilustración.
 */
async function loadCanvas(sourceUrl, maxSide = 1600) {
  const img = new Image();
  await new Promise((res, rej) => {
    img.onload = res;
    img.onerror = () => rej(new Error('La imagen no se pudo leer.'));
    img.src = sourceUrl;
  });

  let w = img.naturalWidth || img.width;
  let h = img.naturalHeight || img.height;
  const longest = Math.max(w, h);
  const scale = longest > maxSide ? maxSide / longest : 1;
  w = Math.max(1, Math.round(w * scale));
  h = Math.max(1, Math.round(h * scale));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, w, h);
  return { canvas, width: w, height: h };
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

/** Recolorea un SVG de una sola tinta al color elegido. */
function applyMonoColor(svg, hex) {
  return svg
    .replace(/fill="[^"]*"/g, `fill="${hex}"`)
    .replace(/fill:\s*[^;"]+/g, `fill:${hex}`);
}

/**
 * Vectoriza una imagen a SVG.
 *
 * @param {string} sourceUrl  URL (blob/data) de la imagen.
 * @param {object} opts
 * @param {'color'|'monochrome'} opts.colorMode
 * @param {number} opts.colors      niveles de posterización (2..64)
 * @param {string} opts.monoColor   hex, p. ej. '#000000'
 * @param {number} opts.smoothing   0..1.334 — redondeo de esquinas (alphamax)
 * @param {number} opts.detail      0.05..2 — tolerancia de curva (opttolerance)
 * @param {number} opts.despeckle   px² por debajo de los cuales se descarta
 * @param {(pct:number, phase:string)=>void} [opts.onProgress]
 * @param {AbortSignal} [opts.signal]
 * @returns {Promise<{svg:string, width:number, height:number}>}
 */
export async function vectorizeImage(sourceUrl, opts) {
  const {
    colorMode = 'color',
    colors = 8,
    monoColor = '#000000',
    smoothing = 1,
    detail = 0.2,
    despeckle = 2,
    onProgress,
    signal,
  } = opts || {};

  onProgress?.(10, 'Preparando imagen…');
  throwIfAborted(signal);
  const isColor = colorMode === 'color';
  const levels = isColor ? Math.max(2, Math.min(64, Math.round(colors))) : 2;
  const { canvas, width, height } = await loadCanvas(sourceUrl, maxSideFor(levels));
  throwIfAborted(signal);

  onProgress?.(35, 'Cargando trazador…');
  const { potrace } = await getPotrace();
  throwIfAborted(signal);

  onProgress?.(55, 'Calculando curvas…');
  let svg;
  try {
    svg = await potrace(canvas, {
      turdsize: Math.max(0, Math.round(despeckle)),
      turnpolicy: 4,               // «mayoría»: el que mejor resuelve el ruido
      alphamax: Math.max(0, Math.min(1.334, smoothing)),
      opticurve: 1,                // fusiona segmentos en curvas más largas
      opttolerance: Math.max(0.05, detail),
      extractcolors: isColor,
      // Potrace es un trazador binario: el color sale de posterizar y trazar
      // una capa por nivel. Más niveles = más fiel y más pesado.
      posterizelevel: levels,
      posterizationalgorithm: 0,
    });
  } catch (err) {
    resetPotrace();
    const msg = String(err?.message || err);
    if (/memory|exit\(/i.test(msg)) {
      throw new Error(
        'La imagen es demasiado grande para tantos niveles de color. Baja los niveles en los ajustes.',
        { cause: err }
      );
    }
    throw err;
  }
  throwIfAborted(signal);

  if (!isColor) svg = applyMonoColor(svg, monoColor);

  onProgress?.(90, 'Optimizando SVG…');
  return { svg: optimizeSvg(svg, width, height), width, height };
}

/** Estadísticas rápidas del SVG generado. */
export function getSvgStats(svgString) {
  if (!svgString) return null;
  const bytes = new Blob([svgString]).size;
  return {
    paths: (svgString.match(/<path/g) || []).length,
    // Curvas de Bézier reales, que es lo que distingue un vector utilizable de
    // una polilínea con muchos puntos.
    curves: (svgString.match(/[cCsS]/g) || []).length,
    size: bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`,
  };
}
