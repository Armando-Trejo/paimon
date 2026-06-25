import React, { useState, useEffect } from 'react';
import { Eraser, PenTool, Zap, FileImage, ArrowUpRight, Share2, Download as DownloadIcon, Trash2, Clock, Cpu, Image } from 'lucide-react';
import { getRecentFiles, deleteRecentFile } from '../utils/recentFiles';
import { shareFile, downloadAndSaveFile } from '../utils/downloadHelper';

const STATS_KEY = 'paimon_stats_count';

function getRelativeTime(isoString) {
  const diff = Date.now() - new Date(isoString).getTime();
  const mins  = Math.floor(diff / 60000);
  const hours = Math.floor(diff / 3600000);
  const days  = Math.floor(diff / 86400000);
  if (mins < 1)   return 'Ahora mismo';
  if (mins < 60)  return `Hace ${mins} min`;
  if (hours < 24) return `Hace ${hours}h`;
  if (days === 1) return 'Ayer';
  return `Hace ${days} días`;
}

export default function Dashboard({ onSelectTool }) {
  const tools = [
    {
      id: 'eraser',
      title: 'Magic Eraser',
      description: 'Elimina fondos con IA ISNet. Refina bordes manualmente.',
      icon: <Eraser size={22} />,
      color: '#f43f5e',
      badge: { label: 'IA', cls: 'badge-ai' },
    },
    {
      id: 'vectorizer',
      title: 'Vectorizer',
      description: 'Convierte imágenes a SVG escalable con VTracer WASM.',
      icon: <PenTool size={22} />,
      color: '#a855f7',
      badge: { label: 'WASM', cls: 'badge-wasm' },
    },
    {
      id: 'upscaler',
      title: 'AI Upscaler',
      description: 'Aumenta resolución con ESRGAN y Swin2SR Transformer.',
      icon: <Zap size={22} />,
      color: '#3b82f6',
      badge: { label: 'IA', cls: 'badge-ai' },
    },
    {
      id: 'converter',
      title: 'Converter',
      description: 'Exporta a PNG, JPEG, WEBP o PDF sin perder calidad.',
      icon: <FileImage size={22} />,
      color: '#10b981',
      badge: { label: 'Offline', cls: 'badge-offline' },
    },
  ];

  const hour = new Date().getHours();
  const greeting =
    hour < 12 ? 'Buenos días' :
    hour < 19 ? 'Buenas tardes' : 'Buenas noches';

  const [recentFiles, setRecentFiles] = useState([]);
  const [processedCount, setProcessedCount] = useState(0);

  useEffect(() => {
    setRecentFiles(getRecentFiles());
    setProcessedCount(parseInt(localStorage.getItem(STATS_KEY) || '0', 10));
  }, []);

  const handleDelete   = (id) => setRecentFiles(deleteRecentFile(id));
  const handleShare    = (file) => shareFile(file.dataUrl, file.name);
  const handleDownload = (file) => downloadAndSaveFile(file.dataUrl, file.name, file.type);

  return (
    <div className="dashboard-container">
      {/* Greeting */}
      <div className="dashboard-greeting fade-in-up">
        <h2>PAIMON</h2>
        <p>{greeting} — ¿Con qué herramienta empezamos hoy?</p>
        {processedCount > 0 && (
          <div className="dashboard-stats">
            <Cpu size={12} />
            <span><strong>{processedCount}</strong> {processedCount === 1 ? 'imagen procesada' : 'imágenes procesadas'}</span>
          </div>
        )}
      </div>

      {/* Tool Cards */}
      <div className="tools-grid">
        {tools.map((tool, i) => (
          <div
            key={tool.id}
            className={`tool-card stagger-${i + 1}`}
            onClick={() => onSelectTool(tool.id)}
            style={{ '--hover-color': tool.color }}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => e.key === 'Enter' && onSelectTool(tool.id)}
            aria-label={`Abrir ${tool.title}`}
          >
            <div className="tool-card-top">
              <div className="tool-icon" style={{ color: tool.color }}>
                {tool.icon}
              </div>
              <div className="tool-action-icon">
                <ArrowUpRight size={17} />
              </div>
            </div>

            <div className="tool-content">
              <div className="tool-card-badges">
                <span className={`badge ${tool.badge.cls}`}>{tool.badge.label}</span>
              </div>
              <h2>{tool.title}</h2>
              <p>{tool.description}</p>
            </div>
          </div>
        ))}
      </div>

      {/* Recent Files */}
      {recentFiles.length > 0 && (
        <div className="recent-files-section fade-in-up">
          <div className="recent-files-header">
            <Clock size={15} />
            Trabajos Recientes
          </div>
          <div className="recent-files-grid">
            {recentFiles.map((file, idx) => (
              <div
                key={file.id}
                className="recent-file-card"
                style={{ animationDelay: `${idx * 40}ms` }}
              >
                <div className="recent-file-thumbnail">
                  {(file.type.startsWith('image/') || file.dataUrl?.startsWith('data:image/')) ? (
                    <img src={file.dataUrl} alt={file.name} />
                  ) : (
                    <Image size={28} color="var(--c-text-3)" />
                  )}
                </div>
                <div>
                  <div className="recent-file-name" title={file.name}>{file.name}</div>
                  {file.timestamp && (
                    <div className="recent-file-time">{getRelativeTime(file.timestamp)}</div>
                  )}
                </div>
                <div className="recent-file-actions">
                  <button
                    className="recent-file-action-btn"
                    onClick={() => handleShare(file)}
                    title="Compartir"
                    aria-label="Compartir archivo"
                  >
                    <Share2 size={14} />
                  </button>
                  <button
                    className="recent-file-action-btn"
                    onClick={() => handleDownload(file)}
                    title="Descargar"
                    aria-label="Descargar archivo"
                  >
                    <DownloadIcon size={14} />
                  </button>
                  <button
                    className="recent-file-action-btn danger"
                    onClick={() => handleDelete(file.id)}
                    title="Eliminar"
                    aria-label="Eliminar archivo reciente"
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
