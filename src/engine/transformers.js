// ─────────────────────────────────────────────────────────────────────────────
// src/engine/transformers.js
// Punto único de carga de @huggingface/transformers.
//
// Antes cada motor (backgroundRemoval, upscale) tenía su propia copia de
// `getTransformers()`, con el riesgo de que la configuración divergiera. Aquí se
// centraliza y, sobre todo, se resuelve lo que impedía el uso offline real:
//
//   Transformers.js apunta por defecto `wasmPaths` al CDN de jsdelivr. Los pesos
//   del modelo sí se cachean, pero el runtime de ONNX se vuelve a descargar en
//   cada arranque en frío → sin conexión no arranca ninguna herramienta de IA.
//   Aquí se apunta al archivo que el propio bundler empaqueta.
//
// Desde ONNX Runtime 1.26 el build `asyncify` incluye JSEP, así que ese único
// par de archivos sirve tanto para WebGPU como para WASM sobre CPU: es el mismo
// que Transformers.js habría pedido al CDN. Safari usa otro build (sin
// asyncify) que no empaquetamos —son 12 MB más y no es objetivo de Capacitor ni
// de Electron—, así que ahí se deja el comportamiento por defecto.
//
// El import del paquete sigue siendo dinámico: son ~550 KB que no deben entrar
// en el chunk inicial de quien solo quiere convertir un PNG.
// ─────────────────────────────────────────────────────────────────────────────

import { requestPersistentStorage } from './modelCache';

// `onnxruntime-web-dist` es un alias definido en vite.config.js (el paquete está
// anidado bajo @huggingface/transformers y no se resuelve por nombre).
//
// Solo se importa el .wasm. Transformers.js carga la variante `bundle` de
// onnxruntime-web, que ya trae el glue JS (el .mjs) embebido: lo único que sale
// a la red es el binario. Un `?url` sobre el .mjs además no funciona — Vite lo
// trata como módulo JS y devuelve el código fuente, no una URL.
import ortWasmUrl from 'onnxruntime-web-dist/ort-wasm-simd-threaded.asyncify.wasm?url';

let _transformers = null;

/* Interruptor para comparar con y sin Worker (?proxy=0 en la URL). */
const PROXY_WASM = typeof location === 'undefined' || new URLSearchParams(location.search).get('proxy') !== '0';

/** Safari usa un build de ORT distinto que no empaquetamos. */
function isSafari() {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  return /Safari/.test(ua) && !/Chrome|Chromium|Android/.test(ua);
}

export async function getTransformers() {
  if (_transformers) return _transformers;

  // Pide almacenamiento persistente para que Android no evacúe los modelos.
  requestPersistentStorage().catch(() => {});

  const mod = await import('@huggingface/transformers');

  try {
    mod.env.useBrowserCache = true;
    mod.env.allowLocalModels = false;

    const wasm = mod.env.backends?.onnx?.wasm;
    if (wasm && !isSafari()) {
      wasm.wasmPaths = { wasm: new URL(ortWasmUrl, document.baseURI).href };
    }
    /* La inferencia en CPU corre en un Worker, no en el hilo de la interfaz.
       Sin esto, los ~11 s de ISNet congelaban la pantalla entera: ni la barra
       de progreso se pintaba ni respondía «Cancelar». */
    if (wasm && PROXY_WASM) wasm.proxy = true;
  } catch {
    /* Si la forma de `env` cambia, seguimos con los valores por defecto. */
  }

  _transformers = mod;
  return _transformers;
}

/**
 * Callback de progreso normalizado: Transformers.js emite muchos eventos y solo
 * nos interesa el porcentaje de descarga.
 * @param {(pct:number)=>void} onDownload
 */
export function downloadProgress(onDownload) {
  return (p) => {
    if (p?.status === 'downloading' && p.total) {
      onDownload?.(Math.round((p.loaded / p.total) * 100));
    }
  };
}
