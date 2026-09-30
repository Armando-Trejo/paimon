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

  /* Histograma de tintas, aparte del recuento grueso de colores.
     El recuento de arriba incluye el antialiasing: un logo de UNA tinta sobre
     blanco genera decenas de grises de borde y parece multicolor. Aquí se
     cuentan solo los colores con peso real (>1,5% de los píxeles opacos),
     que es lo que de verdad es una tinta de marca. */
  const inkHist = new Map();
  let opaquePx = 0;

  for (let p = 0; p < n; p++) {
    const i = p * 4;
    const r = data[i], g = data[i + 1], b = data[i + 2], a = data[i + 3];
    if (a < 16) { transparentPx++; continue; }
    opaquePx++;
    // Cuantización a 3 bits por canal → hasta 512 "colores".
    const key = ((r >> 5) << 6) | ((g >> 5) << 3) | (b >> 5);
    buckets.add(key);
    inkHist.set(key, (inkHist.get(key) || 0) + 1);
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
  const avgSaturation = satSum / Math.max(1, opaquePx);
  const transparency = transparentPx / n;
  const detail = gradCount ? gradSum / (gradCount * 255) : 0;

  /* Tintas con peso: colores que ocupan al menos el 1,5% de lo opaco. Por
     debajo de eso es borde antialiaseado, no una tinta de la marca. */
  const MIN_SHARE = 0.015;
  const inks = [...inkHist.entries()]
    .filter(([, count]) => count / Math.max(1, opaquePx) >= MIN_SHARE)
    .sort((a, b) => b[1] - a[1]);

  /* Fondo = el color más extenso, pero SOLO si la imagen tiene fondo. Un logo
     sobre transparencia no lo tiene: ahí el único color opaco es la tinta, y
     tratarlo como fondo dejaba la lista de tintas vacía y el color por defecto
     en negro — justo el caso de un PNG recortado, que es el más común. */
  const bgShare = inks.length ? inks[0][1] / Math.max(1, opaquePx) : 0;
  const hasFlatBg = transparentPx / n < 0.15 && bgShare > 0.45;
  const inkCount = Math.max(1, inks.length - (hasFlatBg ? 1 : 0));

  /* Color dominante que NO es el fondo: sirve para preseleccionar la tinta
     cuando el logo va a una sola. Se devuelve del centro del bucket. */
  const inkKey = inks[hasFlatBg ? 1 : 0]?.[0];
  const dominantInk = inkKey === undefined ? '#000000' : bucketToHex(inkKey);

  // Clasificación heurística.
  let type;
  if (colorCount <= 24 || transparency > 0.25) {
    type = 'logo';
  } else if (detail > 0.08 && colorCount > 120) {
    type = 'photo';
  } else {
    type = 'illustration';
  }

  /* Una sola tinta con peso → monocromo. Antes el preset «Logo» iba SIEMPRE a
     monocromo (y destrozaba logos de varios colores) y después SIEMPRE a
     multicolor (y posterizaba de más un logo de una tinta). Ahora lo decide la
     imagen. */
  const suggestedColorMode = type === 'logo' && inkCount <= 1 ? 'monochrome' : 'color';

  return {
    type,
    colorCount,
    inkCount,
    dominantInk,
    avgSaturation,
    detail,
    transparency,
    suggestedPreset: type,
    suggestedColorMode,
    /* Niveles de posterización.
       Aquí había una premisa falsa: que «niveles» equivale a «número de
       colores», así que se sugerían tantos niveles como tintas detectadas. No
       es eso — potrace divide el ESPACIO de color en N bandas, y con 4 bandas
       no se representan 4 tintas distintas, se aplasta la imagen entera.
       Medido sobre un logo de 4 tintas, error medio por canal contra el
       original rasterizado de vuelta:
         4 niveles → 19,6   ·  8 → 9,1  ·  10 → 4,6  ·  24 → 1,3
       Y el coste no se mueve: 9 KB y ~83 ms en todos los casos, porque un
       logo tiene pocas regiones por muchas bandas que se pidan. Para una foto
       sí escala, y de eso se encarga el presupuesto del motor. */
    suggestedColors: type === 'photo' ? 16 : 24,
    // Recorte: imágenes con mucho detalle (pelo, texturas) → modo calidad.
    suggestedBgModel: detail > 0.1 ? 'quality' : 'fast',
  };
}

/** Centro del bucket de 3 bits por canal, en hexadecimal. */
function bucketToHex(key) {
  const r = (((key >> 6) & 7) << 5) | 16;
  const g = (((key >> 3) & 7) << 5) | 16;
  const b = ((key & 7) << 5) | 16;
  return '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('');
}

/** Etiqueta legible del tipo detectado. */
export function typeLabel(type) {
  return { logo: 'Logo', illustration: 'Ilustración', photo: 'Fotografía' }[type] || type;
}
