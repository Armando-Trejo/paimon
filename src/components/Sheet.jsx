import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Hoja inferior arrastrable.
 *
 * Los controles de cada herramienta vivían en un panel que empujaba el
 * resultado hacia abajo y dejaba la acción principal fuera de pantalla. Aquí el
 * contenido es el protagonista y los ajustes se piden cuando hacen falta.
 *
 * Se cierra arrastrando hacia abajo, tocando el fondo o con Escape.
 */
export default function Sheet({ open, title, onClose, children }) {
  const sheetRef = useRef(null);
  const dragStartY = useRef(null);
  const [dragY, setDragY] = useState(0);

  /* Toda salida pasa por aqui, asi que el desplazamiento del arrastre se
     reinicia en un unico sitio. Antes lo hacia un efecto al cerrarse; si la
     hoja se cerraba a mitad de arrastre (Escape o toque en el fondo) el
     desplazamiento sobrevivia y al reabrirla aparecia descolocada. */
  const close = useCallback(() => { setDragY(0); onClose?.(); }, [onClose]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    window.addEventListener('keydown', onKey);
    // Evita que el fondo haga scroll mientras la hoja está abierta.
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
    };
  }, [open, close]);

  if (!open) return null;

  const pointerY = (e) => e.touches?.[0]?.clientY ?? e.clientY;

  const onDragStart = (e) => { dragStartY.current = pointerY(e); };
  const onDragMove = (e) => {
    if (dragStartY.current == null) return;
    // Solo hacia abajo: arrastrar hacia arriba no debe despegar la hoja.
    setDragY(Math.max(0, pointerY(e) - dragStartY.current));
  };
  const onDragEnd = () => {
    if (dragStartY.current == null) return;
    const shouldClose = dragY > 110;
    dragStartY.current = null;
    setDragY(0);
    if (shouldClose) close();
  };

  return (
    <>
      <div className="sheet-backdrop" onClick={close} />
      <div
        className="sheet"
        ref={sheetRef}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        style={dragY ? { transform: `translateY(${dragY}px)`, animation: 'none' } : undefined}
      >
        <div
          className="sheet-handle"
          onPointerDown={onDragStart}
          onPointerMove={onDragMove}
          onPointerUp={onDragEnd}
          onPointerCancel={onDragEnd}
          onTouchStart={onDragStart}
          onTouchMove={onDragMove}
          onTouchEnd={onDragEnd}
          style={{ touchAction: 'none', cursor: 'grab' }}
        />
        {title && <h3 className="sheet-title">{title}</h3>}
        <div className="sheet-body">{children}</div>
      </div>
    </>
  );
}
