package com.maindsoft.paimon;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.OutputStream;

/**
 * Guarda un archivo donde el usuario lo encuentra: la galería.
 *
 * Antes «Guardar» escribía con @capacitor/filesystem en Directory.External, que
 * en Android es la carpeta PRIVADA de la app (Android/data/…): la galería no la
 * ve y se borra al desinstalar. Aquí se inserta por MediaStore, que en
 * Android 10+ no necesita ningún permiso para archivos que crea la propia app.
 *
 *  - PNG / JPEG / WEBP → Imágenes/Paimon (aparecen en la galería).
 *  - SVG, PDF y lo demás → Descargas/Paimon (la galería no muestra SVG).
 *
 * En Android 9 o menos devuelve "unsupported" y el JS usa la ruta anterior.
 */
@CapacitorPlugin(name = "GallerySaver")
public class GallerySaverPlugin extends Plugin {

    @PluginMethod
    public void save(PluginCall call) {
        String data = call.getString("data");
        String filename = call.getString("filename", "paimon.png");
        String mime = call.getString("mimeType", "image/png");

        if (data == null) {
            call.reject("Falta el contenido del archivo.");
            return;
        }
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            call.reject("unsupported", "UNSUPPORTED");
            return;
        }

        boolean isImage = mime.equals("image/png") || mime.equals("image/jpeg") || mime.equals("image/webp");
        Uri collection = isImage
                ? MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
                : MediaStore.Downloads.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY);
        String relativePath = (isImage ? Environment.DIRECTORY_PICTURES : Environment.DIRECTORY_DOWNLOADS) + "/Paimon";

        ContentValues values = new ContentValues();
        values.put(MediaStore.MediaColumns.DISPLAY_NAME, filename);
        values.put(MediaStore.MediaColumns.MIME_TYPE, mime);
        values.put(MediaStore.MediaColumns.RELATIVE_PATH, relativePath);
        values.put(MediaStore.MediaColumns.IS_PENDING, 1);

        ContentResolver resolver = getContext().getContentResolver();
        Uri uri = null;
        try {
            byte[] bytes = Base64.decode(data, Base64.DEFAULT);
            uri = resolver.insert(collection, values);
            if (uri == null) throw new Exception("MediaStore no creó el archivo.");
            try (OutputStream out = resolver.openOutputStream(uri)) {
                if (out == null) throw new Exception("No se pudo abrir el archivo.");
                out.write(bytes);
            }
            ContentValues done = new ContentValues();
            done.put(MediaStore.MediaColumns.IS_PENDING, 0);
            resolver.update(uri, done, null, null);

            JSObject ret = new JSObject();
            ret.put("uri", uri.toString());
            ret.put("location", isImage ? "Galería › Paimon" : "Descargas › Paimon");
            call.resolve(ret);
        } catch (Exception e) {
            if (uri != null) {
                try { resolver.delete(uri, null, null); } catch (Exception ignored) { }
            }
            call.reject(e.getMessage() != null ? e.getMessage() : "No se pudo guardar.", e);
        }
    }
}
