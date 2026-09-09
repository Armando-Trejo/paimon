import { useState, useEffect, useCallback } from 'react';
import { ChevronRight, PlaneTakeoff } from 'lucide-react';
import { getRecentFiles, deleteRecentFile } from '../utils/recentFiles';
import RecentFileCard from './RecentFileCard';
import ToolCard from './ToolCard';
import { TOOL_CARDS } from '../toolCatalog';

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
      {/* ── Saludo + dato hero + el mensaje que nos diferencia ── */}
      <div className="dashboard-greeting fade-in-up">
        <span className="offline-pill">
          <PlaneTakeoff size={13} /> Funciona sin conexión
        </span>
        <h2>{greeting}</h2>
        {processedCount > 0 ? (
          <div className="dashboard-stats">
            <strong>{processedCount}</strong>
            <span>{processedCount === 1 ? 'imagen procesada' : 'imágenes procesadas'}</span>
          </div>
        ) : (
          <p>¿Con qué herramienta empezamos hoy?</p>
        )}
      </div>

      {/* ── Bento de herramientas ── */}
      <section>
        <div className="section-label">Herramientas</div>
        <div className="tools-grid">
          {TOOL_CARDS.map((tool, i) => (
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
