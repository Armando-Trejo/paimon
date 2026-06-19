import React, { useState, useRef, useEffect } from 'react';
import { Upload, Download, Settings2, Trash2, Loader2, AlertTriangle } from 'lucide-react';
import { downloadAndSaveFile } from '../utils/downloadHelper';
import Upscaler from 'upscaler';
import esrganThick from '@upscalerjs/esrgan-thick/4x';
import defaultModel from '@upscalerjs/default-model';

export default function AIUpscaler() {
  const [file, setFile] = useState(null);
  const [previewUrl, setPreviewUrl] = useState(null);
  const [resultUrl, setResultUrl] = useState(null);
  const [selectedModel, setSelectedModel] = useState('default');
  
  const [isProcessing, setIsProcessing] = useState(false);
  const [progressPercent, setProgressPercent] = useState(0);
  const [progressText, setProgressText] = useState('');
  const [error, setError] = useState(null);
  
  const fileInputRef = useRef(null);
  const upscalerRef = useRef(null);

  useEffect(() => {
    // Clean up previous instance
    if (upscalerRef.current) {
      upscalerRef.current.dispose();
    }
    // Initialize Upscaler instance based on selection
    upscalerRef.current = new Upscaler({
      model: selectedModel === 'thick' ? esrganThick : defaultModel,
    });
    
    return () => {
      if (upscalerRef.current) {
        upscalerRef.current.dispose();
      }
    };
  }, [selectedModel]);

  const handleFile = (selectedFile) => {
    if (selectedFile && selectedFile.type.startsWith('image/')) {
      setFile(selectedFile);
      const objUrl = URL.createObjectURL(selectedFile);
      setPreviewUrl(objUrl);
      setResultUrl(null);
      setError(null);
    } else {
      setError('FORMATO INVÁLIDO. SOLO JPG, PNG O WEBP.');
    }
  };

  const handleUpscale = async () => {
    if (!previewUrl || !upscalerRef.current) return;
    setIsProcessing(true);
    setResultUrl(null);
    setProgressPercent(0);
    setProgressText('CARGANDO MODELO IA...');
    setError(null);

    try {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.src = previewUrl;
      
      await new Promise(resolve => { img.onload = resolve; });

      setProgressText('RECONSTRUYENDO PÍXELES...');
      
      const upscaledImage = await upscalerRef.current.upscale(img, {
        output: 'base64',
        patchSize: 32, // Reduced patch size to prevent WebGL memory issues
        padding: 2,
        progress: (percent) => {
          setProgressPercent(Math.round(percent * 100));
          setProgressText(`AUMENTANDO RESOLUCIÓN... ${Math.round(percent * 100)}%`);
        }
      });

      setResultUrl(upscaledImage);
      setIsProcessing(false);
    } catch (err) {
      console.error(err);
      setError(`Error: La imagen es muy grande para procesarse en tu memoria GPU con este modelo. Intenta usar el modelo "Rápido" u otra imagen más pequeña.`);
      setIsProcessing(false);
      setProgressText('');
    }
  };

  const handleDownload = () => {
    if (!resultUrl) return;
    downloadAndSaveFile(resultUrl, 'paimon-upscaled.png', 'image/png');
  };

  const resetState = () => {
    setFile(null);
    setPreviewUrl(null);
    setResultUrl(null);
    setError(null);
    setProgressPercent(0);
  };

  return (
    <div className="tool-workspace">
      <div className="tool-workspace-header">
        <h2>AI UPSCALER</h2>
        <p>Aumenta la resolución con redes neuronales ESRGAN. Proceso local y privado.</p>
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
            <h3><Settings2 size={20} style={{ display: 'inline', verticalAlign: 'middle', marginRight: '0.5rem' }}/> OPCIONES</h3>
            
            <div className="control-group">
              <label>MODELO</label>
              <select 
                className="brutalist-input" 
                value={selectedModel}
                onChange={(e) => setSelectedModel(e.target.value)}
                disabled={isProcessing}
              >
                <option value="default">ESRGAN Ligero (Rápido)</option>
                <option value="thick">ESRGAN Thick (Máximo Detalle, Pesado)</option>
              </select>
              <p className="control-help" style={{fontSize: '0.75rem', color: 'var(--text-secondary)'}}>
                El modelo "Ligero" es más rápido pero inventa menos detalles. El modelo "Thick" recupera texturas reales pero requiere más memoria gráfica (GPU).
              </p>
            </div>

            <button className="btn-primary" onClick={handleUpscale} disabled={isProcessing} style={{ marginTop: '1rem', width: '100%' }}>
              {isProcessing ? <Loader2 className="spinner" /> : 'ESCALAR CON IA'}
            </button>
            <button className="btn-secondary" onClick={resetState} style={{ marginTop: '0.5rem', width: '100%' }}>
              CANCELAR
            </button>

            {isProcessing && (
              <div style={{ marginTop: '1rem' }}>
                <p style={{fontSize: '0.8rem', marginBottom: '0.5rem', color: 'var(--accent-primary)'}}>{progressText}</p>
                <div className="progress-bar">
                  <div className="progress-fill" style={{ width: `${progressPercent}%` }}></div>
                </div>
              </div>
            )}
          </div>

          <div className="preview-area">
            {!resultUrl ? (
              <div className="preview-box">
                <img src={previewUrl} alt="Original" style={{ maxWidth: '100%', maxHeight: '60vh', objectFit: 'contain' }}/>
              </div>
            ) : (
              <div className="preview-box">
                <img src={resultUrl} alt="Upscaled" style={{ maxWidth: '100%', maxHeight: '60vh', objectFit: 'contain' }}/>
                <button className="btn-primary" onClick={handleDownload} style={{ marginTop: '1rem', width: '100%' }}>
                  <Download size={20} /> DESCARGAR RESULTADO
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
