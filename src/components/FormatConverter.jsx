import React, { useState, useRef, useEffect } from 'react';
import { Upload, FileImage, AlertTriangle, ImageIcon, ArrowRight } from 'lucide-react';
import { downloadAndSaveFile } from '../utils/downloadHelper';
import { jsPDF } from 'jspdf';

const FORMATS = [
  { value: 'image/png',     label: 'PNG',  desc: 'Transparencia',       icon: '🖼️', supportsQuality: false },
  { value: 'image/jpeg',    label: 'JPEG', desc: 'Fotos comprimidas',   icon: '📷', supportsQuality: true  },
  { value: 'image/webp',    label: 'WEBP', desc: 'Optimizado para web', icon: '🌐', supportsQuality: true  },
  { value: 'application/pdf', label: 'PDF', desc: 'Documento imprimible', icon: '📄', supportsQuality: false },
];

function humanizeBytes(bytes) {
  if (bytes < 1024)        return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

function getImageInfo(file) {
  return new Promise((resolve) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      resolve({ width: img.naturalWidth, height: img.naturalHeight, url });
    };
    img.src = url;
  });
}

export default function FormatConverter() {
  const [file, setFile] = useState(null);
  const [previewUrl, setPreviewUrl] = useState(null);
  const [imageInfo, setImageInfo] = useState(null);  // { width, height }
  const [format, setFormat] = useState('image/png');
  const [quality, setQuality] = useState(0.9);
  const [error, setError] = useState(null);
  const [isDragOver, setIsDragOver] = useState(false);
  const [estimatedSize, setEstimatedSize] = useState(null);

  const fileInputRef = useRef(null);

  const handleFile = async (selectedFile) => {
    if (selectedFile && selectedFile.type.startsWith('image/')) {
      setFile(selectedFile);
      setError(null);
      setEstimatedSize(null);
      const info = await getImageInfo(selectedFile);
      setPreviewUrl(info.url);
      setImageInfo({ width: info.width, height: info.height });
    } else {
      setError('FORMATO INVÁLIDO. SOLO JPG, PNG, WEBP O GIF.');
    }
  };

  // Estimate output size when format/quality/file changes
  useEffect(() => {
    if (!previewUrl || !imageInfo) return;
    if (format === 'application/pdf') { setEstimatedSize(null); return; }
    let cancelled = false;
    const img = new Image();
    img.onload = () => {
      if (cancelled) return;
      const canvas = document.createElement('canvas');
      canvas.width  = img.width;
      canvas.height = img.height;
      canvas.getContext('2d').drawImage(img, 0, 0);
      const dataUrl = canvas.toDataURL(format, quality);
      // estimate from base64 length
      const base64  = dataUrl.split(',')[1] || '';
      const bytes   = Math.round((base64.length * 3) / 4);
      if (!cancelled) setEstimatedSize(bytes);
    };
    img.src = previewUrl;
    return () => { cancelled = true; };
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
        const dataUri = pdf.output('datauristring');
        downloadAndSaveFile(dataUri, 'paimon-converted.pdf', 'application/pdf');
      } else {
        const canvas = document.createElement('canvas');
        canvas.width = img.width;
        canvas.height = img.height;
        canvas.getContext('2d').drawImage(img, 0, 0);
        const ext    = format === 'image/jpeg' ? 'jpg' : format.split('/')[1];
        const dataUrl = canvas.toDataURL(format, quality);
        downloadAndSaveFile(dataUrl, `paimon-converted.${ext}`, format);
      }
    };
    img.src = previewUrl;
  };

  const resetState = () => {
    setFile(null);
    setPreviewUrl(null);
    setImageInfo(null);
    setEstimatedSize(null);
    setError(null);
  };

  const currentFmt = FORMATS.find(f => f.value === format);

  return (
    <div className="tool-workspace">
      <div className="tool-workspace-header">
        <h2>FORMAT CONVERTER</h2>
        <p>Convierte a PNG, JPEG, WEBP o PDF. Vista previa de tamaño incluida.</p>
      </div>

      {!file && (
        <div
          className={`upload-area${isDragOver ? ' drag-over' : ''}`}
          onClick={() => fileInputRef.current?.click()}
          onDragOver={(e) => { e.preventDefault(); setIsDragOver(true); }}
          onDragLeave={() => setIsDragOver(false)}
          onDrop={(e) => { e.preventDefault(); setIsDragOver(false); handleFile(e.dataTransfer.files[0]); }}
        >
          <input
            type="file"
            ref={fileInputRef}
            className="hidden-input"
            accept="image/*"
            onChange={(e) => handleFile(e.target.files[0])}
          />
          <div className="upload-content">
            <div className="upload-icon-wrapper"><Upload size={38} /></div>
            <p>SUBE TU IMAGEN AQUÍ</p>
            <p className="upload-hint">PNG, JPG, WEBP — arrastra o haz clic</p>
          </div>
        </div>
      )}

      {error && (
        <div className="error-banner">
          <AlertTriangle size={20} />
          {error}
        </div>
      )}

      {file && (
        <div className="vectorizer-layout">
          {/* Controls */}
          <div className="controls-sidebar brutalist-card">
            <h3><FileImage size={16} /> EXPORTAR COMO</h3>

            {/* Format Option Cards */}
            <div className="control-group">
              <label>FORMATO DE SALIDA</label>
              <div className="format-options">
                {FORMATS.map(fmt => (
                  <button
                    key={fmt.value}
                    className={`format-option-card${format === fmt.value ? ' active' : ''}`}
                    onClick={() => setFormat(fmt.value)}
                    type="button"
                  >
                    <span style={{ fontSize: '1.4rem' }}>{fmt.icon}</span>
                    <span className="format-option-name">{fmt.label}</span>
                    <span className="format-option-desc">{fmt.desc}</span>
                  </button>
                ))}
              </div>
            </div>

            {/* Quality Slider */}
            {currentFmt?.supportsQuality && (
              <div className="control-group">
                <label>
                  CALIDAD
                  <span>{Math.round(quality * 100)}%</span>
                </label>
                <input
                  type="range" min="0.1" max="1" step="0.05"
                  value={quality}
                  onChange={(e) => setQuality(Number(e.target.value))}
                  className="brutalist-slider"
                />
              </div>
            )}

            {/* Size estimate */}
            {(imageInfo || estimatedSize !== null) && (
              <div className="image-info-bar" style={{ flexDirection: 'column', gap: '0.4rem', marginBottom: 0 }}>
                {imageInfo && (
                  <div className="image-info-item">
                    <ImageIcon size={12} />
                    <span>Tamaño: <strong>{imageInfo.width} × {imageInfo.height} px</strong></span>
                  </div>
                )}
                {file && (
                  <div className="image-info-item">
                    <span>Original: <strong>{humanizeBytes(file.size)}</strong></span>
                  </div>
                )}
                {estimatedSize !== null && format !== 'application/pdf' && (
                  <div className="image-info-item" style={{ color: 'var(--c-accent-2)', fontWeight: 600 }}>
                    <ArrowRight size={12} />
                    <span>{currentFmt?.label}: <strong>{humanizeBytes(estimatedSize)}</strong></span>
                  </div>
                )}
              </div>
            )}

            <button className="btn-primary" onClick={handleConvert} style={{ marginTop: '0.25rem' }}>
              <FileImage size={17} /> CONVERTIR Y DESCARGAR
            </button>
            <button className="btn-secondary" onClick={resetState}>
              CANCELAR
            </button>
          </div>

          {/* Preview */}
          <div className="preview-area">
            <div className="preview-box">
              <img src={previewUrl} alt="Original" />
            </div>
            {imageInfo && (
              <div className="image-info-bar" style={{ marginTop: '0.5rem', marginBottom: 0 }}>
                <div className="image-info-item">
                  <span><strong>{imageInfo.width} × {imageInfo.height}</strong> px</span>
                </div>
                <div className="image-info-divider" />
                <div className="image-info-item">
                  <span><strong>{file?.name?.split('.').pop()?.toUpperCase()}</strong></span>
                </div>
                <div className="image-info-divider" />
                <div className="image-info-item">
                  <span><strong>{humanizeBytes(file?.size || 0)}</strong></span>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
