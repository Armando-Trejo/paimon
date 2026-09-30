// ─────────────────────────────────────────────────────────────────────────────
// src/engine/vectorize.js
// Motor de vectorización (raster → SVG), sobre VTracer compilado a WebAssembly.
//
// ── Historia de tres motores ────────────────────────────────────────────────
//
// 1. `imagetracerjs` no trazaba curvas, trazaba polilíneas: un círculo perfecto
//    salía con 2 curvas y 222 rectas. Inútil para editar en Illustrator.
//
// 2. `potrace` (esm-potrace-wasm) sí da Béziers reales y fue una mejora enorme,
//    pero es un trazador BINARIO: el color lo consigue posterizando la imagen
//    en N bandas de luminancia y trazando una capa por banda. Eso apila formas
//    solapadas para representar lo que en realidad es un color plano.
//
// 3. VTracer agrupa colores de verdad (clustering jerárquico), así que emite
//    una figura por región real.
//
// Medido con la misma imagen y la misma métrica —rasterizar el SVG de vuelta y
// comparar píxel a píxel con el original— error medio por canal:
//
//   Caso           VTracer                    Potrace
//   logo           err 1,31 ·  6 KB ·  16 p   err 1,25 ·  10 KB ·  55 p
//   transparencia  err 0,75 ·  2 KB ·   3 p   err 3,33 ·  10 KB ·  68 p
//   foto           err 10,0 · 51 KB · 101 p   err 5,37 · 172 KB · 406 p
//
// En logo empatan en fidelidad y VTracer usa 3,4× menos paths. Con transparencia
// no hay color posible: 3 paths contra 68, porque potrace trata el alfa como
// una banda más. Solo en foto potrace es más fiel, a cambio de un SVG 3,4× más
// pesado con 406 figuras apiladas — vectorizar una foto siempre es estilizarla,
// y 101 figuras limpias sirven más que 406 bandas.
//
// Nota sobre los paquetes de VTracer: `vtracer-wasm` (0.1.0) lanza un panic
// «unreachable» con cualquier entrada, y `@visioncortex/vtracer` publica un
// build de Node que carga el .wasm con `fs.readFileSync`. El que funciona en
// navegador es `wasm_vtracer`, con build de bundler — de ahí el
// `vite-plugin-wasm` en la configuración.
// ─────────────────────────────────────────────────────────────────────────────

import { throwIfAborted } from './abort';

let _mod = null;

async function getTracer() {
  if (!_mod) {
    const mod = await import('wasm_vtracer');
    // El build de bundler instancia el WASM al importarlo; `init` existe pero
    // es idempotente, y en algunas versiones no está.
    try { mod.init?.(); } catch { /* ya inicializado */ }
    _mod = mod;
  }
  return _mod;
}

/**
 * Carga la imagen en un canvas, reescalando si es enorme.
 *
 * VTracer trabaja sobre el mapa de bits: a más píxeles, más contornos y más
 * peso de SVG sin ganancia visible. 1600px de lado mayor es de sobra para
 * cualquier logo o ilustración.
 */
async function loadPixels(sourceUrl, maxSide = 1600) {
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
  return { rgba: new Uint8Array(ctx.getImageData(0, 0, w, h).data), width: w, height: h };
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
 * @param {number} opts.colorDepth  1..8 bits por canal — cuántos colores distingue
 * @param {number} opts.grouping    0..64 — cuánto agrupa colores parecidos
 * @param {number} opts.corners     0..180 — ángulo a partir del cual algo es esquina
 * @param {number} opts.despeckle   px² por debajo de los cuales se descarta
 * @param {string} opts.monoColor   hex, solo en modo una tinta
 * @param {(pct:number, phase:string)=>void} [opts.onProgress]
 * @param {AbortSignal} [opts.signal]
 * @returns {Promise<{svg:string, width:number, height:number}>}
 */
export async function vectorizeImage(sourceUrl, opts) {
  const {
    colorMode = 'color',
    colorDepth = 6,
    grouping = 16,
    corners = 60,
    despeckle = 4,
    monoColor = '#000000',
    onProgress,
    signal,
  } = opts || {};

  onProgress?.(10, 'Preparando imagen…');
  throwIfAborted(signal);
  const { rgba, width, height } = await loadPixels(sourceUrl);
  throwIfAborted(signal);

  onProgress?.(35, 'Cargando trazador…');
  const { convertImageToSvg, TracerConfig } = await getTracer();
  throwIfAborted(signal);

  onProgress?.(55, 'Agrupando colores y calculando curvas…');
  const cfg = new TracerConfig();
  try {
    cfg.setColorMode(colorMode === 'color' ? 0 : 1);   // 0 = Color, 1 = Binary
    cfg.setPathSimplifyMode(1);                        // 1 = Spline (Béziers)
    cfg.setColorPrecision(Math.max(1, Math.min(8, Math.round(colorDepth))));
    cfg.setLayerDifference(Math.max(0, Math.min(64, Math.round(grouping))));
    cfg.setCornerThreshold(Math.max(0, Math.min(180, Math.round(corners))));
    cfg.setFilterSpeckle(Math.max(0, Math.round(despeckle)));

    let svg = convertImageToSvg(rgba, width, height, cfg);
    throwIfAborted(signal);
    if (colorMode !== 'color') svg = applyMonoColor(svg, monoColor);

    onProgress?.(90, 'Optimizando SVG…');
    return { svg: optimizeSvg(svg, width, height), width, height };
  } finally {
    // El objeto vive en la memoria del WASM: sin `free()` se acumula en cada
    // trazado, y con el re-trazado en vivo eso son decenas por sesión.
    try { cfg.free?.(); } catch { /* noop */ }
  }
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
