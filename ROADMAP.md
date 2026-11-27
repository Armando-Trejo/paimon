# Paimon Design Assistant — Roadmap Estratégico de Desarrollo

**Versión del documento:** 1.0 · Julio 2026
**Producto:** Paimon Design Assistant (`com.maindsoft.paimon`)
**Estado actual:** v1.5 (React 19 + Vite + Capacitor + Electron)
**Restricción rectora:** 100% local y gratis. Sin servidores, sin APIs de pago, sin subir imágenes del usuario a la nube.
**Plataforma prioritaria:** Android (móvil). Windows/Web se mantienen con paridad pero optimizamos para móvil primero.

---

## 1. Resumen ejecutivo

Paimon ya es un producto funcional y multiplataforma con cuatro herramientas (Magic Eraser, Vectorizer, Upscaler, Converter) que corren enteramente en el dispositivo. La base es sólida. Este roadmap propone llevarlo del estado "app que funciona" al estado "herramienta que un diseñador usa a diario", en cuatro frentes: **calidad de modelos**, **velocidad**, **experiencia de uso** y **funciones nuevas**.

Hay tres hallazgos que condicionan todo lo demás y deben resolverse primero:

1. **Riesgo de licencia (crítico).** El modelo de recorte actual (RMBG-1.4) y su sucesor RMBG-2.0 tienen licencia **no comercial** (CC BY-NC). Si Paimon algún día se monetiza —o incluso si se distribuye ampliamente— esto es un problema legal. La solución es además una mejora de calidad: migrar a **BiRefNet**, que permite uso comercial, es gratis y da mejores resultados en pelo y bordes.

2. **WebGPU ya es viable en Android (2026).** Chrome 121+ sobre Android 12+ con GPU Qualcomm/ARM soporta WebGPU, y Transformers.js v3 permite `device: 'webgpu'`. Esto significa **3–8× de aceleración** en el mismo modelo, sin cambiar de servidor ni de plataforma. Es la mejora de velocidad de mayor impacto disponible.

3. **Incoherencia técnica en el Vectorizer.** El Dashboard anuncia "VTracer WASM" pero el código usa `imagetracerjs` (JS puro, más lento y de menor calidad). Hay que alinear promesa y realidad migrando a VTracer real (Rust/WASM).

El plan se organiza en **5 fases** priorizadas por impacto/esfuerzo, pensadas para ejecutarse de forma incremental sin romper lo que ya funciona.

---

## 2. Diagnóstico del estado actual

### 2.1 Arquitectura (lo que ya está bien)

- **Un solo código React** empaquetado para Web (PWA), Android (Capacitor 8) y Windows (Electron 42). Esto es correcto y hay que preservarlo.
- **Cómputo 100% en cliente** vía `import()` dinámico de los modelos (carga diferida). El WASM de ONNX Runtime (~23 MB) solo se trae cuando se usa el Magic Eraser.
- **Navegación por estado** (`activeTool`) en lugar de router: simple y suficiente para 4 herramientas, pero será un límite al escalar (ver Fase 4).
- **Persistencia** en `localStorage` (tema, contador de stats, archivos recientes) y guardado nativo vía Capacitor Filesystem + Share.

### 2.2 Problemas y deudas técnicas detectadas

| # | Área | Problema | Severidad |
|---|------|----------|-----------|
| 1 | Modelos | RMBG-1.4 / RMBG-2.0 son licencia **no comercial** | Crítica |
| 2 | Velocidad | No se usa WebGPU; todo corre en WASM CPU (lento en móvil) | Alta |
| 3 | Vectorizer | Dashboard dice "VTracer WASM" pero usa `imagetracerjs` | Media |
| 4 | Modelos | Los modelos se re-descargan; caché no garantizada en WebView Android | Alta |
| 5 | Magic Eraser | El editor de pincel trabaja a resolución completa sin optimización → lag en móvil con imágenes grandes | Media |
| 6 | Escalabilidad | Navegación por estado y componentes monolíticos (MagicEraser.jsx ~550 líneas) dificultan añadir herramientas | Media |
| 7 | UX | Sin gestión de proyectos/lienzo; cada herramienta es una isla, no se puede encadenar (recortar → escalar → exportar) | Media |
| 8 | Bundle | `index.js` de ~1.7 MB + WASM ~23 MB; primer arranque pesado | Media |
| 9 | Calidad | Sin post-proceso de bordes (matting/feather) tras el recorte IA | Media |
| 10 | Offline real | Depende de descargar modelos de HuggingFace en primer uso; sin conexión no funciona la primera vez | Media |

---

## 3. Estrategia de modelos de IA (100% local y gratis)

Esta es la sección de mayor valor. Todos los modelos propuestos son gratuitos, ejecutables en el dispositivo vía ONNX Runtime Web / Transformers.js / TensorFlow.js, y **compatibles con uso comercial** (salvo donde se indique), lo que elimina el riesgo legal actual.

### 3.1 Eliminación de fondos (Magic Eraser)

| Modelo | Licencia | Tamaño aprox. | Fuerte en | Rol propuesto |
|--------|----------|---------------|-----------|---------------|
| **BiRefNet General-Lite** | MIT (comercial OK) | ~/ligero | Uso general, rápido | **Nuevo modelo "Rápido" móvil** (reemplaza RMBG-1.4) |
| **BiRefNet Matting** | MIT (comercial OK) | Medio | Pelo, semitransparencias (alpha continuo) | **Nuevo modelo "Alta Calidad"** |
| **BiRefNet General-Lite-2K** | MIT | Mayor | Imágenes de alta resolución (hasta 2560×1440) | Opción "Máx. Detalle" en desktop |
| RMBG-1.4 (actual) | CC BY-NC ❌ | ~30 MB | — | **Retirar** por licencia |
| RMBG-2.0 | Source-available NC ❌ | ~ | Mejora sobre 1.4 | Descartar por licencia |
| ISNet FP16 (`@imgly`) | — | ~80 MB | Actual "Alta Calidad" | Mantener como fallback hasta migrar |

**Recomendación:** migrar el Magic Eraser a **BiRefNet** en dos niveles — *General-Lite* (rápido, móvil) y *Matting* (calidad, pelo). Esto mejora calidad **y** resuelve la licencia de golpe. BiRefNet es la arquitectura sobre la que se construyó RMBG-2.0, así que se obtiene una calidad equivalente o superior sin la restricción comercial.

**Mejora de calidad de bordes (independiente del modelo):** añadir un paso de post-proceso de *alpha matting* / *edge feathering* sobre la máscara (guided filter o un pase de blur+threshold en el canal alfa). Convierte bordes "recortados con tijera" en transiciones suaves, que es lo que separa un recorte amateur de uno profesional.

### 3.2 Escalado / Super-resolución (Upscaler)

| Modelo | Motor | Notas |
|--------|-------|-------|
| **Real-ESRGAN (x2/x4)** vía WebGPU | TF.js / ONNX Web | Estándar de facto; maneja degradaciones reales (JPEG, ruido). `web-realesrgan` demuestra WebGPU+WebGL en navegador |
| **Real-CUGAN** | TF.js WebGPU | Excelente para ilustración/anime; complemento a ESRGAN para foto |
| Swin2SR (actual) | UpscalerJS | Mantener, pero mover a WebGPU cuando sea posible |

**Recomendación:** mantener UpscalerJS como capa de alto nivel, pero priorizar el *backend WebGPU* y añadir **Real-ESRGAN** como modelo por defecto de foto real. Clave en móvil: **procesar por tiles (mosaicos)** para no agotar la memoria GPU/RAM del teléfono con imágenes grandes.

### 3.3 Vectorización (Vectorizer)

**Migrar de `imagetracerjs` a VTracer (Rust compilado a WASM).** VTracer produce curvas Bézier reales y mucho mejor calidad en logos e ilustraciones, y es lo que el Dashboard ya promete. Alinea el producto con su propio marketing y sube la calidad notablemente. Mantener los presets actuales (logo/ilustración/foto) como capa de configuración encima.

### 3.4 Motor de ejecución: WebGPU con fallback

Implementar **detección de capacidades** y una cascada:

```
¿WebGPU disponible (Android 12+/Chrome 121+, GPU compatible)?
   → sí:  device: 'webgpu'   (3–8× más rápido)
   → no:  WASM SIMD + multihilo (fallback actual)
```

Transformers.js v3 ya soporta `device: 'webgpu'`. Esto es transparente para el usuario y da la mayor ganancia de velocidad del roadmap sin coste de infraestructura.

---

## 4. Roadmap por fases

Cada fase es entregable de forma independiente. El orden está optimizado por impacto sobre esfuerzo y por prioridad Android.

### Fase 0 — Higiene y cimientos (1–2 semanas)
*Objetivo: quitar riesgos y preparar el terreno. Poco visible, alto valor.*

- Resolver la **licencia**: retirar RMBG, integrar BiRefNet General-Lite como modelo por defecto.
- Corregir la **incoherencia del Vectorizer** (migrar a VTracer WASM real).
- Garantizar **caché de modelos** persistente en Android: guardar los pesos ONNX en el sistema de archivos vía Capacitor tras la primera descarga, para que el segundo uso sea offline e instantáneo.
- Refactor ligero: extraer la lógica de IA de los componentes a un módulo `src/engine/` (un "servicio" por herramienta), separando UI de cómputo. Facilita todo lo que viene.

### Fase 1 — Velocidad (2–3 semanas)
*Objetivo: que en un teléfono de gama media todo se sienta rápido.*

- **WebGPU + fallback WASM** con detección de capacidades (mayor ganancia individual).
- **Procesado por tiles** en Upscaler y en modelos de recorte de alta resolución, para no reventar la RAM del móvil.
- **Auto-compresión inteligente** ya existe (`compressImageIfNeeded`); afinarla por modelo y por dispositivo (detectar RAM disponible).
- **Web Workers**: mover el cómputo pesado fuera del hilo principal para que la UI no se congele durante el procesado.
- Optimizar el **bundle**: code-splitting más agresivo, precarga del WASM solo al entrar a una herramienta que lo use.

### Fase 2 — Calidad de resultados (2–3 semanas)
*Objetivo: que el output se vea profesional.*

- **BiRefNet Matting** como modo de alta calidad para pelo y bordes finos.
- **Post-proceso de alpha matting / feathering** sobre la máscara.
- **Real-ESRGAN** por defecto en Upscaler de foto; Real-CUGAN para ilustración.
- **Detección automática de tipo de imagen** (foto vs logo vs ilustración) para sugerir el mejor modelo/preset sin que el usuario decida.

### Fase 3 — Interfaz, UX y adaptabilidad (3–4 semanas)
*Objetivo: interfaz que se sienta premium y funcione perfecto en cualquier pantalla.*

- **Sistema de diseño consistente**: tokens de color/espaciado/tipografía centralizados (ya hay variables CSS; formalizarlas). Mantener la estética "brutalista/neón" pero pulir jerarquía y accesibilidad (contraste, tamaños táctiles ≥44px).
- **Editor de canvas mejorado en móvil**: zoom y paneo con gestos (pinch/drag), pincel a presión, mini-mapa. Trabajar la máscara a resolución reducida y aplicar a resolución completa solo al exportar (rendimiento).
- **Estados de carga informativos** (ya existen fases de progreso; extenderlas a todas las herramientas con tiempos estimados).
- **Onboarding** breve la primera vez y tooltips contextuales.
- **Modo offline visible**: indicador de "modelos descargados / listos offline".
- **Haptics y feedback nativo** en Android (vibración sutil al completar).

### Fase 4 — Escalabilidad del producto (4–6 semanas)
*Objetivo: convertir 4 herramientas aisladas en un flujo de trabajo.*

- **Router real** (React Router) y arquitectura de plugins para herramientas: añadir una herramienta nueva debe ser registrar un módulo, no editar `App.jsx`.
- **Lienzo/proyecto encadenable**: el resultado de una herramienta alimenta a la siguiente (recortar → escalar → convertir → exportar) sin re-subir la imagen.
- **Procesamiento por lotes (batch)**: aplicar la misma operación a varias imágenes — imprescindible para un diseñador con trabajo de volumen.
- **Historial de proyectos** persistente (ampliar `recentFiles` a proyectos con miniaturas y metadatos).
- **Biblioteca de assets** local: guardar recortes, logos vectorizados y plantillas reutilizables.

### Fase 5 — Funciones para diseñadores (continuo)
*Objetivo: features que un profesional del diseño pide conforme lo usa. Priorizar según feedback real.*

Candidatas ordenadas por valor típico para diseño:

- **Reemplazo de fondo** (color sólido, degradado, imagen, o fondos generados) tras el recorte.
- **Sombras y contornos automáticos** para productos recortados (e-commerce).
- **Plantillas y tamaños predefinidos** (redes sociales, marketplaces, print) con exportación a medida.
- **Editor de texto/tipografía** sobre la imagen para composiciones rápidas.
- **Paletas de color**: extracción de paleta desde una imagen, generador de armonías.
- **Recorte inteligente por selección** (SAM / segmentación por clic para elegir qué conservar).
- **Eliminación de objetos** (inpainting local con modelo ligero).
- **Compresión/optimización para web** con comparador de peso antes/después.
- **Exportación multi-formato en un clic** (varios tamaños/formatos a la vez).
- **Marcas de agua** y branding por lotes.

---

## 5. Priorización visual (impacto vs esfuerzo)

| Iniciativa | Impacto | Esfuerzo | Cuándo |
|------------|:-------:|:--------:|--------|
| Migrar a BiRefNet (licencia + calidad) | 🔴 Alto | 🟢 Bajo | Fase 0 |
| Caché de modelos offline en Android | 🔴 Alto | 🟢 Bajo | Fase 0 |
| VTracer WASM real | 🟡 Medio | 🟢 Bajo | Fase 0 |
| WebGPU + fallback | 🔴 Alto | 🟡 Medio | Fase 1 |
| Procesado por tiles (móvil) | 🔴 Alto | 🟡 Medio | Fase 1 |
| Post-proceso de bordes (matting) | 🟡 Medio | 🟢 Bajo | Fase 2 |
| Real-ESRGAN upscaler | 🟡 Medio | 🟡 Medio | Fase 2 |
| Editor canvas con gestos móvil | 🔴 Alto | 🟡 Medio | Fase 3 |
| Router + arquitectura de plugins | 🟡 Medio | 🟡 Medio | Fase 4 |
| Flujo encadenable + batch | 🔴 Alto | 🔴 Alto | Fase 4 |
| Reemplazo de fondo | 🔴 Alto | 🟡 Medio | Fase 5 |
| Recorte inteligente (SAM) | 🟡 Medio | 🔴 Alto | Fase 5 |

**Regla de oro:** empezar por lo que está en la esquina "alto impacto / bajo esfuerzo" (Fase 0). Son mejoras que el usuario nota de inmediato y que reducen riesgo, con poco código.

---

## 6. Métricas de éxito

Para saber si el desarrollo va bien, medir (de forma local y anónima, respetando la privacidad):

- **Tiempo de procesado** por herramienta en gama media Android (objetivo: recorte < 4 s con WebGPU).
- **Tasa de segundo uso offline** (¿la caché de modelos funciona?).
- **Calidad percibida**: comparación antes/después con y sin post-proceso de bordes.
- **Retención**: uso de la función de proyectos recientes / encadenado.
- **Peso de exportación** vs original en el Converter.

---

## 7. Riesgos y mitigaciones

| Riesgo | Mitigación |
|--------|-----------|
| WebGPU no disponible en teléfonos antiguos (< Android 12) | Fallback WASM SIMD automático; nunca dependemos solo de WebGPU |
| Memoria insuficiente en móvil con imágenes grandes | Auto-compresión + procesado por tiles + límites por dispositivo |
| Modelos grandes ralentizan el primer arranque | Descarga diferida + caché persistente + indicador de "listo offline" |
| Licencias no comerciales ocultas en nuevos modelos | Checklist de licencia obligatorio antes de integrar cualquier modelo (solo MIT/Apache/BSD para uso comercial) |
| Complejidad creciente del código | Refactor a `src/engine/` + arquitectura de plugins antes de añadir muchas features |

---

## 8. Próximo paso recomendado

Arrancar la **Fase 0** con la migración a **BiRefNet** en el Magic Eraser, porque resuelve el riesgo de licencia y sube la calidad a la vez, con poco código. Es el mejor punto de entrada: bajo esfuerzo, alto impacto, y deja el terreno listo para WebGPU en la Fase 1.

Cuando quieras, puedo:
1. Implementar la migración a BiRefNet en `MagicEraser.jsx` (código listo para probar).
2. Montar la detección de WebGPU con fallback como módulo reutilizable.
3. Arreglar el Vectorizer con VTracer WASM.

---

## Fuentes

- [briaai/RMBG-2.0 — Hugging Face](https://huggingface.co/briaai/RMBG-2.0)
- [briaai/RMBG-1.4 — Hugging Face](https://huggingface.co/briaai/RMBG-1.4)
- [BiRefNet — fal.ai (uso comercial permitido)](https://fal.ai/models/fal-ai/birefnet)
- [BiRefNet_Lite — ComfyAI docs](https://comfyai.run/documentation/BiRefNet_Lite)
- [Transformers.js v3: WebGPU Support — Hugging Face Blog](https://huggingface.co/blog/transformersjs-v3)
- [Running models on WebGPU — Transformers.js docs](https://huggingface.co/docs/transformers.js/guides/webgpu)
- [WebGPU is now supported in major browsers — web.dev](https://web.dev/blog/webgpu-supported-major-browsers)
- [web-realesrgan (Real-ESRGAN/Real-CUGAN en navegador, WebGPU/WebGL)](https://github.com/xororz/web-realesrgan)
- [Real-ESRGAN — repositorio oficial](https://github.com/xinntao/Real-ESRGAN)
- [addyosmani/bg-remove (Transformers.js client-side)](https://github.com/addyosmani/bg-remove)

---

## 9. Registro de progreso (implementación)

### ✅ Fase 0 — Higiene y cimientos (completada)
- **Capa de motor `src/engine/`** creada, separando cómputo de UI:
  - `device.js` — detección WebGPU/WASM + selección de precisión (dtype).
  - `backgroundRemoval.js` — servicio BiRefNet (MIT) con WebGPU+fallback, caché de modelos, warm-up y post-proceso de bordes (feathering).
  - `vectorize.js` — motor de vectorización con preprocesado (downscale), SVG con viewBox responsive y arquitectura lista para VTracer (`@vite-ignore`, desactivado por defecto).
  - `modelCache.js` — almacenamiento persistente, estado de caché y precarga offline.
- **Magic Eraser** migrado de RMBG-1.4 (no comercial) a **BiRefNet** (MIT): resuelve el riesgo de licencia y mejora bordes. Toggle de suavizado + panel de disponibilidad offline.
- **Vectorizer** refactorizado al motor; descripción del Dashboard corregida (honesta).

### ✅ Fase 1 — Velocidad (completada)
- `upscale.js` — motor unificado ESRGAN + Swin2SR:
  - **Tiling adaptativo**: tamaño de tile según memoria/GPU del dispositivo (evita OOM en móvil).
  - **WebGPU para Swin2SR** con fallback automático a WASM.
  - Caché de instancias/pipelines + almacenamiento persistente.
- **Web Worker de vectorización**: imagetracerjs (100% síncrono) movido a un hilo aparte con `vectorize.worker.js` → la UI ya no se congela al trazar. Fallback automático al hilo principal si el worker falla.

### ✅ Fase 5 — Adelanto: Reemplazo de fondo
- Magic Eraser ahora permite **sustituir el fondo** por transparente o color (muestras + selector personalizado), con previsualización en vivo y compositado en la descarga. Pura lógica de canvas, sin dependencias nuevas.

### Notas de verificación
- Todos los archivos validados con esbuild (sintaxis + JSX correctos).
- El `vite build` completo debe ejecutarse en Windows (el entorno de desarrollo de Claude es Linux y faltan los binarios nativos de rolldown para esa plataforma).
- Recomendado: `npm run build` + prueba en un teléfono real antes de continuar con Fase 3–4 (rediseño UI, router, batch), que se benefician de feedback de uso.

### ✅ Fase 3 — Interfaz (v1.6, no registrada hasta ahora)
- **Shell nuevo**: `BottomNav` con FAB, hoja inferior (`Sheet`) con arrastre para cerrar, pantalla `Settings`, pantalla `RecentFiles`, `ErrorBoundary`, `UploadArea`/`ChipGroup`/`ToolCard` compartidos.
- Splash 3,4 s → 1,2 s. Botón atrás nativo. `abort.js` para cancelar procesos en curso.
- Code-splitting por herramienta; alias de ONNX Runtime en `vite.config.js` (evitaba duplicar 23,5 MB en el build).

---

## 10. Iteración de diseño y modelos (sesión de septiembre 2026)

Trabajo hecho con las skills `impeccable`, `emil-design-eng` y `taste-skill`, y con los
modelos verificados uno a uno contra la API pública de Hugging Face
(`/api/models/<repo>/tree/main`) — nunca estimados.

### Modelos: catálogo nuevo

| Rol | Antes | Ahora | Peso real | Licencia |
|---|---|---|---|---|
| Recorte «Alta Calidad» | BiRefNet completo | **BEN2** (`onnx-community/BEN2-ONNX`) | 467 → **209 MB** | MIT |
| Recorte «Rápido» | BiRefNet Lite | BiRefNet Lite (sin cambio) | 109 MB | MIT |
| Recorte «Retrato» | MODNet fp16 | MODNet, **dtype por dispositivo** | 12,4 → **6,3 MB** sin GPU | Apache-2.0 |
| Upscaler por defecto | ESRGAN (UpscalerJS/TFJS) | **Swin2SR 2×** | 3,9 MB de pesos, **−1,09 MB de bundle** | Apache-2.0 |
| Upscaler máximo | Swin2SR 4× | Swin2SR 4× (dtype por dispositivo) | 14,5–27 MB | Apache-2.0 |
| **Selección por toque** | — | **SlimSAM** (`Xenova/slimsam-77-uniform`) | ~13 MB | Apache-2.0 |

Decisiones de fondo:

- **`pickDtype` dejó de devolver fp16 para todo.** Cada modelo declara en el
  catálogo los dtypes que su repo publica REALMENTE, y el motor elige según GPU,
  núcleos y RAM. El fp16 global venía de que BiRefNet no publica
  `model_quantized.onnx` — cierto para BiRefNet, falso para MODNet, que sí lo
  tiene a 6,3 MB. Se estaba desperdiciando la mitad del peso en el modelo
  pensado justo para el móvil más lento.
- **El recorte pasó al pipeline `background-removal` de Transformers.js v4.**
  Antes cada modelo declaraba a mano el tensor de entrada, el de salida y si
  necesitaba sigmoid, porque BiRefNet y MODNet no coinciden. Añadir un modelo es
  ahora una línea de catálogo.
- **`dispose()` en los motores.** Transformers.js lo exige para soltar la sesión
  ONNX; sin él, alternar entre los tres modelos de recorte dejaba tres grafos
  vivos en memoria y en móvil terminaba en OOM.
- **TensorFlow.js fuera del proyecto** (`upscaler`, `@upscalerjs/default-model`,
  `@tensorflow/tfjs`): 1,09 MB de JS que pagaba casi todo el mundo, porque el
  modelo que lo arrastraba era el que venía seleccionado por defecto.
- **SlimSAM cifra la imagen una sola vez.** El coste está en el encoder, no en
  el decoder: los embeddings se calculan al entrar en el modo y cada toque solo
  pasa por el decoder. Recalcular por toque haría la interacción inusable. Esto
  cubre «recorte inteligente por selección» de la Fase 5, que el roadmap
  marcaba como esfuerzo alto.

### Diseño: refinar la identidad y subir la expresión

- **Jerarquía en la rejilla.** Cuatro tarjetas iguales en 2×2 afirmaban que las
  cuatro herramientas valen lo mismo. Ahora es un bento: hero a fila completa
  (Magic Eraser), dos medianas, y el conversor como barra baja. En escritorio,
  molinillo de 3 columnas en lugar de 4 iguales.
- **Un solo título por pantalla.** Cada vista mostraba su nombre dos veces
  («Atrás · Ajustes» y debajo «Ajustes»). Patrón de título grande: grande en el
  contenido, y en la barra solo cuando ese titular sale con el scroll,
  detectado con `IntersectionObserver` (sin trabajo por frame).
- **Se acabó el espacio muerto.** El área de subida medía 240px fijos y dejaba
  ~500px vacíos con la acción principal fuera del alcance del pulgar. Ahora
  crece con la pantalla (`clamp(240px, 44dvh, 420px)`), va centrada en el
  espacio libre, y debajo aparece **«seguir con un trabajo reciente»**: la tira
  de últimos archivos, reabiertos a resolución completa. Es el primer paso real
  del flujo encadenado de la Fase 4 — antes, recortar y después escalar
  obligaba a salir a la galería y volver a subir el archivo.
- **Ajustes en lista agrupada** con separadores, no una tarjeta por fila (cinco
  ajustes leían como cinco módulos sin relación, al doble de alto).
- **Motion con dos papeles** en lugar de la misma entrada en todo: `rise` para
  la pantalla (con desenfoque que se resuelve) y `settle` escalonado a 30 ms
  para las piezas de una rejilla.
- **Curva de easing sin rebote**: `--ease-spring` sobrepasaba a 1,4 y rebotaba
  en cada pulsación. Ahora exponencial ease-out.
- **Barras de progreso por `transform: scaleX`** en vez de `width`: animaban
  layout en cada frame justamente mientras el hilo principal está ocupado con
  el modelo.
- **Superficies del navegador tematizadas**: `::selection` (salía en el azul del
  sistema), `caret-color`, `tabular-nums` en los datos, `text-wrap: balance`.
- Baselines alineadas entre tarjetas contiguas (descripciones a 2 líneas fijas).

### Higiene

- **`npm run lint`: 2.278 → 0 errores.** 2.274 venían de lintear los bundles
  minificados que `cap sync` copia a `android/app/src/main/assets/`; ESLint solo
  ignoraba `dist`. Los 4 reales quedaban enterrados. Los 4 (más 1 nuevo) están
  arreglados de fondo, no silenciados.
- **Versión unificada en 1.6.0.** `Settings.jsx` la llevaba a mano y decía
  1.5.0 con la APK publicada como 1.6; ahora se inyecta desde `package.json` en
  tiempo de build.

### Fase 4 — Encadenado entre herramientas (hecho)

- **`src/workspace/`**: navegación y «trabajo en curso» en un solo sitio
  (`WorkspaceProvider`, `context.js`, `useHandoff`). El resultado de una
  herramienta alimenta a la siguiente sin volver a subir el archivo:
  escalar → «Continuar en Converter» y la imagen ya está puesta.
- **Sin React Router, a propósito.** Un router resuelve enlaces profundos e
  historial del navegador; esta app corre en un WebView de Capacitor donde no
  hay URLs que compartir y el botón atrás de Android ya se atiende a mano. Lo
  que faltaba para encadenar era estado compartido, no rutas. La navegación sí
  quedó centralizada, que era el requisito de fondo: si algún día hacen falta
  enlaces profundos, se añade entonces sin rehacer nada.
- **`toolCatalog.js` es ahora el único registro**: antes la misma herramienta
  estaba declarada en tres sitios paralelos (`TOOL_CARDS`, y `TOOLS` y
  `PRELOADERS` en App.jsx), así que añadir una eran cuatro ediciones y
  olvidarse de una fallaba en silencio. Registrar una entrada da tarjeta,
  precarga, título y encadenado.
- `ChainNext` aparece junto a guardar, nunca en su lugar, y el conversor cierra
  la cadena (`terminal: true`): exportar y volver a recortar no es un flujo
  real.

### Bugs encontrados al probarlo (estaban en la v1.6 publicada)

- **El Format Converter estaba roto del todo.** `import { Image } from
  'lucide-react'` tapaba el constructor global del navegador, así que los tres
  `new Image()` del archivo lanzaban «Image is not a constructor». Y como
  `getImageInfo` no tenía `onerror`, la promesa no se resolvía nunca: la
  herramienta se quedaba con el archivo puesto, sin vista previa y sin mensaje.
  Silencioso. Arreglado con alias (`Image as PngIcon`) y manejo de error.
  Mismo alias preventivo en `UploadArea` (`History` tapa `window.history`).
- **Swin2SR no funciona** con el onnxruntime-web 1.26 que trae Transformers.js
  4.2. Los tres repos fallan igual, en WASM y WebGPU, con cualquier dtype:
  `Shape mismatch attempting to re-use buffer {1,3,120,160} != {1,3,240,320}`
  — el planificador de memoria de ORT reserva para la salida un buffer del
  tamaño de la entrada. Probados sin éxito `enable_mem_pattern: false` y
  `graphOptimizationLevel: 'disabled'`. Es un fallo del export, no de la
  integración.
  **Consecuencia: se revierte la retirada de TensorFlow.js.** Cambiar el
  Upscaler a Swin2SR por defecto habría dejado la herramienta inservible; se
  vuelve a ESRGAN, que sí funciona (verificado: 128×96 → 256×192), y se pagan
  otra vez los 1,09 MB de bundle. Un upscaler roto no vale nada por ligero que
  sea. Reintentar al subir de versión Transformers.js.
- Doble consumo de la imagen encadenada: `setPending(null)` es asíncrono, así
  que las dos pasadas de efectos de StrictMode cargaban la imagen dos veces y
  la segunda revocaba el object URL de la primera. Resuelto con un id por
  entrega.
- El patrón de título grande no reenganchaba al llegar una herramienta por
  `Suspense`: el observador no encontraba el titular en el primer frame y el
  nombre de la pantalla anterior se quedaba en la barra. Ahora reintenta.

### Fase 3 — Gestos, háptics y splash (hecho)

Trabajo guiado por la skill `apple-design` (*Designing Fluid Interfaces*, WWDC
2018) y `capacitor-splash-screen`, localizada con la skill `find-skills`.

**Gestos en el editor** (`useCanvasGestures.js` + `spring.js`)

- Pellizco para acercar (1×–8×), dos dedos para desplazar, doble toque para
  encajar. Reparto estándar de apps de dibujo: **un dedo pinta, dos encuadran**.
  Antes, afinar una máscara en un móvil era pintar a ciegas — la imagen entraba
  entera en 55vh y el pelo de un retrato medía dos píxeles.
- El transform se aplica **al propio `<canvas>`**, no a un envoltorio:
  `getBoundingClientRect()` ya devuelve el rectángulo transformado, así que la
  conversión de coordenadas del pincel sigue siendo correcta con cualquier zoom
  sin tocar una línea de su código.
- **Muelle propio en 90 líneas** en vez de Motion/Framer Motion (~40 KB): la app
  promete funcionar sin conexión y aquí solo hay que interpolar tres números.
  Parámetros al estilo de Apple (`response` + `damping`), no masa/rigidez.
- Seguimiento 1:1 con los dedos en pantalla; al soltar, la **velocidad del gesto
  se entrega al muelle**, así que no hay costura entre arrastrar y asentarse.
  Punto de reposo **proyectado** con la fórmula de decaimiento exponencial de
  iOS, no con la de libro de física.
- **Resistencia progresiva** fuera de los topes en lugar de parar en seco.
- Todo **interrumpible**: volver a pellizcar durante el asentamiento lo redirige
  desde el valor en pantalla, sin saltos.
- Respeta `prefers-reduced-motion`: sin muelle, colocación directa.

**Háptics** (`haptics.js`, `@capacitor/haptics`)

Cuatro funciones con nombre de momento, no una `vibrate(ms)` genérica que
invite a salpicar vibraciones. Se usan solo donde hay significado: al terminar
el recorte (la gente deja de mirar la pantalla), al aplicar una selección por
toque, al cambiar de herramienta y al fallar. Respaldo a la Vibration API en
web.

**Splash**

El logo **se dibuja** en lugar de aparecer: los dos paths llevan
`pathLength="1"`, lo que normaliza la longitud del trazo y permite animar
`stroke-dashoffset` en unidades 0..1 sin medirlos con JS. El marco entra
primero y la figura después. La salida es un material que se va —desenfoque y
escala a la vez— no una opacidad que baja. El logo pasa a `currentColor`: antes
era un violeta fijo que en tema claro perdía contraste.

### Verificado

Pellizco 1×→4×, desplazamiento, rubber-band (990% durante el gesto → 800% al
soltar) y muelle (converge en 39 frames, sin rebote con damping 1) comprobados
en el navegador con eventos de puntero sintéticos.

**No se pudo comprobar el doble toque ni el asentamiento visual**: el panel del
navegador estaba oculto y ahí `requestAnimationFrame` no dispara ni un frame,
así que ninguna animación de muelle corre. La matemática del muelle sí se
verificó aparte, sustituyendo rAF por un reloj de `setTimeout`.

### Vectorizer: motor nuevo y resultado primero (hecho)

Salió de una prueba real del usuario: «no veo el resultado a menos que haga
scroll, además el resultado es deficiente». Las dos cosas eran ciertas y
medibles.

**Calidad — imagetracerjs no traza curvas, traza polilíneas.** Medido sobre un
círculo perfecto de 400×400:

| Motor | Curvas | Rectas |
|---|---|---|
| imagetracerjs, preset «Logo» que la app aplicaba sola | 2 | **222** |
| imagetracerjs, mejor ajuste posible de `qtres` | 24 | 168 |
| **Potrace WASM** | **39** | 25 · 64 ms |

Aflojar tolerancias no lo arregla: es el límite del algoritmo. Un círculo de
222 segmentos rectos pesa más, se ve facetado al ampliar y es imposible de
editar en Illustrator o Figma — lo contrario de para qué se vectoriza un logo.

Sobre el logo de prueba completo, el cambio de motor da **123 curvas Bézier y
33 paths conservando los colores**, frente a **4 paths aplastados a una sola
tinta** (el preset «Logo» forzaba monocromo y destruía cualquier logo de más de
un color).

- **VTracer se descartó tras probarlo**, no por decisión de diseño: el paquete
  `vtracer-wasm` (0.1.0) lanza un panic «unreachable» con cualquier entrada,
  incluso con configuración vacía. Queda cerrada la deuda que venía de Fase 0.
- Potrace resultó además ~40× más rápido, así que se retiró el Web Worker que
  existía solo porque imagetracerjs es síncrono y congelaba la interfaz.
- Los controles pasan al vocabulario de potrace: redondeo de esquinas
  (`alphamax`), fidelidad al contorno (`opttolerance`), eliminar motas
  (`turdsize`) y niveles de color (posterización).
- Fuera `imagetracerjs`; el chunk del Vectorizer baja de 32 kB a 11,6 kB.

**UX — el resultado estaba fuera de pantalla.** Medido en un móvil de 375×812:
siete grupos de controles ocupaban **562px** y la vista previa empezaba en
**y=741**, es decir, debajo del borde inferior. Se subía una imagen y no se
veía; se trazaba y tampoco.

- Resultado arriba, presets en una fila bajo él, y los ajustes finos en la hoja
  inferior (el patrón que ya funcionaba en el Magic Eraser).
- El comparador pasa a dos columnas también en móvil: apilado duplicaba el alto
  y devolvía el scroll que este cambio venía a quitar. Comparar es ver las dos
  cosas a la vez.
- Nueva estadística **«Curvas Bézier»**, que es justo lo que distingue un vector
  utilizable de una polilínea con muchos puntos.

Resultado: vista previa de y=741 a **y=163**, y el scroll total de 1132px a
**812px** — exactamente el alto de la pantalla, sin scroll.

### Vectorizer: detección de tintas y bucle de ajuste (hecho)

**El resultado era un callejón sin salida.** Al obtener un trazado, el botón
«Trazar» se sustituía por «Descargar»: cambiar un preset no hacía nada y la
única salida era «Cancelar», que borraba la imagen y obligaba a volver a
subirla. Ahora el botón vuelve a «Volver a trazar» en cuanto se toca un
ajuste, y «Descargar» sigue disponible como acción secundaria porque el SVG
anterior sigue siendo válido.

**Re-trazado en vivo cuando sale barato.** Medido: un logo son 52 ms a 400px y
153 ms a 1600px, así que se puede mover un control y ver el resultado cambiar
(debounce de 250 ms). Una foto a 32 niveles se va a 1,4 s, y ahí mover un
slider bloquearía la interfaz en cada tick. El umbral (350 ms) lo decide **lo
que costó el trazado anterior**, no una suposición sobre el dispositivo.

**Detección de tintas, no solo de tipo.** El preset «Logo» iba antes SIEMPRE a
monocromo —y destrozaba logos de varios colores— y después de la migración
SIEMPRE a multicolor, que posteriza de más un logo de una tinta. Ahora
`imageAnalysis` cuenta las tintas con peso real (>1,5% de los píxeles opacos,
lo que descarta el antialiasing de los bordes) y decide:

- una sola tinta → monocromo, **con esa tinta ya preseleccionada**;
- varias → color, con los niveles de posterización que la imagen usa de verdad
  en vez de un número fijo.

Verificado en cuatro casos: logo de una tinta sobre blanco, logo de tres
tintas, logo cyan sobre transparente y dos tintas sobre transparente.

**Presupuesto de memoria.** Potrace traza una capa binaria por nivel, así que
coste y memoria escalan con píxeles × niveles. A 1600² con 48 niveles el WASM
moría con «Out of memory», y —peor— quedaba con `exit(2)`: **todo trazado
posterior fallaba hasta recargar la app**. Ahora hay un presupuesto que
reescala la imagen según los niveles pedidos, y un `resetPotrace()` que tira la
instancia tras un panic para que el siguiente intento arranque limpio.
Verificado: el caso que antes reventaba ahora resuelve reescalando a 913² en
1,3 s, y el trazado siguiente vuelve a 1600² sin problema.

### Fidelidad del trazado y momento de resultado (hecho)

**Fidelidad: mi fórmula de niveles partía de una premisa falsa.** Asumí que
«niveles de posterización» equivale a «número de colores», así que sugería
tantos niveles como tintas detectadas. No es eso: potrace divide el ESPACIO de
color en N bandas, y con 4 bandas no se representan 4 tintas, se aplasta la
imagen entera.

Medido rasterizando el SVG de vuelta y comparándolo píxel a píxel con el
original (error medio por canal, 0 = idéntico):

| Niveles | 4 | 6 | 8 | 10 | 20 | 24 |
|---|---|---|---|---|---|---|
| Error | 19,6 | 13,7 | 9,1 | 4,6 | 3,3 | **1,3** |

Y el coste **no se mueve**: 9 KB y ~83 ms en todos los casos, porque un logo
tiene pocas regiones por muchas bandas que se pidan. Suavizado, detalle y
motas resultaron irrelevantes en comparación: moverlos todos a la vez bajaba
el error de 19,62 a 19,55.

Presets a 24 niveles (16 en foto, donde el coste sí escala y de eso se encarga
el presupuesto de memoria del motor). Sobre el logo de prueba: de 4 paths
aplastados a **184 curvas Bézier en 8,6 KB**, reproduciendo anillo, trapecio,
texto y barra.

### Impacto visual: el momento en que la herramienta termina

Referencias aportadas por el usuario (una app de podcast en violeta y una de
fitness en lima) que comparten un idioma del que Paimon no tenía nada: **el
acento ocupando toda la superficie en los momentos clave** y **numerales
enormes como contenido**.

`ResultBurst` es ese momento. Procesar con IA tarda entre segundos y minutos y
al terminar la app no decía nada: la recompensa de esperar era una imagen que
cambiaba sin avisar. Ahora entra una superficie del color de la herramienta
con el dato a tamaño de titular — 184 curvas, 2× más píxeles, 512×512 px
recortados.

Es el **único** sitio de la app donde el acento ocupa toda la superficie, y por
eso funciona: si estuviera en todas partes no señalaría nada. Y se anima
porque es un evento raro (una vez por trabajo, no cien veces al día); la misma
animación en algo frecuente sería un peaje.

Detalles: curva de cajón (`cubic-bezier(0.32,0.72,0,1)`) para la entrada,
salida más rápida que la entrada —ya te has enterado y lo que quieres es ver
tu resultado—, entrada desde `scale(0.96)` y no desde 0, y respeto a
`prefers-reduced-motion`. Las estadísticas del resultado suben de 1,1rem a
escala de titular, con la primera en el color de la herramienta.

### Motor de vectorización: VTracer (hecho)

Tercer motor, y el que el roadmap pedía desde la Fase 0. Se llegó a él
probando los seis paquetes que existen, no descartando sobre el papel:

| Paquete | Resultado |
|---|---|
| `vtracer-wasm` 0.1.0 | panic «unreachable» con cualquier entrada, incluso config vacía |
| `@visioncortex/vtracer` | build de Node: carga el .wasm con `fs.readFileSync` |
| `vectortracer` | carga, pero solo expone el convertidor binario |
| **`wasm_vtracer`** | **funciona en navegador, API completa de color** |

Requiere `vite-plugin-wasm` (los builds de bundler de wasm-pack usan
`import * as wasm from './x.wasm'`). El acompañante habitual
`vite-plugin-top-level-await` **no** se puede usar: depende de rollup y Vite 8
va sobre rolldown.

**Por qué VTracer y no potrace.** Potrace es un trazador binario: el color lo
consigue posterizando en N bandas de luminancia y trazando una capa por banda,
lo que apila formas solapadas para representar un color plano. VTracer agrupa
colores de verdad y emite una figura por región real. Medido con la misma
métrica de fidelidad:

| Caso | VTracer | Potrace |
|---|---|---|
| Logo | err 1,31 · 6 KB · **16 paths** | err 1,25 · 10 KB · 55 paths |
| Transparencia | err **0,75** · **2 KB** · **3 paths** | err 3,33 · 10 KB · 68 paths |
| Foto | err 10,0 · **51 KB** · **101 paths** | err **5,37** · 172 KB · 406 paths |

En logo empatan en fidelidad con 3,4× menos paths. Con transparencia no hay
comparación —3 paths contra 68— porque potrace trata el alfa como una banda
más. Solo en foto potrace es más fiel, a cambio de un SVG 3,4× más pesado con
406 figuras apiladas; vectorizar una foto siempre es estilizarla, y 101
figuras limpias sirven más que 406 bandas.

En la app, sobre el mismo logo: **230 curvas, 16 paths, 6,8 KB** frente a
184 curvas, 51 paths y 8,6 KB de potrace.

Efectos colaterales: desaparece el concepto de «niveles de posterización» (que
ya había costado una premisa equivocada) y con él el presupuesto de memoria,
porque VTracer no traza N capas. Los controles pasan a su vocabulario: riqueza
de color, agrupar tonos parecidos, esquinas vivas y eliminar motas.

### El idioma visual, extendido al resto de pantallas (hecho)

Lo estrenado en el momento de resultado se aplica donde ya había datos que no
se estaban tratando como tales:

- **Dashboard**: el contador era una línea de 0,82rem perdida bajo el saludo.
  Pasa a tarjeta propia con el número a `clamp(2.4rem, 14vw, 3.6rem)` en el
  acento. Es el único número que la app sabe de ti.
- **La píldora «funciona sin conexión» baja del antetítulo.** Estaba ENCIMA del
  titular, que es el patrón que hace que un titular parezca pie de foto. Ahora
  va debajo, como lo que es: un dato sobre el producto.
- **Saludo y títulos de herramienta** suben a la misma escala
  (`clamp(2.1rem, 10vw, 3rem)`) con tracking apretado a -0,035em: en un titular
  grande, el espaciado del cuerpo se lee demasiado suelto.
- **Ajustes**: «1/3», «WebGPU» y «106 MB» son datos, no etiquetas. Van en el
  acento y a más cuerpo, así que se leen antes que el título de su fila.
  «Oscuro» y «Borrar» se quedan como texto normal porque no son métricas.
- Etiquetas de sección con más aire encima que debajo: una etiqueta pertenece a
  lo que viene después, no a lo que la precede.

El acento a superficie completa sigue reservado al momento de resultado. En el
resto se usa para el DATO, no para el contenedor — si el color pleno estuviera
en todas partes dejaría de señalar nada.

### WebGPU: el recorte fallaba en GPUs con 16 búferes (hecho)

Reportado desde el dispositivo del usuario al eliminar un fondo:

```
failed to call OrtRun() ... shader_helper.cc:293
Too many storage buffers in shader. Current: 17, Max is 16
```

Los modelos de segmentación (BiRefNet, BEN2, MODNet, SlimSAM) compilan shaders
que necesitan 17 storage buffers. **16 es el MÍNIMO que exige la especificación
WebGPU**, así que muchísimos dispositivos reportan exactamente 16: toda Intel
integrada —la máquina de desarrollo incluida, que reproduce el fallo— y buena
parte de los Android. No es un caso raro.

**Lo que lo hacía incurable:** el fallback de WebGPU a WASM envolvía SOLO la
carga del modelo, y los límites del adaptador no se comprueban hasta que se
compilan los shaders, es decir en la primera inferencia. El modelo cargaba
tan tranquilo y reventaba al ejecutarse, fuera del try/catch. Es el mismo hueco
que ya había detectado con Swin2SR y que no llegué a cerrar aquí.

**Arreglo:** prechequeo en `device.js`. Se lee
`adapter.limits.maxStorageBuffersPerShaderStage` al detectar capacidades y se
expone `heavyWebgpu`; por debajo de 17 los motores van directos a CPU. Así no
se descargan 109 MB a la GPU para tirarlos.

Se mantiene además un reintento alrededor de la EJECUCIÓN (no solo de la carga)
por si aparece otro límite distinto, y Ajustes explica el motivo en lugar de
decir «CPU» a secas: «Tu GPU admite 16 búferes por shader y los modelos
necesitan 17».

Verificado en la máquina que reproduce el fallo: `webgpu: true`,
`heavyWebgpu: false`, 16 búferes, y el recorte completa en 1,99 s por CPU.

### `std::bad_alloc`: BiRefNet y BEN2 no corren sin GPU (hecho)

Segundo fallo reportado desde el dispositivo del usuario, tras arreglar el de
los storage buffers: `OrtRun ERROR_CODE: 6, std::bad_alloc` sobre una foto de
boda con el modelo «Rápido».

Lo investigado, en orden:

1. **`disposeModels()` existía pero no lo llamaba nadie.** Cada modelo probado
   se quedaba residente: probar «Retrato» y luego «Rápido» dejaba los dos en el
   heap de WASM. Arreglado — ahora solo hay un modelo residente a la vez.
2. **La imagen entraba a resolución completa.** Se comprimía solo por encima de
   2,5 MB. Ahora se reescala SIEMPRE a 1024px: los modelos trabajan a 1024²
   internamente, así que darles más píxeles no mejora la máscara y sí infla los
   búferes. La máscara se aplica después sobre el original a resolución
   completa, así que la exportación no pierde calidad.
3. **Aun así falla.** Con página limpia, un solo modelo cargado y entrada de
   768×1024, BiRefNet Lite sigue muriendo con `std::bad_alloc` en CPU.
4. **No se puede bajar la resolución del modelo**: el grafo ONNX tiene las
   dimensiones FIJAS a 1024×1024 — forzar 512 da «Got invalid dimensions for
   input: input_image».
5. **Degradar tras el OOM tampoco sirve**: cuando el heap de WASM se agota
   queda inservible para el resto de la sesión, así que ni MODNet arranca
   después. Comprobado.

**Conclusión: BiRefNet Lite y BEN2 son GPU-only en la práctica.** MODNet (12 MB,
512²) es el único del catálogo que corre sin GPU — verificado, 1,99 s.

Por eso cada modelo declara ahora `cpuCapable`, y en un dispositivo sin GPU
capaz **la lista solo ofrece los que puede ejecutar**, con el motivo escrito:
«Rápido y Alta Calidad necesitan una GPU con 17 búferes por shader; la tuya
admite 16». Ofrecer un modelo que va a reventar —y a dejar el heap muerto para
el resto de la sesión— es peor que no ofrecerlo.

Verificado: foto de 7,7 MP, recorte completado sin error.

**Limitación de producto, no resuelta:** en una GPU de 16 búferes (Intel
integrada y buena parte de los Android) solo queda MODNet, que es un modelo de
*matting* de retrato — bueno con personas, flojo con objetos. Buscar un modelo
general que corra en CPU (grafo dinámico o resolución menor) es el siguiente
paso para el Magic Eraser.

### Modelo general sin GPU y bordes de entrega (hecho)

Dos peticiones que se refuerzan: un modelo general que corra sin GPU, y que el
primer resultado ya valga como entregable.

**U²-Netp: el modelo general que faltaba.** Revisados contra la API de HF:

| Candidato | Veredicto |
|---|---|
| `onnx-community/ISNet-ONNX` | **AGPL-3.0** — vírica, descartado |
| `imgly/isnet-general-onnx` | MIT pero 1024², mismo problema de memoria |
| `BritishWerewolf/U-2-Net` | Apache-2.0, 168 MB — demasiado |
| **`BritishWerewolf/U-2-Netp`** | **Apache-2.0, 4,4 MB, 320²** |

320×320 contra los 1024² de BiRefNet son ~10× menos memoria de activaciones:
es el único modelo GENERAL que cabe en el heap de WASM. Verificado con un
objeto no humano (una taza): carga 3,8 s, inferencia 1,57 s, máscara con rango
completo.

Transformers.js no puede ejecutarlo —«Unsupported model type u2net» y «Unknown
image_processor_type: U2NetImageProcessor»— así que va por **ONNX Runtime
directo**, con el preprocesado escrito a mano a partir de lo que declara su
propio config. De sus siete salidas se usa la primera; las otras seis son
supervisión profunda, etapas intermedias peores.

**Bordes: tres problemas, tres pasos** (`matting.js`), aplicados ahora a TODOS
los modelos y no solo al alfa del pipeline:

1. **Filtro guiado** (He et al., con imágenes integrales: el coste no depende
   del radio). Reajusta el alfa usando la luminancia de la imagen como guía,
   así la transición se pega a los bordes reales. Es lo que salva una máscara
   de 320² escalada a 900.
2. **Encoger y endurecer**: la máscara sobra un píxel o dos, y ese anillo lleva
   color del fondo.
3. **Descontaminar el color**: un píxel semitransparente es `C = a·F + (1-a)·B`.
   Conocidos C y a, se despeja F estimando B con el fondo cercano. Sin esto,
   recortar sobre fondo blanco y pegar sobre fondo oscuro deja una orla clara
   que delata el recorte.

Medido sobre objeto rojo oscuro (luminancia 50) en fondo claro (241):

| | Sin refinado | Con refinado |
|---|---|---|
| Píxeles de borde difuso | 9.853 | **460** |
| Luminancia media del borde | 178 | **82** |

178 significa que el borde era casi todo color de fondo. El escalado de la
máscara pasa además a bilineal: con vecino más cercano, 320² a 900 salía
escalonado antes incluso de refinar.

### Bordes blancos y pixelados: un fallo mío y una segunda pasada (hecho)

Reportado con un resultado real: «no termina de eliminar el fondo y los bordes
quedaron blancos y pixelados». Las dos cosas eran ciertas y tenían causas
distintas.

**1. El borde blanco era un fallo que introduje yo.** El orden del refinado
estaba invertido: se endurecía el alfa y DESPUÉS se intentaba descontaminar,
pero descontaminar solo actúa sobre píxeles semitransparentes. Instrumentado
sobre una máscara de 320² escalada a 1600:

| Etapa | Píxeles semitransparentes |
|---|---|
| Máscara cruda | 15.834 |
| Tras el filtro guiado | 47.884 |
| **Tras mi `sharpenAlpha`** | **0** |

Cero. La descontaminación corría sobre una franja vacía y no hacía nada, así
que el anillo de color de fondo se quedaba ahí, opaco — eso es la orla blanca.
Y de paso el endurecido dejaba nítida la escalera de la máscara de baja
resolución. Peor aún: en el commit anterior interpreté esa franja reducida a
460px como una mejora, cuando era el síntoma.

Arreglado: descontaminar sobre el alfa BLANDO, y endurecer al final con una
transición proporcional al factor de escalado en vez de un 0,12 fijo. El radio
del filtro guiado también pasa a depender de ese factor: con 4px fijos, una
máscara de 320² sobre una imagen de 1600 no se corregía.

Medido, sujeto de luminancia 20 sobre fondo de 239:

| | Antes | Después |
|---|---|---|
| Luminancia media del borde | 178 | **8** |
| Píxeles de borde casi blancos | muchos | **0** |
| Franja antialias | 0 | **3.673** |

**2. El fondo residual y la pixelación venían de la resolución de máscara.**
U²-Netp trabaja a 320×320 pase lo que pase: en una foto de 1600, cada píxel de
máscara cubre cinco, y los huecos finos —como el que queda entre dos personas—
se pierden.

Se añade una **segunda pasada sobre el sujeto**: con la máscara gruesa se
calcula la caja que lo encierra, se recorta con un 8% de margen y se repite la
inferencia. Esos mismos 320×320 cubren ahora bastante menos superficie, así que
el detalle sube en proporción. Dentro del recorte manda la máscara fina y solo
la fina; fuera manda la gruesa, que allí solo tiene que decir «esto es fondo».

Solo se hace si el sujeto ocupa menos del 55% del encuadre: si ya llena la
foto, la segunda pasada vería lo mismo y sería tiempo tirado. El margen del 8%
no es decorativo — sin él el borde del recorte coincide con el del sujeto y el
modelo pierde el contexto para separarlo.

Medido con dos figuras y un hueco fino entre ellas: **fondo residual 0,00%**,
borde a luminancia 26 (sujeto 20–42, fondo 239), cero píxeles blancos.

**Coste:** dos inferencias en vez de una, ~5,7 s contra ~3 s en una imagen de
2,25 MP por CPU.

**Límite que sigue en pie:** 320×320 es la resolución nativa del modelo. La
segunda pasada la mejora donde está el sujeto, pero un pelo suelto sobre fondo
claro sigue por debajo de lo que resolvería BiRefNet con GPU.

### El refinado empeoraba el caso difícil (hecho)

El usuario reportó que el resultado era «igual o algo peor». Tres pruebas
sintéticas seguidas me dijeron que había mejorado — figuras planas de color
sólido, que no se parecen en nada a una foto real. Solo con **la imagen
original** se pudo ver qué pasaba. Lección: medir sobre proxies sintéticos
valida la implementación, no el resultado.

Medido en la foto real (vestido blanco, pared beige):

| | Luminancia | RGB |
|---|---|---|
| Pared | 211 | 214, 209, 202 (cálida) |
| Vestido | 247 | 247, 247, 247 (neutro) |

**Dos fallos, los dos míos:**

1. **La guía del filtro era solo luminancia.** 36 niveles de diferencia —un
   14%— contra una separación de croma enorme: la pared tiene 12 puntos entre
   canales y el vestido cero. Y donde la varianza local es casi nula,
   `cov/(var+eps)` degenera: el filtro deja de pegarse a bordes y se comporta
   como un desenfoque del alfa. Emborronaba justo donde más falta hacía afinar.
   → La guía incorpora ahora la distancia al gris, que es exactamente lo que
   separa un blanco neutro de un beige.

2. **Endurecer una máscara de baja resolución revela la escalera, no detalle.**
   Con 320² sobre una imagen de 1024, cada píxel de máscara cubre tres. Dar
   contraste al borde no saca detalle que no existe: saca el escalón. El borde
   blando del resultado sin refinar lo disimulaba mejor — por eso «se veía
   peor». → Por encima de 2× de escalado ya no se endurece nada.

Comparado sobre el mismo recorte ampliado de la foto real: el crudo deja una
banda gris de pared pegada al brazo y el borde difuso; el refinado nuevo la
limpia sin introducir escalera.

**Lo que sigue siendo del modelo, no del refinado:** la máscara recorta parte
del brazo de la novia. Eso es resolución nativa de U²-Netp (320²) y ningún
post-proceso lo inventa.

### ISNet: el modelo de 1024² que sí cabe en CPU (hecho)

El usuario priorizó el brazo cortado sobre el borde. Eso era resolución de
máscara, así que hacía falta un modelo general de más resolución que no muriera
con `std::bad_alloc`.

Candidatos revisados por licencia y peso:

| Repo | Licencia | Veredicto |
|---|---|---|
| `onnx-community/ISNet-ONNX` | AGPL-3.0 | vírica, descartado |
| `BritishWerewolf/IS-Net` | Apache-2.0 | solo fp32, 170 MB |
| `Ko033/isnet-general-use-onnx` | Apache-2.0 | fp16 84 MB — **más lento** (13,3 s) |
| **`xrds/isnet-general-onnx-int8`** | **MIT** | **42 MB, 11,2 s** |

**Por qué ISNet cabe donde BiRefNet no**, pese a trabajar los dos a 1024²:
BiRefNet usa un backbone transformer y sus activaciones de atención no caben en
el heap de WASM; ISNet es convolucional (bloques RSU, como U²-Net), así que su
huella es mucho menor. Comprobado ejecutándolo, no supuesto.

Contraintuitivo pero medido: el **int8 de 42 MB es más rápido que el fp16 de
84 MB** (11,2 s contra 13,3 s) y detecta mejor el brazo fino (0,85 contra 0,79).

Comparado sobre la foto real del usuario, recorte del brazo de la novia:

| | U²-Netp 320² | ISNet 1024² |
|---|---|---|
| Tiempo | 5,4 s | 15,0 s |
| Banda de pared pegada al brazo | sí, visible | **no** |
| Contorno de la mano | difuso | definido |

Entra como **«Máximo detalle»**, junto a «General» (rápido). Sin segunda pasada:
con la máscara ya a la resolución de la imagen no hay detalle que ganar y
duplicaría los 11 s. Una sola sesión ONNX residente, como con los pipelines:
42 MB sumados a otro modelo cargado son otra vez `bad_alloc`.

### «General» pasa a ser el más exacto, no el más rápido (hecho)

Petición: que la opción por defecto dé el mejor resultado posible y que el
usuario solo tenga que retocar en casos concretos. Eso invierte el criterio con
el que estaba ordenado el catálogo.

| | Antes | Ahora |
|---|---|---|
| **General** | U²-Netp 320² | **ISNet 1024²** |
| Rápido | — | U²-Netp 320² |
| Retrato | MODNet 512² | MODNet 512² |

El primero de la lista es el que se preselecciona en un dispositivo sin GPU, así
que el orden del catálogo ES la decisión por defecto. La detección automática
también deja de sugerir modelos que no arrancan y apunta a «General».

**Comprobado que no hay pérdida en la exportación.** La preocupación era que una
máscara de 1024² aplicada a un original de 1920 reintrodujera el escalonado.
Medido sobre la exportación real a 1920×1920:

- **259.726 píxeles semitransparentes conservados** — el antialias sobrevive al
  escalado, que es lo que distingue un borde suave de una escalera.
- 10 saltos bruscos en 384 filas analizadas, sobre un borde casi vertical.

El escalonado venía de los 320², no del escalado en sí: un alfa ya suavizado se
amplía suave. La máscara se sigue aplicando al original a resolución completa.

**Lo que cuesta:** la opción por defecto pasa de ~5 s a ~15 s por CPU. Es el
precio de diez veces más píxeles de máscara, y es la decisión que pidió el
usuario: menos retoque manual a cambio de más espera. «Rápido» sigue ahí para
cuando la prioridad sea la otra.

### La selección por toque estaba muerta, y era justo el arreglo que faltaba

Petición: «mejoró el resultado del borrado, pero aún confunde algunos elementos
con el fondo».

Esa confusión no es un umbral mal puesto: la máscara del modelo no se binariza
en ningún punto (se normaliza min-max), así que un elemento que desaparece es
una decisión semántica del modelo, no un recorte numérico. Ningún modelo de
segmentación acierta siempre. Lo que tiene que existir es un camino de
corrección rápido — y ese camino existía, el modo «seleccionar tocando»
(SlimSAM), pero estaba roto por tres sitios a la vez.

**Reproducido en la app**, con una figura de prueba cuyo brazo es casi del color
de la pared:

| | antes | después |
|---|---|---|
| cuerpo (contraste alto) | 100% conservado | 100% |
| brazo (contraste bajo) | **0% conservado** | 71% |

**1. SlimSAM no cargaba, en ningún equipo sin GPU utilizable.**

```
[sam] wasm/fp16 no carga: Can't create a session. ERROR_CODE: 1
  Attempting to get index by a name which does not exist:
  InsertedPrecisionFreeCast_/vision_encoder/.../SimplifiedLayerNormFusion
```

Fallan el encoder Y el decoder: el grafo fp16 de SlimSAM no lo sabe cargar ONNX
Runtime en WASM. ¿Por qué se pedía fp16 en un equipo que corre en CPU?
`pickDtype()` ramificaba sobre `backend.webgpu` —«¿hay GPU?»— cuando lo que
importa es «¿dónde va a correr esto?». Medido en este equipo:

```
webgpu: true, maxStorageBuffers: 16  →  heavyWebgpu: false  →  corre en WASM
pickDtype antiguo → fp16   (pesos de GPU ejecutados en CPU)
pickDtype nuevo   → quantized
```

Y el fallback no podía salvarlo porque reintentaba cambiando el DISPOSITIVO:
ya estaba en `wasm`, así que repetía literalmente lo que acababa de fallar. Lo
que hay que recorrer es la lista de precisiones. Arreglado en los dos sitios
que tenían el mismo patrón (`loadSam` y `loadPipeline`), con corte si el fallo
es del adaptador —cambiar de precisión no arregla un límite de la GPU, solo
descarga otro modelo para estrellarlo igual.

Efecto colateral medido: «Retrato» pasa de 11,3 MB (`q4f16`) a 6,3 MB
(`quantized`). En CPU no hay aritmética fp16; preferir formatos enteros es más
pequeño y más rápido, así que las dos listas de precisión (gama baja y resto)
se unifican en una.

**2. El toque SUSTITUÍA la máscara entera en vez de corregirla.**

Si el recorte automático acertaba en el 95% de la figura y se dejaba un brazo,
tocar el brazo tiraba ese 95% y dejaba solo lo que SlimSAM reconociera del
brazo. Lo contrario de corregir. Ahora se compone: `max` para recuperar, `min`
para quitar — unión e intersección difusas, que respetan el alfa blando de
ambos lados sin oscurecer el solape.

Se compone contra la máscara de ANTES de la selección, no contra la actual: los
toques siguientes refinan la misma región con más puntos, y si la versión
refinada encoge, acumular sobre el resultado anterior dejaría pegado el
sobrante del toque previo.

En la barra aparecen las dos direcciones («Recuperar» / «Quitar») en el hueco
que deja el tamaño de pincel, que en ese modo no significa nada.

**3. La región recuperada volvía con el borde en escalera.**

El decoder resuelve a 256²: binarizar ahí y ampliar a 1280 multiplica cada
escalón por cinco. Con `binarize: false` llegan los logits interpolados, que
cruzan el cero de forma continua.

La curva es un **smoothstep sobre una franja acotada, no una sigmoide**. Con
sigmoide, medido: 329.251 píxeles de fondo pasaron de transparentes a
semitransparentes — un velo sobre media imagen. Una logística no llega nunca a
cero, así que en todo el fondo con logit ligeramente negativo devuelve un alfa
pequeño pero no nulo, y `max` lo sube desde el cero que había. Con smoothstep:
**7.614 píxeles semitransparentes**, que es una franja de borde, no un velo.

El ancho de la franja no se elige a ojo: se mide el gradiente real de los
logits donde el campo cruza la frontera y de ahí sale la escala. Comprobado que
la franja mide lo mismo (2,5 px) con ampliaciones de 1×, 5× y 10×; una escala
fija habría dado 2,5 / 12,5 / 25 px. Después, filtro guiado contra los píxeles
reales — el mismo tratamiento que ya recibe la máscara automática, para que una
región recuperada a mano no se note por tener peor borde.

**Nombre duplicado, de paso.** Al reordenar el catálogo la sesión anterior,
U²-Netp pasó a llamarse «Rápido» — etiqueta que ya llevaba BiRefNet Lite. En un
equipo sin GPU eso ponía «Rápido necesita una GPU» justo debajo de un chip
«Rápido» disponible. BiRefNet Lite pasa a «Equilibrado».

### El vestido no se perdía: se desvanecía

Petición: «sigue mal logrando el resultado en áreas que se confunden con el
fondo», con el recorte de la foto de boda.

El recorte venía aplanado sobre el damero, sin canal alfa, así que el alfa se
reconstruyó desde la ecuación de composición `C = a·F + (1−a)·B`, tomando `B`
del damero puro y `F` de la parte del vestido que sí está opaca. Bajando por el
vestido:

| zona | alfa |
|---|---|
| pecho / cintura | 1,00 |
| cadera | 0,96 |
| muslo | 0,82 |
| rodilla | 0,70 |
| pantorrilla | **0,46** |
| cola | **0,44** |

Control: fondo puro → 0,00. (En el traje negro el método no vale, porque allí
`F ≈ B` y la ecuación se indetermina.)

**No era un problema de bordes.** Esos píxeles están en mitad de una región
blanca enorme, a decenas de píxeles de la silueta. Un primer intento de medirlo
—correlacionar el damero localmente— daba 0,54 en el traje del novio, que es
obviamente opaco: el estimador se ahogaba en la textura del sujeto. Los
promedios de RGB sobre regiones grandes sí aguantan, porque la textura se
promedia y el vestido es casi uniforme.

La causa está en la normalización min-max de la salida del modelo (la misma que
hace rembg): conserva fielmente la incertidumbre del modelo y la convierte en
transparencia. Si el traje negro puntúa 0,99 y la cola del vestido 0,45, la cola
sale medio transparente.

**`solidifyInterior()`** en `matting.js`: un alfa parcial solo tiene sentido en
la SILUETA. Un píxel rodeado de figura por todos lados, que el modelo ya inclina
hacia «sujeto», sale opaco. Dos salvaguardas para no rellenar agujeros reales
—el hueco entre el brazo y el cuerpo—: por valor (por debajo de 0,25 no se toca
nada; un agujero real está cerca de cero) y por espacio (el efecto se apaga
donde la ventana ve fondo, y como la mezcla es gradual no deja costura).

Y de paso el ORDEN arregla un segundo fallo: `decontaminate()` trabaja sobre
todo píxel con alfa entre 0,02 y 0,98, así que con el vestido a 0,44 le entraba
el interior entero. Allí estimaba el «fondo» desde una ventana que es todo
vestido y se lo restaba al propio vestido — lo agrisaba más. Solidificar antes
le deja solo la franja de silueta, que es para lo que está.

Comprobado sobre la forma exacta del fallo medido (400×500 y 820×1024):

```
cola    0,52 -> 1,00      AGUJERO brazo-cuerpo  0,02 -> 0,02
muslo   0,78 -> 1,00      borde: perfil idéntico antes y después
```

**Lo que NO se pudo comprobar.** El fallo no se reprodujo sintéticamente: una
figura dibujada que se funde con la pared hacia abajo la resuelve ISNet
perfectamente, con y sin el cambio (alfa 1,00 en todas las bandas en los dos
casos). Lo que sí demuestra esa prueba es que **no hay regresión**: mismo
resultado píxel a píxel en un caso que ya salía bien (211.657 → 211.636 opacos,
3.025 → 3.059 semitransparentes), sin agujeros rellenados ni bordes endurecidos.
La confirmación tiene que venir de la foto real.

### Pendiente

- **La descontaminación de color no llega al archivo exportado.** `refineAlpha`
  descuenta el color del fondo de la franja semitransparente, pero la
  exportación recompone desde el ORIGINAL a resolución completa (`origFullRef`)
  con solo el alfa de la máscara, así que ese trabajo se descarta. El alfa sí
  llega, que es lo que más se nota, pero al pegar sobre un fondo muy distinto
  puede quedar orla. Arreglarlo bien pide descontaminar a resolución completa
  en el momento de exportar.
- **El fallback entre precisiones no está probado en vivo**: el arreglo de raíz
  (elegir la precisión por dispositivo) hace que no llegue a dispararse en este
  equipo. Verificado por lectura y lint, no por ejecución.
- **Real-ESRGAN / Real-CUGAN**: no hay build ONNX para web con licencia clara y
  tamaño razonable; Swin2SR cubre el caso por ahora.
- **Procesado por lotes**: aplicar la misma operación a varias imágenes.
- **Swin2SR / Real-ESRGAN**: bloqueados por exports ONNX rotos; reintentar al
  subir Transformers.js y quitar TensorFlow.js entonces.
- Probar BEN2 y SlimSAM **en un teléfono real**: verificados por API y build,
  no en dispositivo.

---

### ✅ Fase 2 — Calidad (en progreso)
- **Detección automática de tipo de imagen** (`imageAnalysis.js`): clasifica foto/logo/ilustración por número de colores, saturación, detalle (gradiente) y transparencia — todo local, sin modelos.
  - **Vectorizer**: aplica automáticamente el mejor preset al subir la imagen, con aviso «Detectado: … — preset aplicado» (el usuario puede cambiarlo).
  - **Magic Eraser**: sugiere el modelo de recorte (Rápido/Alta Calidad) según el detalle de la imagen.
- **Post-proceso de bordes (matting/feather)**: ya entregado en Fase 0.
- **Pendiente Fase 2**: nuevos modelos de upscaling (Real-ESRGAN/Real-CUGAN) — requieren verificar el modelo y probar en dispositivo antes de integrarlos.

---

## 11. v1.7 — bloque 1: peso, datos, seguridad y guardado (27 nov 2026)

- **APK de 21–29 MB a 13 MB.** El motor de recorte importaba `ort.all.bundle`, un segundo runtime ONNX que arrastraba el binario `jsep` (26 MB). Ahora usa el mismo build `webgpu` que Transformers.js. Fuera además 6,7 MB de PNG duplicados.
- **ISNet y U²-Netp en Cache Storage** (`paimon-models-v1`): ya no dependen de la caché HTTP del WebView. El modelo por defecto funciona sin conexión y Ajustes lo cuenta bien.
- **Aviso de descarga** la primera vez con el tamaño real, y confirmación con datos móviles o ahorro de datos por encima de 10 MB.
- **Modelos fijados a un commit** de Hugging Face (`revision`).
- **Upscaler:** entrada limitada a 2 MP; si la foto ya pasa de 8 MP se explica que no hace falta (antes devolvía una imagen MÁS PEQUEÑA). Los pesos de ESRGAN ahora van dentro de la app: antes se bajaban de jsDelivr/unpkg en cada arranque y nunca funcionó sin conexión.
- **Guardar llega a la galería** (plugin nativo `GallerySaver`, MediaStore → Imágenes/Paimon; SVG/PDF → Descargas/Paimon). Antes iba a `Android/data/…`, invisible y borrado al desinstalar. Un solo aviso al guardar: fuera la notificación que pedía permiso cada vez.
- **Seguridad:** CSP en el build (solo `self` + Hugging Face), `allowMixedContent: false`, permisos reducidos a INTERNET y VIBRATE (fuera READ_MEDIA_IMAGES, notificaciones, boot, wake lock), FileProvider acotado, sin copia de seguridad en la nube, toast sin `innerHTML`.
- **Vibración:** el plugin haptics no estaba registrado en Android; ahora sí.
- **Firma:** llave nueva de producción en la bóveda local (`paimon-release-key`); `scripts/build-release.ps1` la pasa a Gradle por variables de entorno.

Verificado en teléfono (Android 16): recorte con ISNet descargado y cacheado, guardado en `Pictures/Paimon` visible en MediaStore, Upscaler sin red externa, sin errores de CSP en logcat.

**Pendiente detectado:** el Upscaler pierde la transparencia (fondo negro) al escalar un recorte, justo el flujo «Magic Eraser → Continuar en Upscaler».

## 12. v1.8 — «Navaja suiza»: de una captura de WhatsApp a SVG + PDF (27 nov 2026)

Caso guía: el cliente manda una captura de su logo por WhatsApp y pide SVG y PDF. Flujo verificado en el teléfono: **Compartir → Paimon → Vectorizar → Usar este recorte → Enviar SVG + PDF** (~3 s de trazado).

- **Compartir → Paimon** (plugin nativo `IncomingShare`): la imagen llega desde WhatsApp, Galería o Gmail y aparece «Selecciona una acción», con la acción recomendada según la imagen.
- **Inicio**: sin saludo, contador ni splash; tarjeta «Abrir imagen» (Galería / Cámara). El «+» abre una imagen. Textos en tono profesional.
- **Vectorizar capturas** (`engine/logoClean.js`): ampliación, mediana, detección automática de tintas (descarta mezclas de antialias por segmento y por croma, recupera tintas tragadas), moda 5×5, quitado de fondo por capas (marco del chat, burbuja, recuadro blanco) sin borrar formas del logo. Logo de prueba: error 5,06 → 0,82. Trazado en modo *cutout* (los huecos de «o», «a» salían rellenos en modo apilado).
- **Recorte automático**: si es una captura de pantalla completa, el recorte se abre antes de trazar y ya encuadra el logo (`guessLogoRect`).
- **SVG + PDF vectorial** (svg2pdf.js): verificado con PyMuPDF, 0 imágenes, 582 curvas Bézier, 3 tintas exactas. «Enviar» abre el menú del sistema con los dos archivos; «Guardar» los deja en Descargas › Paimon.
- **Modelo «Máxima»** (ISNet + BiRefNet Lite 512), bordes sin orla al exportar, Upscaler con transparencia, ONNX en un **worker propio que se cierra al salir** del recorte: ISNet deja el WebView en 2,4 GB y la memoria de WebAssembly no se devuelve; cerrando el worker baja a 0,22 GB y el encadenado al Upscaler ya no se cierra.

**Pendiente detectado:**
- La foto de plantas se clasifica como «Ilustración» y propone Vectorizar primero (el clasificador confunde fotos de fondo desenfocado).
- El pico de 2,4 GB durante el recorte puede no caber en teléfonos de 4 GB: valorar ISNet a 768² según `deviceMemory`.
- Al abrir una herramienta conserva el scroll anterior.
