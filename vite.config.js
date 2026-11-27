import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import wasm from 'vite-plugin-wasm'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { existsSync, readFileSync } from 'node:fs'

const ROOT = dirname(fileURLToPath(import.meta.url))

/**
 * onnxruntime-web es una dependencia anidada de @huggingface/transformers, así
 * que un import por nombre desde `src/` no lo resuelve. Este alias permite que
 * `src/engine/transformers.js` importe el .wasm/.mjs del runtime con `?url` y
 * que Vite lo emita UNA sola vez, con hash de contenido.
 *
 * Sin esto había que copiar el runtime a `public/` a mano, y el resultado eran
 * dos copias de 23,5 MB en el build: la copiada y la que Vite emitía por su
 * cuenta al ver la referencia interna de onnxruntime-web.
 */
const ORT_CANDIDATES = [
  join(ROOT, 'node_modules', '@huggingface', 'transformers', 'node_modules', 'onnxruntime-web'),
  join(ROOT, 'node_modules', 'onnxruntime-web'),
]
const ORT_ROOT = ORT_CANDIDATES.find((p) => existsSync(p))

// La version se inyecta desde package.json: tenerla a mano en el JSX ya
// provoco que Ajustes mostrara 1.5.0 con la APK publicada como 1.6.
const { version } = JSON.parse(
  readFileSync(join(ROOT, 'package.json'), 'utf8')
)

/**
 * Content-Security-Policy, solo en el build: el servidor de desarrollo inyecta
 * scripts en línea (React Refresh) que la política bloquearía.
 *
 * - script-src: solo el bundle propio + 'wasm-unsafe-eval' para compilar el
 *   WASM de ONNX Runtime y VTracer.
 * - connect-src: la app solo habla con Hugging Face (descarga de modelos; el
 *   CDN redirige a *.hf.co). Ningún otro dominio puede recibir datos.
 * - img-src / worker-src con blob: y data: porque toda la edición vive en
 *   object URLs locales.
 */
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "worker-src 'self' blob:",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self' data: blob: https://huggingface.co https://*.huggingface.co https://*.hf.co",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'none'",
].join('; ')

const cspPlugin = {
  name: 'paimon-csp',
  apply: 'build',
  transformIndexHtml(html) {
    return html.replace(
      '<meta charset="UTF-8" />',
      `<meta charset="UTF-8" />
    <meta http-equiv="Content-Security-Policy" content="${CSP}" />`
    )
  },
}

export default defineConfig({
  base: './',
  define: { __APP_VERSION__: JSON.stringify(version) },
  // wasm-pack publica sus paquetes con `import * as wasm from './x.wasm'`, que
  // Vite no resuelve por su cuenta. El acompanante habitual
  // (vite-plugin-top-level-await) NO se usa: depende de rollup y Vite 8 va
  // sobre rolldown. Los navegadores objetivo soportan top-level await nativo.
  plugins: [react(), wasm(), cspPlugin],
  resolve: {
    alias: ORT_ROOT ? { 'onnxruntime-web-dist': join(ORT_ROOT, 'dist') } : {},
  },
  optimizeDeps: {
    exclude: ['@huggingface/transformers'],
  },
})
