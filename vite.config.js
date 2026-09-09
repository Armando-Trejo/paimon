import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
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

export default defineConfig({
  base: './',
  define: { __APP_VERSION__: JSON.stringify(version) },
  plugins: [react()],
  resolve: {
    alias: ORT_ROOT ? { 'onnxruntime-web-dist': join(ORT_ROOT, 'dist') } : {},
  },
  optimizeDeps: {
    exclude: ['@huggingface/transformers'],
  },
})
