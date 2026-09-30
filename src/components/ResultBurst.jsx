import { useEffect, useRef, useState } from 'react';
import { Check } from 'lucide-react';

/**
 * El momento en que la herramienta termina.
 *
 * Hasta ahora no había momento: el resultado simplemente aparecía. Procesar
 * una imagen con IA tarda entre segundos y minutos, y al terminar la app no
 * decía nada — la recompensa de esperar era una imagen que cambia sin avisar.
 *
 * Esto llena el ancho con el color de la herramienta y pone el dato que
 * importa a tamaño de titular. Es el único sitio de la app donde el acento
 * ocupa toda la superficie, y por eso funciona: si estuviera en todas partes
 * no señalaría nada.
 *
 * Se anima porque es un evento RARO — se ve una vez por trabajo, no cien veces
 * al día. La misma animación en algo frecuente sería un peaje.
 *
 * @param {string} accent      color de la herramienta (var CSS)
 * @param {string} title       qué acaba de pasar
 * @param {string} [stat]      el número protagonista
 * @param {string} [statLabel] qué es ese número
 * @param {number} [duration]  ms antes de retirarse solo
 * @param {() => void} [onDone]
 */
export default function ResultBurst({
  accent = 'var(--c-accent)',
  title,
  stat,
  statLabel,
  duration = 2200,
  onDone,
}) {
  const [leaving, setLeaving] = useState(false);
  /* `onDone` se redefine en cada render del padre. Se guarda en un ref para
     que el temporizador no se reprograme, y se ESCRIBE en su propio efecto:
     escribir un ref durante el render rompe el render concurrente. */
  const doneRef = useRef(onDone);
  useEffect(() => { doneRef.current = onDone; });

  useEffect(() => {
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    /* La salida es más rápida que la entrada: el usuario ya se ha enterado y
       lo que quiere es ver su resultado, no esperar a que se vaya. */
    const outMs = reduce ? 0 : 260;
    const t1 = setTimeout(() => setLeaving(true), Math.max(600, duration - outMs));
    const t2 = setTimeout(() => doneRef.current?.(), Math.max(600, duration));
    return () => { clearTimeout(t1); clearTimeout(t2); };
  }, [duration]);

  return (
    <div
      className={`result-burst${leaving ? ' is-leaving' : ''}`}
      style={{ '--burst': accent }}
      role="status"
      aria-live="polite"
      onClick={() => doneRef.current?.()}
    >
      <span className="result-burst-mark"><Check size={26} strokeWidth={3} /></span>
      <p className="result-burst-title">{title}</p>
      {stat && (
        <p className="result-burst-stat">
          <strong>{stat}</strong>
          {statLabel && <span>{statLabel}</span>}
        </p>
      )}
    </div>
  );
}
