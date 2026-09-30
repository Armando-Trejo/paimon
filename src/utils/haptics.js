import { Capacitor } from '@capacitor/core';

/**
 * Retorno háptico.
 *
 * Tres reglas, de *Designing Audio-Haptic Experiences*:
 *
 *  - **Causalidad**: se dispara en el evento que lo causa, no cuando conviene.
 *  - **Armonía**: en el MISMO frame que el cambio visual. Un háptico que llega
 *    tarde respecto a lo que se ve rompe la ilusión en vez de reforzarla.
 *  - **Utilidad**: solo en momentos con significado — terminar, acertar, topar.
 *    Vibrar en cada toque enseña a la gente a ignorar la vibración entera.
 *
 * Por eso aquí hay cuatro funciones y no una genérica: cada una nombra el
 * momento en el que se puede usar, y no hay una `vibrate(ms)` que invite a
 * salpicar vibraciones por la interfaz.
 *
 * El plugin se importa en diferido: son unos KB que no tienen por qué entrar
 * en el chunk inicial, y en web ni siquiera se usa.
 */

let _mod = null;
let _unavailable = false;

async function plugin() {
  if (_unavailable) return null;
  if (_mod) return _mod;
  if (!Capacitor.isNativePlatform()) { _unavailable = true; return null; }
  try {
    _mod = await import('@capacitor/haptics');
    return _mod;
  } catch {
    _unavailable = true;
    return null;
  }
}

/* En web queda el respaldo de la Vibration API, que Android soporta en el
   WebView. No está en iOS, y ahí simplemente no hay háptico: es un refuerzo,
   nunca el único canal por el que se comunica algo. */
function webFallback(ms) {
  try { navigator.vibrate?.(ms); } catch { /* noop */ }
}

/** Un golpe seco: algo acaba de encajar (una selección, un tope). */
export async function tapLight() {
  const m = await plugin();
  if (m) m.Haptics.impact({ style: m.ImpactStyle.Light }).catch(() => {});
  else webFallback(10);
}

/** Algo se ha movido de sitio de forma notable (reencuadre, cambio de modo). */
export async function tapMedium() {
  const m = await plugin();
  if (m) m.Haptics.impact({ style: m.ImpactStyle.Medium }).catch(() => {});
  else webFallback(18);
}

/** La operación larga ha terminado bien. */
export async function notifySuccess() {
  const m = await plugin();
  if (m) m.Haptics.notification({ type: m.NotificationType.Success }).catch(() => {});
  else webFallback([12, 40, 12]);
}

/** Algo ha fallado y hay que enterarse sin mirar. */
export async function notifyError() {
  const m = await plugin();
  if (m) m.Haptics.notification({ type: m.NotificationType.Error }).catch(() => {});
  else webFallback([24, 60, 24]);
}
