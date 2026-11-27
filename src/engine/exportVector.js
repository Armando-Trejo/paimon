// ─────────────────────────────────────────────────────────────────────────────
// src/engine/exportVector.js
// SVG → PDF VECTORIAL (no una foto del SVG dentro de un PDF).
//
// El conversor de formatos genera PDF a partir de un raster: sirve para una
// foto, no para un logo, porque el cliente lo abre en Illustrator y encuentra
// una imagen. Aquí se usa svg2pdf.js (MIT), que dibuja cada path del SVG como
// trazo PDF: el archivo se amplía sin perder nada y se edita como vector.
// ─────────────────────────────────────────────────────────────────────────────

/** Tamaño del lienzo del SVG (viewBox, o width/height). */
function svgBox(svgEl) {
  const vb = svgEl.getAttribute('viewBox');
  if (vb) {
    const [x, y, w, h] = vb.split(/[\s,]+/).map(Number);
    if (w > 0 && h > 0) return { x, y, w, h };
  }
  return { x: 0, y: 0, w: parseFloat(svgEl.getAttribute('width')) || 1000, h: parseFloat(svgEl.getAttribute('height')) || 1000 };
}

/**
 * @param {string} svgString
 * @returns {Promise<Blob>} application/pdf
 */
export async function svgToPdfBlob(svgString) {
  const [{ jsPDF }] = await Promise.all([import('jspdf'), import('svg2pdf.js')]);
  const svgEl = new DOMParser().parseFromString(svgString, 'image/svg+xml').documentElement;
  const box = svgBox(svgEl);
  // Página del tamaño del logo, con el lado mayor a 1000 pt (~35 cm): un PDF
  // vectorial escala sin pérdida, así que el número solo fija el tamaño al
  // abrirlo.
  const k = 1000 / Math.max(box.w, box.h);
  const W = box.w * k, H = box.h * k;
  const doc = new jsPDF({ unit: 'pt', format: [W, H], orientation: W >= H ? 'landscape' : 'portrait', compress: true });
  await doc.svg(svgEl, { x: 0, y: 0, width: W, height: H });
  return doc.output('blob');
}
