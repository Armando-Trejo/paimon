import { useCallback, useEffect, useRef, useState } from 'react';
// `History` con alias por la misma razon que `Image` en FormatConverter:
// sin el, tapa `window.history` dentro de este modulo.
import { Upload, History as HistoryIcon } from 'lucide-react';
import { getRecentFiles, getRecentFileBlob } from '../utils/recentFiles';

/**
 * Zona de subida compartida.
 *
 * El mismo bloque estaba duplicado en las cuatro herramientas, cada una con su
 * propio estado de arrastre y su propio mensaje de error en MAYÚSCULAS.
 *
 * Debajo aparece una tira con los últimos trabajos, para poder encadenar sin
 * volver a buscar el archivo: recortar el fondo y acto seguido escalar el
 * resultado era salir a la galería y subirlo otra vez, cuando la app ya tenía
 * ese archivo guardado. Es el primer paso del flujo encadenado.
 */
export default function UploadArea({
  onFile,
  accept = 'image/*',
  title = 'Sube tu imagen aquí',
  hint = 'JPG, PNG, WEBP — arrastra o haz clic',
  showRecent = true,
}) {
  const inputRef = useRef(null);
  const [isDragOver, setIsDragOver] = useState(false);
  const [recent, setRecent] = useState([]);
  const [loadingId, setLoadingId] = useState(null);

  useEffect(() => {
    if (!showRecent) return;
    let alive = true;
    getRecentFiles()
      // Solo imágenes: un SVG o un PDF del historial no se puede reabrir aquí.
      .then((files) => {
        if (alive) setRecent(files.filter((f) => /^image\/(png|jpeg|webp)$/.test(f.type)).slice(0, 6));
      })
      .catch(() => {});
    return () => { alive = false; };
  }, [showRecent]);

  const pick = (file) => { if (file) onFile(file); };

  /* El historial guarda el blob a resolución completa aparte de la miniatura,
     así que se reabre el original y no la miniatura de 148px. */
  const reuse = useCallback(async (entry) => {
    setLoadingId(entry.id);
    try {
      const blob = await getRecentFileBlob(entry.id);
      if (blob) onFile(new File([blob], entry.name, { type: blob.type || entry.type }));
    } finally {
      setLoadingId(null);
    }
  }, [onFile]);

  return (
    <div className="upload-block">
      <div
        className={`upload-area${isDragOver ? ' drag-over' : ''}`}
        onClick={() => inputRef.current?.click()}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); inputRef.current?.click(); } }}
        onDragOver={(e) => { e.preventDefault(); setIsDragOver(true); }}
        onDragLeave={() => setIsDragOver(false)}
        onDrop={(e) => { e.preventDefault(); setIsDragOver(false); pick(e.dataTransfer.files[0]); }}
        role="button"
        tabIndex={0}
        aria-label={title}
      >
        <input
          type="file"
          ref={inputRef}
          className="hidden-input"
          accept={accept}
          onChange={(e) => pick(e.target.files[0])}
        />
        <div className="upload-content">
          <div className="upload-icon-wrapper"><Upload size={30} /></div>
          <p>{title}</p>
          <p className="upload-hint">{hint}</p>
        </div>
      </div>

      {recent.length > 0 && (
        <section className="upload-recent">
          <div className="section-label">
            <span><HistoryIcon size={12} /> Seguir con un trabajo reciente</span>
          </div>
          <div className="upload-recent-strip">
            {recent.map((f) => (
              <button
                key={f.id}
                type="button"
                className="upload-recent-item"
                onClick={() => reuse(f)}
                disabled={loadingId !== null}
                aria-label={`Usar ${f.name}`}
                aria-busy={loadingId === f.id}
              >
                <img src={f.thumb} alt="" />
                <span className="upload-recent-name">{f.name}</span>
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
