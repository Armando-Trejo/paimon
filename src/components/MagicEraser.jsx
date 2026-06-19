import React, { useState, useRef, useEffect } from 'react';
import { Upload, Download, Trash2, Eraser, Brush, Undo2, Redo2, Loader2, AlertTriangle, ImageIcon, Zap } from 'lucide-react';
import { downloadAndSaveFile } from '../utils/downloadHelper';

export default function MagicEraser() {
  const [file, setFile] = useState(null);
  const [previewUrl, setPreviewUrl] = useState(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const [progressPercent, setProgressPercent] = useState(0);
  const [progressText, setProgressText] = useState('');
  const [error, setError] = useState(null);

  const [brushMode, setBrushMode] = useState('erase');
  const [brushSize, setBrushSize] = useState(30);

  const [history, setHistory] = useState([]);
  const [historyStep, setHistoryStep] = useState(-1);

  const fileInputRef = useRef(null);
  const canvasRef = useRef(null);
  const originalImageRef = useRef(null);
  const bgRemovedImageRef = useRef(null);
  
  const isDrawing = useRef(false);
  const lastPos = useRef({ x: 0, y: 0 });

  const handleFile = (selectedFile) => {
    if (selectedFile && selectedFile.type.startsWith('image/')) {
      setFile(selectedFile);
      const objUrl = URL.createObjectURL(selectedFile);
      setPreviewUrl(objUrl);
      setIsEditing(false);
      setError(null);
      
      const img = new Image();
      img.src = objUrl;
      originalImageRef.current = img;
    } else {
      setError('FORMATO INVÁLIDO. SOLO JPG, PNG O WEBP.');
    }
  };

  useEffect(() => {
    if (isEditing && bgRemovedImageRef.current && canvasRef.current) {
      initCanvas(bgRemovedImageRef.current);
    }
  }, [isEditing]);

  const handleRemoveBackground = async () => {
    if (!file) return;

    setIsProcessing(true);
    setError(null);
    setProgressText('INICIALIZANDO NEURONAS...');
    setProgressPercent(0);

    try {
      const module = await import('@imgly/background-removal');
      const removeBackgroundFn = module.removeBackground || module.default;

      const config = {
        progress: (key, current, total) => {
          const percent = total ? Math.round((current / total) * 100) : 0;
          setProgressPercent(percent);
          setProgressText(`PROCESANDO... ${percent}%`);
        }
      };

      const imageBlob = await removeBackgroundFn(file, config);
      const url = URL.createObjectURL(imageBlob);
      
      const img = new Image();
      img.onload = () => {
        bgRemovedImageRef.current = img;
        setIsProcessing(false);
        setIsEditing(true);
      };
      img.src = url;

    } catch (err) {
      console.error(err);
      setError('ERROR DE PROCESAMIENTO. VERIFICA CONEXIÓN.');
      setIsProcessing(false);
      setProgressText('');
      setProgressPercent(0);
    }
  };

  const initCanvas = (bgRemovedImg) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    
    canvas.width = bgRemovedImg.width;
    canvas.height = bgRemovedImg.height;
    
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bgRemovedImg, 0, 0);
    
    const initialState = canvas.toDataURL('image/png');
    setHistory([initialState]);
    setHistoryStep(0);
  };

  const saveHistoryState = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const currentState = canvas.toDataURL('image/png');
    const newHistory = history.slice(0, historyStep + 1);
    newHistory.push(currentState);
    setHistory(newHistory);
    setHistoryStep(newHistory.length - 1);
  };

  const handleUndo = () => {
    if (historyStep > 0) {
      const newStep = historyStep - 1;
      restoreCanvasState(history[newStep]);
      setHistoryStep(newStep);
    }
  };

  const handleRedo = () => {
    if (historyStep < history.length - 1) {
      const newStep = historyStep + 1;
      restoreCanvasState(history[newStep]);
      setHistoryStep(newStep);
    }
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

  useEffect(() => {
    const handleKeyDown = (e) => {
      if (!isEditing) return;
      if (e.ctrlKey || e.metaKey) {
        if (e.key === 'z') {
          e.preventDefault();
          handleUndo();
        } else if (e.key === 'y') {
          e.preventDefault();
          handleRedo();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isEditing, history, historyStep]);

  const getCanvasPos = (e) => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    let clientX, clientY;

    if (e.touches && e.touches.length > 0) {
      clientX = e.touches[0].clientX;
      clientY = e.touches[0].clientY;
    } else {
      clientX = e.clientX;
      clientY = e.clientY;
    }

    return {
      x: (clientX - rect.left) * scaleX,
      y: (clientY - rect.top) * scaleY
    };
  };

  const startDrawing = (e) => {
    e.preventDefault();
    isDrawing.current = true;
    lastPos.current = getCanvasPos(e);
  };

  const draw = (e) => {
    e.preventDefault();
    if (!isDrawing.current || !canvasRef.current || !originalImageRef.current) return;

    const currentPos = getCanvasPos(e);
    const ctx = canvasRef.current.getContext('2d', { willReadFrequently: true });
    
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = brushSize;

    if (brushMode === 'erase') {
      ctx.globalCompositeOperation = 'destination-out';
      ctx.beginPath();
      ctx.moveTo(lastPos.current.x, lastPos.current.y);
      ctx.lineTo(currentPos.x, currentPos.y);
      ctx.stroke();
    } else if (brushMode === 'restore') {
      ctx.globalCompositeOperation = 'source-over';
      const distance = Math.hypot(currentPos.x - lastPos.current.x, currentPos.y - lastPos.current.y);
      const angle = Math.atan2(currentPos.y - lastPos.current.y, currentPos.x - lastPos.current.x);
      
      for (let i = 0; i < distance; i += 5) {
        const x = lastPos.current.x + (Math.cos(angle) * i);
        const y = lastPos.current.y + (Math.sin(angle) * i);
        
        ctx.save();
        ctx.beginPath();
        ctx.arc(x, y, brushSize / 2, 0, Math.PI * 2);
        ctx.clip();
        ctx.drawImage(originalImageRef.current, 0, 0);
        ctx.restore();
      }
    }

    lastPos.current = currentPos;
  };

  const stopDrawing = () => {
    if (isDrawing.current) {
      saveHistoryState();
    }
    isDrawing.current = false;
  };

  const resetState = () => {
    setFile(null);
    setPreviewUrl(null);
    setIsEditing(false);
    setError(null);
    setHistory([]);
    setHistoryStep(-1);
  };

  const handleDownload = () => {
    if (!canvasRef.current) return;
    downloadAndSaveFile(canvasRef.current.toDataURL('image/png'), 'paimon-cutout.png', 'image/png');
  };

  return (
    <div className="tool-workspace">
      <div className="tool-workspace-header">
        <h2>MAGIC ERASER</h2>
        <p>Elimina fondos con IA. Perfecciona bordes manualmente.</p>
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

      {file && !isEditing && (
        <div className="preview-container">
          <img src={previewUrl} alt="Preview" className="image-preview" />
          
          {isProcessing ? (
            <div className="loading-state">
              <Loader2 className="spinner" size={48} />
              <p>{progressText}</p>
              <div className="progress-bar">
                <div 
                  className="progress-fill" 
                  style={{ width: `${progressPercent}%` }}
                />
              </div>
            </div>
          ) : (
            <div className="action-buttons">
              <button className="btn-primary" onClick={handleRemoveBackground}>
                <Zap size={20} /> DESTRUIR FONDO
              </button>
              <button className="btn-secondary" onClick={resetState}>
                <Trash2 size={20} /> CANCELAR
              </button>
            </div>
          )}
        </div>
      )}

      {isEditing && (
        <div className="editor-container">
          <div className="toolbar">
            <div className="tool-group">
              <button 
                className={`btn-tool ${brushMode === 'erase' ? 'active' : ''}`}
                onClick={() => setBrushMode('erase')}
                title="Borrador"
              >
                <Eraser size={20} />
              </button>
              <button 
                className={`btn-tool ${brushMode === 'restore' ? 'active' : ''}`}
                onClick={() => setBrushMode('restore')}
                title="Restaurar"
              >
                <Brush size={20} />
              </button>
            </div>

            <div className="tool-group">
              <span className="slider-label">TAMAÑO:</span>
              <input 
                type="range" 
                min="5" 
                max="100" 
                value={brushSize}
                onChange={(e) => setBrushSize(Number(e.target.value))}
                className="brush-slider"
              />
            </div>

            <div className="tool-group">
              <button 
                className="btn-tool" 
                onClick={handleUndo}
                disabled={historyStep <= 0}
                title="Deshacer (Ctrl+Z)"
              >
                <Undo2 size={20} />
              </button>
              <button 
                className="btn-tool" 
                onClick={handleRedo}
                disabled={historyStep >= history.length - 1}
                title="Rehacer (Ctrl+Y)"
              >
                <Redo2 size={20} />
              </button>
            </div>
            
            <div className="action-group">
              <button className="btn-secondary" onClick={resetState}>NUEVO</button>
              <button className="btn-primary" onClick={handleDownload}>
                <Download size={20} /> GUARDAR
              </button>
            </div>
          </div>

          <div className="canvas-wrapper">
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
        </div>
      )}
    </div>
  );
}
