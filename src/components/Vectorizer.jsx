import { useState, useRef, useEffect, useCallback } from 'react';
import { Download, Loader2, AlertTriangle, Layers, Sparkles, Square, Palette, Camera } from 'lucide-react';
import UploadArea from './UploadArea';
import { useHandoff } from '../workspace/useHandoff';
import { downloadAndSaveFile } from '../utils/downloadHelper';
import { vectorizeImage, getSvgStats } from '../engine/vectorize';
import { analyzeImage, typeLabel } from '../engine/imageAnalysis';
import { isAbortError } from '../engine/abort';

const STATS_KEY = 'paimon_stats_count';

const PRESETS = {
  logo: {
    label: 'Logo Simple',
    Icon: Square,
    colorMode: 'monochrome',
    colors: 2,
    blurRadius: 1,
    ltres: 0.5,
    qtres: 0.5,
    pathomit: 20,
  },
  illustration: {
    label: 'Ilustración',
    Icon: Palette,
    colorMode: 'color',
    colors: 16,
    blurRadius: 1,
    ltres: 1,
    qtres: 1,
    pathomit: 8,
  },
  photo: {
    label: 'Fotografía',
    Icon: Camera,
    colorMode: 'color',
    colors: 48,
    blurRadius: 0,
    ltres: 0.5,
    qtres: 0.5,
    pathomit: 3,
  },
};

export default function Vectorizer() {
  const [file, setFile]                 = useState(null);
  const [previewUrl, setPreviewUrl]     = useState(null);
  const [svgContent, setSvgContent]     = useState(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [progressText, setProgressText] = useState('');
  const [error, setError]               = useState(null);
  const [svgStats, setSvgStats]         = useState(null);
  const [detected, setDetected]         = useState(null); // { type } auto-detección

  // Controls
  const [colorMode, setColorMode]   = useState('color');
  const [monoColor, setMonoColor]   = useState('#000000');
  const [colors, setColors]         = useState(16);
  const [blurRadius, setBlurRadius] = useState(0);
  const [ltres, setLtres]           = useState(1);
  const [qtres, setQtres]           = useState(1);
  const [pathomit, setPathomit]     = useState(8);

  const abortRef     = useRef(null);   // cancela el trazado en curso

  const applyPreset = (key) => {
    const p = PRESETS[key];
    setColorMode(p.colorMode);
    setColors(p.colors);
    setBlurRadius(p.blurRadius);
    setLtres(p.ltres);
    setQtres(p.qtres);
    setPathomit(p.pathomit);
  };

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
    if (!selectedFile || !selectedFile.type.startsWith('image/')) {
      setError('Ese archivo no es una imagen. Prueba con JPG, PNG o WEBP.');
      return;
    }
    revokePreview();
    const url = URL.createObjectURL(selectedFile);
    setFile(selectedFile);
    setPreviewUrl(url);
    setSvgContent(null);
    setSvgStats(null);
    setError(null);
    setDetected(null);

    // Detección automática del tipo → aplica el mejor preset.
    try {
      const analysis = await analyzeImage(url);
      applyPreset(analysis.suggestedPreset);
      setDetected({ type: analysis.suggestedPreset });
    } catch {
      /* si falla, se quedan los valores por defecto */
    }
  };

  const handleVectorize = async () => {
    if (!previewUrl) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const { signal } = controller;

    setIsProcessing(true);
    setSvgContent(null);
    setSvgStats(null);
    setError(null);
    setProgressText('Preparando imagen…');

    try {
      const { svg } = await vectorizeImage(previewUrl, {
        colorMode,
        colors,
        monoColor,
        blurRadius,
        ltres,
        qtres,
        pathomit,
        signal,
        onProgress: (_pct, phase) => { if (!signal.aborted && phase) setProgressText(phase); },
      });

      if (signal.aborted) return;
      setSvgContent(svg);
      setSvgStats(getSvgStats(svg));
      setIsProcessing(false);

      const prev = parseInt(localStorage.getItem(STATS_KEY) || '0', 10);
      localStorage.setItem(STATS_KEY, String(prev + 1));
    } catch (err) {
      // Cancelar no es un fallo: no se muestra banner de error.
      if (isAbortError(err) || signal.aborted) {
        setIsProcessing(false);
        setProgressText('');
        return;
      }
      console.error(err);
      setError('Error al vectorizar. Intenta con otra imagen o ajusta los parámetros.');
      setIsProcessing(false);
    }
  };

  /** Detiene el trazado en curso (termina el worker si hace falta). */
  const cancelProcessing = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setIsProcessing(false);
    setProgressText('');
  };

  const handleDownload = async () => {
    if (!svgContent) return;
    const blob = new Blob([svgContent], { type: 'image/svg+xml' });
    const url  = URL.createObjectURL(blob);
    try {
      await downloadAndSaveFile(url, 'paimon-vector.svg', 'image/svg+xml');
    } finally {
      URL.revokeObjectURL(url);
    }
  };

  const resetState = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    revokePreview();
    setFile(null);
    setSvgContent(null); setSvgStats(null); setError(null); setDetected(null);
  };

  /* Si otra herramienta mandó aquí su resultado, se carga solo. */
  useHandoff(handleFile);

  return (
    <div className="tool-workspace">
      <div className="tool-workspace-header">
        <h2>Vectorizer</h2>
        <p>Convierte imágenes a SVG escalable. Control fino de color, suavizado y ruido.</p>
      </div>

      {!file && <UploadArea onFile={handleFile} />}

      {error && (
        <div className="error-banner"><AlertTriangle size={18} />{error}</div>
      )}

      {file && (
        <div className="vectorizer-layout">
          {/* Controls sidebar */}
          <div className="controls-sidebar brutalist-card">
            
            {/* Auto-detección */}
            {detected && (
              <div className="auto-detect-hint" title="Preset aplicado automáticamente">
                <Sparkles size={13} />
                <span>Detectado: <strong>{typeLabel(detected.type)}</strong> — preset aplicado</span>
              </div>
            )}

            {/* Presets */}
            <div className="control-group">
              <label>Preset</label>
              <div className="preset-buttons">
                {Object.entries(PRESETS).map(([key, p]) => (
                  <button
                    key={key}
                    className={`preset-btn${detected?.type === key ? ' active' : ''}`}
                    onClick={() => { applyPreset(key); setDetected({ type: key }); }}
                  >
                    <p.Icon size={15} /> {p.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Mode */}
            <div className="control-group">
              <label>Modo de color</label>
              <select value={colorMode} onChange={(e) => setColorMode(e.target.value)} className="brutalist-input">
                <option value="color">Multicolor (automático)</option>
                <option value="monochrome">A una tinta (logos)</option>
              </select>
            </div>

            {colorMode === 'monochrome' && (
              <div className="control-group">
                <label>Color de tinta</label>
                <input type="color" value={monoColor}
                  onChange={(e) => setMonoColor(e.target.value)}
                  className="color-picker" />
              </div>
            )}

            {colorMode === 'color' && (
              <div className="control-group">
                <label>Cantidad de colores <span>{colors}</span></label>
                <input type="range" min="2" max="64" value={colors}
                  onChange={(e) => setColors(Number(e.target.value))}
                  className="brutalist-slider" />
              </div>
            )}

            <div className="control-group">
              <label>Suavizado <span>{blurRadius}</span></label>
              <input type="range" min="0" max="5" step="1" value={blurRadius}
                onChange={(e) => setBlurRadius(Number(e.target.value))}
                className="brutalist-slider" />
            </div>

            <div className="control-group">
              <label>Tolerancia · rectas <span>{ltres}</span></label>
              <input type="range" min="0.1" max="5" step="0.1" value={ltres}
                onChange={(e) => setLtres(Number(e.target.value))}
                className="brutalist-slider" />
            </div>

            <div className="control-group">
              <label>Tolerancia · curvas <span>{qtres}</span></label>
              <input type="range" min="0.1" max="5" step="0.1" value={qtres}
                onChange={(e) => setQtres(Number(e.target.value))}
                className="brutalist-slider" />
            </div>

            <div className="control-group">
              <label>Eliminar ruido <span>{pathomit}</span></label>
              <input type="range" min="0" max="64" step="1" value={pathomit}
                onChange={(e) => setPathomit(Number(e.target.value))}
                className="brutalist-slider" />
            </div>
          </div>

          {/* Preview area */}
          <div className="preview-area">
            {!svgContent ? (
              <div className="preview-box" style={{ position: 'relative' }}>
                <img src={previewUrl} alt="Original" />
                {isProcessing && (
                  <div className="loading-overlay">
                    <Loader2 className="spinner" size={44} />
                    <p>{progressText || 'Calculando vectores…'}</p>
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
              </div>
            )}
          </div>
        </div>
      )}

      {/* Acción principal en la zona del pulgar, no al final del scroll */}
      {file && (
        <div className="action-dock">
          {svgContent && !isProcessing ? (
            <button className="btn-primary" onClick={handleDownload}>
              <Download size={17} /> Descargar SVG
            </button>
          ) : (
            <button className="btn-primary" onClick={handleVectorize} disabled={isProcessing}>
              {isProcessing
                ? <><Loader2 className="spinner" size={17} /> Vectorizando…</>
                : <><Layers size={17} /> Trazar a SVG</>}
            </button>
          )}
          <button className="btn-secondary" onClick={isProcessing ? cancelProcessing : resetState}>
            Cancelar
          </button>
        </div>
      )}
    </div>
  );
}
