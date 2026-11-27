// ─────────────────────────────────────────────────────────────────────────────
// src/engine/onnxWorker.js
// Worker propio de ONNX Runtime para el recorte (ISNet, U²-Netp, BiRefNet).
//
// Por qué un worker PROPIO y no `env.wasm.proxy`: la memoria de WebAssembly
// crece hasta el pico y no se devuelve nunca. Medido en el teléfono: un
// recorte con ISNet a 1024² deja el proceso del WebView en 2,3 GB, y lo
// siguiente que se haga (escalar el recorte) hace que Android lo mate. El
// worker del proxy de ORT no se puede cerrar; este sí, y al cerrarlo el
// sistema recupera toda esa memoria (ver onnxWorkerClient.js).
// ─────────────────────────────────────────────────────────────────────────────

import * as ort from 'onnxruntime-web-dist/ort.webgpu.bundle.min.mjs';

const sessions = new Map();
let nextId = 1;

const reply = (id, result, transfer = []) => self.postMessage({ id, result }, transfer);

self.onmessage = async (e) => {
  const { id, op } = e.data;
  try {
    if (op === 'init') {
      ort.env.wasm.wasmPaths = { wasm: e.data.wasmUrl };
      ort.env.wasm.proxy = false;
      ort.env.wasm.numThreads = 1;
      reply(id, {});
    } else if (op === 'create') {
      const s = await ort.InferenceSession.create(e.data.bytes, e.data.opts);
      const sid = nextId++;
      sessions.set(sid, s);
      reply(id, { sid, inputNames: s.inputNames, outputNames: s.outputNames });
    } else if (op === 'run') {
      const s = sessions.get(e.data.sid);
      if (!s) throw new Error('Sesión inexistente');
      const feeds = {};
      for (const [k, v] of Object.entries(e.data.feeds)) feeds[k] = new ort.Tensor(v.type, v.data, v.dims);
      const out = await s.run(feeds);
      const res = {};
      const transfer = [];
      for (const k of s.outputNames) {
        const t = out[k];
        // Copia: el tensor puede ser una vista del montón de WASM, y
        // transferir ese búfer lo desconectaría.
        const data = t.data.slice();
        res[k] = { type: t.type, data, dims: t.dims };
        transfer.push(data.buffer);
        t.dispose?.();
      }
      reply(id, res, transfer);
    } else if (op === 'release') {
      const s = sessions.get(e.data.sid);
      sessions.delete(e.data.sid);
      await s?.release?.();
      reply(id, {});
    }
  } catch (err) {
    self.postMessage({ id, error: String(err?.message || err) });
  }
};
