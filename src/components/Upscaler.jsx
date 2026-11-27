import { useState, useRef, useEffect, useCallback } from 'react';
import { Download, Loader2, AlertTriangle, Columns2, Zap, ArrowRight } from 'lucide-react';
import { downloadAndSaveFile } from '../utils/downloadHelper';
import { upscaleImage, UPSCALE_MODELS, getUpscaleBadgeLabels, plannedInputSize, disposeUpscalers } from '../engine/upscale';
import { isAbortError } from '../engine/abort';
import UploadArea from './UploadArea';
import ChipGroup from './ChipGroup';
import ChainNext from './ChainNext';
import ResultBurst from './ResultBurst';
import { useHandoff } from '../workspace/useHandoff';


function humanizePx(w, h) {
  if (!w || !h) return '';
  return `${w.toLocaleString()} × ${h.toLocaleString()} px`;
}

const MODELS = UPSCALE_MODELS;

export default function AIUpscaler() {
  const [file, setFile]               = useState(null);
  const [previewUrl, setPreviewUrl]   = useState(null);
  const [resultUrl, setResultUrl]     = useState(null);
  const [selectedModel, setSelectedModel] = useState('default');
  const [badgeLabels, setBadgeLabels] = useState({});
  const [burst, setBurst]             = useState(null);
  const [showComparison, setShowComparison] = useState(false);

  const [origDims, setOrigDims]       = useState(null);  // { w, h }
  const [resultDims, setResultDims]   = useState(null);

  const [isProcessing, setIsProcessing] = useState(false);
  const [progressPercent, setProgressPercent] = useState(0);
  const [progressText, setProgressText] = useState('');
  const [error, setError]             = useState(null);

  const compareWrapRef = useRef(null);
  const isDragging     = useRef(false);
  const abortRef       = useRef(null);   // cancela el procesado en curso
  const [comparePos, setComparePos] = useState(50);

  // Los object URLs se revocan al reemplazarlos y al desmontar: sin esto cada
  // imagen cargada quedaba retenida en memoria durante toda la sesión.
  const revokePreview = useCallback(() => {
    setPreviewUrl((prev) => {
      if (prev) { try { URL.revokeObjectURL(prev); } catch { /* noop */ } }
      return null;
    });
  }, []);

  useEffect(() => revokePreview, [revokePreview]);

  /* Pesos reales de descarga por modelo: dependen del backend de este
     dispositivo (WebGPU pide fp16, sin GPU baja variantes cuantizadas). */
  useEffect(() => {
    getUpscaleBadgeLabels().then(setBadgeLabels).catch(() => {});
  }, []);

  const handleFile = async (selectedFile) => {
    if (selectedFile && selectedFile.type.startsWith('image/')) {
      revokePreview();
      setFile(selectedFile);
      const url = URL.createObjectURL(selectedFile);
      setPreviewUrl(url);
      setResultUrl(null);
      setResultDims(null);
      setShowComparison(false);
      setError(null);
      const img = new Image();
      img.onload = () => setOrigDims({ w: img.naturalWidth, h: img.naturalHeight });
      img.src = url;
    } else {
      setError('Ese archivo no es una imagen. Prueba con JPG, PNG o WEBP.');
    }
  };

  const handleUpscale = async () => {
    if (!previewUrl) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const { signal } = controller;

    setIsProcessing(true);
    setResultUrl(null);
    setProgressPercent(0);
    setProgressText('Cargando modelo IA…');
    setError(null);

    try {
      const { url, width, height } = await upscaleImage(previewUrl, {
        modelId: selectedModel,
        signal,
        onProgress: (pct, phase) => {
          if (signal.aborted) return;
          if (typeof pct === 'number') setProgressPercent(pct);
          if (phase) setProgressText(phase);
        },
      });

      if (signal.aborted) return;
      setResultUrl(url);
      setResultDims({ w: width, h: height });
      setProgressPercent(100);
      setIsProcessing(false);
      setShowComparison(true);
      setBurst(MODELS.find((m) => m.id === selectedModel)?.scale || 2);

    } catch (err) {
      // Cancelar no es un fallo: no se muestra banner de error.
      if (isAbortError(err) || signal.aborted) {
        setIsProcessing(false);
        setProgressPercent(0);
        setProgressText('');
        return;
      }
      console.error(err);
      setError(`Error: ${err.message || 'La imagen puede ser demasiado grande. Prueba el modelo Rápido o una imagen más pequeña.'}`);
      setIsProcessing(false);
      setProgressText('');
    }
  };

  /** Detiene el procesado en curso (el botón antes solo reseteaba la UI). */
  const cancelProcessing = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setIsProcessing(false);
    setProgressPercent(0);
    setProgressText('');
  };

  const handleDownload = () => {
    if (!resultUrl) return;
    downloadAndSaveFile(resultUrl, 'paimon-upscaled.png', 'image/png');
  };

  const resetState = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    revokePreview();
    setFile(null); setResultUrl(null);
    setError(null); setProgressPercent(0); setOrigDims(null);
    setResultDims(null); setShowComparison(false);
  };

  // Comparison drag
  const onCompareDrag = useCallback((e) => {
    if (!isDragging.current || !compareWrapRef.current) return;
    const rect = compareWrapRef.current.getBoundingClientRect();
    const clientX = e.touches?.[0]?.clientX ?? e.clientX;
    const pct = Math.max(0, Math.min(100, ((clientX - rect.left) / rect.width) * 100));
    setComparePos(pct);
  }, []);

  useEffect(() => {
    const up = () => { isDragging.current = false; };
    window.addEventListener('mouseup', up);
    window.addEventListener('touchend', up);
    window.addEventListener('mousemove', onCompareDrag);
    window.addEventListener('touchmove', onCompareDrag, { passive: false });
    return () => {
      window.removeEventListener('mouseup', up);
      window.removeEventListener('touchend', up);
      window.removeEventListener('mousemove', onCompareDrag);
      window.removeEventListener('touchmove', onCompareDrag);
    };
  }, [onCompareDrag]);

  // El ancho del contenedor se mide con ResizeObserver. Leerlo desde el ref
  // durante el render devolvía `undefined` en el primer pintado (y se quedaba
  // en el fallback de 300 px), así que la imagen «antes» salía encogida.
  const [compareWidth, setCompareWidth] = useState(0);
  useEffect(() => {
    const el = compareWrapRef.current;
    if (!el || !showComparison) return;
    const ro = new ResizeObserver(([entry]) => setCompareWidth(entry.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, [showComparison]);

  useHandoff(handleFile);

  // Al salir, fuera el modelo de TensorFlow.js (ver MagicEraser).
  useEffect(() => () => { disposeUpscalers().catch(() => {}); }, []);

  const currentModelInfo = MODELS.find(m => m.id === selectedModel);

  const planned = origDims ? plannedInputSize(origDims.w, origDims.h, currentModelInfo?.scale || 2) : null;

  return (
    <div className="tool-workspace">
      <div className="tool-workspace-header">
        <h2>Aumentar resolución</h2>
        <p>Duplica la resolución con IA. El procesamiento se realiza en el dispositivo.</p>
      </div>

      {!file && <UploadArea onFile={handleFile} />}

      {error && (
        <div className="error-banner"><AlertTriangle size={18} />{error}</div>
      )}

      {file && (
        <div className="vectorizer-layout">
          {/* Controls */}
          <div className="controls-sidebar">
            {/* Chips en vez de lista vertical: cabe en una fila y deja la
                acción principal a la vista sin hacer scroll. */}
            <ChipGroup
              label="Modelo"
              value={selectedModel}
              onChange={(id) => !isProcessing && setSelectedModel(id)}
              options={MODELS.map(m => ({ id: m.id, label: m.label, meta: badgeLabels[m.id] }))}
            />
            <p style={{ fontSize: '0.76rem', color: 'var(--c-text-2)', marginTop: '-0.4rem' }}>
              {currentModelInfo?.desc}
            </p>

            {origDims && (
              <div className="image-info-bar">
                <div className="image-info-item">
                  <strong>{humanizePx(origDims.w, origDims.h)}</strong>
                </div>
                <ArrowRight size={13} />
                <div className="image-info-item" style={{ color: 'var(--c-accent-2)', fontWeight: 700 }}>
                  {resultDims
                    ? `${humanizePx(resultDims.w, resultDims.h)} (${currentModelInfo?.scale}×)`
                    : planned?.pointless
                      ? 'Ya tiene resolución de sobra'
                      : `≈ ${humanizePx(planned.w * (currentModelInfo?.scale || 2), planned.h * (currentModelInfo?.scale || 2))} (${currentModelInfo?.scale}×)`}
                </div>
              </div>
            )}
            {planned?.pointless && !resultDims ? (
              <p className="model-hidden-note">
                Tu foto ya tiene {humanizePx(origDims.w, origDims.h)}: más de lo que este
                escalador puede entregar en un teléfono (8 MP). No le hace falta. El
                Upscaler sirve para fotos pequeñas, de hasta unos 2 MP.
              </p>
            ) : planned?.reduced && !resultDims && (
              <p className="model-hidden-note">
                Tu foto ya es grande: se escala a partir de {humanizePx(planned.w, planned.h)} para
                que el teléfono no se quede sin memoria.
              </p>
            )}

            {isProcessing && (
              <div className="control-group" aria-live="polite">
                <span style={{ fontSize: '0.78rem', color: 'var(--c-accent-2)', fontWeight: 600 }}>
                  {progressText}
                </span>
                <div
                  className="progress-bar"
                  role="progressbar"
                  aria-valuenow={progressPercent}
                  aria-valuemin={0}
                  aria-valuemax={100}
                >
                  <div className="progress-fill" style={{ '--progress': progressPercent / 100 }} />
                </div>
              </div>
            )}

            {resultUrl && (
              <button
                className="btn-secondary"
                onClick={() => setShowComparison(v => !v)}
              >
                <Columns2 size={15} /> {showComparison ? 'Ver resultado' : 'Comparar antes/después'}
              </button>
            )}
          </div>

          {/* Preview */}
          <div className="preview-area">
            {showComparison && resultUrl ? (
              <div
                className="comparison-wrapper"
                ref={compareWrapRef}
                onMouseDown={() => { isDragging.current = true; }}
                onTouchStart={() => { isDragging.current = true; }}
              >
                <img src={resultUrl} alt="Resultado upscaled" className="comparison-img" />
                <div className="comparison-clip" style={{ width: `${comparePos}%` }}>
                  <img src={previewUrl} alt="Original"
                    style={{ width: compareWidth || '100%' }} />
                </div>
                <div className="comparison-handle" style={{ left: `${comparePos}%` }} />
                <span className="comparison-label comparison-label-before">Original</span>
                <span className="comparison-label comparison-label-after">Escalado</span>
              </div>
            ) : (
              <div className="preview-box">
                <img
                  src={resultUrl || previewUrl}
                  alt={resultUrl ? 'Imagen escalada' : 'Original'}
                />
              </div>
            )}
          </div>
        </div>
      )}

      {burst && (
        <ResultBurst
          accent="var(--c-upscaler-flat)"
          title="Resolución aumentada"
          stat={`${burst}×`}
          statLabel="más píxeles"
          onDone={() => setBurst(null)}
        />
      )}

      {/* Con el resultado en pantalla, encadenar es la alternativa natural a
          descargar: la imagen escalada suele ir después al recorte o al
          conversor, y antes eso obligaba a bajarla y volver a subirla. */}
      {resultUrl && !isProcessing && (
        <ChainNext
          from="upscaler"
          stepLabel={`Escalado ${currentModelInfo?.scale || 2}×`}
          getResult={() => ({
            dataUrl: resultUrl,
            name: 'paimon-upscaled.png',
            type: 'image/png',
          })}
        />
      )}

      {/* Acción principal en la zona del pulgar, no al final del scroll */}
      {file && (
        <div className="action-dock">
          {resultUrl && !isProcessing ? (
            <button className="btn-primary" onClick={handleDownload}>
              <Download size={17} /> Descargar resultado
            </button>
          ) : (
            <button className="btn-primary btn-accent-blue" onClick={handleUpscale} disabled={isProcessing || (planned?.pointless && !resultDims)}>
              {isProcessing
                ? <><Loader2 className="spinner" size={17} /> Procesando…</>
                : <><Zap size={17} /> Escalar con IA</>}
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
