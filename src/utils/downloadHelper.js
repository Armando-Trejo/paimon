import { Capacitor } from '@capacitor/core';
import { Filesystem, Directory } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { Toast } from '@capacitor/toast';
import { LocalNotifications } from '@capacitor/local-notifications';
import { addRecentFile } from './recentFiles';

// ─── Web toast fallback ───────────────────────────────────────────────────────
const showWebToast = (message, durationMs = 3500) => {
  const existing = document.getElementById('paimon-toast');
  if (existing) existing.remove();
  const toast = document.createElement('div');
  toast.id = 'paimon-toast';
  toast.style.cssText = [
    'position:fixed;bottom:30px;left:50%;transform:translateX(-50%);',
    'background:rgba(20,20,30,0.93);color:#fff;padding:12px 22px;',
    'border-radius:24px;z-index:99999;font-size:14px;font-weight:500;',
    'box-shadow:0 10px 30px rgba(0,0,0,0.55);border:1px solid rgba(168,85,247,0.25);',
    'transition:opacity 0.3s ease;white-space:nowrap;pointer-events:none;',
    'display:flex;align-items:center;gap:8px;',
  ].join('');
  toast.innerHTML = `<span style="font-size:16px">✅</span><span>${message}</span>`;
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

// ─── Schedule a file-open notification ───────────────────────────────────────
async function scheduleFileNotification(filename) {
  try {
    const permResult = await LocalNotifications.requestPermissions();
    if (permResult.display !== 'granted') return;

    const notifId = Math.floor((Date.now() / 1000) % 2147483647);

    await LocalNotifications.registerActionTypes({
      types: [
        {
          id: 'FILE_SAVED',
          actions: [
            { id: 'view', title: 'Ver archivo' },
          ],
        },
      ],
    });

    await LocalNotifications.schedule({
      notifications: [
        {
          title: '📁 Imagen Guardada — Paimon',
          body: `${filename} guardado en la carpeta Paimon`,
          id: notifId,
          actionTypeId: 'FILE_SAVED',
          schedule: { at: new Date(Date.now() + 800) },
          smallIcon: 'ic_stat_icon_config_sample',
        },
      ],
    });
  } catch (err) {
    console.log('Notification scheduling failed:', err);
  }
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

      // Try Pictures/Paimon (visible in Gallery), fallback to Cache
      let saveDir   = Directory.External;
      let savePath  = `Pictures/Paimon/${filename}`;
      let savedOk   = false;

      try {
        await Filesystem.writeFile({
          path: savePath,
          data: base64Data,
          directory: saveDir,
          recursive: true,
        });
        savedOk = true;
      } catch {
        // Scoped-storage fallback: use Documents then Cache
        try {
          savePath = `Paimon/${filename}`;
          await Filesystem.writeFile({
            path: savePath,
            data: base64Data,
            directory: Directory.Documents,
            recursive: true,
          });
          savedOk = true;
        } catch {
          await Filesystem.writeFile({
            path: filename,
            data: base64Data,
            directory: Directory.Cache,
          });
          savedOk = true;
        }
      }

      if (savedOk) {
        showWebToast(`¡Guardado! ${filename}`);
        // Native toast
        await Toast.show({ text: `Imagen guardada: ${filename}`, duration: 'long' }).catch(() => {});
        // System notification with action
        await scheduleFileNotification(filename);
      }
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
