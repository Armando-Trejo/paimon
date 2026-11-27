import { useEffect, useRef, useState } from 'react';
import { Check, X, Maximize } from 'lucide-react';
import { tapLight } from '../utils/haptics';

/**
 * Recorte a pantalla completa.
 *
 * El caso que lo pide: el cliente manda una captura de la pantalla entera
 * (chat, barra de estado, su web) y el logo es un trozo. Trazar todo da un
 * SVG con la interfaz de WhatsApp dentro. Aquí se encuadra solo el logo con
 * el pulgar: esquinas para ajustar, el centro para mover.
 *
 * @param {{ src: string, onApply: (url: string) => void, onClose: () => void }} props
 */
export default function CropOverlay({ src, hint, initialRect, onApply, onClose }) {
  const imgRef = useRef(null);
  const boxRef = useRef(null);
  // Rectángulo en coordenadas normalizadas (0..1) de la imagen.
  const [rect, setRect] = useState(initialRect || { x: 0.1, y: 0.1, w: 0.8, h: 0.8 });
  const drag = useRef(null);

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const begin = (e, mode) => {
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    drag.current = { mode, x: e.clientX, y: e.clientY, start: rect };
    tapLight();
  };

  const move = (e) => {
    const d = drag.current;
    const img = imgRef.current;
    if (!d || !img) return;
    const r = img.getBoundingClientRect();
    const dx = (e.clientX - d.x) / r.width;
    const dy = (e.clientY - d.y) / r.height;
    const s = d.start;
    const MIN = 0.05;
    let { x, y, w, h } = s;
    if (d.mode === 'move') {
      x = Math.min(1 - w, Math.max(0, s.x + dx));
      y = Math.min(1 - h, Math.max(0, s.y + dy));
    } else {
      if (d.mode.includes('l')) { x = Math.min(s.x + s.w - MIN, Math.max(0, s.x + dx)); w = s.x + s.w - x; }
      if (d.mode.includes('r')) { w = Math.min(1 - s.x, Math.max(MIN, s.w + dx)); }
      if (d.mode.includes('t')) { y = Math.min(s.y + s.h - MIN, Math.max(0, s.y + dy)); h = s.y + s.h - y; }
      if (d.mode.includes('b')) { h = Math.min(1 - s.y, Math.max(MIN, s.h + dy)); }
    }
    setRect({ x, y, w, h });
  };

  const end = () => { drag.current = null; };

  const apply = () => {
    const img = imgRef.current;
    if (!img) return;
    const W = img.naturalWidth, H = img.naturalHeight;
    const sx = Math.round(rect.x * W), sy = Math.round(rect.y * H);
    const sw = Math.max(1, Math.round(rect.w * W)), sh = Math.max(1, Math.round(rect.h * H));
    const c = document.createElement('canvas');
    c.width = sw; c.height = sh;
    c.getContext('2d').drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
    c.toBlob((b) => { if (b) onApply(URL.createObjectURL(b)); }, 'image/png');
  };

  const pct = (v) => `${v * 100}%`;

  return (
    <div className="crop-overlay" role="dialog" aria-modal="true" aria-label="Recortar imagen"
      onPointerMove={move} onPointerUp={end} onPointerCancel={end}>
      <div className="crop-top">
        <button className="btn-tool" onClick={onClose} aria-label="Cancelar recorte"><X size={20} /></button>
        <span>{hint || 'Ajusta el recuadro al área que deseas conservar'}</span>
        <button className="btn-tool" onClick={() => setRect({ x: 0, y: 0, w: 1, h: 1 })} aria-label="Imagen completa">
          <Maximize size={18} />
        </button>
      </div>

      <div className="crop-stage">
        <div className="crop-frame" ref={boxRef}>
          <img ref={imgRef} src={src} alt="" draggable={false} />
          <div className="crop-shade" style={{ clipPath: `polygon(0 0,100% 0,100% 100%,0 100%,0 0,${pct(rect.x)} ${pct(rect.y)},${pct(rect.x)} ${pct(rect.y + rect.h)},${pct(rect.x + rect.w)} ${pct(rect.y + rect.h)},${pct(rect.x + rect.w)} ${pct(rect.y)},${pct(rect.x)} ${pct(rect.y)})` }} />
          <div
            className="crop-rect"
            style={{ left: pct(rect.x), top: pct(rect.y), width: pct(rect.w), height: pct(rect.h) }}
            onPointerDown={(e) => begin(e, 'move')}
          >
            {['tl', 'tr', 'bl', 'br'].map((m) => (
              <span key={m} className={`crop-handle crop-${m}`} onPointerDown={(e) => begin(e, m)} />
            ))}
          </div>
        </div>
      </div>

      <div className="action-dock crop-dock">
        <button className="btn-primary" onClick={apply}><Check size={18} /> Usar este recorte</button>
      </div>
    </div>
  );
}
