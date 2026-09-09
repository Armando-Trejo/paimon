import { Eraser, PenTool, Zap, FileImage } from 'lucide-react';

/**
 * Catálogo de herramientas.
 *
 * `span` describe el peso de cada herramienta en la rejilla ('hero' | 'wide' |
 * ausente). Vive aquí y no en el CSS por índice para que reordenar el catálogo
 * no descoloque el bento.
 *
 * Vive fuera de los componentes porque lo consumen tanto el Dashboard como la
 * hoja del FAB, y porque exportar constantes desde un archivo de componentes
 * rompe el fast refresh de Vite.
 */
export const TOOL_CARDS = [
  {
    id: 'eraser',
    title: 'Magic Eraser',
    description: 'Quita el fondo con IA y afina los bordes a mano.',
    Icon: Eraser,
    flat: 'var(--c-eraser-flat)',
    badge: 'IA',
    // La herramienta que trae a la gente a la app ocupa la fila entera.
    span: 'hero',
  },
  {
    id: 'vectorizer',
    title: 'Vectorizer',
    description: 'Convierte una imagen en SVG escalable.',
    Icon: PenTool,
    flat: 'var(--c-vectorizer-flat)',
    badge: 'SVG',
  },
  {
    id: 'upscaler',
    title: 'AI Upscaler',
    description: 'Multiplica la resolución sin perder nitidez.',
    Icon: Zap,
    flat: 'var(--c-upscaler-flat)',
    badge: 'IA',
  },
  {
    id: 'converter',
    title: 'Converter',
    description: 'Exporta a PNG, JPEG, WEBP o PDF.',
    Icon: FileImage,
    flat: 'var(--c-converter-flat)',
    badge: 'Rápido',
    // Utilidad, no protagonista: barra ancha y baja al final de la rejilla.
    span: 'wide',
  },
];
