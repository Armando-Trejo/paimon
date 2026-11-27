package com.maindsoft.paimon;

import android.content.ContentResolver;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.provider.OpenableColumns;
import android.util.Base64;
import android.util.Log;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.util.ArrayList;

/**
 * Recibe imágenes desde el menú «Compartir» de Android (WhatsApp, Galería,
 * Gmail, Drive…).
 *
 * El caso: el cliente manda su logo por WhatsApp. Sin esto había que guardar
 * la imagen, abrir Paimon, abrir la herramienta y buscarla en la galería.
 * Con esto: Compartir → Paimon, y la app abre con la imagen y pregunta qué
 * hacer con ella.
 *
 * El intent se guarda hasta que el JS lo pide con getPending() (en arranque
 * en frío el WebView aún no existe cuando llega), y si la app ya estaba
 * abierta se avisa con el evento «received».
 */
@CapacitorPlugin(name = "IncomingShare")
public class IncomingSharePlugin extends Plugin {

    private static final long MAX_BYTES = 25L * 1024 * 1024;
    private final ArrayList<Uri> pending = new ArrayList<>();

    @Override
    public void load() {
        take(getActivity().getIntent());
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        if (take(intent)) notifyListeners("received", new JSObject(), true);
    }

    /** Guarda las URI de un intent SEND / SEND_MULTIPLE. */
    private boolean take(Intent intent) {
        if (intent == null) return false;
        String action = intent.getAction();
        String type = intent.getType();
        if (type == null || !type.startsWith("image/")) return false;
        boolean got = false;
        if (Intent.ACTION_SEND.equals(action)) {
            Uri u = intent.getParcelableExtra(Intent.EXTRA_STREAM);
            if (u != null) { pending.add(u); got = true; }
        } else if (Intent.ACTION_SEND_MULTIPLE.equals(action)) {
            ArrayList<Uri> list = intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
            if (list != null) { pending.addAll(list); got = !list.isEmpty(); }
        }
        // Que una rotación o volver a la app no lo procese dos veces.
        if (got) intent.setAction(Intent.ACTION_MAIN);
        Log.d("IncomingShare", "intent " + action + " " + type + " -> " + pending.size() + " imagen(es)");
        return got;
    }

    @PluginMethod
    public void getPending(PluginCall call) {
        JSArray files = new JSArray();
        ContentResolver cr = getContext().getContentResolver();
        for (Uri u : pending) {
            try (InputStream in = cr.openInputStream(u)) {
                if (in == null) continue;
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                byte[] buf = new byte[64 * 1024];
                long total = 0;
                int n;
                while ((n = in.read(buf)) > 0) {
                    total += n;
                    if (total > MAX_BYTES) throw new Exception("too big");
                    out.write(buf, 0, n);
                }
                JSObject f = new JSObject();
                f.put("data", Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP));
                String mime = cr.getType(u);
                f.put("mimeType", mime != null ? mime : "image/jpeg");
                f.put("name", displayName(cr, u));
                files.put(f);
            } catch (Exception e) {
                // Una imagen ilegible no debe impedir abrir las demás.
                Log.w("IncomingShare", "No se pudo leer " + u + ": " + e);
            }
        }
        pending.clear();
        JSObject ret = new JSObject();
        ret.put("files", files);
        call.resolve(ret);
    }

    private String displayName(ContentResolver cr, Uri u) {
        try (Cursor c = cr.query(u, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (c != null && c.moveToFirst()) {
                String s = c.getString(0);
                if (s != null) return s;
            }
        } catch (Exception ignored) { }
        return "imagen-compartida.jpg";
    }
}
