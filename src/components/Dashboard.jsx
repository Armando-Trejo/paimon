import { useState, useEffect, useCallback, useRef } from 'react';
import { ChevronRight, Images, Camera, Share2 } from 'lucide-react';
import { getRecentFiles, deleteRecentFile } from '../utils/recentFiles';
import RecentFileCard from './RecentFileCard';
import ToolCard from './ToolCard';
import { TOOLS } from '../toolCatalog';


export default function Dashboard({ onSelectTool, onPreloadTool, onViewRecent, onImage }) {
  const galleryRef = useRef(null);
  const cameraRef  = useRef(null);
  const pick = (e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) onImage?.(f); };
  const [recentFiles, setRecentFiles]       = useState([]);

  const refresh = useCallback(() => { getRecentFiles().then(setRecentFiles); }, []);
  useEffect(() => { refresh(); }, [refresh]);

  const handleDelete = async (id) => setRecentFiles(await deleteRecentFile(id));


  return (
    <div className="dashboard-container">
      {/* ── Empezar por la imagen ──
          La navaja suiza parte de lo que llegó (una captura, una foto), no de
          la herramienta: se elige la imagen y la app propone qué hacer. */}
      <section className="start-card">
        <div>
          <h2>Abrir imagen</h2>
          <p>Selecciona una imagen para ver las acciones disponibles.</p>
        </div>
        <div className="start-actions">
          <button className="btn-primary" onClick={() => galleryRef.current?.click()}>
            <Images size={18} /> Galería
          </button>
          <button className="btn-secondary" onClick={() => cameraRef.current?.click()}>
            <Camera size={18} /> Cámara
          </button>
        </div>
        <span className="start-hint">
          <Share2 size={13} /> También puedes enviar imágenes a Paimon desde el menú Compartir de otras aplicaciones.
        </span>
        <input ref={galleryRef} type="file" accept="image/*" className="hidden-input" onChange={pick} />
        <input ref={cameraRef} type="file" accept="image/*" capture="environment" className="hidden-input" onChange={pick} />
      </section>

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
