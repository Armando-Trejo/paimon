import { Capacitor } from '@capacitor/core';
import { Filesystem, Directory } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { Toast } from '@capacitor/toast';
import { LocalNotifications } from '@capacitor/local-notifications';
import { addRecentFile } from './recentFiles';

const showWebToast = (message) => {
  const toast = document.createElement('div');
  toast.style.cssText = 'position:fixed;bottom:30px;left:50%;transform:translateX(-50%);background:rgba(20,20,30,0.9);color:#fff;padding:12px 24px;border-radius:24px;z-index:9999;font-size:14px;box-shadow:0 10px 25px rgba(0,0,0,0.5);border:1px solid rgba(255,255,255,0.1);transition:opacity 0.3s ease;white-space:nowrap;';
  toast.innerText = message;
  document.body.appendChild(toast);
  setTimeout(() => {
    toast.style.opacity = '0';
    setTimeout(() => document.body.removeChild(toast), 300);
  }, 3500);
};

/**
 * Helper to download files natively or via web.
 * @param {string} dataUrl - Data URL (e.g. data:image/png;base64,...) or Blob URL.
 * @param {string} filename - Desired filename
 * @param {string} mimeType - Optional mime type
 */
export const downloadAndSaveFile = async (dataUrl, filename, mimeType = 'image/png') => {
  // Add to recent files regardless of platform
  addRecentFile({
    name: filename,
    dataUrl: dataUrl,
    type: mimeType
  });

  if (Capacitor.isNativePlatform()) {
    try {
      showWebToast('Procesando guardado...');
      
      // For native, we need base64 data without the metadata prefix
      let base64Data = dataUrl;
      if (dataUrl.startsWith('data:')) {
        base64Data = dataUrl.split(',')[1];
      } else if (dataUrl.startsWith('blob:')) {
        // We need to convert Blob to base64
        const response = await fetch(dataUrl);
        const blob = await response.blob();
        base64Data = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onloadend = () => resolve(reader.result.split(',')[1]);
          reader.onerror = reject;
          reader.readAsDataURL(blob);
        });
      }

      // Try saving to Documents, fallback to Data if permission denied
      let result;
      try {
        result = await Filesystem.writeFile({
          path: `Paimon/${filename}`,
          data: base64Data,
          directory: Directory.Documents,
          recursive: true
        });
      } catch (err) {
        // Fallback to cache/data directory if Documents is blocked by scoped storage
        result = await Filesystem.writeFile({
          path: filename,
          data: base64Data,
          directory: Directory.Cache
        });
      }

      // Show native toast & web toast
      showWebToast(`¡Imagen guardada! (${filename})`);
      await Toast.show({
        text: `¡Guardado exitosamente!`,
        duration: 'long'
      }).catch(() => {});
      
      // Optionally show a local notification
      try {
        await LocalNotifications.requestPermissions();
        await LocalNotifications.schedule({
          notifications: [
            {
              title: 'Imagen Guardada',
              body: `Tu archivo se guardó exitosamente. Toca para ver.`,
              id: Math.floor(Date.now() / 1000) % 2147483647,
              schedule: { at: new Date(Date.now() + 1000) }
            }
          ]
        });
      } catch (err) {
        console.log('Local Notifications failed', err);
      }

    } catch (e) {
      console.error('Native save error', e);
      showWebToast(`Error al guardar: ${e.message}`);
    }
  } else {
    // Web fallback
    showWebToast('Descargando archivo...');
    const link = document.createElement('a');
    link.href = dataUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  }
};

/**
 * Helper to share a file natively or via web.
 */
export const shareFile = async (dataUrl, filename) => {
  if (Capacitor.isNativePlatform()) {
    try {
      let base64Data = dataUrl;
      if (dataUrl.startsWith('data:')) {
        base64Data = dataUrl.split(',')[1];
      }
      
      // Temporarily write to Cache directory for sharing
      const result = await Filesystem.writeFile({
        path: filename,
        data: base64Data,
        directory: Directory.Cache
      });
      
      await Share.share({
        title: 'Compartir imagen',
        url: result.uri,
        dialogTitle: 'Compartir imagen',
      });
    } catch (e) {
      console.error('Error sharing natively', e);
    }
  } else {
    // Web Share API fallback if supported
    if (navigator.share) {
      try {
        const response = await fetch(dataUrl);
        const blob = await response.blob();
        const file = new File([blob], filename, { type: blob.type });
        await navigator.share({
          title: 'Compartir imagen',
          files: [file]
        });
      } catch (e) {
        console.error('Web share error', e);
      }
    }
  }
};
