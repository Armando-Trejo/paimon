import { useEffect, useRef } from 'react';
import { useWorkspace } from './context';

/**
 * Recoge la imagen que otra herramienta dejó en el workspace.
 *
 * Cada herramienta ya tiene su `handleFile(file)` para la subida manual, así
 * que encadenar es alimentar ese mismo camino: no hay una segunda forma de
 * cargar una imagen que haya que mantener en paralelo.
 *
 * @param {(file: File) => void} onFile  el `handleFile` de la herramienta
 */
export function useHandoff(onFile) {
  const { pending, takePending } = useWorkspace();

  /* `onFile` se redefine en cada render de la herramienta (cierra sobre su
     estado y no está memoizado). Si estuviera en las dependencias del efecto
     de abajo, éste se dispararía en cada render y recargaría la imagen.
     Se guarda en un ref, y se ESCRIBE en su propio efecto, no durante el
     render: escribir un ref mientras se renderiza rompe el render concurrente
     de React, que puede descartar un render a medias.
     Los efectos corren en orden de declaración, así que para cuando corre el
     segundo el ref ya tiene la versión de este render. */
  const cb = useRef(onFile);
  useEffect(() => { cb.current = onFile; });

  /* `takePending` marca la imagen como consumida con un setState, que no surte
     efecto hasta el siguiente render. Si el efecto corre dos veces antes de
     eso (StrictMode lo hace siempre), la imagen se cargaría dos veces. El id
     ya consumido se recuerda aquí, que es donde la comprobación es síncrona. */
  const consumed = useRef(0);

  useEffect(() => {
    if (!pending || pending.id === consumed.current) return;
    consumed.current = pending.id;
    const file = takePending();
    if (file) cb.current?.(file);
  }, [pending, takePending]);
}
