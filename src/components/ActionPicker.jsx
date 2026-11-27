import { useEffect, useMemo, useState } from 'react';
import { ChevronRight, Sparkles } from 'lucide-react';
import Sheet from './Sheet';
import { TOOLS_BY_ID } from '../toolCatalog';
import { analyzeImage } from '../engine/imageAnalysis';
import { tapLight } from '../utils/haptics';

/**
 * «¿Qué hacemos con esta imagen?»
 *
 * Aparece cuando la imagen llega ANTES que la herramienta: elegida en el
 * inicio o recibida por «Compartir → Paimon» desde WhatsApp. Es el centro de
 * la idea de navaja suiza: el diseñador no piensa «abro el Vectorizer», piensa
 * «me mandaron esto, necesito el logo en vectores».
 *
 * El orden lo decide la imagen: un logo propone vectorizar primero; una foto,
 * quitar el fondo; una imagen pequeña sube «Mejorar resolución».
 */
const ACTIONS = {
  vectorizer: { title: 'Vectorizar', desc: 'Exporta en SVG y PDF editables' },
  eraser:     { title: 'Eliminar fondo',  desc: 'Exporta en PNG con transparencia' },
  upscaler:   { title: 'Aumentar resolución', desc: 'Duplica la resolución conservando la nitidez' },
  converter:  { title: 'Convertir formato', desc: 'PNG, JPG, WEBP o PDF, con compresión' },
};

function rank(analysis) {
  const type = analysis?.suggestedPreset;
  const small = analysis && Math.max(analysis.width || 0, analysis.height || 0) < 900;
  let order = type === 'photo'
    ? ['eraser', 'upscaler', 'converter', 'vectorizer']
    : ['vectorizer', 'eraser', 'upscaler', 'converter'];
  if (small && type === 'photo') order = ['upscaler', 'eraser', 'converter', 'vectorizer'];
  return order;
}

/** @param {{ file: File|null, onPick: (toolId:string)=>void, onClose: ()=>void }} props */
export default function ActionPicker({ file, onPick, onClose }) {
  const [analysis, setAnalysis] = useState(null);
  const url = useMemo(() => (file ? URL.createObjectURL(file) : null), [file]);

  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);

  useEffect(() => {
    if (!url) return;
    let alive = true;
    const img = new Image();
    img.onload = () => {
      analyzeImage(url)
        .then((a) => { if (alive) setAnalysis({ ...a, width: img.naturalWidth, height: img.naturalHeight }); })
        .catch(() => { if (alive) setAnalysis({ suggestedPreset: 'photo' }); });
    };
    img.src = url;
    return () => { alive = false; };
  }, [url]);

  const order = rank(analysis);
  const kind = analysis?.suggestedPreset === 'photo' ? 'Fotografía'
    : analysis?.suggestedPreset === 'logo' ? 'Logotipo'
    : analysis ? 'Ilustración' : null;

  return (
    <Sheet open={!!file} title="Selecciona una acción" onClose={onClose}>
      <div className="picker-head">
        {url && <img src={url} alt="" className="picker-thumb" />}
        <div className="picker-meta">
          <strong>{file?.name || 'Imagen'}</strong>
          <span>
            {analysis?.width ? `${analysis.width} × ${analysis.height} px` : 'Analizando…'}
            {kind ? ` · ${kind}` : ''}
          </span>
        </div>
      </div>

      <div className="picker-list">
        {order.map((id, i) => {
          const tool = TOOLS_BY_ID[id];
          const a = ACTIONS[id];
          const Icon = tool.Icon;
          return (
            <button
              key={id}
              className={`picker-item${i === 0 && analysis ? ' is-top' : ''}`}
              style={{ '--accent': tool.accent, animationDelay: `${i * 40}ms` }}
              onClick={() => { tapLight(); onPick(id); }}
            >
              <span className="picker-icon"><Icon size={20} /></span>
              <span className="picker-text">
                <span className="picker-title">
                  {a.title}
                  {i === 0 && analysis && <span className="picker-badge"><Sparkles size={11} /> Recomendado</span>}
                </span>
                <span className="picker-desc">{a.desc}</span>
              </span>
              <ChevronRight size={18} className="picker-chevron" />
            </button>
          );
        })}
      </div>
    </Sheet>
  );
}
