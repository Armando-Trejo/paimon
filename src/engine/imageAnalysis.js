// ─────────────────────────────────────────────────────────────────────────────
// src/engine/imageAnalysis.js
// Análisis heurístico de imágenes para SUGERIR automáticamente el mejor
// preset/modelo, sin que el usuario tenga que decidir. Todo local, sin modelos.
//
// Clasifica en: 'logo' | 'illustration' | 'photo' según:
//   - Número de colores distintos (cuantizados).
//   - Saturación media.
//   - Nivel de detalle (gradiente de luminancia).
//   - Proporción de píxeles transparentes.
// Las decisiones son sugerencias: el usuario siempre puede cambiarlas.
// ─────────────────────────────────────────────────────────────────────────────

function loadImage(sourceUrl) {
  return new Promise((res, rej) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => res(img);
    img.onerror = rej;
    img.src = sourceUrl;
  });
}

/**
 * Analiza una imagen y devuelve métricas + sugerencias.
 * @param {string} sourceUrl
 * @param {number} [sample=200]  lado máximo del muestreo (rápido).
 * @returns {Promise<{
 *   type:'logo'|'illustration'|'photo',
 *   colorCount:number, avgSaturation:number, detail:number, transparency:number,
 *   suggestedPreset:'logo'|'illustration'|'photo',
 *   suggestedBgModel:'fast'|'quality'
 * }>}
 */
export async function analyzeImage(sourceUrl, sample = 200) {
  const img = await loadImage(sourceUrl);
  const w0 = img.naturalWidth || img.width;
  const h0 = img.naturalHeight || img.height;
  const scale = Math.min(1, sample / Math.max(w0, h0));
  const w = Math.max(1, Math.round(w0 * scale));
  const h = Math.max(1, Math.round(h0 * scale));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, w, h);
  const { data } = ctx.getImageData(0, 0, w, h);

  const n = w * h;
  const buckets = new Set();
  const lum = new Float32Array(n);
  let satSum = 0;
  let transparentPx = 0;

  for (let p = 0; p < n; p++) {
    const i = p * 4;
    const r = data[i], g = data[i + 1], b = data[i + 2], a = data[i + 3];
    if (a < 16) transparentPx++;
    // Cuantización a 3 bits por canal → hasta 512 "colores".
    buckets.add(((r >> 5) << 6) | ((g >> 5) << 3) | (b >> 5));
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    satSum += max === 0 ? 0 : (max - min) / max;
    lum[p] = 0.299 * r + 0.587 * g + 0.114 * b;
  }

  // Detalle: gradiente medio de luminancia (bordes/textura).
  let gradSum = 0;
  let gradCount = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      if (x + 1 < w) { gradSum += Math.abs(lum[p] - lum[p + 1]); gradCount++; }
      if (y + 1 < h) { gradSum += Math.abs(lum[p] - lum[p + w]); gradCount++; }
    }
  }

  const colorCount = buckets.size;
  const avgSaturation = satSum / n;
  const transparency = transparentPx / n;
  const detail = gradCount ? gradSum / (gradCount * 255) : 0;

  // Clasificación heurística.
  let type;
  if (colorCount <= 24 || transparency > 0.25) {
    type = 'logo';
  } else if (detail > 0.08 && colorCount > 120) {
    type = 'photo';
  } else {
    type = 'illustration';
  }

  return {
    type,
    colorCount,
    avgSaturation,
    detail,
    transparency,
    suggestedPreset: type,
    // Recorte: imágenes con mucho detalle (pelo, texturas) → modo calidad.
    suggestedBgModel: detail > 0.1 ? 'quality' : 'fast',
  };
}

/** Etiqueta legible del tipo detectado. */
export function typeLabel(type) {
  return { logo: 'Logo', illustration: 'Ilustración', photo: 'Fotografía' }[type] || type;
}
