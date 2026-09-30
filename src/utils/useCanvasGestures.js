import { useCallback, useEffect, useRef, useState } from 'react';
import { createSpring, projectMomentum, rubberband } from './spring';

/**
 * Pellizco para acercar y dos dedos para desplazar, sobre un lienzo de edición.
 *
 * Sin esto, afinar una máscara en un móvil era pintar a ciegas: el lienzo
 * entraba entero en 55vh y el pelo de un retrato medía dos píxeles.
 *
 * Reparto de dedos, el estándar de las apps de dibujo (Procreate, Photoshop):
 *   1 dedo  → pinta (no lo toca este hook: los manejadores del pincel siguen)
 *   2 dedos → pellizco y desplazamiento
 *   doble toque → vuelve a encajar
 *
 * El transform se aplica AL PROPIO lienzo, no a un envoltorio, y eso no es un
 * detalle: `getBoundingClientRect()` ya devuelve el rectángulo transformado,
 * así que la conversión de coordenadas del pincel sigue siendo correcta con
 * cualquier zoom sin tocar una línea de su código.
 *
 * Principios que sigue (Designing Fluid Interfaces):
 *  - Seguimiento 1:1 mientras hay dedos en pantalla, sin animación de por medio.
 *  - Al soltar, la velocidad del gesto se entrega al muelle: no hay costura
 *    entre arrastrar y asentarse.
 *  - Resistencia progresiva fuera de límites en vez de tope seco.
 *  - Todo interrumpible: volver a pellizcar durante el asentamiento lo redirige
 *    desde donde está, sin saltos.
 */

const MIN_SCALE = 1;
const MAX_SCALE = 8;
const DOUBLE_TAP_MS = 280;
const DOUBLE_TAP_SLOP = 24;   // px entre los dos toques

const prefersReducedMotion = () =>
  typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;

export function useCanvasGestures({ enabled = true, onZoomChange } = {}) {
  const elRef = useRef(null);
  const [scaleLabel, setScaleLabel] = useState(1);

  // Punteros activos: id -> {x, y}
  const pointers = useRef(new Map());
  // Estado del pellizco en curso
  const pinch = useRef(null);
  // Historial corto para la velocidad de suelta
  const history = useRef([]);
  const lastTap = useRef({ t: 0, x: 0, y: 0 });

  /* Los muelles se descomponen por eje a propósito: uno solo sobre la
     distancia 2D se desincroniza cuando X e Y llevan velocidades distintas.

     Se crean de forma diferida en un ref, NO durante el render: su `onUpdate`
     escribe en el elemento a través de `elRef`, y construirlos en el cuerpo
     del componente significaría entregar durante el render una función que
     lee un ref. Además, hasta que el elemento no existe no hay nada que
     mover. */
  const springsRef = useRef(null);

  const getSprings = useCallback(() => {
    if (springsRef.current) return springsRef.current;
    const apply = () => {
      const el = elRef.current;
      const sp = springsRef.current;
      if (!el || !sp) return;
      el.style.transform =
        `translate3d(${sp.x.value}px, ${sp.y.value}px, 0) scale(${sp.s.value})`;
    };
    springsRef.current = {
      x: createSpring({ response: 0.35, onUpdate: apply }),
      y: createSpring({ response: 0.35, onUpdate: apply }),
      s: createSpring({ response: 0.35, initial: 1, onUpdate: apply }),
    };
    return springsRef.current;
  }, []);

  const publishScale = useCallback((v) => {
    setScaleLabel(Math.round(v * 10) / 10);
    onZoomChange?.(v);
  }, [onZoomChange]);

  /** Límite de desplazamiento: al ampliar, cuánto se puede mover cada eje. */
  const bounds = useCallback((scale) => {
    const el = elRef.current;
    if (!el) return { x: 0, y: 0 };
    // El rect ya está transformado; se parte del tamaño sin escalar.
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    return {
      x: Math.max(0, (w * scale - w) / 2),
      y: Math.max(0, (h * scale - h) / 2),
    };
  }, []);

  const settle = useCallback((vx = 0, vy = 0) => {
    const springs = getSprings();
    const s = Math.min(MAX_SCALE, Math.max(MIN_SCALE, springs.s.value));
    const b = bounds(s);

    // Punto de reposo proyectado desde la velocidad, no desde donde se soltó:
    // es lo que convierte un impulso corto en un desplazamiento largo.
    const projX = springs.x.value + projectMomentum(vx);
    const projY = springs.y.value + projectMomentum(vy);

    const tx = Math.max(-b.x, Math.min(b.x, projX));
    const ty = Math.max(-b.y, Math.min(b.y, projY));

    if (prefersReducedMotion()) {
      springs.s.set(s); springs.x.set(tx); springs.y.set(ty);
    } else {
      springs.s.to(s);
      springs.x.to(tx, vx);
      springs.y.to(ty, vy);
    }
    publishScale(s);
  }, [getSprings, bounds, publishScale]);

  const reset = useCallback(() => {
    const springs = getSprings();
    if (prefersReducedMotion()) {
      springs.s.set(1); springs.x.set(0); springs.y.set(0);
    } else {
      springs.s.to(1); springs.x.to(0); springs.y.to(0);
    }
    publishScale(1);
  }, [getSprings, publishScale]);

  useEffect(() => {
    const el = elRef.current;
    if (!el || !enabled) return;
    const springs = getSprings();

    const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
    const mid  = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

    const onDown = (e) => {
      pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

      // Doble toque con un solo dedo: encajar / acercar.
      if (pointers.current.size === 1) {
        const now = performance.now();
        const near = Math.hypot(e.clientX - lastTap.current.x, e.clientY - lastTap.current.y) < DOUBLE_TAP_SLOP;
        if (now - lastTap.current.t < DOUBLE_TAP_MS && near) {
          lastTap.current = { t: 0, x: 0, y: 0 };
          if (springs.s.value > 1.05) reset();
          else { springs.s.to(2.5); publishScale(2.5); }
          return;
        }
        lastTap.current = { t: now, x: e.clientX, y: e.clientY };
      }

      if (pointers.current.size === 2) {
        const [a, b] = [...pointers.current.values()];
        // `setPointerCapture` lanza si el puntero ya se solto entre el evento
        // y este punto, y eso abortaria el resto del manejador.
        try { el.setPointerCapture?.(e.pointerId); } catch { /* noop */ }
        // Se congela el estado en el momento de agarrar: todo lo que venga
        // después se mide contra esto, que es lo que da el seguimiento 1:1.
        pinch.current = {
          startDist: dist(a, b),
          startMid: mid(a, b),
          startScale: springs.s.value,
          startX: springs.x.value,
          startY: springs.y.value,
        };
        springs.x.stop(); springs.y.stop(); springs.s.stop();
        history.current = [];
      }
    };

    const onMove = (e) => {
      if (!pointers.current.has(e.pointerId)) return;
      pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.current.size !== 2 || !pinch.current) return;

      e.preventDefault();
      const [a, b] = [...pointers.current.values()];
      const p = pinch.current;

      const rawScale = p.startScale * (dist(a, b) / (p.startDist || 1));
      // Fuera de los topes el zoom sigue al dedo, pero cada vez menos.
      let scale = rawScale;
      if (rawScale < MIN_SCALE) scale = MIN_SCALE + rubberband(rawScale - MIN_SCALE, 1);
      else if (rawScale > MAX_SCALE) scale = MAX_SCALE + rubberband(rawScale - MAX_SCALE, 2);

      const m = mid(a, b);
      const bx = bounds(scale);
      let nx = p.startX + (m.x - p.startMid.x);
      let ny = p.startY + (m.y - p.startMid.y);
      if (nx > bx.x)  nx = bx.x + rubberband(nx - bx.x, el.offsetWidth);
      if (nx < -bx.x) nx = -bx.x + rubberband(nx + bx.x, el.offsetWidth);
      if (ny > bx.y)  ny = bx.y + rubberband(ny - bx.y, el.offsetHeight);
      if (ny < -bx.y) ny = -bx.y + rubberband(ny + bx.y, el.offsetHeight);

      springs.s.set(scale);
      springs.x.set(nx);
      springs.y.set(ny);
      publishScale(scale);

      history.current.push({ t: performance.now(), x: nx, y: ny });
      if (history.current.length > 6) history.current.shift();
    };

    const endPointer = (e) => {
      pointers.current.delete(e.pointerId);
      if (pointers.current.size >= 2 || !pinch.current) return;
      pinch.current = null;

      // Velocidad de los últimos ~80 ms, no del último frame: un solo frame
      // da lecturas erráticas justo al levantar el dedo.
      const h = history.current;
      let vx = 0, vy = 0;
      if (h.length >= 2) {
        const last = h[h.length - 1];
        const first = h.find((p) => last.t - p.t <= 80) || h[0];
        const dt = (last.t - first.t) / 1000;
        if (dt > 0) { vx = (last.x - first.x) / dt; vy = (last.y - first.y) / dt; }
      }
      history.current = [];
      settle(vx, vy);
    };

    el.addEventListener('pointerdown', onDown);
    el.addEventListener('pointermove', onMove, { passive: false });
    el.addEventListener('pointerup', endPointer);
    el.addEventListener('pointercancel', endPointer);
    return () => {
      el.removeEventListener('pointerdown', onDown);
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerup', endPointer);
      el.removeEventListener('pointercancel', endPointer);
    };
  }, [enabled, getSprings, bounds, settle, reset, publishScale]);

  /** true mientras hay dos dedos: el pincel debe ignorar esos eventos. */
  const isGesturing = useCallback(() => pointers.current.size >= 2, []);

  return { elRef, scale: scaleLabel, reset, isGesturing };
}
