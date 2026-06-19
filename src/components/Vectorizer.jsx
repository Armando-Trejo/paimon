import React, { useState, useRef, useEffect } from 'react';
import { Upload, Download, Settings2, Trash2, Loader2, AlertTriangle } from 'lucide-react';
import { downloadAndSaveFile } from '../utils/downloadHelper';
import ImageTracer from 'imagetracerjs';

export default function Vectorizer() {
  const [file, setFile] = useState(null);
  const [previewUrl, setPreviewUrl] = useState(null);
  const [svgContent, setSvgContent] = useState(null);
  
  const [isProcessing, setIsProcessing] = useState(false);
  const [error, setError] = useState(null);
  
  // Advanced Settings
  const [colorMode, setColorMode] = useState('color'); // 'color' or 'monochrome'
  const [monoColor, setMonoColor] = useState('#000000');
  const [colors, setColors] = useState(16);
  const [blurRadius, setBlurRadius] = useState(0);
  const [ltres, setLtres] = useState(1);
  const [qtres, setQtres] = useState(1);
  const [pathomit, setPathomit] = useState(8);

  const fileInputRef = useRef(null);

  const handleFile = (selectedFile) => {
    if (selectedFile && selectedFile.type.startsWith('image/')) {
      setFile(selectedFile);
      const objUrl = URL.createObjectURL(selectedFile);
      setPreviewUrl(objUrl);
      setSvgContent(null);
      setError(null);
    } else {
      setError('FORMATO INVÁLIDO. SOLO JPG, PNG O WEBP.');
    }
  };

  const handleVectorize = () => {
    if (!previewUrl) return;
    setIsProcessing(true);
    setSvgContent(null);

    // Default configuration for ImageTracer
    const options = {
      colors: colorMode === 'monochrome' ? 2 : colors,
      blurradius: blurRadius,
      ltres: ltres,
      qtres: qtres,
      pathomit: pathomit,
      pal: colorMode === 'monochrome' ? [{r:255,g:255,b:255,a:0}, hexToRgba(monoColor)] : null
    };

    try {
      ImageTracer.imageToSVG(
        previewUrl,
        (svgString) => {
          setSvgContent(svgString);
          setIsProcessing(false);
        },
        options
      );
    } catch (err) {
      console.error(err);
      setError('Error al procesar el vectorizado.');
      setIsProcessing(false);
    }
  };

  const hexToRgba = (hex) => {
    const r = parseInt(hex.slice(1, 3), 16);
    const g = parseInt(hex.slice(3, 5), 16);
    const b = parseInt(hex.slice(5, 7), 16);
    return { r, g, b, a: 255 };
  };

  const handleDownload = () => {
    if (!svgContent) return;
    const blob = new Blob([svgContent], { type: 'image/svg+xml' });
    const url = URL.createObjectURL(blob);
    downloadAndSaveFile(url, 'paimon-vector.svg', 'image/svg+xml');
  };

  const resetState = () => {
    setFile(null);
    setPreviewUrl(null);
    setSvgContent(null);
    setError(null);
  };

  return (
    <div className="tool-workspace">
      <div className="tool-workspace-header">
        <h2>VECTORIZER</h2>
        <p>Traza logos a vectores SVG escalables. Control fino de suavizado y ruido.</p>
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
            <h3><Settings2 size={20} style={{ display: 'inline', verticalAlign: 'middle', marginRight: '0.5rem' }}/> CONTROLES</h3>
            
            <div className="control-group">
              <label>MODO DE COLOR</label>
              <select 
                value={colorMode} 
                onChange={(e) => setColorMode(e.target.value)}
                className="brutalist-input"
              >
                <option value="color">Multicolor (Automático)</option>
                <option value="monochrome">A Una Tinta (Logos)</option>
              </select>
            </div>

            {colorMode === 'monochrome' && (
              <div className="control-group">
                <label>COLOR DE TINTA</label>
                <input 
                  type="color" 
                  value={monoColor} 
                  onChange={(e) => setMonoColor(e.target.value)}
                  className="color-picker"
                  style={{ width: '100%', height: '40px', cursor: 'pointer' }}
                />
              </div>
            )}

            {colorMode === 'color' && (
              <div className="control-group">
                <label>CANTIDAD DE COLORES: {colors}</label>
                <input 
                  type="range" min="2" max="64" 
                  value={colors} onChange={(e) => setColors(Number(e.target.value))}
                  className="brutalist-slider"
                />
              </div>
            )}

            <div className="control-group">
              <label>SUAVIZADO INICIAL (BLUR): {blurRadius}</label>
              <input 
                type="range" min="0" max="5" step="1"
                value={blurRadius} onChange={(e) => setBlurRadius(Number(e.target.value))}
                className="brutalist-slider"
              />
            </div>

            <div className="control-group">
              <label>TOLERANCIA LÍNEAS RECTAS: {ltres}</label>
              <input 
                type="range" min="0.1" max="5" step="0.1"
                value={ltres} onChange={(e) => setLtres(Number(e.target.value))}
                className="brutalist-slider"
              />
            </div>

            <div className="control-group">
              <label>TOLERANCIA CURVAS: {qtres}</label>
              <input 
                type="range" min="0.1" max="5" step="0.1"
                value={qtres} onChange={(e) => setQtres(Number(e.target.value))}
                className="brutalist-slider"
              />
            </div>

            <div className="control-group">
              <label>ELIMINAR RUIDO (PÍXELES): {pathomit}</label>
              <input 
                type="range" min="0" max="64" step="1"
                value={pathomit} onChange={(e) => setPathomit(Number(e.target.value))}
                className="brutalist-slider"
              />
            </div>

            <button className="btn-primary" onClick={handleVectorize} disabled={isProcessing} style={{ marginTop: '1rem', width: '100%' }}>
              {isProcessing ? <Loader2 className="spinner" /> : 'TRAZAR A SVG'}
            </button>
            <button className="btn-secondary" onClick={resetState} style={{ marginTop: '0.5rem', width: '100%' }}>
              CANCELAR
            </button>
          </div>

          <div className="preview-area">
            {!svgContent ? (
              <div className="preview-box">
                <img src={previewUrl} alt="Original" style={{ maxWidth: '100%', maxHeight: '60vh', objectFit: 'contain' }}/>
                {isProcessing && (
                  <div className="loading-overlay">
                    <Loader2 className="spinner" size={48} />
                    <p>CALCULANDO VECTORES...</p>
                  </div>
                )}
              </div>
            ) : (
              <div className="preview-box svg-result">
                <div 
                  dangerouslySetInnerHTML={{ __html: svgContent }} 
                  style={{ width: '100%', height: '60vh', display: 'flex', justifyContent: 'center', alignItems: 'center' }}
                />
                <button className="btn-primary" onClick={handleDownload} style={{ marginTop: '1rem', width: '100%' }}>
                  <Download size={20} /> DESCARGAR SVG
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
