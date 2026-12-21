package app.openfish.android;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.webkit.JavascriptInterface;

import androidx.core.content.FileProvider;

import com.getcapacitor.BridgeActivity;

import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Locale;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        if (this.bridge != null && this.bridge.getWebView() != null) {
            this.bridge.getWebView().addJavascriptInterface(new OpenFishNativeBridge(), "OpenFishNative");
        }
    }

    public final class OpenFishNativeBridge {
        private String sanitizeFilename(String filename) {
            String raw = filename == null ? "" : filename.trim();
            int slash = Math.max(raw.lastIndexOf('/'), raw.lastIndexOf('\\'));
            if (slash >= 0) {
                raw = raw.substring(slash + 1);
            }
            raw = raw.replaceAll("[\\\\/:*?\"<>|\\r\\n]+", "-").replaceAll("^\\.+", "");
            if (raw.isEmpty()) {
                raw = "openfish-save.json";
            }
            if (!raw.toLowerCase(Locale.ROOT).endsWith(".json")) {
                raw = raw + ".json";
            }
            return raw;
        }

        private String jsonOk(String location) {
            try {
                JSONObject o = new JSONObject();
                o.put("ok", true);
                if (location != null) {
                    o.put("location", location);
                }
                return o.toString();
            } catch (Exception e) {
                return "{\"ok\":true}";
            }
        }

        private String jsonError(String message) {
            try {
                JSONObject o = new JSONObject();
                o.put("ok", false);
                o.put("error", message == null ? "unknown error" : message);
                return o.toString();
            } catch (Exception e) {
                return "{\"ok\":false,\"error\":\"unknown error\"}";
            }
        }

        @JavascriptInterface
        public String exportJsonFile(String filename, String json) {
            String safeName = sanitizeFilename(filename);
            byte[] bytes = (json == null ? "" : json).getBytes(StandardCharsets.UTF_8);

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                try {
                    ContentResolver resolver = getContentResolver();
                    ContentValues values = new ContentValues();
                    values.put(MediaStore.MediaColumns.DISPLAY_NAME, safeName);
                    values.put(MediaStore.MediaColumns.MIME_TYPE, "application/json");
                    values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/OpenFish");
                    values.put(MediaStore.MediaColumns.IS_PENDING, 1);

                    Uri uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                    if (uri != null) {
                        try {
                            try (OutputStream out = resolver.openOutputStream(uri)) {
                                if (out == null) {
                                    throw new IllegalStateException("Cannot open output stream");
                                }
                                out.write(bytes);
                                out.flush();
                            }
                            ContentValues done = new ContentValues();
                            done.put(MediaStore.MediaColumns.IS_PENDING, 0);
                            resolver.update(uri, done, null, null);
                            return jsonOk("Downloads/OpenFish/" + safeName);
                        } catch (Exception writeErr) {
                            try {
                                resolver.delete(uri, null, null);
                            } catch (Exception ignoredDelete) {
                                // ignore cleanup failure
                            }
                            throw writeErr;
                        }
                    }
                } catch (Exception ignored) {
                    // Fall back to app external downloads / cache dir below
                }
            }

            try {
                File dir = getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
                if (dir == null) {
                    dir = new File(getCacheDir(), "exports");
                }
                if (!dir.exists() && !dir.mkdirs()) {
                    return jsonError("Cannot create export directory");
                }
                File outFile = new File(dir, safeName);
                try (FileOutputStream fos = new FileOutputStream(outFile)) {
                    fos.write(bytes);
                    fos.flush();
                }
                return jsonOk(outFile.getAbsolutePath());
            } catch (Exception e) {
                return jsonError(e.getMessage());
            }
        }

        @JavascriptInterface
        public String shareJsonFile(String filename, String json) {
            String safeName = sanitizeFilename(filename);
            byte[] bytes = (json == null ? "" : json).getBytes(StandardCharsets.UTF_8);
            try {
                File outFile = new File(getCacheDir(), safeName);
                try (FileOutputStream fos = new FileOutputStream(outFile)) {
                    fos.write(bytes);
                    fos.flush();
                }
                Uri uri = FileProvider.getUriForFile(MainActivity.this, getPackageName() + ".fileprovider", outFile);
                Intent send = new Intent(Intent.ACTION_SEND);
                send.setType("application/json");
                send.putExtra(Intent.EXTRA_STREAM, uri);
                send.putExtra(Intent.EXTRA_SUBJECT, safeName);
                send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                runOnUiThread(() -> {
                    if (!isFinishing()) {
                        startActivity(Intent.createChooser(send, safeName));
                    }
                });
                return jsonOk(null);
            } catch (Exception e) {
                return jsonError(e.getMessage());
            }
        }
    }
}
