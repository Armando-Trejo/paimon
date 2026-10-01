// ─────────────────────────────────────────────────────────────────────────────
// src/engine/matting.js
// Refinado del canal alfa: convierte la máscara cruda de un modelo en un
// recorte que se pueda entregar sin repasarlo a mano.
//
// Tres problemas distintos, tres pasos. El orden importa.
//
// 1. BORDE BLANDO. Los modelos devuelven la máscara a su resolución interna
//    —320² en U²-Netp, 1024² en BiRefNet— y al escalarla a la imagen real el
//    borde queda difuso y no sigue el contorno de verdad. Se corrige con un
//    FILTRO GUIADO: se reajusta el alfa usando la luminancia de la imagen como
//    guía, de modo que la transición se pega a los bordes reales. Es lo que más
//    se nota cuando el modelo trabaja a baja resolución.
//
// 2. HALO DE FONDO. La máscara suele sobrar un píxel o dos, y ese anillo lleva
//    color del fondo: sobre fondo blanco, un sujeto oscuro sale con una orla
//    clara. Se encoge el alfa ligeramente antes de suavizar.
//
// 3. COLOR CONTAMINADO. Los píxeles semitransparentes son mezcla de sujeto y
//    fondo. Aunque el alfa sea correcto, el COLOR sigue contaminado, y al pegar
//    el recorte sobre otro fondo se ve la orla del anterior. Se estima el color
//    del fondo local y se descuenta.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Filtro guiado (He et al.), versión en escala de grises.
 *
 * Reajusta `alpha` para que siga los bordes de `guide` (la luminancia de la
 * imagen). Se implementa con imágenes integrales, así que el coste no depende
 * del radio: una ventana grande cuesta lo mismo que una pequeña.
 *
 * @param {Float32Array} guide   luminancia 0..1
 * @param {Float32Array} alpha   máscara 0..1
 * @param {number} w
 * @param {number} h
 * @param {number} radius        radio de la ventana en px
 * @param {number} eps           regularización: más alto, más suave
 * @returns {Float32Array} alfa refinado
 */
export function guidedFilter(guide, alpha, w, h, radius = 4, eps = 1e-4) {
  const n = w * h;
  const sumG = makeIntegral(guide, w, h);
  const sumA = makeIntegral(alpha, w, h);
  const sumGG = makeIntegral(mul(guide, guide, n), w, h);
  const sumGA = makeIntegral(mul(guide, alpha, n), w, h);

  const a = new Float32Array(n);
  const b = new Float32Array(n);

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - radius), x1 = Math.min(w - 1, x + radius);
      const y0 = Math.max(0, y - radius), y1 = Math.min(h - 1, y + radius);
      const area = (x1 - x0 + 1) * (y1 - y0 + 1);

      const mG = boxSum(sumG, w, x0, y0, x1, y1) / area;
      const mA = boxSum(sumA, w, x0, y0, x1, y1) / area;
      const mGG = boxSum(sumGG, w, x0, y0, x1, y1) / area;
      const mGA = boxSum(sumGA, w, x0, y0, x1, y1) / area;

      const varG = mGG - mG * mG;
      const covGA = mGA - mG * mA;
      const ai = covGA / (varG + eps);
      a[y * w + x] = ai;
      b[y * w + x] = mA - ai * mG;
    }
  }

  // Promediar los coeficientes evita bandas en las zonas planas.
  const sumAc = makeIntegral(a, w, h);
  const sumBc = makeIntegral(b, w, h);
  const out = new Float32Array(n);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - radius), x1 = Math.min(w - 1, x + radius);
      const y0 = Math.max(0, y - radius), y1 = Math.min(h - 1, y + radius);
      const area = (x1 - x0 + 1) * (y1 - y0 + 1);
      const ma = boxSum(sumAc, w, x0, y0, x1, y1) / area;
      const mb = boxSum(sumBc, w, x0, y0, x1, y1) / area;
      const v = ma * guide[y * w + x] + mb;
      out[y * w + x] = v < 0 ? 0 : v > 1 ? 1 : v;
    }
  }
  return out;
}

function mul(a, b, n) {
  const o = new Float32Array(n);
  for (let i = 0; i < n; i++) o[i] = a[i] * b[i];
  return o;
}

/** Imagen integral con una fila y columna de ceros, en Float64 por precisión. */
function makeIntegral(src, w, h) {
  const W = w + 1;
  const out = new Float64Array(W * (h + 1));
  for (let y = 0; y < h; y++) {
    let rowSum = 0;
    for (let x = 0; x < w; x++) {
      rowSum += src[y * w + x];
      out[(y + 1) * W + (x + 1)] = out[y * W + (x + 1)] + rowSum;
    }
  }
  return out;
}

function boxSum(ii, w, x0, y0, x1, y1) {
  const W = w + 1;
  return ii[(y1 + 1) * W + (x1 + 1)]
       - ii[y0 * W + (x1 + 1)]
       - ii[(y1 + 1) * W + x0]
       + ii[y0 * W + x0];
}

/**
 * Da contraste a la transición SIN colapsarla a binaria.
 *
 * Aquí estaba el fallo que producía «bordes blancos y pixelados»: con
 * `softness = 0.12` sobre la salida del filtro guiado, la franja
 * semitransparente pasaba de 47.884 píxeles a CERO. Dos consecuencias:
 *
 *  - la escalera de una máscara de 320² quedaba nítida en vez de disimulada;
 *  - `decontaminate`, que solo actúa sobre píxeles semitransparentes, se
 *    quedaba sin nada que corregir — el anillo de color de fondo seguía ahí,
 *    opaco, y se veía como una orla blanca.
 *
 * La anchura se mide ahora en relación al FACTOR DE ESCALADO de la máscara: si
 * viene de 320² y la imagen es de 1600, cada píxel de máscara cubre cinco de
 * imagen y la transición tiene que ser al menos así de ancha para que no se
 * vea el escalón.
 *
 * @param {number} shrink   desplaza el umbral; >0 encoge el sujeto
 * @param {number} softness anchura de la transición en unidades de alfa
 */
export function sharpenAlpha(alpha, shrink = 0.04, softness = 0.3) {
  const out = new Float32Array(alpha.length);
  const mid = 0.5 + shrink;
  const lo = mid - softness, hi = mid + softness;
  const span = Math.max(1e-6, hi - lo);
  for (let i = 0; i < alpha.length; i++) {
    let t = (alpha[i] - lo) / span;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    // smoothstep: entra y sale sin esquina
    out[i] = t * t * (3 - 2 * t);
  }
  return out;
}

/**
 * Descontamina el color del borde.
 *
 * Un píxel semitransparente observado es C = a·F + (1-a)·B. Conocidos C y a,
 * se despeja el color real del sujeto F estimando B con el color medio de los
 * píxeles de fondo cercanos. Sin esto, recortar algo sobre fondo blanco y
 * pegarlo sobre fondo oscuro deja una orla clara que delata el recorte.
 *
 * Solo se toca la franja semitransparente: el interior opaco no se altera.
 *
 * @param {Uint8ClampedArray} rgba  se modifica en el sitio
 */
export function decontaminate(rgba, alpha, w, h, radius = 3) {
  const n = w * h;
  // Color de fondo acumulado con peso (1-a): los píxeles más transparentes son
  // los que mejor representan el fondo.
  const bw = new Float32Array(n), br = new Float32Array(n);
  const bg = new Float32Array(n), bb = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = 1 - alpha[i];
    bw[i] = t;
    br[i] = rgba[i * 4] * t;
    bg[i] = rgba[i * 4 + 1] * t;
    bb[i] = rgba[i * 4 + 2] * t;
  }
  const iw = makeIntegral(bw, w, h);
  const ir = makeIntegral(br, w, h);
  const ig = makeIntegral(bg, w, h);
  const ib = makeIntegral(bb, w, h);

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const a = alpha[i];
      // Franja de borde únicamente.
      if (a <= 0.02 || a >= 0.98) continue;

      const x0 = Math.max(0, x - radius), x1 = Math.min(w - 1, x + radius);
      const y0 = Math.max(0, y - radius), y1 = Math.min(h - 1, y + radius);
      const wSum = boxSum(iw, w, x0, y0, x1, y1);
      if (wSum < 0.5) continue;   // sin fondo alrededor no hay nada que estimar

      const Br = boxSum(ir, w, x0, y0, x1, y1) / wSum;
      const Bg = boxSum(ig, w, x0, y0, x1, y1) / wSum;
      const Bb = boxSum(ib, w, x0, y0, x1, y1) / wSum;

      const inv = 1 / Math.max(0.15, a);   // por debajo de 0,15 el despeje explota
      rgba[i * 4]     = clamp255((rgba[i * 4]     - (1 - a) * Br) * inv);
      rgba[i * 4 + 1] = clamp255((rgba[i * 4 + 1] - (1 - a) * Bg) * inv);
      rgba[i * 4 + 2] = clamp255((rgba[i * 4 + 2] - (1 - a) * Bb) * inv);
    }
  }
}

function clamp255(v) { return v < 0 ? 0 : v > 255 ? 255 : v; }

/** Luminancia 0..1 desde RGBA. */
export function luminance(rgba, n) {
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    out[i] = (0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2]) / 255;
  }
  return out;
}

/**
 * Guía para el filtro: luminancia MÁS croma.
 *
 * Usar solo luminancia falla justo en el caso difícil. Medido en una foto real,
 * vestido blanco contra pared beige:
 *
 *   pared    L=211   rgb(214, 209, 202)   cálida
 *   vestido  L=247   rgb(247, 247, 247)   neutro
 *
 * 36 niveles de luminancia —un 14%— contra una diferencia de croma enorme: la
 * pared tiene 12 puntos de separación entre canales y el vestido cero. Con una
 * guía de luminancia el filtro apenas ve frontera ahí, y donde la varianza es
 * casi nula `cov/(var+eps)` degenera: deja de pegarse a bordes y se comporta
 * como un desenfoque del alfa. Es decir, emborrona precisamente donde más falta
 * hacía afinar.
 *
 * Se añade la distancia al gris (max canal − min canal), que es exactamente la
 * señal que separa un blanco neutro de un beige. Se suma con peso en vez de
 * usar un filtro guiado a color de tres canales porque eso exige invertir una
 * matriz 3×3 por píxel, y aquí el canal extra ya aporta lo que falta.
 */
export function guideFromRgba(rgba, n) {
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const r = rgba[i * 4], g = rgba[i * 4 + 1], b = rgba[i * 4 + 2];
    const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    const chroma = (Math.max(r, g, b) - Math.min(r, g, b)) / 255;
    // La croma se amplifica: su rango útil es mucho menor que el de la
    // luminancia y, sin peso, no movería la varianza local lo suficiente.
    out[i] = Math.min(1, lum * 0.6 + chroma * 1.8);
  }
  return out;
}

/**
 * Tubería completa: máscara cruda → alfa de entrega.
 *
 * El ORDEN es lo que importa, y es donde estaba el fallo: antes se endurecía
 * el alfa y DESPUÉS se intentaba descontaminar, pero descontaminar necesita
 * píxeles semitransparentes y el endurecido ya no dejaba ninguno. Ahora se
 * descontamina sobre el alfa blando, que es cuando la franja existe.
 *
 * @param {Uint8ClampedArray} rgba  píxeles de la imagen (se modifican)
 * @param {Float32Array} rawAlpha   máscara del modelo, ya escalada a w×h, 0..1
 * @param {object} [opts]
 * @param {boolean} [opts.refine=true]
 * @param {number}  [opts.scaleFactor=1]  cuántos píxeles de imagen cubre uno
 *                                        de máscara (1600/320 = 5)
 * @returns {Uint8ClampedArray} alfa final 0..255
 */
export function refineAlpha(rgba, rawAlpha, w, h, { refine = true, scaleFactor = 1 } = {}) {
  const n = w * h;
  let alpha = rawAlpha;

  if (refine) {
    const guide = guideFromRgba(rgba, n);

    /* Radio del filtro: tiene que cubrir al menos un píxel de máscara para
       poder reconstruir el borde que esa máscara no resuelve. */
    const radius = Math.max(2, Math.round(Math.max(2, scaleFactor) * 1.5));
    alpha = guidedFilter(guide, alpha, w, h, radius, 1e-4);

    /* Descontaminar con el alfa todavía blando: es cuando la franja existe. */
    decontaminate(rgba, alpha, w, h, Math.max(2, radius));

    /* Endurecer SOLO si la máscara tiene resolución para sostenerlo.
       Aquí estaba el segundo fallo: con una máscara de 320² sobre una imagen
       de 1024, cada píxel de máscara cubre tres, y dar contraste al borde no
       revela detalle que no existe — revela la ESCALERA. El resultado se veía
       más pixelado que sin refinar, porque el borde blando del crudo la
       disimulaba. Por encima de 2x de escalado no se endurece nada. */
    if (scaleFactor <= 2) {
      alpha = sharpenAlpha(alpha, 0.04, 0.3);
    }
  }

  const out = new Uint8ClampedArray(n);
  for (let i = 0; i < n; i++) out[i] = alpha[i] * 255;
  return out;
}
