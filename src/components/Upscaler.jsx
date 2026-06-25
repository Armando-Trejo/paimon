import React, { useState, useRef, useEffect, useCallback } from 'react';
import { Upload, Download, Settings2, Trash2, Loader2, AlertTriangle, Columns2 } from 'lucide-react';
import { downloadAndSaveFile, compressImageIfNeeded } from '../utils/downloadHelper';
import Upscaler from 'upscaler';
import esrganThick from '@upscalerjs/esrgan-thick/4x';
import defaultModel from '@upscalerjs/default-model';

const STATS_KEY = 'paimon_stats_count';

function humanizePx(w, h) {
  if (!w || !h) return '';
  return `${w.toLocaleString()} × ${h.toLocaleString()} px`;
}

const MODELS = [
  {
    id: 'default',
    label: 'Rápido (2×)',
    desc: 'ESRGAN ligero — ideal para móvil y fotos pequeñas',
    badge: 'badge-fast',
    badgeLabel: '~5 MB',
    scale: 2,
  },
  {
    id: 'thick',
    label: 'ESRGAN Detallado (4×)',
    desc: 'ESRGAN Thick — recupera texturas reales (requiere GPU)',
    badge: 'badge-ai',
    badgeLabel: '~64 MB',
    scale: 4,
  },
  {
    id: 'swin2sr',
    label: 'Swin2SR IA (2×)',
    desc: 'Transformer — mejor calidad general, procesado offline',
    badge: 'badge-wasm',
    badgeLabel: '~50 MB',
    scale: 2,
  },
  {
    id: 'swin2sr-4x',
    label: 'Swin2SR Real (4×)',
    desc: 'Transformer 4× real-world — ideal para fotos complejas',
    badge: 'badge-ai',
    badgeLabel: '~80 MB',
    scale: 4,
  },
];

export default function AIUpscaler() {
  const [file, setFile]               = useState(null);
  const [previewUrl, setPreviewUrl]   = useState(null);
  const [resultUrl, setResultUrl]     = useState(null);
  const [selectedModel, setSelectedModel] = useState('default');
  const [isDragOver, setIsDragOver]   = useState(false);
  const [showComparison, setShowComparison] = useState(false);

  const [origDims, setOrigDims]       = useState(null);  // { w, h }
  const [resultDims, setResultDims]   = useState(null);

  const [isProcessing, setIsProcessing] = useState(false);
  const [progressPercent, setProgressPercent] = useState(0);
  const [progressText, setProgressText] = useState('');
  const [error, setError]             = useState(null);

  const fileInputRef   = useRef(null);
  const upscalerRef    = useRef(null);
  const compareWrapRef = useRef(null);
  const isDragging     = useRef(false);
  const [comparePos, setComparePos] = useState(50);

  // Init UpscalerJS for non-swin2sr models
  useEffect(() => {
    if (selectedModel === 'swin2sr') return;
    if (upscalerRef.current) upscalerRef.current.dispose();
    upscalerRef.current = new Upscaler({
      model: selectedModel === 'thick' ? esrganThick : defaultModel,
    });
    return () => { if (upscalerRef.current) upscalerRef.current.dispose(); };
  }, [selectedModel]);

  const handleFile = async (selectedFile) => {
    if (selectedFile && selectedFile.type.startsWith('image/')) {
      setFile(selectedFile);
      const url = URL.createObjectURL(selectedFile);
      setPreviewUrl(url);
      setResultUrl(null);
      setResultDims(null);
      setShowComparison(false);
      setError(null);
      // Get dimensions
      const img = new Image();
      img.onload = () => setOrigDims({ w: img.naturalWidth, h: img.naturalHeight });
      img.src = url;
    } else {
      setError('FORMATO INVÁLIDO. SOLO JPG, PNG O WEBP.');
    }
  };

  const handleUpscale = async () => {
    if (!previewUrl) return;
    setIsProcessing(true);
    setResultUrl(null);
    setProgressPercent(0);
    setProgressText('Cargando modelo IA...');
    setError(null);

    try {
      const currentModel = MODELS.find(m => m.id === selectedModel);
      const isSwin = selectedModel === 'swin2sr' || selectedModel === 'swin2sr-4x';

      // Auto-compress large images before Swin2SR (avoids OOM on mobile)
      let processUrl = previewUrl;
      if (isSwin) {
        const swinMaxSide = selectedModel === 'swin2sr-4x' ? 512 : 640;
        processUrl = await compressImageIfNeeded(previewUrl, swinMaxSide, 0.90);
      }

      if (isSwin) {
        // Swin2SR via @huggingface/transformers
        const hfModel = selectedModel === 'swin2sr-4x'
          ? 'caidas/swin2SR-realworld-sr-x4-64'
          : 'Xenova/swin2SR-lightweight-x2-64';

        setProgressText('Descargando Swin2SR (primera vez puede tardar)...');
        const { pipeline } = await import('@huggingface/transformers');

        setProgressText('Inicializando modelo Transformer...');
        const upscalerPipeline = await pipeline(
          'image-to-image',
          hfModel,
          { progress_callback: (p) => {
            if (p.status === 'downloading') {
              const pct = p.total ? Math.round((p.loaded / p.total) * 100) : 0;
              setProgressPercent(pct);
              setProgressText(`Descargando modelo: ${pct}%`);
            }
          }}
        );

        setProgressText('Aumentando resolución...');
        setProgressPercent(50);
        const result = await upscalerPipeline(processUrl);

        // Convert RawImage to data URL via canvas
        const canvas = document.createElement('canvas');
        canvas.width  = result.width;
        canvas.height = result.height;
        const ctx = canvas.getContext('2d');

        // result.data is Uint8ClampedArray (RGBA) if available, else use toCanvas
        if (result.toCanvas) {
          const c = await result.toCanvas();
          ctx.drawImage(c, 0, 0);
        } else if (result.data && result.width && result.height) {
          const imgData = new ImageData(
            result.data instanceof Uint8ClampedArray ? result.data : new Uint8ClampedArray(result.data),
            result.width,
            result.height
          );
          ctx.putImageData(imgData, 0, 0);
        }

        const dataUrl = canvas.toDataURL('image/png');
        setResultUrl(dataUrl);
        setResultDims({ w: result.width, h: result.height });
        setProgressPercent(100);
      } else if (isSwin) {
        // handled above
      } else {
        // UpscalerJS (ESRGAN)
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.src = previewUrl;
        await new Promise(r => { img.onload = r; });

        setProgressText('Reconstruyendo píxeles...');

        const upscaled = await upscalerRef.current.upscale(img, {
          output: 'base64',
          patchSize: 32,
          padding: 2,
          progress: (pct) => {
            const p = Math.round(pct * 100);
            setProgressPercent(p);
            setProgressText(`Aumentando resolución... ${p}%`);
          },
        });

        // Get dimensions from result
        const resImg = new Image();
        resImg.onload = () => setResultDims({ w: resImg.naturalWidth, h: resImg.naturalHeight });
        resImg.src = upscaled;

        setResultUrl(upscaled);
      }

      setIsProcessing(false);
      setShowComparison(true);
      // Stats
      const prev = parseInt(localStorage.getItem(STATS_KEY) || '0', 10);
      localStorage.setItem(STATS_KEY, String(prev + 1));
    } catch (err) {
      console.error(err);
      setError(`Error: ${err.message || 'La imagen puede ser demasiado grande. Prueba el modelo Rápido o una imagen más pequeña.'}`);
      setIsProcessing(false);
      setProgressText('');
    }
  };

  const handleDownload = () => {
    if (!resultUrl) return;
    downloadAndSaveFile(resultUrl, 'paimon-upscaled.png', 'image/png');
  };

  const resetState = () => {
    setFile(null); setPreviewUrl(null); setResultUrl(null);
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

  const currentModelInfo = MODELS.find(m => m.id === selectedModel);

  return (
    <div className="tool-workspace">
      <div className="tool-workspace-header">
        <h2>AI UPSCALER</h2>
        <p>Aumenta resolución con ESRGAN y Swin2SR Transformer. 100% local y privado.</p>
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
          {/* Controls */}
          <div className="controls-sidebar brutalist-card">
            <h3><Settings2 size={16} /> MODELO</h3>

            <div className="model-selector">
              {MODELS.map(m => (
                <div
                  key={m.id}
                  className={`model-option${selectedModel === m.id ? ' active' : ''}`}
                  onClick={() => !isProcessing && setSelectedModel(m.id)}
                  style={{ cursor: isProcessing ? 'not-allowed' : 'pointer', opacity: isProcessing ? 0.6 : 1 }}
                >
                  <div className="model-option-radio" />
                  <div className="model-option-info">
                    <div className="model-option-name">
                      {m.label}
                      <span className={`badge ${m.badge}`} style={{ fontSize: '0.58rem' }}>{m.badgeLabel}</span>
                    </div>
                    <div className="model-option-desc">{m.desc}</div>
                  </div>
                </div>
              ))}
            </div>

            {/* Resolution info */}
            {origDims && (
              <div className="image-info-bar" style={{ flexDirection: 'column', gap: '0.3rem', marginBottom: 0 }}>
                <div className="image-info-item">
                  <span>Original: <strong>{humanizePx(origDims.w, origDims.h)}</strong></span>
                </div>
                {resultDims ? (
                  <div className="image-info-item" style={{ color: 'var(--c-accent-2)' }}>
                    <span>Resultado: <strong>{humanizePx(resultDims.w, resultDims.h)}</strong> ({currentModelInfo?.scale}×)</span>
                  </div>
                ) : (
                  <div className="image-info-item">
                    <span style={{ color: 'var(--c-text-3)' }}>
                      Estimado: ~{humanizePx(origDims.w * (currentModelInfo?.scale || 2), origDims.h * (currentModelInfo?.scale || 2))} ({currentModelInfo?.scale}×)
                    </span>
                  </div>
                )}
              </div>
            )}

            <button className="btn-primary btn-accent-blue" onClick={handleUpscale}
              disabled={isProcessing}>
              {isProcessing
                ? <><Loader2 className="spinner" size={16} /> Procesando...</>
                : 'ESCALAR CON IA'}
            </button>
            <button className="btn-secondary" onClick={resetState} disabled={isProcessing}>
              CANCELAR
            </button>

            {isProcessing && (
              <div style={{ marginTop: '0.5rem' }}>
                <div style={{ fontSize: '0.74rem', color: 'var(--c-accent-2)', marginBottom: '0.4rem', fontWeight: 600 }}>
                  {progressText}
                </div>
                <div className="progress-bar">
                  <div className="progress-fill" style={{ width: `${progressPercent}%` }} />
                </div>
              </div>
            )}

            {resultUrl && (
              <button className="btn-primary" onClick={handleDownload} style={{ marginTop: '0.25rem' }}>
                <Download size={16} /> DESCARGAR RESULTADO
              </button>
            )}

            {resultUrl && (
              <button
                className={`btn-secondary${showComparison ? ' active' : ''}`}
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
                    style={{ width: compareWrapRef.current?.clientWidth || 300 }} />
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
    </div>
  );
}
