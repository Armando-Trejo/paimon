import { useState, useEffect, useCallback } from 'react';
import { Loader2, CheckCircle2, DownloadCloud, WifiOff } from 'lucide-react';
import { BG_MODELS, warmupModel, getAvailableModels } from '../engine/backgroundRemoval';
import {
  requestPersistentStorage,
  getStorageEstimate,
  getModelsCacheStatus,
} from '../engine/modelCache';

/**
 * Panel compacto de estado offline de los modelos de IA.
 * Muestra qué modelos están descargados y permite prepararlos para uso sin conexión.
 */
export default function OfflineModels({ selectedModelId = 'fast' }) {
  /* Solo los modelos ejecutables aqui: mostrar como «no descargado» uno que
     este dispositivo no puede correr invita a descargar 209 MB para nada. */
  const [models, setModels]       = useState([]);
  const [status, setStatus]       = useState({});   // { id: cached }
  const [estimate, setEstimate]   = useState(null);
  const [persistent, setPersistent] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [dlPercent, setDlPercent] = useState(0);

  const refresh = useCallback(async () => {
    const list = await getAvailableModels();
    const [cached, used] = await Promise.all([
      getModelsCacheStatus(list),
      getStorageEstimate(),
    ]);
    setModels(list);
    setStatus(cached);
    setEstimate(used);
  }, []);

  /* Todo el estado de este panel viene de APIs del navegador (Cache Storage y
     StorageManager), asi que se resuelve en promesas: ningun setState ocurre
     de forma sincrona dentro del efecto. */
  useEffect(() => {
    requestPersistentStorage().then(setPersistent).catch(() => {});
    Promise.resolve().then(refresh).catch(() => {});
  }, [refresh]);

  const handleDownload = async () => {
    setDownloading(true);
    setDlPercent(0);
    try {
      await warmupModel(selectedModelId, (pct) => setDlPercent(pct));
      await refresh();
    } catch (e) {
      console.error('warmup error', e);
    } finally {
      setDownloading(false);
    }
  };

  const selected = BG_MODELS[selectedModelId] || BG_MODELS.fast;
  const selectedReady = status[selectedModelId];

  return (
    <div className="control-group offline-models">
      <label className="control-label">
        <WifiOff size={13} style={{ verticalAlign: '-2px', marginRight: 6 }} />
        DISPONIBILIDAD OFFLINE
      </label>

      <div className="offline-model-chips" style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem', margin: '0.35rem 0' }}>
        {models.map((m) => (
          <span
            key={m.id}
            className="badge"
            style={{
              fontSize: '0.6rem',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              opacity: status[m.id] ? 1 : 0.55,
            }}
            title={status[m.id] ? 'Descargado — listo sin conexión' : 'No descargado'}
          >
            {status[m.id]
              ? <CheckCircle2 size={11} />
              : <DownloadCloud size={11} />}
            {m.label}
          </span>
        ))}
      </div>

      {!selectedReady && (
        <button
          className="btn-secondary"
          onClick={handleDownload}
          disabled={downloading}
          style={{ width: '100%', fontSize: '0.72rem' }}
        >
          {downloading
            ? <><Loader2 className="spinner" size={14} /> Descargando… {dlPercent}%</>
            : <><DownloadCloud size={14} /> Descargar «{selected.label}» para uso offline</>}
        </button>
      )}

      <div style={{ fontSize: '0.64rem', color: 'var(--c-text-3)', marginTop: '0.4rem' }}>
        {selectedReady && <span>✓ «{selected.label}» listo sin conexión. </span>}
        {persistent
          ? 'Almacenamiento persistente activo.'
          : 'Los modelos se cachean tras el primer uso.'}
        {estimate && estimate.usageMB > 0 && ` · ${estimate.usageMB} MB usados`}
      </div>
    </div>
  );
}
