// ─────────────────────────────────────────────────────────────────────────────
// src/engine/onnxWorkerClient.js
// Imita la parte de la API de ONNX Runtime que usa backgroundRemoval.js
// (`Tensor`, `InferenceSession.create`, `session.run/release`) pero ejecuta
// todo en un worker propio que se puede CERRAR. Ver onnxWorker.js.
// ─────────────────────────────────────────────────────────────────────────────

import ortWasmUrl from 'onnxruntime-web-dist/ort-wasm-simd-threaded.asyncify.wasm?url';

let worker = null;
let seq = 0;
const pending = new Map();

function failAll(message) {
  for (const { reject } of pending.values()) reject(new Error(message));
  pending.clear();
}

function ensureWorker() {
  if (worker) return;
  worker = new Worker(new URL('./onnxWorker.js', import.meta.url), { type: 'module' });
  worker.onmessage = (e) => {
    const p = pending.get(e.data.id);
    if (!p) return;
    pending.delete(e.data.id);
    if (e.data.error) p.reject(new Error(e.data.error));
    else p.resolve(e.data.result);
  };
  worker.onerror = (e) => {
    failAll(e.message || 'El motor de IA se detuvo.');
    worker = null;
  };
  call('init', { wasmUrl: new URL(ortWasmUrl, document.baseURI).href });
}

function call(op, payload = {}, transfer = []) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    worker.postMessage({ id, op, ...payload }, transfer);
  });
}

class Tensor {
  constructor(type, data, dims) { this.type = type; this.data = data; this.dims = dims; }
}

export const workerOrt = {
  Tensor,
  InferenceSession: {
    /** @param {Uint8Array} bytes  se TRANSFIERE al worker (no se copia) */
    async create(bytes, opts) {
      ensureWorker();
      const own = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
        ? bytes : bytes.slice();
      const r = await call('create', { bytes: own, opts }, [own.buffer]);
      return {
        inputNames: r.inputNames,
        outputNames: r.outputNames,
        async run(feeds) {
          if (!worker) throw new Error('El motor de IA se cerró.');
          const f = {};
          const transfer = [];
          for (const [k, t] of Object.entries(feeds)) {
            f[k] = { type: t.type, data: t.data, dims: t.dims };
            transfer.push(t.data.buffer);
          }
          return call('run', { sid: r.sid, feeds: f }, transfer);
        },
        release() {
          if (!worker) return undefined;
          return call('release', { sid: r.sid }).catch(() => {});
        },
      };
    },
  },
};

/**
 * Cierra el worker: Android recupera TODA la memoria que usó (la de
 * WebAssembly no se devuelve de otra forma). Se llama al salir del recorte.
 */
export function terminateOrtWorker() {
  if (!worker) return;
  worker.terminate();
  worker = null;
  failAll('El motor de IA se cerró.');
}
