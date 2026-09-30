/**
 * Muelle crítico mínimo, sobre requestAnimationFrame.
 *
 * Se escribe a mano en lugar de traer Motion o Framer Motion por dos razones:
 * la app promete funcionar sin conexión y sin peso de más, y lo único que hace
 * falta aquí es interpolar tres números (zoom, x, y). Son ~60 líneas contra
 * ~40 KB de dependencia.
 *
 * Por qué un muelle y no una transición CSS: una transición tiene duración fija
 * y no se puede agarrar a mitad de vuelo. Un muelle sí — cambiar el objetivo
 * mientras corre no corta el movimiento, solo lo redirige conservando la
 * velocidad. Es lo que permite que el usuario vuelva a pellizcar mientras el
 * lienzo todavía se está asentando sin que dé un salto.
 *
 * Parámetros al estilo de Apple (no masa/rigidez/amortiguación):
 *  - `response`: en segundos, lo rápido que alcanza el objetivo.
 *  - `damping`:  1 = sin rebote (por defecto); <1 rebota.
 */

const EPS_X = 0.01;   // distancia por debajo de la cual se considera llegado
const EPS_V = 0.01;   // velocidad por debajo de la cual se considera parado

export function createSpring({ response = 0.35, damping = 1, initial = 0, onUpdate, onRest } = {}) {
  const omega = (2 * Math.PI) / response;
  const k = omega * omega;
  const c = 2 * damping * omega;

  /* El valor inicial se pasa por parámetro en vez de con un `set()` posterior:
     `set()` invoca `onUpdate`, y si el muelle se crea dentro de un `useMemo`
     eso ocurriría durante el render del componente — donde React prohíbe leer
     refs, que es justo lo que hace el `onUpdate` de este caso. */
  let value = initial;
  let target = initial;
  let velocity = 0;
  let raf = 0;
  let last = 0;

  function step(now) {
    // dt acotado: al volver de segundo plano el primer frame trae cientos de
    // ms y el muelle explotaría.
    const dt = Math.min(0.064, (now - last) / 1000 || 0);
    last = now;

    // Sub-pasos fijos: con dt grande la integración de Euler se desestabiliza.
    const steps = Math.max(1, Math.ceil(dt / 0.008));
    const h = dt / steps;
    for (let i = 0; i < steps; i++) {
      const accel = -k * (value - target) - c * velocity;
      velocity += accel * h;
      value += velocity * h;
    }

    if (Math.abs(value - target) < EPS_X && Math.abs(velocity) < EPS_V) {
      value = target;
      velocity = 0;
      raf = 0;
      onUpdate?.(value);
      onRest?.(value);
      return;
    }

    onUpdate?.(value);
    raf = requestAnimationFrame(step);
  }

  return {
    get value() { return value; },
    get velocity() { return velocity; },
    /** Coloca el valor sin animar (arrastre 1:1). */
    set(v) {
      stopLoop();
      value = v; target = v; velocity = 0;
      onUpdate?.(value);
    },
    /**
     * Anima hacia `to`. Arranca SIEMPRE desde el valor actual en pantalla, así
     * que interrumpir no produce salto. `velocity` entrega la del gesto.
     */
    to(v, initialVelocity) {
      target = v;
      if (initialVelocity !== undefined) velocity = initialVelocity;
      if (!raf) { last = performance.now(); raf = requestAnimationFrame(step); }
    },
    stop() { stopLoop(); },
  };

  function stopLoop() {
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    velocity = 0;
  }
}

/**
 * Punto de reposo proyectado a partir de la velocidad de suelta, con la
 * fórmula de decaimiento exponencial que usa iOS. La de libro de física
 * (v²/2a) no es la que da la sensación correcta.
 */
export function projectMomentum(velocity, decelerationRate = 0.998) {
  return (velocity / 1000) * decelerationRate / (1 - decelerationRate);
}

/**
 * Resistencia progresiva al pasarse de un límite: cuanto más lejos, menos
 * sigue al dedo. Parar en seco se lee como «se ha colgado»; resistir se lee
 * como «responde, pero aquí se acaba».
 */
export function rubberband(overshoot, dimension, constant = 0.55) {
  if (!dimension) return 0;
  return (overshoot * dimension * constant) / (dimension + constant * Math.abs(overshoot));
}
