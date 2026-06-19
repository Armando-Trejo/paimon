import React, { useState, useEffect } from 'react';
import { Eraser, PenTool, Zap, FileImage, ArrowUpRight, Share2, Download as DownloadIcon, Trash2, Clock } from 'lucide-react';
import { getRecentFiles, deleteRecentFile } from '../utils/recentFiles';
import { shareFile, downloadAndSaveFile } from '../utils/downloadHelper';

export default function Dashboard({ onSelectTool }) {
  const tools = [
    {
      id: 'eraser',
      title: 'Magic Eraser',
      description: 'Elimina fondos con IA. Editor manual incluido.',
      icon: <Eraser size={22} />,
      color: '#f43f5e'
    },
    {
      id: 'vectorizer',
      title: 'Vectorizer',
      description: 'Convierte logos a SVG escalable infinitamente.',
      icon: <PenTool size={22} />,
      color: '#a34dff'
    },
    {
      id: 'upscaler',
      title: 'AI Upscaler',
      description: 'Aumenta resolución con redes neuronales ESRGAN.',
      icon: <Zap size={22} />,
      color: '#4d79ff'
    },
    {
      id: 'converter',
      title: 'Converter',
      description: 'Exporta a PNG, JPEG, WEBP o PDF.',
      icon: <FileImage size={22} />,
      color: '#10b981'
    }
  ];

  const hour = new Date().getHours();
  const greeting = hour < 12 ? 'Buenos días' : hour < 19 ? 'Buenas tardes' : 'Buenas noches';

  const [recentFiles, setRecentFiles] = useState([]);

  useEffect(() => {
    setRecentFiles(getRecentFiles());
  }, []);

  const handleDelete = (id) => {
    setRecentFiles(deleteRecentFile(id));
  };

  const handleShare = (file) => {
    shareFile(file.dataUrl, file.name);
  };

  const handleDownload = (file) => {
    downloadAndSaveFile(file.dataUrl, file.name, file.type);
  };

  return (
    <div className="dashboard-container">
      <div className="dashboard-greeting">
        <h2>PAIMON</h2>
        <p>{greeting} — ¿Con qué herramienta empezamos hoy?</p>
      </div>

      <div className="tools-grid">
        {tools.map((tool) => (
          <div
            key={tool.id}
            className="tool-card"
            onClick={() => onSelectTool(tool.id)}
            style={{ '--hover-color': tool.color }}
          >
            <div className="tool-card-top">
              <div className="tool-icon" style={{ color: tool.color }}>
                {tool.icon}
              </div>
              <div className="tool-action-icon">
                <ArrowUpRight size={18} />
              </div>
            </div>
            <div className="tool-content">
              <h2>{tool.title}</h2>
              <p>{tool.description}</p>
            </div>
          </div>
        ))}
      </div>

      {recentFiles.length > 0 && (
        <div className="recent-files-section" style={{ marginTop: '3rem' }}>
          <h3 style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '1.2rem', marginBottom: '1.5rem', color: 'var(--c-text-2)' }}>
            <Clock size={20} /> Trabajos Recientes
          </h3>
          <div className="recent-files-grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(140px, 1fr))', gap: '1rem' }}>
            {recentFiles.map(file => (
              <div key={file.id} className="recent-file-card" style={{ background: 'var(--c-surface-2)', borderRadius: '12px', padding: '0.8rem', border: '1px solid var(--c-border)', display: 'flex', flexDirection: 'column', gap: '0.8rem' }}>
                <div style={{ aspectRatio: '1', borderRadius: '8px', overflow: 'hidden', background: '#000', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                  {file.type.startsWith('image/') || file.dataUrl.startsWith('data:image/') ? (
                    <img src={file.dataUrl} alt={file.name} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                  ) : (
                    <FileImage size={32} color="var(--c-text-3)" />
                  )}
                </div>
                <div style={{ fontSize: '0.75rem', color: 'var(--c-text)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {file.name}
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 'auto' }}>
                  <button onClick={() => handleShare(file)} style={{ background: 'none', border: 'none', color: 'var(--c-text-2)', cursor: 'pointer', padding: '4px' }}>
                    <Share2 size={16} />
                  </button>
                  <button onClick={() => handleDownload(file)} style={{ background: 'none', border: 'none', color: 'var(--c-text-2)', cursor: 'pointer', padding: '4px' }}>
                    <DownloadIcon size={16} />
                  </button>
                  <button onClick={() => handleDelete(file.id)} style={{ background: 'none', border: 'none', color: 'var(--c-danger)', cursor: 'pointer', padding: '4px' }}>
                    <Trash2 size={16} />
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

