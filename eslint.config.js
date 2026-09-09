import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import { defineConfig, globalIgnores } from 'eslint/config'

export default defineConfig([
  /* `dist` no bastaba: `npx cap sync` copia el build a
     android/app/src/main/assets/public, y Gradle lo vuelve a copiar a
     android/app/build. ESLint linteaba los bundles minificados y reportaba
     2.278 errores, de los cuales 2.274 eran de codigo generado: los 4 reales
     quedaban enterrados y `npm run lint` era inservible. */
  globalIgnores(['dist', 'android', 'release', 'node_modules']),
  {
    files: ['**/*.{js,jsx}'],
    extends: [
      js.configs.recommended,
      reactHooks.configs.flat.recommended,
      reactRefresh.configs.vite,
    ],
    languageOptions: {
      globals: {
        ...globals.browser,
        // Inyectado por vite.config.js (define).
        __APP_VERSION__: 'readonly',
      },
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
  },
])
