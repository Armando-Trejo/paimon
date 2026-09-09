// ─────────────────────────────────────────────────────────────────────────────
// src/engine/clickSegment.js
// Segmentación por toque (SlimSAM): el usuario señala el sujeto y el modelo
// devuelve su máscara. Complementa al recorte automático para los casos en que
// éste elige mal — dos personas y solo interesa una, un objeto sobre una mesa,
// un fondo que el modelo se traga.
//
// Modelo: Xenova/slimsam-77-uniform (Apache-2.0). SlimSAM es SAM podado: el
// encoder de visión baja de 350 MB a 8,5 MB cuantizado y el decoder a 4,7 MB.
// SAM completo (`facebook/sam-vit-base`, ~350 MB) no es viable en un móvil;
// SlimSAM entero pesa menos que una foto de la cámara.
//
// El coste está en el ENCODER, no en el decoder: cifrar la imagen es lo caro y
// resolver un punto es casi instantáneo. Por eso el encoder se ejecuta UNA vez
// al abrir la imagen y cada toque solo pasa por el decoder, reutilizando los
// embeddings. Sin eso, cada toque volvería a cifrar la imagen entera y la
// interacción sería inusable.
//
// Tamaños verificados contra la API de Hugging Face.
// ─────────────────────────────────────────────────────────────────────────────

import { detectBackend, pickDtype } from './device';
import { getTransformers, downloadProgress } from './transformers';

export const SAM_MODEL = {
  hfModel: 'Xenova/slimsam-77-uniform',
  license: 'Apache-2.0',
  dtypes: ['quantized', 'fp16', 'fp32'],
  // encoder + decoder sumados
  sizeMB: { quantized: 13.2, fp16: 19.8, fp32: 38 },
};

let _cached = null;   // { model, processor, key }

/** Peso de descarga real (MB) en este dispositivo. */
export async function getSamSizeMB() {
  const backend = await detectBackend();
  return SAM_MODEL.sizeMB[pickDtype(backend, SAM_MODEL)] ?? SAM_MODEL.sizeMB.quantized;
}

async function loadSam(onProgress) {
  const backend = await detectBackend();
  const dtype = pickDtype(backend, SAM_MODEL);
  const key = `${backend.device}::${dtype}`;
  if (_cached?.key === key) return _cached;

  const { SamModel, AutoProcessor } = await getTransformers();
  const opts = {
    device: backend.device,
    dtype,
    progress_callback: downloadProgress(onProgress),
  };

  let model;
  try {
    model = await SamModel.from_pretrained(SAM_MODEL.hfModel, opts);
  } catch (err) {
    console.warn(`[sam] ${backend.device}/${dtype} falló, usando wasm:`, err?.message);
    model = await SamModel.from_pretrained(SAM_MODEL.hfModel, { ...opts, device: 'wasm' });
  }
  const processor = await AutoProcessor.from_pretrained(SAM_MODEL.hfModel);

  _cached = { model, processor, key };
  return _cached;
}

/**
 * Prepara una imagen para segmentar por toque. Ejecuta el encoder una sola vez.
 *
 * @param {string} sourceUrl
 * @param {{onProgress?:(pct:number, phase:string)=>void}} [opts]
 * @returns {Promise<{
 *   width:number, height:number,
 *   segment:(points:Array<{x:number,y:number,positive?:boolean}>)=>Promise<Uint8ClampedArray>,
 *   dispose:()=>void
 * }>}
 *   `segment` recibe puntos en píxeles de la imagen ORIGINAL y devuelve la
 *   máscara como alfa (0..255) del tamaño de la imagen original.
 */
export async function createClickSegmenter(sourceUrl, { onProgress } = {}) {
  const report = (pct, phase) => onProgress?.(pct, phase);

  report(5, 'Preparando selección por toque…');
  const { model, processor } = await loadSam((dl) =>
    report(5 + Math.round(dl * 0.6), 'Descargando modelo de selección…')
  );

  const { RawImage, Tensor } = await getTransformers();
  const image = await RawImage.fromURL(sourceUrl);

  report(72, 'Analizando la imagen…');
  const inputs = await processor(image);
  const embeddings = await model.get_image_embeddings(inputs);

  // El procesador redimensiona a la entrada del modelo (1024²); los puntos hay
  // que llevarlos a ESA escala, no a la de la imagen original.
  const [reshapedH, reshapedW] = inputs.reshaped_input_sizes[0];
  const sx = reshapedW / image.width;
  const sy = reshapedH / image.height;

  report(100, 'Listo');

  return {
    width: image.width,
    height: image.height,

    async segment(points) {
      if (!points?.length) return null;

      const flat = points.flatMap((p) => [p.x * sx, p.y * sy]);
      const labels = points.map((p) => BigInt(p.positive === false ? 0 : 1));

      const input_points = new Tensor('float32', flat, [1, 1, points.length, 2]);
      const input_labels = new Tensor('int64', labels, [1, 1, points.length]);

      const { pred_masks, iou_scores } = await model({
        ...embeddings,
        input_points,
        input_labels,
      });

      const masks = await processor.post_process_masks(
        pred_masks,
        inputs.original_sizes,
        inputs.reshaped_input_sizes
      );

      // SAM propone 3 máscaras por punto (objeto / parte / subparte). Se toma
      // la de mayor IoU estimado: es la que corresponde a lo que la persona
      // señaló, en lugar de a un detalle suyo.
      const scores = iou_scores.data;
      let best = 0;
      for (let i = 1; i < scores.length; i++) if (scores[i] > scores[best]) best = i;

      const mask = masks[0];
      const [, , h, w] = mask.dims;
      const plane = mask.data.subarray(best * h * w, (best + 1) * h * w);

      const alpha = new Uint8ClampedArray(h * w);
      for (let i = 0; i < alpha.length; i++) alpha[i] = plane[i] ? 255 : 0;
      return alpha;
    },

    dispose() {
      // Los embeddings son el consumo grande (varios MB por imagen). El modelo
      // se deja en caché a propósito: el siguiente toque en otra imagen no
      // debería volver a descargarlo.
      embeddings.image_embeddings?.dispose?.();
      embeddings.image_positional_embeddings?.dispose?.();
    },
  };
}

/** Libera el modelo SlimSAM de memoria. */
export async function disposeSam() {
  const entry = _cached;
  _cached = null;
  await entry?.model?.dispose?.().catch?.(() => {});
}
