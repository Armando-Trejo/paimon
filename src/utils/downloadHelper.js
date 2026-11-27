import { Capacitor, registerPlugin } from '@capacitor/core';
import { Filesystem, Directory } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';

/* Plugin nativo propio (android/.../GallerySaverPlugin.java): guarda por
   MediaStore en Imágenes/Paimon o Descargas/Paimon. */
const GallerySaver = registerPlugin('GallerySaver');
import { addRecentFile } from './recentFiles';

// ─── Web toast fallback ───────────────────────────────────────────────────────
const showWebToast = (message, durationMs = 3500) => {
  const existing = document.getElementById('paimon-toast');
  if (existing) existing.remove();
  const toast = document.createElement('div');
  toast.id = 'paimon-toast';
  toast.style.cssText = [
    // Por encima de la barra de acción inferior (antes la tapaba).
    'position:fixed;bottom:calc(104px + env(safe-area-inset-bottom));left:50%;transform:translateX(-50%);',
    'background:rgba(20,20,30,0.93);color:#fff;padding:12px 22px;',
    'border-radius:24px;z-index:99999;font-size:14px;font-weight:500;',
    'box-shadow:0 10px 30px rgba(0,0,0,0.55);border:1px solid rgba(168,85,247,0.25);',
    'transition:opacity 0.3s ease;white-space:nowrap;pointer-events:none;',
    'display:flex;align-items:center;gap:8px;',
  ].join('');
  /* textContent, no innerHTML: el mensaje lleva nombres de archivo y textos de
     error, que no deben interpretarse como HTML. */
  const icon = document.createElement('span');
  icon.style.fontSize = '16px';
  icon.textContent = '✅';
  const text = document.createElement('span');
  text.textContent = message;
  toast.append(icon, text);
  document.body.appendChild(toast);
  setTimeout(() => {
    toast.style.opacity = '0';
    setTimeout(() => toast.remove(), 350);
  }, durationMs);
};

// ─── Convert blob URL → base64 ───────────────────────────────────────────────
async function blobUrlToBase64(blobUrl) {
  const response = await fetch(blobUrl);
  const blob = await response.blob();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(reader.result.split(',')[1]);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

// ─── Compress large images before heavy AI processing ────────────────────────
/**
 * ¿La imagen tiene píxeles no opacos?
 * Se muestrea a 64 px de lado: basta para detectar transparencia y evita leer
 * los píxeles de una imagen de 12 MP solo para responder sí/no.
 */
function hasAlpha(img) {
  const w = Math.max(1, Math.min(64, img.naturalWidth  || img.width));
  const h = Math.max(1, Math.min(64, img.naturalHeight || img.height));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, w, h);
  try {
    const { data } = ctx.getImageData(0, 0, w, h);
    for (let i = 3; i < data.length; i += 4) {
      if (data[i] < 255) return true;
    }
  } catch {
    // Canvas contaminado (imagen de otro origen) → asumimos que sí, para no
    // destruir un canal alfa que no podemos comprobar.
    return true;
  }
  return false;
}

/**
 * Resize dataUrl/blobUrl to maxSide px (longest side) while keeping aspect ratio.
 * Returns a new dataUrl. Falls through unchanged if already small enough.
 *
 * El formato de salida depende del contenido: JPEG comprime mucho mejor, pero
 * no tiene canal alfa. Antes se usaba JPEG siempre, así que un PNG con
 * transparencia de más de 2,5 MB perdía el alfa ANTES de llegar al recorte y
 * aparecía con fondo negro.
 */
export async function compressImageIfNeeded(sourceUrl, maxSide = 1200, quality = 0.88) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const { naturalWidth: w, naturalHeight: h } = img;
      const longest = Math.max(w, h);
      if (longest <= maxSide) {
        resolve(sourceUrl); // Already small enough
        return;
      }
      const scale = maxSide / longest;
      const canvas = document.createElement('canvas');
      canvas.width  = Math.round(w * scale);
      canvas.height = Math.round(h * scale);
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      resolve(hasAlpha(img)
        ? canvas.toDataURL('image/png')
        : canvas.toDataURL('image/jpeg', quality));
    };
    img.onerror = () => resolve(sourceUrl);
    img.src = sourceUrl;
  });
}

// ─── Main download/save helper ────────────────────────────────────────────────
/**
 * Save a file natively (Android) or via browser download.
 * @param {string} dataUrl - data: URL or blob: URL
 * @param {string} filename
 * @param {string} mimeType
 */
export const downloadAndSaveFile = async (dataUrl, filename, mimeType = 'image/png') => {
  // Se registra en «recientes» sin bloquear la descarga (IndexedDB es async).
  addRecentFile({ name: filename, dataUrl, type: mimeType });

  if (Capacitor.isNativePlatform()) {
    try {
      showWebToast('Guardando imagen…');

      // Normalise to base64
      let base64Data = dataUrl;
      if (dataUrl.startsWith('blob:')) {
        base64Data = await blobUrlToBase64(dataUrl);
      } else if (dataUrl.startsWith('data:')) {
        base64Data = dataUrl.split(',')[1];
      }

      /* 1) Galería por MediaStore (Android 10+). Es lo que el usuario espera
            de «Guardar»: antes el archivo acababa en Android/data/…, invisible
            para la galería y borrado al desinstalar. */
      let location = null;
      try {
        const res = await GallerySaver.save({ data: base64Data, filename, mimeType });
        location = res.location;
      } catch {
        /* 2) Android 9 o menos, o MediaStore falló: Documentos/Paimon. */
        try {
          await Filesystem.writeFile({
            path: `Paimon/${filename}`,
            data: base64Data,
            directory: Directory.Documents,
            recursive: true,
          });
          location = 'Documentos › Paimon';
        } catch {
          /* 3) Último recurso: compartir, para que no se pierda el trabajo. */
          await shareFile(dataUrl, filename);
          return;
        }
      }

      /* Un solo aviso. Antes eran tres a la vez —toast web, toast nativo y
         una notificación que además pedía permiso en cada guardado y cuyo
         botón «Ver archivo» no hacía nada—. */
      showWebToast(`Guardado en ${location}`);
    } catch (e) {
      console.error('Native save error:', e);
      showWebToast(`Error al guardar: ${e.message ?? 'desconocido'}`);
    }
  } else {
    // Browser download
    showWebToast(`Descargando ${filename}…`);
    const link = document.createElement('a');
    link.href     = dataUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  }
};

// ─── Share helper ─────────────────────────────────────────────────────────────
export const shareFile = async (dataUrl, filename) => {
  if (Capacitor.isNativePlatform()) {
    try {
      // Los recientes vienen de IndexedDB como blob: URL, no como data: URL.
      // Sin esta rama se escribía la propia URL como si fuera base64.
      let base64Data = dataUrl;
      if (dataUrl.startsWith('blob:')) {
        base64Data = await blobUrlToBase64(dataUrl);
      } else if (dataUrl.startsWith('data:')) {
        base64Data = dataUrl.split(',')[1];
      }

      const result = await Filesystem.writeFile({
        path: filename,
        data: base64Data,
        directory: Directory.Cache,
      });

      await Share.share({
        title: filename,
        url: result.uri,
        dialogTitle: 'Compartir imagen',
      });
    } catch (e) {
      console.error('Share error:', e);
      showWebToast('No se pudo compartir el archivo.');
    }
  } else if (navigator.share) {
    try {
      const response = await fetch(dataUrl);
      const blob = await response.blob();
      const file = new File([blob], filename, { type: blob.type });
      await navigator.share({ title: filename, files: [file] });
    } catch (e) {
      console.error('Web share error:', e);
    }
  }
};

// ─── Varios archivos a la vez (SVG + PDF de un logo, p. ej.) ─────────────────

/** Blob → base64 sin el prefijo data:. */
function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1]);
    r.onerror = reject;
    r.readAsDataURL(blob);
  });
}

/**
 * Abre el menú de compartir del sistema con VARIOS archivos (WhatsApp, Gmail,
 * Drive…). Es la acción principal del caso «el cliente pide su logo en SVG y
 * PDF»: antes había que guardar cada formato, salir a la galería y adjuntarlos
 * uno por uno.
 *
 * @param {{blob: Blob, name: string}[]} files
 * @param {string} [title]
 * @returns {Promise<boolean>} false si el usuario canceló o no se pudo
 */
export async function shareFiles(files, title = 'Archivos de Paimon') {
  if (Capacitor.isNativePlatform()) {
    try {
      const uris = [];
      for (const f of files) {
        const res = await Filesystem.writeFile({
          path: `share/${f.name}`,
          data: await blobToBase64(f.blob),
          directory: Directory.Cache,
          recursive: true,
        });
        uris.push(res.uri);
      }
      await Share.share({ title, files: uris, dialogTitle: 'Enviar con…' });
      return true;
    } catch (e) {
      // Cerrar el menú sin elegir no es un error que haya que contar.
      if (!/cancel/i.test(String(e?.message))) {
        console.error('Share error:', e);
        showWebToast('No se pudo abrir el menú de compartir.');
      }
      return false;
    }
  }
  const asFiles = files.map((f) => new File([f.blob], f.name, { type: f.blob.type }));
  if (navigator.canShare?.({ files: asFiles })) {
    try { await navigator.share({ title, files: asFiles }); return true; } catch { return false; }
  }
  // Escritorio sin Web Share: se descargan.
  for (const f of files) {
    const url = URL.createObjectURL(f.blob);
    const a = document.createElement('a');
    a.href = url; a.download = f.name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }
  showWebToast(`Descargados: ${files.map((f) => f.name).join(', ')}`);
  return true;
}

/**
 * Guarda varios archivos de una vez (Descargas › Paimon para SVG/PDF,
 * Galería › Paimon para imágenes) y avisa una sola vez.
 * @param {{blob: Blob, name: string}[]} files
 */
export async function saveFiles(files) {
  if (!Capacitor.isNativePlatform()) return shareFiles(files);
  const places = new Set();
  for (const f of files) {
    const data = await blobToBase64(f.blob);
    try {
      const res = await GallerySaver.save({ data, filename: f.name, mimeType: f.blob.type || 'application/octet-stream' });
      places.add(res.location);
    } catch {
      await Filesystem.writeFile({ path: `Paimon/${f.name}`, data, directory: Directory.Documents, recursive: true });
      places.add('Documentos › Paimon');
    }
  }
  showWebToast(`Guardado en ${[...places].join(' y ')}`);
  return true;
}
