// ─────────────────────────────────────────────────────────────────────────────
// src/utils/recentFiles.js
// Historial de trabajos recientes sobre IndexedDB.
//
// POR QUÉ SE MIGRÓ DESDE localStorage
// La versión anterior guardaba el dataURL COMPLETO de cada resultado en
// localStorage, que tiene una cuota de ~5 MB. Dos o tres PNG grandes la agotaban
// y el `QuotaExceededError` se tragaba en un catch: el archivo simplemente no
// aparecía en «Trabajos recientes» y no había ninguna pista de por qué.
//
// Ahora se guarda el Blob (sin la sobrecarga del ~33% de base64) más una
// miniatura de 256 px para el listado, de modo que pintar el dashboard no
// implica cargar en memoria las imágenes a resolución completa.
// ─────────────────────────────────────────────────────────────────────────────

const DB_NAME = 'paimon';
const DB_VERSION = 1;
const STORE = 'recent_files';
const LEGACY_KEY = 'paimon_recent_files';

export const MAX_RECENT_FILES = 20;
const THUMB_MAX_SIDE = 256;

let _dbPromise = null;

function openDb() {
  if (_dbPromise) return _dbPromise;
  _dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') return reject(new Error('IndexedDB no disponible'));
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        const store = db.createObjectStore(STORE, { keyPath: 'id' });
        store.createIndex('timestamp', 'timestamp');
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return _dbPromise;
}

function tx(mode, fn) {
  return openDb().then((db) => new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const store = t.objectStore(STORE);
    let result;
    try { result = fn(store); } catch (e) { reject(e); return; }
    t.oncomplete = () => resolve(result?.result ?? result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  }));
}

function reqToPromise(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

async function toBlob(dataUrl) {
  const res = await fetch(dataUrl);
  return res.blob();
}

/** Miniatura para el listado. PNG si el original puede tener alfa. */
function makeThumbnail(blob, type) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      try {
        const longest = Math.max(img.naturalWidth, img.naturalHeight) || 1;
        const scale = Math.min(1, THUMB_MAX_SIDE / longest);
        const canvas = document.createElement('canvas');
        canvas.width  = Math.max(1, Math.round(img.naturalWidth  * scale));
        canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
        canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
        const keepAlpha = type === 'image/png' || type === 'image/webp';
        resolve(canvas.toDataURL(keepAlpha ? 'image/png' : 'image/jpeg', 0.7));
      } catch {
        resolve(null);
      } finally {
        URL.revokeObjectURL(url);
      }
    };
    // Los SVG y PDF no se rasterizan aquí: se listan con icono genérico.
    img.onerror = () => { URL.revokeObjectURL(url); resolve(null); };
    img.src = url;
  });
}

async function trimToLimit(store) {
  const all = await reqToPromise(store.getAll());
  if (all.length <= MAX_RECENT_FILES) return;
  all.sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
  for (const old of all.slice(MAX_RECENT_FILES)) store.delete(old.id);
}

/** Migra de una sola vez las entradas que quedaran en localStorage. */
async function migrateLegacy() {
  let raw;
  try { raw = localStorage.getItem(LEGACY_KEY); } catch { return; }
  if (!raw) return;
  try {
    const legacy = JSON.parse(raw);
    for (const f of legacy) {
      if (!f?.dataUrl) continue;
      await addRecentFile({ name: f.name, dataUrl: f.dataUrl, type: f.type }, f.timestamp);
    }
  } catch { /* si está corrupto, se descarta */ }
  try { localStorage.removeItem(LEGACY_KEY); } catch { /* noop */ }
}

// ─── API pública ──────────────────────────────────────────────────────────────

/** Metadatos + miniatura, del más reciente al más antiguo. Nunca lanza. */
export async function getRecentFiles() {
  try {
    await migrateLegacy();
    const all = await tx('readonly', (store) => store.getAll()) || [];
    return all
      .sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp))
      .map(({ id, name, type, timestamp, thumb }) => ({ id, name, type, timestamp, thumb }));
  } catch (e) {
    console.warn('[recentFiles] no se pudo leer el historial:', e?.message);
    return [];
  }
}

/**
 * @param {{name:string, dataUrl:string, type:string}} file
 * @param {string} [timestamp]  solo para la migración desde localStorage
 */
export async function addRecentFile(file, timestamp) {
  try {
    const blob = await toBlob(file.dataUrl);
    const thumb = await makeThumbnail(blob, file.type);
    const record = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      name: file.name,
      type: file.type,
      timestamp: timestamp || new Date().toISOString(),
      size: blob.size,
      blob,
      thumb,
    };
    await tx('readwrite', (store) => { store.put(record); return trimToLimit(store); });
  } catch (e) {
    console.warn('[recentFiles] no se pudo guardar el archivo:', e?.message);
  }
}

/** Blob a resolución completa. Se pide solo al compartir o descargar. */
export async function getRecentFileBlob(id) {
  try {
    const record = await tx('readonly', (store) => store.get(id));
    return record?.blob || null;
  } catch {
    return null;
  }
}

export async function deleteRecentFile(id) {
  try {
    await tx('readwrite', (store) => store.delete(id));
  } catch (e) {
    console.warn('[recentFiles] no se pudo borrar:', e?.message);
  }
  return getRecentFiles();
}

export async function clearRecentFiles() {
  try {
    await tx('readwrite', (store) => store.clear());
  } catch { /* noop */ }
}
