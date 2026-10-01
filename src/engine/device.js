// ─────────────────────────────────────────────────────────────────────────────
// src/engine/device.js
// Detección de capacidades del dispositivo para elegir el mejor backend de IA.
// Prioriza WebGPU (3–8× más rápido) con fallback automático a WASM (CPU).
// Reutilizable por todas las herramientas (Magic Eraser, Upscaler, etc.).
// ─────────────────────────────────────────────────────────────────────────────

let _cached = null;

/* Buffers que necesitan los shaders de los modelos de segmentación. El error
   observado es literal: «Current: 17, Max is 16». */
const HEAVY_MODEL_STORAGE_BUFFERS = 17;

/**
 * Detecta el mejor backend disponible.
 * WebGPU requiere Android 12+ / Chrome 121+ con GPU compatible, o desktop moderno.
 * @returns {Promise<{device:'webgpu'|'wasm', webgpu:boolean, deviceMemoryGB:number, isMobile:boolean, lowEnd:boolean}>}
 */
export async function detectBackend() {
  if (_cached) return _cached;

  let webgpu = false;
  let maxStorageBuffers = 0;
  try {
    if (typeof navigator !== 'undefined' && 'gpu' in navigator && navigator.gpu) {
      const adapter = await navigator.gpu.requestAdapter();
      webgpu = !!adapter;
      maxStorageBuffers = adapter?.limits?.maxStorageBuffersPerShaderStage || 0;
    }
  } catch {
    webgpu = false;
  }

  // deviceMemory (Device Memory API) solo lo expone Chrome y redondea a
  // potencias de 2; hardwareConcurrency está en todas partes. Se combinan
  // porque ninguno basta solo para distinguir gama baja de gama media.
  const deviceMemoryGB = (typeof navigator !== 'undefined' && navigator.deviceMemory) || 4;
  const cores = (typeof navigator !== 'undefined' && navigator.hardwareConcurrency) || 4;
  const isMobile =
    typeof navigator !== 'undefined' &&
    /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '');

  _cached = {
    device: webgpu ? 'webgpu' : 'wasm',
    webgpu,
    maxStorageBuffers,
    /* Los modelos de segmentación (BiRefNet, BEN2, MODNet, SlimSAM) compilan
       shaders que necesitan 17 storage buffers. 16 es el MÍNIMO que exige la
       especificación WebGPU, así que un montón de dispositivos reportan
       exactamente 16 — toda Intel integrada y buena parte de los Android.
       Ahí WebGPU carga el modelo sin rechistar y revienta al ejecutarlo:

         Too many storage buffers in shader. Current: 17, Max is 16

       Comprobarlo aquí evita descargar 109 MB a la GPU para tirarlos. */
    heavyWebgpu: webgpu && maxStorageBuffers >= HEAVY_MODEL_STORAGE_BUFFERS,
    deviceMemoryGB,
    cores,
    isMobile,
    // Gama baja: sin GPU y con poca CPU/RAM. Se le sirven los pesos más
    // pequeños disponibles aunque pierda algo de precisión.
    lowEnd: !webgpu && (cores <= 4 || deviceMemoryGB <= 3),
  };
  return _cached;
}

/**
 * Dispositivo con el que va a CORRER de verdad un modelo de segmentación.
 *
 * No es lo mismo que `backend.device`. Que exista un adaptador WebGPU no
 * significa que vaya a usarse: si no llega a los 17 búferes por shader, el
 * modelo acaba en la CPU. Quien elija la precisión necesita saber dónde va a
 * correr el modelo, no si el equipo tiene GPU.
 */
export function runDevice(backend) {
  return backend.heavyWebgpu ? 'webgpu' : 'wasm';
}

/**
 * Elige la precisión (dtype) con la que descargar y ejecutar un modelo.
 *
 * Antes esta función devolvía 'fp16' para todo. El motivo era correcto pero se
 * generalizó de más: los repos BiRefNet no publican `model_quantized.onnx`, así
 * que pedir 'q8' daba 404 y el fallback bajaba el fp32 —hasta 928 MB— en el
 * dispositivo más lento. Pero otros repos SÍ publican variantes cuantizadas
 * (Xenova/modnet tiene `model_quantized.onnx` de 6,3 MB frente a 12,4 MB en
 * fp16), y forzar fp16 desperdiciaba la mitad del peso en el modelo pensado
 * precisamente para el móvil.
 *
 * Ahora cada modelo declara en su catálogo qué dtypes existen REALMENTE en su
 * repo (`dtypes`, verificado contra la API de Hugging Face) y aquí se elige el
 * más adecuado al dispositivo. Sin adivinar: si no está declarado, no se pide.
 *
 * El tercer parámetro es el dispositivo REAL, y no es un detalle: esta función
 * ramificaba sobre `backend.webgpu` —«¿hay GPU?»— cuando lo que importa es
 * «¿dónde va a correr esto?». En un equipo con adaptador WebGPU limitado a 16
 * búferes, el modelo cae a la CPU pero `backend.webgpu` sigue siendo `true`,
 * así que se pedían pesos fp16 pensados para GPU y se ejecutaban en WASM. En
 * SlimSAM eso no era solo un desperdicio: el grafo fp16 del encoder NO carga
 * en ONNX Runtime WASM —falla al fusionar las capas de normalización— y la
 * selección por toque quedaba muerta en esos equipos.
 *
 * @param {{webgpu:boolean, lowEnd:boolean, isMobile:boolean}} backend
 * @param {{dtypes?: string[]}} [modelCfg]  entrada del catálogo del modelo
 * @param {'webgpu'|'wasm'} [device]  dónde va a correr; por defecto, el real
 * @returns {string} dtype a pedir a Transformers.js
 */
export function pickDtype(backend, modelCfg = {}, device = runDevice(backend)) {
  const available = modelCfg.dtypes?.length ? modelCfg.dtypes : ['fp16'];
  const has = (d) => available.includes(d);

  // Con GPU la aritmética fp16 es nativa y la cuantización no acelera: se
  // prefiere fp16 por calidad. fp32 solo si el repo no publica nada mejor.
  if (device === 'webgpu') {
    if (has('fp16')) return 'fp16';
    if (has('q4f16')) return 'q4f16';
    return has('fp32') ? 'fp32' : available[0];
  }

  /* Sin GPU, PRIMERO los formatos enteros y al final los que calculan en fp16.
     Había dos listas —una para gama baja y otra para el resto— y la segunda
     ponía `q4f16` por delante «para aceptar un intermedio». Pero en CPU no hay
     aritmética fp16: ONNX Runtime WASM la emula cuando puede, y cuando no, ni
     carga el grafo. Es literalmente lo que mató a SlimSAM en este equipo. La
     cuantización entera, además, pesa menos y corre más rápido en CPU, así que
     la distinción entre gamas no estaba comprando nada. */
  const order = ['quantized', 'uint8', 'int8', 'q4', 'bnb4', 'q4f16', 'fp16', 'fp32'];

  return order.find(has) ?? available[0];
}

/** Permite re-evaluar (p. ej. tras cambiar de pestaña o dispositivo). */
export function resetBackendCache() {
  _cached = null;
}
