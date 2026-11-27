import { useState, useEffect } from 'react';
import { Sun, Moon, HardDrive, WifiOff, Trash2, Cpu, Info } from 'lucide-react';
import { getStorageEstimate, getModelsCacheStatus, requestPersistentStorage } from '../engine/modelCache';
import { getAvailableModels } from '../engine/backgroundRemoval';
import { detectBackend } from '../engine/device';
import { clearRecentFiles } from '../utils/recentFiles';

/* Se lee de package.json en tiempo de build (vite lo inyecta). Antes estaba a
   mano y llevaba «1.5.0» con la APK ya publicada como 1.6. */
const APP_VERSION = __APP_VERSION__;

/**
 * Ajustes.
 *
 * Reúne cosas que antes estaban repartidas o directamente ocultas: el tema
 * (solo un icono en el header), el estado offline de los modelos (enterrado en
 * el panel del Magic Eraser) y el uso de almacenamiento (invisible).
 */
export default function Settings({ theme, onToggleTheme }) {
  const [estimate, setEstimate]     = useState(null);
  const [cached, setCached]         = useState({});
  const [backend, setBackend]       = useState(null);
  const [persistent, setPersistent] = useState(false);
  const [cleared, setCleared]       = useState(false);

  const [modelCount, setModelCount] = useState(0);

  useEffect(() => {
    /* Solo los modelos que este dispositivo puede ejecutar: contar los que
       nunca va a poder usar hacía que «0 / 3» pareciera algo pendiente. */
    getAvailableModels().then((models) => {
      setModelCount(models.length);
      return getModelsCacheStatus(models).then(setCached);
    }).catch(() => {});
    getStorageEstimate().then(setEstimate).catch(() => {});
    detectBackend().then(setBackend).catch(() => {});
    requestPersistentStorage().then(setPersistent).catch(() => {});
  }, []);

  const readyCount = Object.values(cached).filter(Boolean).length;
  const totalCount = modelCount;

  const handleClearRecent = async () => {
    await clearRecentFiles();
    setCleared(true);
  };

  return (
    <div className="dashboard-container">
      <div className="dashboard-greeting fade-in-up">
        <h2>Ajustes</h2>
        <p>Todo se procesa y se guarda en tu dispositivo.</p>
      </div>

      <section>
        <div className="section-label">Apariencia</div>
        <div className="settings-list">
          <button className="settings-row" onClick={onToggleTheme}>
            <span className="settings-row-main">
              <span className="settings-row-title">Tema</span>
              <span className="settings-row-desc">Toca para cambiar</span>
            </span>
            <span className="settings-row-value">
              {theme === 'dark' ? <Moon size={16} /> : <Sun size={16} />}
              {theme === 'dark' ? 'Oscuro' : 'Claro'}
            </span>
          </button>
        </div>
      </section>

      <section>
        <div className="section-label">Modelos e IA</div>
        <div className="settings-list">
          <div className="settings-row">
            <span className="settings-row-main">
              <span className="settings-row-title">
                <WifiOff size={15} /> Listos sin conexión
              </span>
              <span className="settings-row-desc">
                Los modelos se descargan una vez y se quedan guardados.
              </span>
            </span>
            <span className="settings-row-value" data-metric>{readyCount} / {totalCount}</span>
          </div>

          <div className="settings-row">
            <span className="settings-row-main">
              <span className="settings-row-title">
                <Cpu size={15} /> Motor de cálculo
              </span>
              <span className="settings-row-desc">
                {backend?.heavyWebgpu
                  ? 'WebGPU disponible — procesado acelerado por GPU.'
                  : backend?.webgpu
                    ? `Tu GPU admite ${backend.maxStorageBuffers} búferes por shader y los modelos necesitan 17, así que se usa la CPU.`
                    : 'WebGPU no disponible en este dispositivo; se usa la CPU.'}
              </span>
            </span>
            <span className="settings-row-value" data-metric>{backend ? (backend.heavyWebgpu ? 'WebGPU' : 'CPU') : '…'}</span>
          </div>
        </div>
      </section>

      <section>
        <div className="section-label">Almacenamiento</div>
        <div className="settings-list">
          <div className="settings-row">
            <span className="settings-row-main">
              <span className="settings-row-title">
                <HardDrive size={15} /> Espacio usado
              </span>
              <span className="settings-row-desc">
                {persistent
                  ? 'Almacenamiento persistente activo: el sistema no borrará los modelos.'
                  : 'Modelos y trabajos recientes guardados en este dispositivo.'}
              </span>
            </span>
            <span className="settings-row-value" data-metric>
              {estimate ? `${estimate.usageMB} MB` : '—'}
            </span>
          </div>

          <button className="settings-row" onClick={handleClearRecent} disabled={cleared}>
            <span className="settings-row-main">
              <span className="settings-row-title">
                <Trash2 size={15} /> Borrar trabajos recientes
              </span>
              <span className="settings-row-desc">
                No afecta a los archivos que ya guardaste en la galería.
              </span>
            </span>
            <span className="settings-row-value">{cleared ? 'Hecho' : 'Borrar'}</span>
          </button>
        </div>
      </section>

      <section>
        <div className="section-label">Acerca de</div>
        <div className="settings-list">
          <div className="settings-row">
            <span className="settings-row-main">
              <span className="settings-row-title">
                <Info size={15} /> Paimon Design Assistant
              </span>
              <span className="settings-row-desc">
                ISNet, BiRefNet, BEN2 y ESRGAN (MIT); U²-Netp, MODNet y SlimSAM (Apache-2.0).
              </span>
            </span>
            <span className="settings-row-value">v{APP_VERSION}</span>
          </div>
        </div>
      </section>
    </div>
  );
}
