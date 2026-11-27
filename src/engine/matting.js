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

/**
 * Mapa del color de FONDO estimado alrededor de cada píxel, a la resolución
 * de edición. Es la mitad de `decontaminate` separada para poder aplicarla
 * después a otra resolución: la exportación recompone desde el original a
 * tamaño completo, y descontaminar ahí entero (12 MP × varios Float64Array)
 * no cabe en el WebView. Así se estima el fondo en la imagen pequeña y se
 * corrige la grande por franjas.
 *
 * @param {Uint8ClampedArray} rgba   imagen a resolución de edición
 * @param {Uint8ClampedArray|Float32Array} alpha  0..255 (Uint8) o 0..1 (Float)
 * @returns {Float32Array}  6 canales por píxel: fondo (RGB) y figura (RGB)
 *                           estimados; -1 donde no hay referencia cerca
 */
export function estimateBackgroundMap(rgba, alpha, w, h, radius = 3) {
  const n = w * h;
  const k = alpha instanceof Float32Array ? 1 : 1 / 255;
  const bw = new Float32Array(n), br = new Float32Array(n);
  const bg = new Float32Array(n), bb = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = 1 - alpha[i] * k;
    bw[i] = t;
    br[i] = rgba[i * 4] * t;
    bg[i] = rgba[i * 4 + 1] * t;
    bb[i] = rgba[i * 4 + 2] * t;
  }
  const iw = makeIntegral(bw, w, h);
  const ir = makeIntegral(br, w, h);
  const ig = makeIntegral(bg, w, h);
  const ib = makeIntegral(bb, w, h);

  /* Color de FIGURA cercano, con peso a²: dominan los píxeles opacos. Hace
     falta además del despeje porque no todo el borde es mezcla: el modelo
     deja también píxeles de fondo puro con alfa parcial (medido: el borde de
     una figura roja sobre blanco salía RGB 242/205/207, rosa). A esos el
     despeje los devuelve blancos —es su color real— y la orla sigue ahí.
     Teñirlos con el color de la figura vecina la hace desaparecer. */
  const fw = new Float32Array(n), fr = new Float32Array(n);
  const fg = new Float32Array(n), fb = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = alpha[i] * k;
    const t = a * a;
    fw[i] = t;
    fr[i] = rgba[i * 4] * t;
    fg[i] = rgba[i * 4 + 1] * t;
    fb[i] = rgba[i * 4 + 2] * t;
  }
  const jw = makeIntegral(fw, w, h);
  const jr = makeIntegral(fr, w, h);
  const jg = makeIntegral(fg, w, h);
  const jb = makeIntegral(fb, w, h);
  const fRadius = radius + 2;

  const out = new Float32Array(n * 6).fill(-1);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const a = alpha[i] * k;
      // Solo hace falta cerca del borde; el resto se queda en -1.
      if (a <= 0.01 || a >= 0.99) continue;
      const x0 = Math.max(0, x - radius), x1 = Math.min(w - 1, x + radius);
      const y0 = Math.max(0, y - radius), y1 = Math.min(h - 1, y + radius);
      const wSum = boxSum(iw, w, x0, y0, x1, y1);
      if (wSum >= 0.5) {
        out[i * 6]     = boxSum(ir, w, x0, y0, x1, y1) / wSum;
        out[i * 6 + 1] = boxSum(ig, w, x0, y0, x1, y1) / wSum;
        out[i * 6 + 2] = boxSum(ib, w, x0, y0, x1, y1) / wSum;
      }
      const fx0 = Math.max(0, x - fRadius), fx1 = Math.min(w - 1, x + fRadius);
      const fy0 = Math.max(0, y - fRadius), fy1 = Math.min(h - 1, y + fRadius);
      const fSum = boxSum(jw, w, fx0, fy0, fx1, fy1);
      if (fSum >= 0.5) {
        out[i * 6 + 3] = boxSum(jr, w, fx0, fy0, fx1, fy1) / fSum;
        out[i * 6 + 4] = boxSum(jg, w, fx0, fy0, fx1, fy1) / fSum;
        out[i * 6 + 5] = boxSum(jb, w, fx0, fy0, fx1, fy1) / fSum;
      }
    }
  }
  return out;
}

/**
 * Aplica la descontaminación a una franja de la imagen a tamaño completo con
 * el mapa de fondo de `estimateBackgroundMap` (vecino más cercano: el color
 * de fondo varía despacio, no necesita más).
 *
 * @param {Uint8ClampedArray} rgba   franja RGBA a tamaño completo (se modifica)
 * @param {Uint8ClampedArray} alpha  franja de la máscara, RGBA (se lee el canal A)
 * @param {number} W       ancho completo
 * @param {number} y0      primera fila de la franja en la imagen completa
 * @param {number} rows    filas de la franja
 * @param {number} H       alto completo
 * @param {Float32Array} map  mapa de fondo a resolución de edición
 * @param {number} mw      ancho del mapa
 * @param {number} mh      alto del mapa
 * @returns {number} píxeles corregidos
 */
export function decontaminateStrip(rgba, alpha, W, y0, rows, H, map, mw, mh) {
  const sx = mw / W, sy = mh / H;
  let fixed = 0;
  for (let row = 0; row < rows; row++) {
    const my = Math.min(mh - 1, Math.floor((y0 + row) * sy));
    for (let x = 0; x < W; x++) {
      const p = (row * W + x) * 4;
      const a = alpha[p + 3] / 255;
      if (a <= 0.02 || a >= 0.98) continue;
      const m = (my * mw + Math.min(mw - 1, Math.floor(x * sx))) * 6;
      const hasB = map[m] >= 0, hasF = map[m + 3] >= 0;
      if (!hasB && !hasF) continue;
      let r = rgba[p], g = rgba[p + 1], b = rgba[p + 2];
      // 1) Despeje de la mezcla con el fondo (C = aF + (1-a)B).
      if (hasB) {
        const inv = 1 / Math.max(0.15, a);
        r = clamp255((r - (1 - a) * map[m])     * inv);
        g = clamp255((g - (1 - a) * map[m + 1]) * inv);
        b = clamp255((b - (1 - a) * map[m + 2]) * inv);
      }
      // 2) Cuanto más transparente, más manda el color de la figura vecina.
      if (hasF) {
        r = r * a + map[m + 3] * (1 - a);
        g = g * a + map[m + 4] * (1 - a);
        b = b * a + map[m + 5] * (1 - a);
      }
      rgba[p] = r; rgba[p + 1] = g; rgba[p + 2] = b;
      fixed++;
    }
  }
  return fixed;
}

/**
 * Lleva a opaco el INTERIOR de la figura.
 *
 * La salida del modelo es una probabilidad, y se normaliza por min-max igual
 * que hace rembg. Eso conserva fielmente la incertidumbre del modelo... y la
 * convierte en transparencia. Medido sobre un recorte real, bajando por un
 * vestido blanco contra una pared clara:
 *
 *     pecho 1,00 · cadera 0,96 · muslo 0,82 · rodilla 0,70 · cola 0,44
 *
 * Esos píxeles no están en el borde: están en mitad de una región blanca
 * enorme. El vestido no se perdía, se desvanecía — y ninguna cantidad de
 * refinado de bordes arregla eso, porque no es un problema de bordes.
 *
 * El criterio: un alfa parcial solo tiene sentido en la SILUETA (pelo, tul,
 * movimiento). Un píxel rodeado de figura por todos lados y que el modelo ya
 * inclina hacia «sujeto» tiene que salir opaco; su valor intermedio es duda
 * del modelo, no translucidez de la escena.
 *
 * Dos salvaguardas para no rellenar agujeros de verdad —el hueco entre el
 * brazo y el cuerpo, el aire entre dos dedos—:
 *
 *  1. Por VALOR: por debajo de `mid` no se toca nada. Un hueco real está cerca
 *     de cero, no en 0,5.
 *  2. Por ESPACIO: `solid` vale 0 cuando la ventana ve fondo y solo llega a 1
 *     bien adentro. Un hueco crea su propia silueta, así que apaga el efecto a
 *     su alrededor. Como la mezcla es gradual, tampoco deja costura.
 *
 * Contrapartida asumida: un velo o una tela semitransparente GRANDE y uniforme
 * saldrá más opaca de lo que es. Se acepta porque un vestido fantasma arruina
 * el recorte y un velo algo denso no.
 *
 * @param {Float32Array} alpha  0..1
 * @param {number} [radius]     radio de la ventana que decide «interior»
 */
export function solidifyInterior(alpha, w, h, radius, { low = 0.08, mid = 0.25 } = {}) {
  const n = w * h;
  /* El radio tiene que superar el ancho de la franja blanda para que la
     silueta quede fuera, y quedarse corto frente a las partes finas de la
     figura: con un radio enorme, un brazo nunca contaría como interior. */
  const R = radius ?? Math.min(20, Math.max(8, Math.round(Math.min(w, h) / 80)));

  const support = new Float32Array(n);
  for (let i = 0; i < n; i++) support[i] = alpha[i] > low ? 1 : 0;
  const ii = makeIntegral(support, w, h);

  const out = new Float32Array(n);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - R), y1 = Math.min(h - 1, y + R);
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const a = alpha[i];
      if (a <= mid) { out[i] = a; continue; }

      const x0 = Math.max(0, x - R), x1 = Math.min(w - 1, x + R);
      const area = (x1 - x0 + 1) * (y1 - y0 + 1);
      const inside = boxSum(ii, w, x0, y0, x1, y1) / area;

      // 0 mientras la ventana vea algo de fondo; 1 solo bien adentro.
      const t = (inside - 0.92) / 0.08;
      const solid = t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t);
      out[i] = a + solid * (1 - a);
    }
  }
  return out;
}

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

  /* Radio del filtro: tiene que cubrir al menos un píxel de máscara para
     poder reconstruir el borde que esa máscara no resuelve. */
  const radius = Math.max(2, Math.round(Math.max(2, scaleFactor) * 1.5));

  if (refine) {
    alpha = guidedFilter(guideFromRgba(rgba, n), alpha, w, h, radius, 1e-4);
  }

  /* El interior sólido NO es un tratamiento de bordes, así que no depende de
     la casilla «suavizar bordes»: que el modelo dude de una zona no la vuelve
     translúcida, se desactive lo que se desactive. */
  alpha = solidifyInterior(alpha, w, h);

  if (refine) {
    /* Descontaminar DESPUÉS de solidificar, y aquí hay un segundo fallo que se
       arregla con el orden: `decontaminate` trabaja sobre todo píxel con alfa
       entre 0,02 y 0,98, así que con el vestido a 0,44 entraba el interior
       entero. Allí estimaba el «fondo» desde una ventana que es toda vestido y
       se lo restaba al propio vestido: lo agrisaba aún más. Con el interior ya
       opaco, solo le queda la franja de silueta, que es para lo que está. */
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


/**
 * Une dos máscaras: la del modelo de BORDE (ISNet 1024²) y la del modelo
 * GUÍA, que entiende mejor qué es la figura (BiRefNet 512²).
 *
 *   final = max( borde · zonaPermitida , interiorDeLaGuía )
 *
 *  - zonaPermitida: la figura de la guía dilatada ~2,4 % y suavizada. Borra
 *    lo que ISNet marcó lejos de la figura (el suelo bajo un tigre).
 *  - interiorDeLaGuía: la figura de la guía erosionada ~1,2 %. Rellena lo que
 *    ISNet se dejó dentro (media estantería de plantas).
 *  - El borde, que es lo que se ve, sigue siendo el de ISNet: la guía a 512²
 *    lo dibuja más blando y pierde pelo.
 *
 * Probado en Python con los mismos .onnx sobre 6 fotos reales antes de
 * integrarlo.
 *
 * @param {Float32Array} edge   máscara base S×S, 0..1
 * @param {Float32Array} guide  máscara guía G×G, 0..1
 * @returns {Float32Array}      S×S
 */
export function combineWithGuide(edge, S, guide, G) {
  const n = S * S;
  const bin = new Float32Array(n);
  const k = (G - 1) / Math.max(1, S - 1);
  for (let y = 0; y < S; y++) {
    const fy = y * k, y0 = Math.floor(fy), y1 = Math.min(G - 1, y0 + 1), ty = fy - y0;
    for (let x = 0; x < S; x++) {
      const fx = x * k, x0 = Math.floor(fx), x1 = Math.min(G - 1, x0 + 1), tx = fx - x0;
      const v = (guide[y0 * G + x0] * (1 - tx) + guide[y0 * G + x1] * tx) * (1 - ty)
              + (guide[y1 * G + x0] * (1 - tx) + guide[y1 * G + x1] * tx) * ty;
      bin[y * S + x] = v > 0.5 ? 1 : 0;
    }
  }
  const ii = makeIntegral(bin, S, S);
  const rDil = Math.round(S * 0.024), rEro = Math.round(S * 0.012), rBlur = Math.round(S * 0.008);
  const allow = new Float32Array(n);
  const inner = new Float32Array(n);
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const i = y * S + x;
      let x0 = Math.max(0, x - rDil), x1 = Math.min(S - 1, x + rDil);
      let y0 = Math.max(0, y - rDil), y1 = Math.min(S - 1, y + rDil);
      allow[i] = boxSum(ii, S, x0, y0, x1, y1) > 0 ? 1 : 0;
      x0 = Math.max(0, x - rEro); x1 = Math.min(S - 1, x + rEro);
      y0 = Math.max(0, y - rEro); y1 = Math.min(S - 1, y + rEro);
      inner[i] = boxSum(ii, S, x0, y0, x1, y1) >= (x1 - x0 + 1) * (y1 - y0 + 1) ? 1 : 0;
    }
  }
  // Suavizado de la zona permitida: sin él, el corte deja una costura.
  const ia = makeIntegral(allow, S, S);
  const out = new Float32Array(n);
  for (let y = 0; y < S; y++) {
    const y0 = Math.max(0, y - rBlur), y1 = Math.min(S - 1, y + rBlur);
    for (let x = 0; x < S; x++) {
      const x0 = Math.max(0, x - rBlur), x1 = Math.min(S - 1, x + rBlur);
      const a = boxSum(ia, S, x0, y0, x1, y1) / ((x1 - x0 + 1) * (y1 - y0 + 1));
      const i = y * S + x;
      out[i] = Math.max(edge[i] * a, inner[i]);
    }
  }
  return out;
}
