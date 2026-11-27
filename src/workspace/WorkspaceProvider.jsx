import { useCallback, useMemo, useRef, useState } from 'react';
import { getTool } from '../toolCatalog';
import { WorkspaceContext } from './context';

/**
 * Navegación y «trabajo en curso», en un solo sitio.
 *
 * Hasta ahora cada herramienta era una isla: recortar el fondo de una foto y
 * después escalarla significaba descargar el PNG, salir a la galería, abrir el
 * Upscaler y volver a subirlo. Tres pasos manuales para encadenar dos
 * operaciones que la app ya tenía en memoria.
 *
 * Aquí viven la pantalla activa, la imagen que pasa de una herramienta a la
 * siguiente y el rastro de pasos aplicados («Magic Eraser → AI Upscaler»).
 *
 * Deliberadamente NO se ha metido React Router. Un router resuelve enlaces
 * profundos e historial del navegador; esta app corre en un WebView de
 * Capacitor donde no hay URLs que compartir y el botón atrás de Android ya se
 * atiende a mano. Lo que faltaba para encadenar era estado compartido, no
 * rutas: meter el router habría sido reescribir la navegación entera a cambio
 * de nada visible. Si algún día hacen falta enlaces profundos, se añade
 * entonces — la navegación ya está centralizada aquí, que era el requisito de
 * fondo.
 */
export function WorkspaceProvider({ children }) {
  const [view, setView]             = useState('home');   // home | recent | settings
  const [activeTool, setActiveTool] = useState(null);

  /* Imagen esperando a que la recoja la siguiente herramienta. Lleva un `id`
     porque `setPending(null)` es asíncrono: en StrictMode (y en cualquier
     doble invocación de efectos) las dos pasadas veían el mismo `pending` y
     ambas llamaban al `handleFile` de la herramienta. Las dos cargas se
     pisaban —la segunda revocaba el object URL de la primera— y la imagen
     encadenada aparecía rota. El id permite entregarla una sola vez. */
  const [pending, setPending] = useState(null);   // { id, file, fromId } | null
  const nextId = useRef(0);
  /* Pasos ya aplicados a esta imagen. */
  const [chain, setChain]     = useState([]);     // [{ toolId, label }]

  const clearChain = useCallback(() => {
    setPending(null);
    setChain([]);
  }, []);

  /** Abrir desde el dashboard o el FAB: trabajo nuevo, cadena a cero. */
  const openTool = useCallback((id) => {
    clearChain();
    setActiveTool(id);
  }, [clearChain]);

  const navigate = useCallback((next) => {
    clearChain();
    setActiveTool(null);
    setView(next);
  }, [clearChain]);

  const goBack = useCallback(() => {
    if (activeTool) { clearChain(); setActiveTool(null); }
    else setView('home');
  }, [activeTool, clearChain]);

  /**
   * Manda el resultado de una herramienta a otra. A diferencia de `openTool`,
   * CONSERVA la cadena: es el mismo trabajo, un paso más.
   *
   * @param {string} toolId   destino
   * @param {{blob?:Blob, dataUrl?:string, name?:string, type?:string}} result
   * @param {string} fromId   herramienta de origen
   * @param {string} [stepLabel]  qué se hizo, para el rastro
   */
  const sendTo = useCallback(async (toolId, result, fromId, stepLabel) => {
    const blob = result.blob || (await (await fetch(result.dataUrl)).blob());
    const type = result.type || blob.type || 'image/png';
    const file = new File([blob], result.name || 'paimon.png', { type });

    setPending({ id: ++nextId.current, file, fromId });
    setChain((prev) => [
      ...prev,
      { toolId: fromId, label: stepLabel || getTool(fromId)?.label || fromId },
    ]);
    setActiveTool(toolId);
  }, []);

  /**
   * Trabajo NUEVO que ya trae su imagen (elegida en el inicio o recibida por
   * «Compartir → Paimon»): abre la herramienta y se la entrega, sin pasar por
   * su zona de subida.
   * @param {string} toolId
   * @param {File} file
   */
  const openWithFile = useCallback((toolId, file) => {
    setChain([]);
    setPending({ id: ++nextId.current, file, fromId: null });
    setView('home');
    setActiveTool(toolId);
  }, []);

  /**
   * La herramienta destino recoge la imagen. Se consume una sola vez: si
   * después se carga otra a mano, la pendiente no debe reaparecer.
   */
  const takePending = useCallback(() => {
    if (!pending) return null;
    setPending(null);
    return pending.file;
  }, [pending]);

  const value = useMemo(() => ({
    view, activeTool, pending, chain,
    openTool, openWithFile, navigate, goBack, sendTo, takePending, clearChain,
  }), [view, activeTool, pending, chain,
       openTool, openWithFile, navigate, goBack, sendTo, takePending, clearChain]);

  return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>;
}
