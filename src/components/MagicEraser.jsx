import React, { useState, useRef, useEffect, useCallback } from 'react';
import { Upload, Download, Trash2, Eraser, Brush, Undo2, Redo2, Loader2, AlertTriangle, Zap, Columns2 } from 'lucide-react';
import { downloadAndSaveFile, compressImageIfNeeded } from '../utils/downloadHelper';

const STATS_KEY = 'paimon_stats_count';

// ─── Progress phase labels ────────────────────────────────────────────────────
function getProgressPhase(pct) {
  if (pct < 10) return 'Iniciando modelo IA…';
  if (pct < 35) return 'Descargando modelo (solo la primera vez)…';
  if (pct < 55) return 'Analizando imagen…';
  if (pct < 75) return 'Detectando sujeto…';
  if (pct < 92) return 'Refinando bordes…';
  return 'Finalizando…';
}

// ─── Model options ────────────────────────────────────────────────────────────
const MODELS = [
  {
    id: 'fast',
    label: 'Rápido',
    desc: 'RMBG-1.4 ONNX — ideal para móvil, muy rápido',
    badgeLabel: '~30 MB',
    badgeCls: 'badge-fast',
    hfModel: 'briaai/RMBG-1.4',
  },
  {
    id: 'quality',
    label: 'Alta Calidad',
    desc: 'ISNet FP16 — mejor detalle en pelo y bordes finos',
    badgeLabel: '~80 MB',
    badgeCls: 'badge-ai',
    hfModel: null, // uses @imgly/background-removal
  },
];

// ─── Component ────────────────────────────────────────────────────────────────
export default function MagicEraser() {
  const [file, setFile]                       = useState(null);
  const [previewUrl, setPreviewUrl]           = useState(null);
  const [isProcessing, setIsProcessing]       = useState(false);
  const [isEditing, setIsEditing]             = useState(false);
  const [progressPercent, setProgressPercent] = useState(0);
  const [error, setError]                     = useState(null);
  const [modelId, setModelId]                 = useState('fast');
  const [showComparison, setShowComparison]   = useState(false);
  const [isDragOver, setIsDragOver]           = useState(false);

  const [brushMode, setBrushMode] = useState('erase');
  const [brushSize, setBrushSize] = useState(30);
  const [history, setHistory]     = useState([]);
  const [historyStep, setHistoryStep] = useState(-1);
  const [brushPos, setBrushPos]   = useState({ x: 0, y: 0, visible: false });
  const [comparePos, setComparePos] = useState(50);
  const isDraggingCompare = useRef(false);

  const fileInputRef      = useRef(null);
  const canvasRef         = useRef(null);
  const originalImageRef  = useRef(null);
  const bgRemovedImageRef = useRef(null);
  const bgRemovedUrl      = useRef(null);
  const isDrawing         = useRef(false);
  const lastPos           = useRef({ x: 0, y: 0 });
  const compareWrapRef    = useRef(null);

  // ── File handler ────────────────────────────────────────────────────────────
  const handleFile = (selected) => {
    if (!selected?.type.startsWith('image/')) {
      setError('FORMATO INVÁLIDO. SOLO JPG, PNG O WEBP.');
      return;
    }
    const url = URL.createObjectURL(selected);
    setFile(selected);
    setPreviewUrl(url);
    setIsEditing(false);
    setShowComparison(false);
    setError(null);
    const img = new Image();
    img.src = url;
    originalImageRef.current = img;
  };

  // ── Init canvas when editing starts ─────────────────────────────────────────
  useEffect(() => {
    if (isEditing && bgRemovedImageRef.current && canvasRef.current) {
      initCanvas(bgRemovedImageRef.current);
    }
  }, [isEditing]);

  // ── Process image with selected model ───────────────────────────────────────
  const handleRemoveBackground = async () => {
    if (!file) return;
    setIsProcessing(true);
    setError(null);
    setProgressPercent(0);

    try {
      const selectedModel = MODELS.find(m => m.id === modelId);

      // Auto-compress large images (>3MB or >1800px) before processing
      let sourceUrl = previewUrl;
      if (file.size > 2.5 * 1024 * 1024) {
        setProgressPercent(5);
        sourceUrl = await compressImageIfNeeded(previewUrl, 1200, 0.88);
      }

      let resultBlob;

      if (selectedModel.id === 'fast') {
        // ── RMBG-1.4 via @huggingface/transformers ──────────────────────────
        setProgressPercent(10);
        const { AutoModel, AutoProcessor, RawImage } = await import('@huggingface/transformers');

        setProgressPercent(20);
        const model = await AutoModel.from_pretrained('briaai/RMBG-1.4', {
          config: { model_type: 'custom' },
          progress_callback: (p) => {
            if (p.status === 'downloading') {
              const pct = p.total ? Math.round((p.loaded / p.total) * 100) : 0;
              setProgressPercent(20 + Math.round(pct * 0.4)); // 20→60
            }
          },
        });
        const processor = await AutoProcessor.from_pretrained('briaai/RMBG-1.4');

        setProgressPercent(65);
        const rawImage = await RawImage.fromURL(sourceUrl);

        setProgressPercent(72);
        const { pixel_values } = await processor(rawImage);

        setProgressPercent(78);
        const { output } = await model({ input: pixel_values });

        // Apply mask to create transparent PNG
        setProgressPercent(88);
        const maskData = await output[0].toImageData({ targetSize: { width: rawImage.width, height: rawImage.height } });

        const canvas  = document.createElement('canvas');
        canvas.width  = rawImage.width;
        canvas.height = rawImage.height;
        const ctx = canvas.getContext('2d');

        // Draw original
        const origImg = new Image();
        await new Promise(r => { origImg.onload = r; origImg.src = sourceUrl; });
        ctx.drawImage(origImg, 0, 0, canvas.width, canvas.height);

        // Apply alpha from mask
        const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const maskArr = maskData.data;
        for (let i = 0; i < imgData.data.length; i += 4) {
          // mask is grayscale — use red channel as alpha
          imgData.data[i + 3] = maskArr[i];
        }
        ctx.putImageData(imgData, 0, 0);

        resultBlob = await new Promise(r => canvas.toBlob(r, 'image/png'));

      } else {
        // ── ISNet via @imgly/background-removal ─────────────────────────────
        const module = await import('@imgly/background-removal');
        const removeBg = module.removeBackground || module.default;

        resultBlob = await removeBg(file, {
          model: 'isnet_fp16',
          progress: (key, current, total) => {
            const pct = total ? Math.round((current / total) * 100) : 0;
            setProgressPercent(10 + Math.round(pct * 0.88));
          },
        });
      }

      const url = URL.createObjectURL(resultBlob);
      bgRemovedUrl.current = url;

      const img = new Image();
      img.onload = () => {
        bgRemovedImageRef.current = img;
        setIsProcessing(false);
        setIsEditing(true);
        setProgressPercent(100);
        // Increment stat counter
        const prev = parseInt(localStorage.getItem(STATS_KEY) || '0', 10);
        localStorage.setItem(STATS_KEY, String(prev + 1));
      };
      img.src = url;

    } catch (err) {
      console.error('BG removal error:', err);
      setError(`Error: ${err.message || 'Verifica tu conexión e intenta de nuevo.'}`);
      setIsProcessing(false);
      setProgressPercent(0);
    }
  };

  // ── Canvas ─────────────────────────────────────────────────────────────────
  const initCanvas = (bgImg) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    canvas.width  = bgImg.width;
    canvas.height = bgImg.height;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bgImg, 0, 0);
    const initial = canvas.toDataURL('image/png');
    setHistory([initial]);
    setHistoryStep(0);
  };

  const saveHistoryState = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const cur  = canvas.toDataURL('image/png');
    const hist = history.slice(0, historyStep + 1);
    hist.push(cur);
    setHistory(hist);
    setHistoryStep(hist.length - 1);
  };

  const restoreCanvasState = (dataUrl) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const img = new Image();
    img.onload = () => {
      ctx.save();
      ctx.globalCompositeOperation = 'source-over';
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0);
      ctx.restore();
    };
    img.src = dataUrl;
  };

  const handleUndo = useCallback(() => {
    if (historyStep > 0) {
      const s = historyStep - 1;
      restoreCanvasState(history[s]);
      setHistoryStep(s);
    }
  }, [historyStep, history]);

  const handleRedo = useCallback(() => {
    if (historyStep < history.length - 1) {
      const s = historyStep + 1;
      restoreCanvasState(history[s]);
      setHistoryStep(s);
    }
  }, [historyStep, history]);

  // Keyboard shortcuts
  useEffect(() => {
    const onKey = (e) => {
      if (!isEditing) return;
      if ((e.ctrlKey || e.metaKey) && e.key === 'z') { e.preventDefault(); handleUndo(); }
      if ((e.ctrlKey || e.metaKey) && e.key === 'y') { e.preventDefault(); handleRedo(); }
      if (e.key === 'e' || e.key === 'E') setBrushMode('erase');
      if (e.key === 'r' || e.key === 'R') setBrushMode('restore');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isEditing, handleUndo, handleRedo]);

  // ── Drawing ────────────────────────────────────────────────────────────────
  const getCanvasPos = (e) => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect   = canvas.getBoundingClientRect();
    const scaleX = canvas.width  / rect.width;
    const scaleY = canvas.height / rect.height;
    const cx = e.touches?.[0]?.clientX ?? e.clientX;
    const cy = e.touches?.[0]?.clientY ?? e.clientY;
    return { x: (cx - rect.left) * scaleX, y: (cy - rect.top) * scaleY };
  };

  const startDrawing = (e) => {
    e.preventDefault();
    isDrawing.current = true;
    lastPos.current = getCanvasPos(e);
  };

  const draw = (e) => {
    e.preventDefault();
    const cx = e.touches?.[0]?.clientX ?? e.clientX;
    const cy = e.touches?.[0]?.clientY ?? e.clientY;
    setBrushPos({ x: cx, y: cy, visible: true });

    if (!isDrawing.current || !canvasRef.current) return;
    const curPos = getCanvasPos(e);
    const ctx = canvasRef.current.getContext('2d', { willReadFrequently: true });
    ctx.lineCap  = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = brushSize;

    if (brushMode === 'erase') {
      ctx.globalCompositeOperation = 'destination-out';
      ctx.beginPath();
      ctx.moveTo(lastPos.current.x, lastPos.current.y);
      ctx.lineTo(curPos.x, curPos.y);
      ctx.stroke();
    } else {
      ctx.globalCompositeOperation = 'source-over';
      const dist  = Math.hypot(curPos.x - lastPos.current.x, curPos.y - lastPos.current.y);
      const angle = Math.atan2(curPos.y - lastPos.current.y, curPos.x - lastPos.current.x);
      for (let i = 0; i < dist; i += 4) {
        const x = lastPos.current.x + Math.cos(angle) * i;
        const y = lastPos.current.y + Math.sin(angle) * i;
        ctx.save();
        ctx.beginPath();
        ctx.arc(x, y, brushSize / 2, 0, Math.PI * 2);
        ctx.clip();
        if (originalImageRef.current) ctx.drawImage(originalImageRef.current, 0, 0, canvasRef.current.width, canvasRef.current.height);
        ctx.restore();
      }
    }
    lastPos.current = curPos;
  };

  const stopDrawing = () => {
    if (isDrawing.current) saveHistoryState();
    isDrawing.current = false;
  };

  // ── Comparison slider ──────────────────────────────────────────────────────
  const onCompareDrag = useCallback((e) => {
    if (!isDraggingCompare.current || !compareWrapRef.current) return;
    const rect = compareWrapRef.current.getBoundingClientRect();
    const cx   = e.touches?.[0]?.clientX ?? e.clientX;
    const pct  = Math.max(0, Math.min(100, ((cx - rect.left) / rect.width) * 100));
    setComparePos(pct);
  }, []);

  useEffect(() => {
    const up = () => { isDraggingCompare.current = false; };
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

  const resetState = () => {
    setFile(null); setPreviewUrl(null);
    setIsEditing(false); setShowComparison(false);
    setError(null); setHistory([]); setHistoryStep(-1);
    setBrushPos({ x: 0, y: 0, visible: false });
    bgRemovedUrl.current = null;
    bgRemovedImageRef.current = null;
  };

  const handleDownload = () => {
    if (!canvasRef.current) return;
    downloadAndSaveFile(canvasRef.current.toDataURL('image/png'), 'paimon-cutout.png', 'image/png');
  };

  const progressPhase = getProgressPhase(progressPercent);

  // ── Render ─────────────────────────────────────────────────────────────────
  return (
    <div className="tool-workspace">
      {/* Brush cursor indicator */}
      {isEditing && brushPos.visible && (
        <div
          className="brush-indicator"
          style={{
            left: brushPos.x,
            top:  brushPos.y,
            width:  brushSize,
            height: brushSize,
            borderColor: brushMode === 'erase' ? 'var(--c-eraser)' : 'var(--c-converter)',
          }}
        />
      )}

      <div className="tool-workspace-header">
        <h2>MAGIC ERASER</h2>
        <p>Elimina fondos con IA. Perfecciona bordes manualmente.</p>
      </div>

      {/* Upload */}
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
        <div className="error-banner">
          <AlertTriangle size={18} />{error}
        </div>
      )}

      {/* Preview + model selector */}
      {file && !isEditing && (
        <div className="preview-container">
          <img src={previewUrl} alt="Vista previa" className="image-preview" />

          {isProcessing ? (
            <div className="loading-state">
              <Loader2 className="spinner" size={44} />
              <div>PROCESANDO IA</div>
              <div className="loading-phase">{progressPhase}</div>
              <div className="progress-bar" style={{ width: '100%', maxWidth: 300 }}>
                <div className="progress-fill" style={{ width: `${progressPercent}%` }} />
              </div>
              <div style={{ fontSize: '0.72rem', color: 'var(--c-text-3)' }}>{progressPercent}%</div>
            </div>
          ) : (
            <>
              {/* Model Selector */}
              <div className="control-group">
                <label className="control-label">MODELO DE IA</label>
                <div className="model-selector">
                  {MODELS.map((m) => (
                    <div
                      key={m.id}
                      className={`model-option${modelId === m.id ? ' active' : ''}`}
                      onClick={() => setModelId(m.id)}
                    >
                      <div className="model-option-radio" />
                      <div className="model-option-info">
                        <div className="model-option-name">
                          {m.label}
                          <span className={`badge ${m.badgeCls}`} style={{ fontSize: '0.58rem' }}>{m.badgeLabel}</span>
                        </div>
                        <div className="model-option-desc">{m.desc}</div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="action-buttons">
                <button className="btn-primary btn-accent-rose" onClick={handleRemoveBackground}>
                  <Zap size={18} /> ELIMINAR FONDO
                </button>
                <button className="btn-secondary" onClick={resetState}>
                  <Trash2 size={16} /> CANCELAR
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {/* Editor */}
      {isEditing && (
        <div className="editor-container">
          <div className="toolbar">
            <div className="tool-group">
              <button className={`btn-tool${brushMode === 'erase' ? ' active' : ''}`}
                onClick={() => setBrushMode('erase')} title="Borrar (E)">
                <Eraser size={18} />
              </button>
              <button className={`btn-tool${brushMode === 'restore' ? ' active' : ''}`}
                onClick={() => setBrushMode('restore')} title="Restaurar (R)">
                <Brush size={18} />
              </button>
            </div>

            <div className="tool-group">
              <span className="slider-label">Tamaño:</span>
              <input type="range" min="5" max="120" value={brushSize}
                onChange={(e) => setBrushSize(Number(e.target.value))}
                className="brush-slider" />
              <span className="slider-label">{brushSize}px</span>
            </div>

            <div className="tool-group">
              <button className="btn-tool" onClick={handleUndo}
                disabled={historyStep <= 0} title="Deshacer (Ctrl+Z)">
                <Undo2 size={18} />
              </button>
              <button className="btn-tool" onClick={handleRedo}
                disabled={historyStep >= history.length - 1} title="Rehacer (Ctrl+Y)">
                <Redo2 size={18} />
              </button>
              <button
                className={`btn-tool${showComparison ? ' active' : ''}`}
                onClick={() => setShowComparison(v => !v)}
                title="Comparar antes/después"
              >
                <Columns2 size={18} />
              </button>
            </div>

            <div className="action-group">
              <button className="btn-secondary" onClick={resetState}>Nuevo</button>
              <button className="btn-primary" onClick={handleDownload}>
                <Download size={16} /> Guardar
              </button>
            </div>
          </div>

          {showComparison ? (
            <div
              className="comparison-wrapper"
              ref={compareWrapRef}
              onMouseDown={() => { isDraggingCompare.current = true; }}
              onTouchStart={() => { isDraggingCompare.current = true; }}
              style={{ cursor: 'col-resize' }}
            >
              {bgRemovedUrl.current && (
                <img src={bgRemovedUrl.current} alt="Resultado" className="comparison-img" />
              )}
              <div className="comparison-clip" style={{ width: `${comparePos}%` }}>
                <img src={previewUrl} alt="Original"
                  style={{ width: compareWrapRef.current?.clientWidth || 300 }} />
              </div>
              <div className="comparison-handle" style={{ left: `${comparePos}%` }} />
              <span className="comparison-label comparison-label-before">Original</span>
              <span className="comparison-label comparison-label-after">Sin fondo</span>
            </div>
          ) : (
            <div
              className="canvas-wrapper"
              onMouseLeave={() => setBrushPos(p => ({ ...p, visible: false }))}
            >
              <canvas
                ref={canvasRef}
                onMouseDown={startDrawing}
                onMouseMove={draw}
                onMouseUp={stopDrawing}
                onMouseLeave={stopDrawing}
                onTouchStart={startDrawing}
                onTouchMove={draw}
                onTouchEnd={stopDrawing}
                className={`editing-canvas cursor-${brushMode}`}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
