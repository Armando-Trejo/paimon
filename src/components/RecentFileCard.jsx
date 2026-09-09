import { Share2, Download as DownloadIcon, Trash2, Image as ImageIcon } from 'lucide-react';
import { getRecentFileBlob } from '../utils/recentFiles';
import { shareFile, downloadAndSaveFile } from '../utils/downloadHelper';
import { getRelativeTime } from '../utils/time';

/**
 * Tarjeta de un trabajo reciente.
 *
 * El listado solo carga la miniatura; el archivo a resolución completa se saca
 * de IndexedDB en el momento de compartir o descargar.
 */
export default function RecentFileCard({ file, onDelete, index = 0 }) {
  const withFullFile = async (action) => {
    const blob = await getRecentFileBlob(file.id);
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    try { await action(url); } finally { URL.revokeObjectURL(url); }
  };

  return (
    <div className="recent-file-card" style={{ animationDelay: `${index * 35}ms` }}>
      <div className="recent-file-thumbnail">
        {file.thumb
          ? <img src={file.thumb} alt={file.name} loading="lazy" />
          : <ImageIcon size={26} color="var(--c-text-3)" />}
      </div>
      <div>
        <div className="recent-file-name" title={file.name}>{file.name}</div>
        {file.timestamp && <div className="recent-file-time">{getRelativeTime(file.timestamp)}</div>}
      </div>
      <div className="recent-file-actions">
        <button
          className="recent-file-action-btn"
          onClick={() => withFullFile((url) => shareFile(url, file.name))}
          title="Compartir" aria-label={`Compartir ${file.name}`}
        >
          <Share2 size={15} />
        </button>
        <button
          className="recent-file-action-btn"
          onClick={() => withFullFile((url) => downloadAndSaveFile(url, file.name, file.type))}
          title="Descargar" aria-label={`Descargar ${file.name}`}
        >
          <DownloadIcon size={15} />
        </button>
        <button
          className="recent-file-action-btn danger"
          onClick={() => onDelete(file.id)}
          title="Eliminar" aria-label={`Eliminar ${file.name}`}
        >
          <Trash2 size={15} />
        </button>
      </div>
    </div>
  );
}
