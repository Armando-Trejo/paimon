import { lazy } from 'react';
import { Eraser, PenTool, Zap, FileImage } from 'lucide-react';

/**
 * Registro de herramientas: ÚNICA fuente de verdad.
 *
 * Antes esto vivía repartido en tres sitios que había que mantener en paralelo
 * —`TOOL_CARDS` aquí, y `TOOLS` y `PRELOADERS` en App.jsx—, así que añadir una
 * herramienta eran cuatro ediciones y olvidarse de una fallaba en silencio
 * (sin precarga, o sin nombre en la cabecera). Ahora se registra una entrada y
 * ya aparece en el dashboard, en la hoja del FAB, en la precarga y en el
 * encadenado.
 *
 * Campos de encadenado:
 *  - `produces`: qué sale de la herramienta. 'raster' puede alimentar a otra;
 *    'vector' es terminal (un SVG no se puede volver a recortar sin
 *    rasterizarlo, y rasterizar un vector para recortarlo no tiene sentido).
 *  - `accepts`: qué admite como entrada.
 *
 * `Component` y `load` apuntan al MISMO import dinámico a propósito: así la
 * precarga al tocar la tarjeta calienta exactamente el chunk que después monta
 * `Suspense`, en lugar de descargar dos veces.
 */

const loadEraser     = () => import('./components/MagicEraser');
const loadVectorizer = () => import('./components/Vectorizer');
const loadUpscaler   = () => import('./components/Upscaler');
const loadConverter  = () => import('./components/FormatConverter');

export const TOOLS = [
  {
    id: 'eraser',
    title: 'Eliminar fondo',
    label: 'Eliminar fondo',
    description: 'PNG con transparencia, con ajuste fino de bordes.',
    Icon: Eraser,
    flat: 'var(--c-eraser-flat)',
    accent: 'var(--c-eraser)',
    badge: 'IA',
    // La herramienta que trae a la gente a la app ocupa la fila entera.
    span: 'hero',
    accepts: 'raster',
    produces: 'raster',
    Component: lazy(loadEraser),
    load: loadEraser,
  },
  {
    id: 'vectorizer',
    title: 'Vectorizar',
    label: 'Vectorizar',
    description: 'Logotipos a SVG y PDF editables.',
    Icon: PenTool,
    flat: 'var(--c-vectorizer-flat)',
    accent: 'var(--c-vectorizer)',
    badge: 'SVG',
    accepts: 'raster',
    produces: 'vector',
    Component: lazy(loadVectorizer),
    load: loadVectorizer,
  },
  {
    id: 'upscaler',
    title: 'Aumentar resolución',
    label: 'Aumentar resolución',
    description: 'Duplica la resolución con IA.',
    Icon: Zap,
    flat: 'var(--c-upscaler-flat)',
    accent: 'var(--c-upscaler)',
    badge: 'IA',
    accepts: 'raster',
    produces: 'raster',
    Component: lazy(loadUpscaler),
    load: loadUpscaler,
  },
  {
    id: 'converter',
    title: 'Convertir formato',
    label: 'Convertir formato',
    description: 'PNG, JPG, WEBP o PDF.',
    Icon: FileImage,
    flat: 'var(--c-converter-flat)',
    accent: 'var(--c-converter)',
    badge: 'Rápido',
    // Utilidad, no protagonista: barra ancha y baja al final de la rejilla.
    span: 'wide',
    accepts: 'raster',
    produces: 'raster',
    // Cierra la cadena: exportar y volver a recortar no es un flujo real, y
    // ofrecerlo competiria con la unica accion que importa aqui, guardar.
    terminal: true,
    Component: lazy(loadConverter),
    load: loadConverter,
  },
];

/** Acceso por id sin recorrer el array en cada render. */
export const TOOLS_BY_ID = Object.fromEntries(TOOLS.map((t) => [t.id, t]));

export function getTool(id) {
  return TOOLS_BY_ID[id] || null;
}

/**
 * Herramientas a las que se puede pasar el resultado de `fromId`.
 * El conversor siempre cierra la cadena, así que va al final.
 */
export function getChainTargets(fromId) {
  const from = getTool(fromId);
  if (!from || from.terminal || from.produces !== 'raster') return [];
  return TOOLS
    .filter((t) => t.id !== fromId && t.accepts === from.produces)
    .sort((a, b) => (a.id === 'converter' ? 1 : b.id === 'converter' ? -1 : 0));
}
