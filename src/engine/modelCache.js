// ─────────────────────────────────────────────────────────────────────────────
// src/engine/modelCache.js
// Gestión de caché de modelos de IA para uso OFFLINE (prioridad Android).
//
// Transformers.js guarda los pesos descargados en la Cache Storage del WebView.
// Aquí añadimos lo que falta para que sean fiables sin conexión:
//   1) Pedir almacenamiento PERSISTENTE → Android no los borra bajo presión.
//   2) Consultar espacio usado/disponible.
//   3) Saber qué modelos ya están descargados (listos offline).
//   4) Precargar (warm-up) un modelo para dejarlo listo antes de necesitarlo.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Solicita almacenamiento persistente para que el sistema no evacúe la caché
 * de modelos. En Android/Chrome esto reduce muchísimo las re-descargas.
 * @returns {Promise<boolean>} true si el almacenamiento es persistente.
 */
export async function requestPersistentStorage() {
  try {
    if (navigator.storage?.persisted) {
      const already = await navigator.storage.persisted();
      if (already) return true;
    }
    if (navigator.storage?.persist) {
      return await navigator.storage.persist();
    }
  } catch {
    /* noop */
  }
  return false;
}

/** Estimación de uso de almacenamiento (MB). */
export async function getStorageEstimate() {
  try {
    if (navigator.storage?.estimate) {
      const { usage = 0, quota = 0 } = await navigator.storage.estimate();
      return {
        usageMB: Math.round(usage / (1024 * 1024)),
        quotaMB: Math.round(quota / (1024 * 1024)),
      };
    }
  } catch {
    /* noop */
  }
  return null;
}

/**
 * ¿Está un modelo ya en caché (descargado y listo offline)?
 * Escanea todas las Cache Storage buscando URLs que contengan el id del modelo.
 * Es robusto ante el nombre interno de caché que use Transformers.js.
 * @param {string} hfModel  p. ej. 'onnx-community/BiRefNet-ONNX'
 */
export async function isModelCached(hfModel) {
  if (typeof caches === 'undefined') return false;
  try {
    const names = await caches.keys();
    for (const name of names) {
      const cache = await caches.open(name);
      const reqs = await cache.keys();
      if (reqs.some((r) => r.url.includes(hfModel))) return true;
    }
  } catch {
    /* noop */
  }
  return false;
}

/**
 * Estado offline de una lista de modelos.
 * @param {Array<{id:string, hfModel:string}>} models
 * @returns {Promise<Record<string, boolean>>}  { [id]: cached }
 */
export async function getModelsCacheStatus(models) {
  const entries = await Promise.all(
    models.map(async (m) => [m.id, await isModelCached(m.hfModel)])
  );
  return Object.fromEntries(entries);
}

// ─── Descarga cacheada de un .onnx suelto ──────────────────────────────────
//
// Los modelos que no pasan por Transformers.js (ISNet, U²-Netp) se cargaban con
// `InferenceSession.create(url)`, que solo usa la caché HTTP del WebView: no
// retiene 42 MB de forma fiable, así que el modelo por defecto podía volver a
// bajarse en cada arranque en frío, no funcionaba sin conexión y Ajustes lo
// contaba siempre como «no descargado». Aquí se guarda en Cache Storage, igual
// que hace Transformers.js con los suyos.

const MODEL_CACHE = 'paimon-models-v1';

/**
 * Devuelve los bytes del modelo, desde la caché o descargándolo una vez.
 * @param {string} url  URL fijada a un commit (no `main`).
 * @param {(pct:number)=>void} [onDownload]  0..100, solo si hay descarga.
 * @returns {Promise<Uint8Array>}
 */
export async function fetchModelBytes(url, onDownload) {
  const cache = typeof caches !== 'undefined' ? await caches.open(MODEL_CACHE).catch(() => null) : null;

  const hit = await cache?.match(url);
  if (hit) return new Uint8Array(await hit.arrayBuffer());

  const res = await fetch(url);
  if (!res.ok) throw new Error(`No se pudo descargar el modelo (HTTP ${res.status}).`);

  const total = Number(res.headers.get('content-length')) || 0;
  let bytes;
  if (res.body && total && onDownload) {
    const reader = res.body.getReader();
    bytes = new Uint8Array(total);
    let loaded = 0, lastPct = -1;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (loaded + value.length > bytes.length) {
        // content-length mintió (compresión): se crece el búfer.
        const grown = new Uint8Array(Math.max(bytes.length * 2, loaded + value.length));
        grown.set(bytes); bytes = grown;
      }
      bytes.set(value, loaded);
      loaded += value.length;
      const pct = Math.min(100, Math.round((loaded / total) * 100));
      if (pct !== lastPct) { lastPct = pct; onDownload(pct); }
    }
    if (loaded !== bytes.length) bytes = bytes.slice(0, loaded);
  } else {
    bytes = new Uint8Array(await res.arrayBuffer());
  }

  // Si no cabe (cuota) se sigue sin caché: el usuario no debe perder el trabajo.
  await cache?.put(url, new Response(bytes, {
    headers: { 'content-type': 'application/octet-stream' },
  })).catch(() => {});
  return bytes;
}

/**
 * ¿Conviene preguntar antes de descargar? Sí si la red es de datos móviles o
 * el usuario activó el ahorro de datos. Donde el navegador no lo expone
 * (`navigator.connection` no existe en todos), se asume que no: el aviso de
 * tamaño sigue visible antes de tocar el botón.
 */
export function isMeteredConnection() {
  const c = typeof navigator !== 'undefined' ? navigator.connection : null;
  if (!c) return false;
  return !!c.saveData || c.type === 'cellular';
}

/** Descargas por encima de esto se confirman en red medida. */
export const CONFIRM_DOWNLOAD_MB = 10;
