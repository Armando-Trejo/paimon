import { useState, useEffect, useCallback } from 'react';
import { ChevronRight, PlaneTakeoff } from 'lucide-react';
import { getRecentFiles, deleteRecentFile } from '../utils/recentFiles';
import RecentFileCard from './RecentFileCard';
import ToolCard from './ToolCard';
import { TOOLS } from '../toolCatalog';

const STATS_KEY = 'paimon_stats_count';

export default function Dashboard({ onSelectTool, onPreloadTool, onViewRecent }) {
  const [recentFiles, setRecentFiles]       = useState([]);
  /* localStorage ya esta disponible en el primer render: leerlo en un efecto
     provocaba un render extra con el contador a 0 y luego el valor real. */
  const [processedCount] = useState(
    () => parseInt(localStorage.getItem(STATS_KEY) || '0', 10)
  );

  const refresh = useCallback(() => { getRecentFiles().then(setRecentFiles); }, []);
  useEffect(() => { refresh(); }, [refresh]);

  const handleDelete = async (id) => setRecentFiles(await deleteRecentFile(id));

  const hour = new Date().getHours();
  const greeting = hour < 12 ? 'Buenos días' : hour < 19 ? 'Buenas tardes' : 'Buenas noches';

  return (
    <div className="dashboard-container">
      {/* ── Saludo ──
          La píldora de «sin conexión» estaba ENCIMA del titular, en posición
          de antetítulo — el patrón que hace que un titular parezca un pie de
          foto. Ahora va debajo, como lo que es: un dato sobre el producto, no
          una introducción al saludo. */}
      <div className="dashboard-greeting fade-in-up">
        <h2>{greeting}</h2>
        <p>¿Con qué herramienta empezamos hoy?</p>
        <span className="offline-pill">
          <PlaneTakeoff size={13} /> Funciona sin conexión
        </span>
      </div>

      {/* ── El contador, a escala de dato ──
          Era una línea de texto de 0,82rem perdida bajo el saludo. Es el único
          número que la app sabe de ti: se trata como tal. */}
      {processedCount > 0 && (
        <div className="stat-hero fade-in-up">
          <strong>{processedCount}</strong>
          <span>{processedCount === 1 ? 'imagen procesada' : 'imágenes procesadas'}</span>
        </div>
      )}

      {/* ── Bento de herramientas ── */}
      <section>
        <div className="section-label">Herramientas</div>
        <div className="tools-grid">
          {TOOLS.map((tool, i) => (
            <ToolCard
              key={tool.id}
              tool={tool}
              index={i}
              onSelect={onSelectTool}
              onPreload={onPreloadTool}
            />
          ))}
        </div>
      </section>

      {/* ── Recientes: tira horizontal, la lista completa está en su vista ── */}
      {recentFiles.length > 0 && (
        <section className="recent-files-section fade-in-up">
          <div className="section-label">
            Recientes
            <button className="section-link" onClick={onViewRecent}>
              Ver todo <ChevronRight size={14} />
            </button>
          </div>
          <div className="recent-files-grid is-strip">
            {recentFiles.slice(0, 8).map((f, i) => (
              <RecentFileCard key={f.id} file={f} index={i} onDelete={handleDelete} />
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
