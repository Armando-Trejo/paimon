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
