import React, { useState, useRef } from 'react';
import { Upload, Download, Settings2, Trash2, Loader2, AlertTriangle, Layers } from 'lucide-react';
import { downloadAndSaveFile } from '../utils/downloadHelper';
import ImageTracer from 'imagetracerjs';

const STATS_KEY = 'paimon_stats_count';

const PRESETS = {
  logo: {
    label: 'Logo Simple',
    icon: '◼',
    colorMode: 'monochrome',
    colors: 2,
    blurRadius: 1,
    ltres: 0.5,
    qtres: 0.5,
    pathomit: 20,
  },
  illustration: {
    label: 'Ilustración',
    icon: '🎨',
    colorMode: 'color',
    colors: 16,
    blurRadius: 1,
    ltres: 1,
    qtres: 1,
    pathomit: 8,
  },
  photo: {
    label: 'Fotografía',
    icon: '📷',
    colorMode: 'color',
    colors: 48,
    blurRadius: 0,
    ltres: 0.5,
    qtres: 0.5,
    pathomit: 3,
  },
};

function getSvgStats(svgString) {
  if (!svgString) return null;
  const pathMatches = svgString.match(/<path/g) || [];
  const bytes = new Blob([svgString]).size;
  return {
    paths: pathMatches.length,
    size: bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`,
  };
}

function hexToRgba(hex) {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return { r, g, b, a: 255 };
}

export default function Vectorizer() {
  const [file, setFile]                 = useState(null);
  const [previewUrl, setPreviewUrl]     = useState(null);
  const [svgContent, setSvgContent]     = useState(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [error, setError]               = useState(null);
  const [isDragOver, setIsDragOver]     = useState(false);
  const [svgStats, setSvgStats]         = useState(null);

  // Controls
  const [colorMode, setColorMode]   = useState('color');
  const [monoColor, setMonoColor]   = useState('#000000');
  const [colors, setColors]         = useState(16);
  const [blurRadius, setBlurRadius] = useState(0);
  const [ltres, setLtres]           = useState(1);
  const [qtres, setQtres]           = useState(1);
  const [pathomit, setPathomit]     = useState(8);

  const fileInputRef = useRef(null);

  const handleFile = (selectedFile) => {
    if (selectedFile && selectedFile.type.startsWith('image/')) {
      setFile(selectedFile);
      setPreviewUrl(URL.createObjectURL(selectedFile));
      setSvgContent(null);
      setSvgStats(null);
      setError(null);
    } else {
      setError('FORMATO INVÁLIDO. SOLO JPG, PNG O WEBP.');
    }
  };

  const applyPreset = (key) => {
    const p = PRESETS[key];
    setColorMode(p.colorMode);
    setColors(p.colors);
    setBlurRadius(p.blurRadius);
    setLtres(p.ltres);
    setQtres(p.qtres);
    setPathomit(p.pathomit);
  };

  const handleVectorize = () => {
    if (!previewUrl) return;
    setIsProcessing(true);
    setSvgContent(null);
    setSvgStats(null);

    const options = {
      colors: colorMode === 'monochrome' ? 2 : colors,
      blurradius: blurRadius,
      ltres,
      qtres,
      pathomit,
      pal: colorMode === 'monochrome'
        ? [{ r: 255, g: 255, b: 255, a: 0 }, hexToRgba(monoColor)]
        : null,
    };

    try {
      ImageTracer.imageToSVG(
        previewUrl,
        (svgString) => {
          setSvgContent(svgString);
          setSvgStats(getSvgStats(svgString));
          setIsProcessing(false);
          // Stats counter
          const prev = parseInt(localStorage.getItem(STATS_KEY) || '0', 10);
          localStorage.setItem(STATS_KEY, String(prev + 1));
        },
        options
      );
    } catch (err) {
      console.error(err);
      setError('Error al vectorizar. Intenta con otra imagen o ajusta los parámetros.');
      setIsProcessing(false);
    }
  };

  const handleDownload = () => {
    if (!svgContent) return;
    const blob = new Blob([svgContent], { type: 'image/svg+xml' });
    const url  = URL.createObjectURL(blob);
    downloadAndSaveFile(url, 'paimon-vector.svg', 'image/svg+xml');
  };

  const resetState = () => {
    setFile(null); setPreviewUrl(null);
    setSvgContent(null); setSvgStats(null); setError(null);
  };

  return (
    <div className="tool-workspace">
      <div className="tool-workspace-header">
        <h2>VECTORIZER</h2>
        <p>Convierte imágenes a SVG escalable. Control fino de color, suavizado y ruido.</p>
      </div>

      {!file && (
        <div
          className={`upload-area${isDragOver ? ' drag-over' : ''}`}
          onClick={() => fileInputRef.current?.click()}
          onDragOver={(e) => { e.preventDefault(); setIsDragOver(true); }}
          onDragLeave={() => setIsDragOver(false)}
          onDrop={(e) => { e.preventDefault(); setIsDragOver(false); handleFile(e.dataTransfer.files[0]); }}
        >
          <input type="file" ref={fileInputRef} className="hidden-input" accept="image/*"
            onChange={(e) => handleFile(e.target.files[0])} />
          <div className="upload-content">
            <div className="upload-icon-wrapper"><Upload size={38} /></div>
            <p>SUBE TU IMAGEN AQUÍ</p>
            <p className="upload-hint">JPG, PNG, WEBP — arrastra o haz clic</p>
          </div>
        </div>
      )}

      {error && (
        <div className="error-banner"><AlertTriangle size={18} />{error}</div>
      )}

      {file && (
        <div className="vectorizer-layout">
          {/* Controls sidebar */}
          <div className="controls-sidebar brutalist-card">
            <h3><Settings2 size={16} /> CONTROLES</h3>

            {/* Presets */}
            <div className="control-group">
              <label>PRESETS</label>
              <div className="preset-buttons">
                {Object.entries(PRESETS).map(([key, p]) => (
                  <button key={key} className="preset-btn" onClick={() => applyPreset(key)}>
                    {p.icon} {p.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Mode */}
            <div className="control-group">
              <label>MODO DE COLOR</label>
              <select value={colorMode} onChange={(e) => setColorMode(e.target.value)} className="brutalist-input">
                <option value="color">Multicolor (Automático)</option>
                <option value="monochrome">A Una Tinta (Logos)</option>
              </select>
            </div>

            {colorMode === 'monochrome' && (
              <div className="control-group">
                <label>COLOR DE TINTA</label>
                <input type="color" value={monoColor}
                  onChange={(e) => setMonoColor(e.target.value)}
                  className="color-picker" />
              </div>
            )}

            {colorMode === 'color' && (
              <div className="control-group">
                <label>CANTIDAD DE COLORES <span>{colors}</span></label>
                <input type="range" min="2" max="64" value={colors}
                  onChange={(e) => setColors(Number(e.target.value))}
                  className="brutalist-slider" />
              </div>
            )}

            <div className="control-group">
              <label>SUAVIZADO (BLUR) <span>{blurRadius}</span></label>
              <input type="range" min="0" max="5" step="1" value={blurRadius}
                onChange={(e) => setBlurRadius(Number(e.target.value))}
                className="brutalist-slider" />
            </div>

            <div className="control-group">
              <label>TOLERANCIA LÍNEAS RECTAS <span>{ltres}</span></label>
              <input type="range" min="0.1" max="5" step="0.1" value={ltres}
                onChange={(e) => setLtres(Number(e.target.value))}
                className="brutalist-slider" />
            </div>

            <div className="control-group">
              <label>TOLERANCIA CURVAS <span>{qtres}</span></label>
              <input type="range" min="0.1" max="5" step="0.1" value={qtres}
                onChange={(e) => setQtres(Number(e.target.value))}
                className="brutalist-slider" />
            </div>

            <div className="control-group">
              <label>ELIMINAR RUIDO (PX) <span>{pathomit}</span></label>
              <input type="range" min="0" max="64" step="1" value={pathomit}
                onChange={(e) => setPathomit(Number(e.target.value))}
                className="brutalist-slider" />
            </div>

            <button className="btn-primary" onClick={handleVectorize}
              disabled={isProcessing} style={{ marginTop: '0.25rem' }}>
              {isProcessing
                ? <><Loader2 className="spinner" size={16} /> Vectorizando...</>
                : <><Layers size={16} /> TRAZAR A SVG</>}
            </button>
            <button className="btn-secondary" onClick={resetState}>CANCELAR</button>
          </div>

          {/* Preview area */}
          <div className="preview-area">
            {!svgContent ? (
              <div className="preview-box" style={{ position: 'relative' }}>
                <img src={previewUrl} alt="Original" />
                {isProcessing && (
                  <div className="loading-overlay">
                    <Loader2 className="spinner" size={44} />
                    <p>CALCULANDO VECTORES...</p>
                  </div>
                )}
              </div>
            ) : (
              <div>
                {/* Split view */}
                <div className="split-view">
                  <div className="split-view-panel">
                    <span className="split-view-label">Original</span>
                    <img src={previewUrl} alt="Original" />
                  </div>
                  <div className="split-view-panel">
                    <span className="split-view-label">Vector SVG</span>
                    <div
                      dangerouslySetInnerHTML={{ __html: svgContent }}
                      style={{ width: '100%', display: 'flex', justifyContent: 'center', alignItems: 'center' }}
                    />
                  </div>
                </div>

                {/* Stats */}
                {svgStats && (
                  <div className="svg-stats">
                    <div className="svg-stat">
                      <span className="svg-stat-value">{svgStats.paths}</span>
                      <span className="svg-stat-label">Paths SVG</span>
                    </div>
                    <div className="svg-stat">
                      <span className="svg-stat-value">{svgStats.size}</span>
                      <span className="svg-stat-label">Tamaño</span>
                    </div>
                    <div className="svg-stat">
                      <span className="svg-stat-value">{colorMode === 'monochrome' ? 1 : colors}</span>
                      <span className="svg-stat-label">Colores</span>
                    </div>
                  </div>
                )}

                <button className="btn-primary" onClick={handleDownload}
                  style={{ marginTop: '0.875rem', width: '100%' }}>
                  <Download size={17} /> DESCARGAR SVG
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
