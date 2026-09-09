import { ArrowUpRight } from 'lucide-react';

/** Bloque de color plano con el icono en squircle. */
export default function ToolCard({ tool, index = 0, onSelect, onPreload }) {
  const { Icon } = tool;
  return (
    <div
      className={`tool-card${tool.span ? ` tool-card--${tool.span}` : ''} stagger-${index + 1}`}
      style={{ '--tool-flat': tool.flat }}
      role="button"
      tabIndex={0}
      aria-label={`Abrir ${tool.title}`}
      onClick={() => onSelect(tool.id)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(tool.id); }
      }}
      /* Empieza a descargar el chunk en cuanto hay intención de abrirlo: para
         cuando el usuario suelta el dedo suele estar ya listo. */
      onPointerEnter={() => onPreload?.(tool.id)}
      onPointerDown={() => onPreload?.(tool.id)}
      onFocus={() => onPreload?.(tool.id)}
    >
      <div className="tool-card-top">
        <div className="tool-icon"><Icon size={21} /></div>
        <div className="tool-action-icon"><ArrowUpRight size={16} /></div>
      </div>
      <div className="tool-content">
        <div className="tool-card-badges"><span className="badge">{tool.badge}</span></div>
        <h2>{tool.title}</h2>
        <p>{tool.description}</p>
      </div>
    </div>
  );
}
