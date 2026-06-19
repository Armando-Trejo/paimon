import React, { useState, useRef } from 'react';
import { Upload, Download, Settings2, Trash2, AlertTriangle, FileImage } from 'lucide-react';
import { downloadAndSaveFile } from '../utils/downloadHelper';
import { jsPDF } from 'jspdf';

export default function FormatConverter() {
  const [file, setFile] = useState(null);
  const [previewUrl, setPreviewUrl] = useState(null);
  
  const [format, setFormat] = useState('image/png');
  const [quality, setQuality] = useState(0.9);
  const [error, setError] = useState(null);

  const fileInputRef = useRef(null);

  const handleFile = (selectedFile) => {
    if (selectedFile && selectedFile.type.startsWith('image/')) {
      setFile(selectedFile);
      const objUrl = URL.createObjectURL(selectedFile);
      setPreviewUrl(objUrl);
      setError(null);
    } else {
      setError('FORMATO INVÁLIDO. SOLO JPG, PNG O WEBP.');
    }
  };

  const handleConvert = () => {
    if (!previewUrl) return;

    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (format === 'application/pdf') {
        // Convert to PDF
        const pdf = new jsPDF({
          orientation: img.width > img.height ? 'l' : 'p',
          unit: 'px',
          format: [img.width, img.height]
        });
        pdf.addImage(img, 'PNG', 0, 0, img.width, img.height);
        const dataUri = pdf.output('datauristring');
        downloadAndSaveFile(dataUri, 'paimon-converted.pdf', 'application/pdf');
      } else {
        // Convert to selected image format using Canvas
        const canvas = document.createElement('canvas');
        canvas.width = img.width;
        canvas.height = img.height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0);

        const dataUrl = canvas.toDataURL(format, quality);
        downloadAndSaveFile(dataUrl, `paimon-converted.${format.split('/')[1]}`, format);
      }
    };
    img.src = previewUrl;
  };

  const resetState = () => {
    setFile(null);
    setPreviewUrl(null);
    setError(null);
  };

  return (
    <div className="tool-workspace">
      <div className="tool-workspace-header">
        <h2>FORMAT CONVERTER</h2>
        <p>Convierte a PNG, JPEG, WEBP o PDF. Control de calidad incluido.</p>
      </div>

      {!file && (
        <div
          className="upload-area"
          onClick={() => fileInputRef.current?.click()}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            handleFile(e.dataTransfer.files[0]);
          }}
        >
          <input
            type="file"
            ref={fileInputRef}
            className="hidden-input"
            accept="image/*"
            onChange={(e) => handleFile(e.target.files[0])}
          />
          <div className="upload-content">
            <Upload size={40} />
            <p>SUBE TU IMAGEN AQUÍ</p>
          </div>
        </div>
      )}

      {error && (
        <div className="error-banner">
          <AlertTriangle size={24} />
          {error}
        </div>
      )}

      {file && (
        <div className="vectorizer-layout">
          <div className="controls-sidebar brutalist-card">
            <h3><Settings2 size={20} style={{ display: 'inline', verticalAlign: 'middle', marginRight: '0.5rem' }}/> EXPORTAR COMO</h3>
            
            <div className="control-group">
              <label>FORMATO DE SALIDA</label>
              <select 
                value={format} 
                onChange={(e) => setFormat(e.target.value)}
                className="brutalist-input"
              >
                <option value="image/png">PNG (Transparencia)</option>
                <option value="image/jpeg">JPEG (Comprimido)</option>
                <option value="image/webp">WEBP (Optimizado Web)</option>
                <option value="application/pdf">PDF (Documento)</option>
              </select>
            </div>

            {(format === 'image/jpeg' || format === 'image/webp') && (
              <div className="control-group">
                <label>CALIDAD: {Math.round(quality * 100)}%</label>
                <input 
                  type="range" min="0.1" max="1" step="0.05"
                  value={quality} onChange={(e) => setQuality(Number(e.target.value))}
                  className="brutalist-slider"
                />
              </div>
            )}

            <button className="btn-primary" onClick={handleConvert} style={{ marginTop: '1rem', width: '100%' }}>
              <FileImage size={20} style={{ verticalAlign: 'middle', marginRight: '0.5rem' }} /> 
              CONVERTIR Y DESCARGAR
            </button>
            <button className="btn-secondary" onClick={resetState} style={{ marginTop: '0.5rem', width: '100%' }}>
              CANCELAR
            </button>
          </div>

          <div className="preview-area">
            <div className="preview-box">
              <img src={previewUrl} alt="Original" style={{ maxWidth: '100%', maxHeight: '60vh', objectFit: 'contain' }}/>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
