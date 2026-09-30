import { useState, useRef, useEffect, useCallback } from 'react';
import { Download, Loader2, AlertTriangle, Layers, Sparkles, Square, Palette, Camera, SlidersHorizontal } from 'lucide-react';
import UploadArea from './UploadArea';
import Sheet from './Sheet';
import { useHandoff } from '../workspace/useHandoff';
import { downloadAndSaveFile } from '../utils/downloadHelper';
import { vectorizeImage, getSvgStats } from '../engine/vectorize';
import { analyzeImage, typeLabel } from '../engine/imageAnalysis';
import { isAbortError } from '../engine/abort';

const STATS_KEY = 'paimon_stats_count';

/* Por encima de esto, re-trazar al mover un control se nota como un tirón, así
   que se pide a mano. Es ~2 frames de margen sobre los 153 ms que cuesta un
   logo grande. */
const LIVE_RETRACE_MS = 350;

const PRESETS = {
  logo: {
    label: 'Logo',
    Icon: Square,
    // Un logo suele tener pocos colores planos: posterizar poco conserva los
    // colores de marca y evita inventar tintas intermedias.
    colorMode: 'color',
    colors: 6,
    smoothing: 1.0,    // esquinas redondeadas donde el trazo lo pide
    detail: 0.3,       // tolerancia holgada: menos puntos, curvas mas limpias
    despeckle: 4,      // se come el ruido de compresion del PNG
  },
  illustration: {
    label: 'Ilustración',
    Icon: Palette,
    colorMode: 'color',
    colors: 16,
    smoothing: 1.0,
    detail: 0.2,
    despeckle: 2,
  },
  photo: {
    label: 'Fotografía',
    Icon: Camera,
    // Vectorizar una foto siempre es estilizarla: mas niveles la acercan al
    // original a costa de peso, y por debajo de ~24 se ve como un cartel.
    colorMode: 'color',
    colors: 32,
    smoothing: 0.8,
    detail: 0.15,
    despeckle: 2,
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
  const [smoothing, setSmoothing]   = useState(1);
  const [detail, setDetail]         = useState(0.2);
  const [despeckle, setDespeckle]   = useState(2);
  const [sheetOpen, setSheetOpen]   = useState(false);
  /* Los ajustes han cambiado desde el trazado que se está viendo. */
  const [stale, setStale]           = useState(false);
  /* Lo que costó el último trazado. Decide si re-trazar solo al mover un
     control o pedirlo a mano: con un logo son ~50 ms y puede ser en vivo, con
     una foto a muchos niveles se va a segundo y medio y no. */
  const [lastCostMs, setLastCostMs] = useState(0);

  const abortRef     = useRef(null);   // cancela el trazado en curso

  const applyPreset = (key) => {
    const p = PRESETS[key];
    setColorMode(p.colorMode);
    setColors(p.colors);
    setSmoothing(p.smoothing);
    setDetail(p.detail);
    setDespeckle(p.despeckle);
  };

  /* Cualquier ajuste invalida el resultado que se está viendo. Se envuelven
     los setters en vez de vigilarlos con un efecto para que cargar una imagen
     nueva o aplicar un preset detectado no marquen como obsoleto algo que
     todavía no se ha trazado. */
  const tweak = (setter) => (value) => { setter(value); setStale(true); };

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
      /* La detección va más allá del preset: si el logo tiene una sola tinta
         con peso, arranca en monocromo con ESA tinta; si tiene varias, ajusta
         los niveles de posterización a los que la imagen usa de verdad, en
         lugar de un número fijo. */
      setColorMode(analysis.suggestedColorMode);
      setColors(analysis.suggestedColors);
      if (analysis.suggestedColorMode === 'monochrome') setMonoColor(analysis.dominantInk);
      setDetected({
        type: analysis.suggestedPreset,
        mode: analysis.suggestedColorMode,
        inks: analysis.inkCount,
      });
      setStale(false);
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
    setSvgStats(null);
    setError(null);
    setProgressText('Preparando imagen…');
    const startedAt = performance.now();

    try {
      const { svg } = await vectorizeImage(previewUrl, {
        colorMode,
        colors,
        monoColor,
        smoothing,
        detail,
        despeckle,
        signal,
        onProgress: (_pct, phase) => { if (!signal.aborted && phase) setProgressText(phase); },
      });

      if (signal.aborted) return;
      setSvgContent(svg);
      setSvgStats(getSvgStats(svg));
      setIsProcessing(false);
      setStale(false);
      setLastCostMs(Math.round(performance.now() - startedAt));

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

  /* Re-trazado en vivo cuando sale barato.
     Medido: un logo son 52 ms a 400px y 153 ms a 1600px — se puede mover un
     control y ver el resultado cambiar. Una foto a 32 niveles se va a 1,4 s y
     2,4 MB de SVG, y ahí mover un slider bloquearía la interfaz en cada tick.
     El umbral lo decide lo que costó el trazado anterior, no una suposición
     sobre el dispositivo. */
  const liveRetrace = svgContent && lastCostMs > 0 && lastCostMs <= LIVE_RETRACE_MS;

  /* `handleVectorize` se redefine en cada render (cierra sobre todos los
     ajustes); se lee por ref para que el efecto de abajo no se reprograme en
     cada pulsación. El ref se declara ANTES de usarse: al revés, el análisis
     de hooks no puede reconocerlo como ref. */
  const retraceRef = useRef(null);
  useEffect(() => { retraceRef.current = handleVectorize; });

  useEffect(() => {
    if (!stale || !liveRetrace || isProcessing) return;
    const t = setTimeout(() => { retraceRef.current?.(); }, 250);
    return () => clearTimeout(t);
  }, [stale, liveRetrace, isProcessing]);

  /* Si otra herramienta mandó aquí su resultado, se carga solo. */
  useHandoff(handleFile);

  return (
    <div className="tool-workspace">
      <div className="tool-workspace-header">
        <h2>Vectorizer</h2>
        <p>Convierte imágenes a SVG con curvas Bézier reales, editables en Illustrator o Figma.</p>
      </div>

      {!file && <UploadArea onFile={handleFile} />}

      {error && (
        <div className="error-banner"><AlertTriangle size={18} />{error}</div>
      )}

      {file && (
        <div className="tool-stage">
          {/* EL RESULTADO PRIMERO. Antes venian siete grupos de controles —
              562px en un movil— y la vista previa empezaba en y=741, o sea
              fuera de pantalla: se subia una imagen y no se veia, se trazaba y
              tampoco. Los controles finos se han ido a una hoja inferior. */}
          {!svgContent ? (
            <div className="preview-box stage-preview">
              <img src={previewUrl} alt="Original" />
              {isProcessing && (
                <div className="loading-overlay">
                  <Loader2 className="spinner" size={44} />
                  <p>{progressText || 'Calculando curvas…'}</p>
                </div>
              )}
            </div>
          ) : (
            <>
              <div className="split-view">
                <div className="split-view-panel">
                  <span className="split-view-label">Original</span>
                  <img src={previewUrl} alt="Original" />
                </div>
                <div className="split-view-panel">
                  <span className="split-view-label">Vector SVG</span>
                  <div className="svg-result" dangerouslySetInnerHTML={{ __html: svgContent }} />
                </div>
              </div>

              {svgStats && (
                <div className="svg-stats">
                  <div className="svg-stat">
                    <span className="svg-stat-value">{svgStats.curves}</span>
                    <span className="svg-stat-label">Curvas Bézier</span>
                  </div>
                  <div className="svg-stat">
                    <span className="svg-stat-value">{svgStats.paths}</span>
                    <span className="svg-stat-label">Paths</span>
                  </div>
                  <div className="svg-stat">
                    <span className="svg-stat-value">{svgStats.size}</span>
                    <span className="svg-stat-label">Tamaño</span>
                  </div>
                </div>
              )}
            </>
          )}

          {/* Lo unico que se toca a menudo: el preset. En una fila, bajo el
              resultado, para poder cambiarlo y volver a trazar viendo ambos. */}
          <div className="stage-controls">
            <div className="chip-group" role="radiogroup" aria-label="Preset">
              {Object.entries(PRESETS).map(([key, p]) => (
                <button
                  key={key}
                  type="button"
                  role="radio"
                  aria-checked={detected?.type === key}
                  className={`chip${detected?.type === key ? ' active' : ''}`}
                  onClick={() => { applyPreset(key); setDetected({ type: key }); setStale(true); }}
                >
                  <p.Icon size={13} /> {p.label}
                </button>
              ))}
            </div>
            <button
              className="btn-tool"
              onClick={() => setSheetOpen(true)}
              title="Ajustes de trazado"
              aria-label="Ajustes de trazado"
            >
              <SlidersHorizontal size={18} />
            </button>
          </div>

          {detected && (
            <p className="auto-detect-hint">
              <Sparkles size={13} />
              <span>
                Detectado: <strong>{typeLabel(detected.type)}</strong>
                {detected.mode === 'monochrome'
                  ? ' de una tinta'
                  : detected.inks ? ` · ${detected.inks} colores` : ''}
              </span>
            </p>
          )}
          {stale && !isProcessing && (
            <p className="stale-hint" aria-live="polite">
              {liveRetrace
                ? 'Actualizando el trazado…'
                : 'Ajustes cambiados — vuelve a trazar para verlos.'}
            </p>
          )}
        </div>
      )}

      {/* Ajustes finos: fuera del camino hasta que hacen falta. */}
      <Sheet open={sheetOpen} title="Ajustes de trazado" onClose={() => setSheetOpen(false)}>
        <div className="control-group">
          <label>Modo de color</label>
          <select value={colorMode} onChange={(e) => tweak(setColorMode)(e.target.value)} className="brutalist-input">
            <option value="color">Multicolor</option>
            <option value="monochrome">A una tinta (logos)</option>
          </select>
        </div>

        {colorMode === 'monochrome' ? (
          <div className="control-group">
            <label>Color de tinta</label>
            <input type="color" value={monoColor}
              onChange={(e) => tweak(setMonoColor)(e.target.value)} className="color-picker" />
          </div>
        ) : (
          <div className="control-group">
            <label>Niveles de color <span>{colors}</span></label>
            <input type="range" min="2" max="64" step="1" value={colors}
              onChange={(e) => tweak(setColors)(Number(e.target.value))} className="brutalist-slider" />
          </div>
        )}

        <div className="control-group">
          <label>Redondeo de esquinas <span>{smoothing.toFixed(2)}</span></label>
          <input type="range" min="0" max="1.334" step="0.02" value={smoothing}
            onChange={(e) => tweak(setSmoothing)(Number(e.target.value))} className="brutalist-slider" />
        </div>

        <div className="control-group">
          <label>Fidelidad al contorno <span>{detail.toFixed(2)}</span></label>
          <input type="range" min="0.05" max="2" step="0.05" value={detail}
            onChange={(e) => tweak(setDetail)(Number(e.target.value))} className="brutalist-slider" />
        </div>

        <div className="control-group">
          <label>Eliminar motas <span>{despeckle}</span></label>
          <input type="range" min="0" max="64" step="1" value={despeckle}
            onChange={(e) => tweak(setDespeckle)(Number(e.target.value))} className="brutalist-slider" />
        </div>
      </Sheet>

      {/* Acción principal en la zona del pulgar, no al final del scroll */}
      {file && (
        <div className="action-dock">
          {isProcessing ? (
            <button className="btn-primary" disabled>
              <Loader2 className="spinner" size={17} /> Vectorizando…
            </button>
          ) : !svgContent || stale ? (
            <button className="btn-primary" onClick={handleVectorize}>
              <Layers size={17} /> {svgContent ? 'Volver a trazar' : 'Trazar a SVG'}
            </button>
          ) : (
            <button className="btn-primary" onClick={handleDownload}>
              <Download size={17} /> Descargar SVG
            </button>
          )}
          {/* Con un resultado obsoleto, descargar sigue disponible como acción
              secundaria: el SVG anterior sigue siendo válido. */}
          {svgContent && stale && !isProcessing && (
            <button className="btn-secondary" onClick={handleDownload} title="Descargar el trazado anterior">
              <Download size={16} />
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
