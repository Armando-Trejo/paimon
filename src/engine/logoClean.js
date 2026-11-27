// ─────────────────────────────────────────────────────────────────────────────
// src/engine/logoClean.js
// Limpieza de un logo ANTES de trazarlo — pensada para capturas de pantalla.
//
// El caso real: el cliente manda por WhatsApp una captura de su logo (300 px,
// JPEG comprimido) y hay que entregarlo en vectores. Trazar la captura tal
// cual da bordes con orla, fantasmas del JPEG y 144 piezas. Medido con un
// logo de prueba (verdad a 1600 px → captura de 300 px a JPEG 55 → trazado →
// rasterizado de vuelta y comparado píxel a píxel, error medio por canal):
//
//   captura tal cual                       err 5,06 · 144 paths
//   ampliada ×4 bicúbica                   err 7,58 ·   8 paths (pierde texto)
//   ×4 + mediana + k-means a ojo (4)       err 4,53 ·  34 paths (orlas)
//   ×4 + mediana + tintas AUTO + moda 5×5  err 1,40 ·  31 paths   ← esto
//
// Las tintas se detectan solas: k-means con k alto y después se descartan los
// grupos pequeños que son MEZCLA de otros dos (el antialias entre rojo y
// blanco es un rosa que no es una tinta del logo). Con la cantidad real de
// tintas, cada píxel se lleva a la suya y el borde queda limpio.
// ─────────────────────────────────────────────────────────────────────────────

const TARGET_SIDE = 1400;   // tamaño al que se amplía una captura pequeña
const MAX_UPSCALE = 4;

/** Mediana 3×3 por canal (quita el «mosquito» del JPEG sin mover bordes). */
function median3(src, w, h) {
  const out = new Uint8ClampedArray(src.length);
  const r = new Uint8Array(9), g = new Uint8Array(9), b = new Uint8Array(9);
  const med = (a) => { a.sort(); return a[4]; };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let k = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = Math.min(h - 1, Math.max(0, y + dy));
        for (let dx = -1; dx <= 1; dx++) {
          const xx = Math.min(w - 1, Math.max(0, x + dx));
          const p = (yy * w + xx) * 4;
          r[k] = src[p]; g[k] = src[p + 1]; b[k] = src[p + 2]; k++;
        }
      }
      const o = (y * w + x) * 4;
      out[o] = med(r); out[o + 1] = med(g); out[o + 2] = med(b); out[o + 3] = src[o + 3];
    }
  }
  return out;
}

function dist2(a, i, c) {
  const dr = a[i] - c[0], dg = a[i + 1] - c[1], db = a[i + 2] - c[2];
  return dr * dr + dg * dg + db * db;
}

/** Tono (0..360) y croma aproximados de un RGB. */
function hueChroma([r, g, b]) {
  const max = Math.max(r, g, b), min = Math.min(r, g, b), c = max - min;
  if (c === 0) return { h: 0, c: 0 };
  let h;
  if (max === r) h = ((g - b) / c) % 6;
  else if (max === g) h = (b - r) / c + 2;
  else h = (r - g) / c + 4;
  return { h: (h * 60 + 360) % 360, c };
}

/**
 * ¿`p` puede ser una mezcla de `a` y `b`? Además de estar cerca del segmento,
 * una mezcla no puede tener MÁS color que sus extremos: el azul marino no es
 * un gris oscuro mezclado con blanco aunque caiga cerca de esa recta.
 */
function isMixture(p, a, b, tol) {
  const cp = hueChroma(p).c, ca = hueChroma(a).c, cb = hueChroma(b).c;
  if (cp > Math.max(ca, cb) + 12) return false;
  return segDist(p, a, b) < tol;
}

/** Distancia de un color al segmento entre otros dos (¿es una mezcla?). */
function segDist(p, a, b) {
  const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const ap = [p[0] - a[0], p[1] - a[1], p[2] - a[2]];
  const len2 = ab[0] ** 2 + ab[1] ** 2 + ab[2] ** 2 || 1e-6;
  const t = Math.max(0, Math.min(1, (ap[0] * ab[0] + ap[1] * ab[1] + ap[2] * ab[2]) / len2));
  return Math.hypot(p[0] - (a[0] + t * ab[0]), p[1] - (a[1] + t * ab[1]), p[2] - (a[2] + t * ab[2]));
}

/**
 * Detecta las tintas reales del logo.
 * @returns {number[][]} colores RGB
 */
export function detectInks(rgba, w, h, kMax = 8) {
  const n = w * h;
  // Muestra de ~40 000 píxeles opacos: el k-means no necesita más.
  const step = Math.max(1, Math.floor(n / 40000));
  const sample = [];
  for (let i = 0; i < n; i += step) if (rgba[i * 4 + 3] > 128) sample.push(i * 4);
  if (!sample.length) return [[0, 0, 0]];

  // Semillas: colores más frecuentes (a 5 bits) separados entre sí.
  const freq = new Map();
  for (const p of sample) {
    const key = ((rgba[p] >> 3) << 10) | ((rgba[p + 1] >> 3) << 5) | (rgba[p + 2] >> 3);
    freq.set(key, (freq.get(key) || 0) + 1);
  }
  const seeds = [];
  for (const [key] of [...freq].sort((a, b) => b[1] - a[1])) {
    const c = [((key >> 10) << 3) + 4, (((key >> 5) & 31) << 3) + 4, ((key & 31) << 3) + 4];
    if (seeds.every((s) => Math.abs(s[0] - c[0]) + Math.abs(s[1] - c[1]) + Math.abs(s[2] - c[2]) > 60)) seeds.push(c);
    if (seeds.length === kMax) break;
  }

  // k-means
  let C = seeds.map((s) => s.slice());
  const lab = new Uint8Array(sample.length);
  for (let it = 0; it < 12; it++) {
    const sum = C.map(() => [0, 0, 0, 0]);
    sample.forEach((p, i) => {
      let best = 0, bd = Infinity;
      for (let j = 0; j < C.length; j++) { const d = dist2(rgba, p, C[j]); if (d < bd) { bd = d; best = j; } }
      lab[i] = best;
      const s = sum[best]; s[0] += rgba[p]; s[1] += rgba[p + 1]; s[2] += rgba[p + 2]; s[3]++;
    });
    C = C.map((c, j) => (sum[j][3] ? [sum[j][0] / sum[j][3], sum[j][1] / sum[j][3], sum[j][2] / sum[j][3]] : c));
  }
  const share = C.map(() => 0);
  lab.forEach((j) => { share[j]++; });
  for (let j = 0; j < share.length; j++) share[j] /= sample.length;

  // Fuera los grupos pequeños que son mezcla de otros dos.
  let keep = C.map((_, j) => j).filter((j) => share[j] > 0.002);
  let changed = true;
  while (changed && keep.length > 2) {
    changed = false;
    for (const j of [...keep].sort((a, b) => share[a] - share[b])) {
      if (share[j] >= 0.12) continue;
      const others = keep.filter((o) => o !== j);
      /* Mismo tono que una tinta más fuerte pero desvaída = esa tinta mezclada
         con el fondo. Pasa con texto fino: en una captura de 300 px las letras
         pequeñas rojas son casi todo antialias y salen rosa apagado (medido:
         #c75f58 junto a la tinta real #e74c3d). Un gris de verdad no tiene
         tono, así que no cae aquí. */
      const hj = hueChroma(C[j]);
      let mix = hj.c > 18 && others.some((o) => {
        const ho = hueChroma(C[o]);
        const dh = Math.min(Math.abs(ho.h - hj.h), 360 - Math.abs(ho.h - hj.h));
        return ho.c > hj.c && dh < 18 && share[o] > share[j];
      });
      for (let a = 0; a < others.length && !mix; a++) {
        for (let b = a + 1; b < others.length; b++) {
          if (isMixture(C[j], C[others[a]], C[others[b]], 28)) { mix = true; break; }
        }
      }
      if (mix) { keep = others; changed = true; break; }
    }
  }
  let inks = keep.map((j) => C[j].map(Math.round));

  /* Pasada de residuo: colores que quedaron lejos de TODAS las tintas son una
     tinta que el k-means se tragó (pasó con el texto azul marino de un logo
     dentro de una captura de WhatsApp: el verde de la burbuja acaparó las
     semillas y «Nova» salía verde oscuro). Si hay suficientes píxeles así, su
     color medio entra como tinta nueva. */
  for (let round = 0; round < 2; round++) {
    const far = [];
    for (const p of sample) {
      let bd = Infinity;
      for (const c of inks) { const dd = dist2(rgba, p, c); if (dd < bd) bd = dd; }
      if (bd > 50 * 50) far.push(p);
    }
    if (far.length < sample.length * 0.004) break;
    // El grupo más numeroso de los lejanos (mismo truco de 5 bits).
    const f2 = new Map();
    for (const p of far) {
      const key = ((rgba[p] >> 4) << 8) | ((rgba[p + 1] >> 4) << 4) | (rgba[p + 2] >> 4);
      f2.set(key, (f2.get(key) || 0) + 1);
    }
    // Se toma el grupo más numeroso que NO sea mezcla de dos tintas ya
    // conocidas (el borde verde-blanco de una burbuja también queda «lejos»).
    let added = false;
    for (const [key, count] of [...f2].sort((a, b) => b[1] - a[1])) {
      if (count < sample.length * 0.002) break;
      const members = far.filter((p) => (((rgba[p] >> 4) << 8) | ((rgba[p + 1] >> 4) << 4) | (rgba[p + 2] >> 4)) === key);
      const m = [0, 0, 0];
      for (const p of members) { m[0] += rgba[p]; m[1] += rgba[p + 1]; m[2] += rgba[p + 2]; }
      const cand = m.map((v) => Math.round(v / members.length));
      let mixture = false;
      for (let a = 0; a < inks.length && !mixture; a++) {
        for (let b = a + 1; b < inks.length; b++) {
          const len = Math.hypot(inks[a][0] - inks[b][0], inks[a][1] - inks[b][1], inks[a][2] - inks[b][2]);
          if (isMixture(cand, inks[a], inks[b], Math.max(28, 0.12 * len))) { mixture = true; break; }
        }
      }
      if (!mixture) { inks = [...inks, cand]; added = true; break; }
    }
    if (!added) break;
  }
  return inks;
}

/** Lleva cada píxel a su tinta más cercana. Devuelve también la etiqueta. */
function snapToInks(rgba, n, inks) {
  const label = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const p = i * 4;
    let best = 0, bd = Infinity;
    for (let j = 0; j < inks.length; j++) { const d = dist2(rgba, p, inks[j]); if (d < bd) { bd = d; best = j; } }
    label[i] = best;
  }
  return label;
}

/** Filtro de moda 5×5 sobre etiquetas: borra astillas sin redondear formas. */
function modeFilter(label, w, h, k) {
  const out = new Uint8Array(label.length);
  const count = new Uint16Array(k);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      count.fill(0);
      for (let dy = -2; dy <= 2; dy++) {
        const yy = Math.min(h - 1, Math.max(0, y + dy));
        for (let dx = -2; dx <= 2; dx++) {
          const xx = Math.min(w - 1, Math.max(0, x + dx));
          count[label[yy * w + xx]]++;
        }
      }
      let best = label[y * w + x], bc = 0;
      for (let j = 0; j < k; j++) if (count[j] > bc) { bc = count[j]; best = j; }
      out[y * w + x] = best;
    }
  }
  return out;
}

/**
 * Quita el fondo por capas, de fuera hacia dentro.
 *
 *  1. Capa exterior: toda tinta que ocupe ≥ 25 % del marco y lo toque. En una
 *     captura recortada el marco suele ser MITAD fondo del chat, mitad burbuja
 *     verde: exigir una sola tinta dominante dejaba el fondo puesto.
 *  2. Capas interiores: tras quitar la exterior, si lo que queda en la nueva
 *     frontera es casi todo de una tinta (≥ 60 %) y esa región ENVUELVE al
 *     resto (su caja cubre ≥ 90 % de la caja del contenido en cada eje), también
 *     es fondo: el recuadro blanco del logo dentro de la burbuja. Un círculo
 *     rojo junto al texto no envuelve al texto, así que se queda.
 *
 * @returns {{ removed: Uint8Array, labels: number[] }}
 */
function peelBackground(label, w, h, k) {
  const n = w * h;
  const removed = new Uint8Array(n);
  const labels = [];
  const onFrontier = (i) => {
    const x = i % w, y = (i - x) / w;
    return x === 0 || y === 0 || x === w - 1 || y === h - 1
      || removed[i - 1] || removed[i + 1] || removed[i - w] || removed[i + w];
  };
  const frontierCounts = () => {
    const c = new Uint32Array(k);
    for (let i = 0; i < n; i++) if (!removed[i] && onFrontier(i)) c[label[i]]++;
    return c;
  };
  const flood = (lab) => {
    const reg = new Uint8Array(n);
    const stack = [];
    for (let i = 0; i < n; i++) {
      if (!removed[i] && label[i] === lab && onFrontier(i)) { reg[i] = 1; stack.push(i); }
    }
    while (stack.length) {
      const i = stack.pop();
      const x = i % w, y = (i - x) / w;
      const nb = [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1];
      for (const j of nb) {
        if (j >= 0 && !reg[j] && !removed[j] && label[j] === lab) { reg[j] = 1; stack.push(j); }
      }
    }
    return reg;
  };
  const bbox = (mask, want) => {
    let x0 = w, y0 = h, x1 = -1, y1 = -1;
    for (let i = 0; i < n; i++) {
      if (!!mask[i] !== want) continue;
      const x = i % w, y = (i - x) / w;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
    return x1 < 0 ? null : { x0, y0, x1, y1 };
  };

  for (let level = 0; level < 3; level++) {
    const c = frontierCounts();
    let total = 0;
    for (let j = 0; j < k; j++) total += c[j];
    if (!total) break;
    if (level === 0) {
      const cands = [];
      for (let j = 0; j < k; j++) if (c[j] >= 0.25 * total) cands.push(j);
      if (!cands.length) break;
      for (const lab of cands) {
        const reg = flood(lab);
        for (let i = 0; i < n; i++) if (reg[i]) removed[i] = 1;
        labels.push(lab);
      }
      continue;
    }
    let lab = 0;
    for (let j = 1; j < k; j++) if (c[j] > c[lab]) lab = j;
    if (c[lab] < 0.6 * total) break;
    /* Se mira la PIEZA más grande de esa tinta, no todas juntas: el círculo
       rojo y las letras rojas sueltas, sumados, abarcaban todo el logo y el
       círculo se tomaba por fondo. Un recuadro de fondo es una sola pieza
       sólida que envuelve al resto. */
    const reg = largestPiece(flood(lab));
    // Lo que el recuadro tiene que envolver es el RESTO del logo: las letras
    // sueltas del mismo color (el pie de foto blanco) no cuentan.
    const rest = new Uint8Array(n);
    // Tampoco las motas de los fondos ya quitados (antialias del marco).
    for (let i = 0; i < n; i++) if (!removed[i] && label[i] !== lab && !labels.includes(label[i])) rest[i] = 1;
    // Sin motas sueltas: el antialias del marco deja puntos que caen en una
    // tinta real (azul marino) y estiraban la caja del contenido.
    const content = bbox(withoutSpecks(rest, 0.001 * n), true);
    const rb = bbox(reg, true);
    if (!content || !rb) break;
    const cw = content.x1 - content.x0 + 1, ch = content.y1 - content.y0 + 1;
    // El recuadro tiene que CONTENER al resto, no solo medir lo mismo: el
    // círculo rojo de un logo es tan alto como el texto, pero no lo contiene.
    const tx = 0.05 * cw, ty = 0.05 * ch;
    const contains = rb.x0 <= content.x0 + tx && rb.x1 >= content.x1 - tx
                  && rb.y0 <= content.y0 + ty && rb.y1 >= content.y1 - ty;
    if (!contains) break;
    /* Envolver no basta: el contorno de un logo tipo insignia también envuelve
       al texto. Es fondo si es SÓLIDO (el recuadro blanco detrás del logo) o
       si su color no vuelve a aparecer dentro (el marco verde de la burbuja de
       WhatsApp). El aro de una insignia suele repetir su color en el texto. */
    let area = 0, elsewhere = 0;
    for (let i = 0; i < n; i++) {
      if (reg[i]) area++;
      else if (!removed[i] && label[i] === lab) elsewhere++;
    }
    const solid = area >= 0.3 * cw * ch;
    const unique = elsewhere < 0.003 * n;
    if (!solid && !unique) break;
    for (let i = 0; i < n; i++) if (reg[i]) removed[i] = 1;
    labels.push(lab);
  }
  return { removed, labels };

  /** Copia de la máscara sin las piezas conexas menores que `minArea`. */
  function withoutSpecks(mask, minArea) {
    const out = new Uint8Array(n);
    const seen = new Uint8Array(n);
    for (let s0 = 0; s0 < n; s0++) {
      if (!mask[s0] || seen[s0]) continue;
      const comp = [s0]; seen[s0] = 1;
      for (let q = 0; q < comp.length; q++) {
        const i = comp[q];
        const x = i % w, y = (i - x) / w;
        const nb = [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1];
        for (const j of nb) if (j >= 0 && mask[j] && !seen[j]) { seen[j] = 1; comp.push(j); }
      }
      if (comp.length >= minArea) for (const i of comp) out[i] = 1;
    }
    return out;
  }

  /** La pieza conexa más grande de una máscara. */
  function largestPiece(mask) {
    const comp = new Int32Array(n).fill(-1);
    let best = -1, bestSize = 0, id = 0;
    for (let s0 = 0; s0 < n; s0++) {
      if (!mask[s0] || comp[s0] >= 0) continue;
      let size = 0;
      const stack = [s0]; comp[s0] = id;
      while (stack.length) {
        const i = stack.pop(); size++;
        const x = i % w, y = (i - x) / w;
        const nb = [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1];
        for (const j of nb) if (j >= 0 && mask[j] && comp[j] < 0) { comp[j] = id; stack.push(j); }
      }
      if (size > bestSize) { bestSize = size; best = id; }
      id++;
    }
    const out = new Uint8Array(n);
    for (let i = 0; i < n; i++) if (comp[i] === best) out[i] = 1;
    return out;
  }
}

/**
 * Borra islas opacas diminutas que quedan sueltas tras quitar el fondo (el
 * antialias de un pie de foto, p. ej.). Sin esto estiraban el lienzo del SVG
 * hasta donde estaba el texto borrado. El umbral es bajo a propósito: el
 * punto de una «i» pequeña sobrevive.
 */
function dropOpaqueSpecks(rgba, w, h, minArea) {
  const n = w * h;
  const seen = new Uint8Array(n);
  for (let s0 = 0; s0 < n; s0++) {
    if (seen[s0] || rgba[s0 * 4 + 3] === 0) continue;
    const comp = [s0]; seen[s0] = 1;
    for (let q = 0; q < comp.length; q++) {
      const i = comp[q];
      const x = i % w, y = (i - x) / w;
      const nb = [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1];
      for (const j of nb) if (j >= 0 && !seen[j] && rgba[j * 4 + 3] !== 0) { seen[j] = 1; comp.push(j); }
    }
    if (comp.length < minArea) for (const i of comp) rgba[i * 4 + 3] = 0;
  }
}

/** Marca como fondo las islas de la tinta `bg` más pequeñas que `maxArea`. */
function markSmallEnclosed(label, w, h, bg, isBg, maxArea) {
  const seen = new Uint8Array(w * h);
  const comp = [];
  for (let s0 = 0; s0 < w * h; s0++) {
    if (seen[s0] || isBg[s0] || label[s0] !== bg) continue;
    comp.length = 0;
    const stack = [s0]; seen[s0] = 1;
    while (stack.length) {
      const i = stack.pop(); comp.push(i);
      const x = i % w, y = (i - x) / w;
      const nb = [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1];
      for (const j of nb) if (j >= 0 && !seen[j] && label[j] === bg) { seen[j] = 1; stack.push(j); }
    }
    if (comp.length < maxArea) for (const i of comp) isBg[i] = 1;
  }
}

/**
 * Amplía (si hace falta), limpia y aplana un logo a sus tintas.
 *
 * @param {HTMLImageElement|HTMLCanvasElement} img
 * @param {{ removeBackground?: boolean }} opts
 * @returns {{ rgba: Uint8Array, width: number, height: number, inks: string[], removedBg: string|null }}
 */
export function cleanLogo(img, { removeBackground = true } = {}) {
  const sw = img.naturalWidth || img.width, sh = img.naturalHeight || img.height;
  const longest = Math.max(sw, sh);
  const scale = longest < TARGET_SIDE ? Math.min(MAX_UPSCALE, TARGET_SIDE / longest)
              : longest > 1600 ? 1600 / longest : 1;
  const w = Math.max(1, Math.round(sw * scale)), h = Math.max(1, Math.round(sh * scale));

  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, w, h);
  return cleanRgba(ctx.getImageData(0, 0, w, h).data, w, h, { removeBackground });
}

/** Igual que `cleanLogo`, sobre píxeles ya ampliados (sin canvas: se prueba en Node). */
export function cleanRgba(src, w, h, { removeBackground = true } = {}) {
  const clean = median3(src, w, h);
  const inks = detectInks(clean, w, h);
  const n = w * h;
  let label = snapToInks(clean, n, inks);
  label = modeFilter(label, w, h, inks.length);

  /* Solo el fondo CONECTADO al borde (por capas, ver peelBackground). Quitar
     un color en toda la imagen agujereaba el logo: el triángulo blanco dentro
     de un círculo rojo es parte del diseño, no del fondo. */
  const peeled = removeBackground ? peelBackground(label, w, h, inks.length) : null;
  const isBg = peeled?.labels.length ? peeled.removed : null;
  const bg = isBg ? peeled.labels[peeled.labels.length - 1] : -1;
  /* …pero el hueco de una letra («o», «a», «e») SÍ es fondo aunque no toque
     el borde: si se deja, el texto sale relleno de blanco. Lo que distingue
     un hueco de una figura blanca del diseño es el tamaño: un contraforma de
     letra ocupa décimas de punto del área; el triángulo blanco de un logo,
     varios puntos. */
  if (isBg) {
    // Huecos de letra del fondo interior y motas sueltas de los fondos
    // exteriores (el antialias del pie de foto de WhatsApp dejaba puntos verdes).
    markSmallEnclosed(label, w, h, bg, isBg, 0.015 * n);
    for (const lab of peeled.labels) if (lab !== bg) markSmallEnclosed(label, w, h, lab, isBg, 0.003 * n);
  }
  const out = new Uint8Array(n * 4);
  const used = new Set();
  for (let i = 0; i < n; i++) {
    const ink = inks[label[i]];
    const o = i * 4;
    out[o] = ink[0]; out[o + 1] = ink[1]; out[o + 2] = ink[2];
    const transparent = clean[o + 3] < 128 || (isBg && isBg[i]);
    out[o + 3] = transparent ? 0 : 255;
    if (!transparent) used.add(label[i]);
  }
  dropOpaqueSpecks(out, w, h, Math.max(12, Math.round(0.00004 * n)));
  const hex = (ink) => '#' + ink.map((v) => v.toString(16).padStart(2, '0')).join('');
  return {
    rgba: out, width: w, height: h,
    inks: [...used].map((j) => hex(inks[j])),
    removedBg: bg >= 0 ? hex(inks[bg]) : null,
  };
}

/**
 * Adivina dónde está el logo dentro de una captura de pantalla, para que el
 * recorte empiece ya encuadrado y no haya que arrastrar cuatro esquinas.
 *
 * Por bloques de ~24 px se mide contraste (desviación de luminancia) y color
 * (saturación media). La interfaz de un chat —barras planas, burbujas grises,
 * texto fino— puntúa bajo; un logo, con tintas saturadas y bordes nítidos en
 * un área continua, puntúa alto. Se toma el grupo conexo de bloques con más
 * puntuación total.
 *
 * @param {HTMLImageElement} img
 * @returns {{x:number,y:number,w:number,h:number}|null}  normalizado 0..1
 */
export function guessLogoRect(img) {
  const W0 = img.naturalWidth || img.width, H0 = img.naturalHeight || img.height;
  const k = Math.min(1, 480 / Math.max(W0, H0));
  const w = Math.max(1, Math.round(W0 * k)), h = Math.max(1, Math.round(H0 * k));
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, w, h);
  const d = ctx.getImageData(0, 0, w, h).data;

  const B = 8;   // bloque a esta escala (~24 px en una captura de 1080)
  const bw = Math.ceil(w / B), bh = Math.ceil(h / B);
  const score = new Float32Array(bw * bh);
  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      let n = 0, sum = 0, sum2 = 0, sat = 0;
      for (let y = by * B; y < Math.min(h, by * B + B); y++) {
        for (let x = bx * B; x < Math.min(w, bx * B + B); x++) {
          const p = (y * w + x) * 4;
          const r = d[p], g = d[p + 1], b = d[p + 2];
          const l = 0.299 * r + 0.587 * g + 0.114 * b;
          sum += l; sum2 += l * l; n++;
          sat += Math.max(r, g, b) - Math.min(r, g, b);
        }
      }
      const std = Math.sqrt(Math.max(0, sum2 / n - (sum / n) ** 2));
      score[by * bw + bx] = std + 0.6 * (sat / n);
    }
  }
  const sorted = [...score].sort((a, b) => a - b);
  const thr = Math.max(25, sorted[Math.floor(sorted.length * 0.8)]);

  const seen = new Uint8Array(bw * bh);
  let best = null, bestScore = 0;
  for (let i = 0; i < score.length; i++) {
    if (seen[i] || score[i] < thr) continue;
    const stack = [i]; seen[i] = 1;
    let tot = 0, x0 = bw, y0 = bh, x1 = -1, y1 = -1;
    while (stack.length) {
      const j = stack.pop();
      const x = j % bw, y = (j - x) / bw;
      tot += score[j];
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      // Vecindad de 8 con un bloque de tolerancia: une letras y formas
      // separadas por un hueco fino.
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
        const xx = x + dx, yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= bw || yy >= bh) continue;
        const q = yy * bw + xx;
        if (!seen[q] && score[q] >= thr) { seen[q] = 1; stack.push(q); }
      }
    }
    if (tot > bestScore) { bestScore = tot; best = { x0, y0, x1, y1 }; }
  }
  if (!best) return null;
  const pad = 1;
  const x = Math.max(0, (best.x0 - pad) * B) / w, y = Math.max(0, (best.y0 - pad) * B) / h;
  const x2 = Math.min(w, (best.x1 + 1 + pad) * B) / w, y2 = Math.min(h, (best.y1 + 1 + pad) * B) / h;
  // Si «lo más llamativo» es casi toda la imagen, no hay nada que adivinar.
  if ((x2 - x) * (y2 - y) > 0.85) return null;
  return { x, y, w: x2 - x, h: y2 - y };
}
