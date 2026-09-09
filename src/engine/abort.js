// ─────────────────────────────────────────────────────────────────────────────
// src/engine/abort.js
// Utilidades de cancelación compartidas por los motores.
//
// El botón «Cancelar» solo reseteaba la UI: la inferencia seguía corriendo en
// segundo plano ocupando CPU/GPU, y su resultado llegaba después a un componente
// que ya no lo esperaba. ONNX Runtime no expone cancelación a mitad de una
// inferencia, así que la estrategia es cooperativa: se comprueba la señal en
// cada frontera entre fases (que es donde están los saltos de coste) y se aborta
// antes de encadenar la siguiente.
// ─────────────────────────────────────────────────────────────────────────────

/** Error que se lanza al cancelar. Se distingue por `name` para no tratarlo como fallo. */
export class AbortError extends Error {
  constructor(message = 'Operación cancelada') {
    super(message);
    this.name = 'AbortError';
  }
}

/**
 * Reconoce una cancelación venga de donde venga.
 *
 * UpscalerJS lanza su propia clase `AbortError` pero no asigna `name`, así que
 * `err.name` sigue siendo 'Error'; y el nombre del constructor desaparece al
 * minificar. Por eso también se mira el mensaje.
 */
export function isAbortError(err) {
  if (!err) return false;
  return (
    err.name === 'AbortError' ||
    err.constructor?.name === 'AbortError' ||
    /abort/i.test(err.message || '')
  );
}

/** Lanza AbortError si la señal ya está abortada. Llamar entre fases. */
export function throwIfAborted(signal) {
  if (signal?.aborted) throw new AbortError();
}
