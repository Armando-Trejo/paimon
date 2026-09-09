import { useState, useEffect, useCallback } from 'react';
import { Clock } from 'lucide-react';
import { getRecentFiles, deleteRecentFile } from '../utils/recentFiles';
import RecentFileCard from './RecentFileCard';

/** Vista completa de «Recientes». Antes vivía apretada al final del dashboard. */
export default function RecentFiles() {
  const [files, setFiles] = useState(null);   // null = cargando

  const refresh = useCallback(() => { getRecentFiles().then(setFiles); }, []);
  useEffect(refresh, [refresh]);

  const handleDelete = async (id) => setFiles(await deleteRecentFile(id));

  return (
    <div className="dashboard-container">
      <div className="dashboard-greeting fade-in-up">
        <h2>Recientes</h2>
        <p>Tus últimos trabajos, guardados solo en este dispositivo.</p>
      </div>

      {files === null ? null : files.length === 0 ? (
        <div className="empty-state fade-in-up">
          <div className="empty-state-icon"><Clock size={26} /></div>
          <h3>Todavía no hay nada aquí</h3>
          <p>Cuando guardes un resultado aparecerá en esta lista, listo para compartir o volver a descargar.</p>
        </div>
      ) : (
        <div className="recent-files-grid">
          {files.map((f, i) => (
            <RecentFileCard key={f.id} file={f} index={i} onDelete={handleDelete} />
          ))}
        </div>
      )}
    </div>
  );
}
