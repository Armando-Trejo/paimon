import { useState, useEffect, useCallback } from 'react';
// `Image` NO se importa sin alias: tapaba el constructor global del
// navegador, asi que los tres `new Image()` de este archivo lanzaban
// «Image is not a constructor». Como `getImageInfo` tampoco tenia
// `onerror`, la promesa no se resolvia nunca: la herramienta se quedaba
// con el archivo puesto, sin vista previa y sin error. El conversor
// estaba roto del todo y en silencio.
import { FileImage, AlertTriangle, ImageIcon, ArrowRight, Image as PngIcon, Camera, Globe, FileText } from 'lucide-react';
import { downloadAndSaveFile } from '../utils/downloadHelper';
import { jsPDF } from 'jspdf';
import UploadArea from './UploadArea';
import { useHandoff } from '../workspace/useHandoff';

// Iconos Lucide en vez de emoji: los emoji se renderizan distinto en cada
// versión de Android y rompían la consistencia con el resto de la interfaz.
const FORMATS = [
  { value: 'image/png',       label: 'PNG',  desc: 'Transparencia',       Icon: PngIcon, supportsQuality: false },
  { value: 'image/jpeg',      label: 'JPEG', desc: 'Fotos comprimidas',   Icon: Camera,   supportsQuality: true  },
  { value: 'image/webp',      label: 'WEBP', desc: 'Optimizado para web', Icon: Globe,    supportsQuality: true  },
  { value: 'application/pdf', label: 'PDF',  desc: 'Documento imprimible',Icon: FileText, supportsQuality: false },
];

function humanizeBytes(bytes) {
  if (bytes < 1024)        return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

function getImageInfo(file) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight, url });
    // Sin `onerror` la promesa no se resolvia NUNCA si la imagen no cargaba:
    // la herramienta se quedaba con el archivo puesto, sin vista previa y sin
    // mensaje de error, esperando para siempre.
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('La imagen no se pudo leer.'));
    };
    img.src = url;
  });
}

export default function FormatConverter() {
  const [file, setFile] = useState(null);
  const [previewUrl, setPreviewUrl] = useState(null);
  const [imageInfo, setImageInfo] = useState(null);
  const [format, setFormat] = useState('image/png');
  const [quality, setQuality] = useState(0.9);
  const [error, setError] = useState(null);
  const [estimatedSize, setEstimatedSize] = useState(null);

  // Revoca el object URL anterior: sin esto cada imagen cargada quedaba
  // retenida en memoria durante toda la sesión.
  const revokePreview = useCallback(() => {
    setPreviewUrl((prev) => {
      if (prev) { try { URL.revokeObjectURL(prev); } catch { /* noop */ } }
      return null;
    });
  }, []);

  useEffect(() => revokePreview, [revokePreview]);

  const handleFile = async (selectedFile) => {
    if (!selectedFile?.type.startsWith('image/')) {
      setError('Ese archivo no es una imagen. Prueba con JPG, PNG, WEBP o GIF.');
      return;
    }
    revokePreview();
    setFile(selectedFile);
    setError(null);
    setEstimatedSize(null);
    try {
      const info = await getImageInfo(selectedFile);
      setPreviewUrl(info.url);
      setImageInfo({ width: info.width, height: info.height });
    } catch (e) {
      setFile(null);
      setError(e.message || 'La imagen no se pudo leer.');
    }
  };

  // ── Estimación del tamaño de salida ────────────────────────────────────────
  // Antes se codificaba la imagen a RESOLUCIÓN COMPLETA con `toDataURL` (que es
  // síncrono y devuelve base64) en cada tick del slider de calidad: con una foto
  // grande la interfaz se congelaba mientras se arrastraba.
  //
  // Ahora se codifica una muestra reducida y se extrapola por área, con `toBlob`
  // (asíncrono, sin base64) y 250 ms de debounce.
  useEffect(() => {
    if (!previewUrl || !imageInfo) return;
    // Para PDF no se estima: el render ya lo excluye (`format !==
    // 'application/pdf'`), asi que basta con no calcular nada.
    if (format === 'application/pdf') return;

    let cancelled = false;
    const timer = setTimeout(() => {
      const img = new Image();
      img.onload = () => {
        if (cancelled) return;
        const SAMPLE_MAX_SIDE = 640;
        const longest = Math.max(img.width, img.height) || 1;
        const scale = Math.min(1, SAMPLE_MAX_SIDE / longest);
        const canvas = document.createElement('canvas');
        canvas.width  = Math.max(1, Math.round(img.width  * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
        canvas.toBlob(
          (blob) => {
            if (cancelled || !blob) return;
            setEstimatedSize(Math.round(blob.size / (scale * scale)));
          },
          format,
          quality
        );
      };
      img.src = previewUrl;
    }, 250);

    return () => { cancelled = true; clearTimeout(timer); };
  }, [previewUrl, imageInfo, format, quality]);

  const handleConvert = () => {
    if (!previewUrl) return;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (format === 'application/pdf') {
        const pdf = new jsPDF({
          orientation: img.width > img.height ? 'l' : 'p',
          unit: 'px',
          format: [img.width, img.height],
        });
        pdf.addImage(img, 'PNG', 0, 0, img.width, img.height);
        downloadAndSaveFile(pdf.output('datauristring'), 'paimon-converted.pdf', 'application/pdf');
      } else {
        const canvas = document.createElement('canvas');
        canvas.width = img.width;
        canvas.height = img.height;
        canvas.getContext('2d').drawImage(img, 0, 0);
        const ext = format === 'image/jpeg' ? 'jpg' : format.split('/')[1];
        downloadAndSaveFile(canvas.toDataURL(format, quality), `paimon-converted.${ext}`, format);
      }
    };
    img.src = previewUrl;
  };

  const resetState = () => {
    revokePreview();
    setFile(null);
    setImageInfo(null);
    setEstimatedSize(null);
    setError(null);
  };

  const currentFmt = FORMATS.find(f => f.value === format);

  /* Si otra herramienta mandó aquí su resultado, se carga solo. */
  useHandoff(handleFile);

  return (
    <div className="tool-workspace">
      <div className="tool-workspace-header">
        <h2>Convertir formato</h2>
        <p>Convierte a PNG, JPEG, WEBP o PDF, con estimación de peso.</p>
      </div>

      {!file && (
        <UploadArea
          onFile={handleFile}
          hint="PNG, JPG, WEBP — arrastra o haz clic"
        />
      )}

      {error && (
        <div className="error-banner"><AlertTriangle size={18} />{error}</div>
      )}

      {file && (
        <div className="vectorizer-layout">
          {/* Vista previa primero: el contenido manda sobre los controles */}
          <div className="preview-area">
            <div className="preview-box">
              <img src={previewUrl} alt="Original" />
            </div>
            {imageInfo && (
              <div className="image-info-bar">
                <div className="image-info-item"><strong>{imageInfo.width} × {imageInfo.height}</strong> px</div>
                <div className="image-info-divider" />
                <div className="image-info-item"><strong>{file?.name?.split('.').pop()?.toUpperCase()}</strong></div>
                <div className="image-info-divider" />
                <div className="image-info-item"><strong>{humanizeBytes(file?.size || 0)}</strong></div>
              </div>
            )}
          </div>

          <div className="controls-sidebar">
            <h3><FileImage size={15} /> Exportar como</h3>

            <div className="control-group">
              <span className="control-label">Formato de salida</span>
              <div className="format-options" role="radiogroup" aria-label="Formato de salida">
                {FORMATS.map(fmt => (
                  <button
                    key={fmt.value}
                    type="button"
                    role="radio"
                    aria-checked={format === fmt.value}
                    className={`format-option-card${format === fmt.value ? ' active' : ''}`}
                    onClick={() => setFormat(fmt.value)}
                  >
                    <fmt.Icon size={20} className="format-option-icon" />
                    <span className="format-option-name">{fmt.label}</span>
                    <span className="format-option-desc">{fmt.desc}</span>
                  </button>
                ))}
              </div>
            </div>

            {currentFmt?.supportsQuality && (
              <div className="control-group">
                <label className="control-label" htmlFor="quality">
                  Calidad <span>{Math.round(quality * 100)}%</span>
                </label>
                <input
                  id="quality"
                  type="range" min="0.1" max="1" step="0.05"
                  value={quality}
                  onChange={(e) => setQuality(Number(e.target.value))}
                  className="brutalist-slider"
                />
              </div>
            )}

            {estimatedSize !== null && format !== 'application/pdf' && (
              <div className="image-info-bar">
                <div className="image-info-item">
                  <ImageIcon size={13} /> {humanizeBytes(file.size)}
                </div>
                <ArrowRight size={13} />
                <div className="image-info-item" style={{ color: 'var(--c-accent-2)', fontWeight: 700 }}>
                  {currentFmt?.label} ≈ {humanizeBytes(estimatedSize)}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Acción principal en la zona del pulgar, no al final del scroll */}
      {file && (
        <div className="action-dock">
          <button className="btn-primary" onClick={handleConvert}>
            <FileImage size={17} /> Convertir y guardar
          </button>
          <button className="btn-secondary" onClick={resetState}>Cancelar</button>
        </div>
      )}
    </div>
  );
}
