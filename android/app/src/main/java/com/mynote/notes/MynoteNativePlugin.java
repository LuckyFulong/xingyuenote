package com.mynote.notes;

import android.Manifest;
import android.app.Activity;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ApplicationInfo;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteStatement;
import android.media.AudioAttributes;
import android.media.MediaPlayer;
import android.media.PlaybackParams;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.Parcelable;
import android.print.PrintAttributes;
import android.print.PrintDocumentAdapter;
import android.print.PrintManager;
import android.provider.MediaStore;
import android.provider.Settings;
import android.security.NetworkSecurityPolicy;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import android.util.Patterns;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import androidx.activity.result.ActivityResult;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import com.journeyapps.barcodescanner.ScanIntentResult;
import com.journeyapps.barcodescanner.ScanOptions;
import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.Inet4Address;
import java.net.Inet6Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.URI;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SNIHostName;
import javax.net.ssl.SSLParameters;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.SSLSocketFactory;

@CapacitorPlugin(
    name = "MynoteNative",
    permissions = {
        @Permission(alias = "camera", strings = { Manifest.permission.CAMERA }),
        @Permission(alias = "microphone", strings = { Manifest.permission.RECORD_AUDIO }),
        @Permission(alias = "notifications", strings = { Manifest.permission.POST_NOTIFICATIONS })
    }
)
public class MynoteNativePlugin extends Plugin {
    private static final int MAX_RESPONSE_BYTES = 64 * 1024 * 1024;
    private static final long MAX_VAULT_FILE_BYTES = 512L * 1024L * 1024L;
    private static final int MAX_REDIRECTS = 5;
    private static final int TIMEOUT_MS = 30_000;
    private static final String SECURE_PREFS = "mynote_secure";
    private static final String SECURE_KEY_ALIAS = "mynote_secure_master_key";
    private static final String ANDROID_KEYSTORE = "AndroidKeyStore";
    private static final Object SECURE_LOCK = new Object();
    private static final Set<String> ALLOWED_METHODS = new HashSet<>(Arrays.asList(
        "GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "PROPFIND", "MKCOL"
    ));
    private final ExecutorService executor = Executors.newFixedThreadPool(8, runnable -> {
        Thread thread = new Thread(runnable, "mynote-native-http");
        thread.setDaemon(true);
        return thread;
    });
    private final ExecutorService sqliteExecutor = Executors.newSingleThreadExecutor(runnable -> {
        Thread thread = new Thread(runnable, "mynote-native-sqlite");
        thread.setDaemon(true);
        return thread;
    });
    private final ExecutorService longPollExecutor = Executors.newCachedThreadPool(runnable -> {
        Thread thread = new Thread(runnable, "mynote-native-poll");
        thread.setDaemon(true);
        return thread;
    });
    private byte[] pendingSaveBytes;
    private String pendingShareMime;
    private String pendingShareName;
    private WebView activePrintWebView;
    private static final int MAX_SHARED_IMAGE_BYTES = 12 * 1024 * 1024;
    private static final int MAX_SHARED_IMAGES = 6;
    private static volatile String pendingOAuthCallbackUrl;
    private static volatile JSObject pendingSharePayload;
    private static volatile MynoteNativePlugin activeInstance;

    @Override
    public void load() {
        super.load();
        activeInstance = this;
    }

    @Override
    protected void handleOnPause() {
        sqliteExecutor.execute(() -> {
            synchronized (SQLITE_LOCK) {
                if (nativeSqliteDb != null && nativeSqliteDb.isOpen()) {
                    try (Cursor c = nativeSqliteDb.rawQuery("PRAGMA wal_checkpoint(PASSIVE)", null)) {
                        c.moveToFirst();
                    } catch (Exception ignored) {
                    }
                }
            }
        });
        super.handleOnPause();
    }

    @Override
    protected void handleOnDestroy() {
        Activity activity = getActivity();
        if (activity != null && activePrintWebView != null) {
            WebView toDestroy = activePrintWebView;
            activePrintWebView = null;
            activity.runOnUiThread(() -> {
                try { toDestroy.destroy(); } catch (Exception ignored) {}
            });
        }
        super.handleOnDestroy();
    }

    public static void recordOAuthIntent(Intent intent) {
        if (intent == null || !Intent.ACTION_VIEW.equals(intent.getAction())) return;
        Uri data = intent.getData();
        if (data == null) return;
        if (!"xingyuenote".equalsIgnoreCase(data.getScheme()) || !"oauth".equalsIgnoreCase(data.getHost())) {
            return;
        }
        pendingOAuthCallbackUrl = data.toString();
        MynoteNativePlugin instance = activeInstance;
        if (instance != null && instance.getActivity() != null) {
            instance.getActivity().runOnUiThread(() -> {
                if (instance.getBridge() != null) {
                    instance.getBridge().triggerWindowJSEvent("xingyuenote-oauth-callback");
                }
            });
        }
    }

    @PluginMethod
    public void consumePendingOAuthCallback(PluginCall call) {
        String url = pendingOAuthCallbackUrl;
        pendingOAuthCallbackUrl = null;
        JSObject ret = new JSObject();
        ret.put("url", url != null ? url : JSObject.NULL);
        call.resolve(ret);
    }

    public static void recordShareIntent(Context context, Intent intent) {
        if (context == null || intent == null) return;
        String action = intent.getAction();
        if (!Intent.ACTION_SEND.equals(action) && !Intent.ACTION_SEND_MULTIPLE.equals(action)) {
            return;
        }
        String mimeType = intent.getType() != null ? intent.getType() : "";
        String subject = intent.getStringExtra(Intent.EXTRA_SUBJECT);
        String text = intent.getStringExtra(Intent.EXTRA_TEXT);
        String htmlText = intent.getStringExtra(Intent.EXTRA_HTML_TEXT);
        JSArray images = new JSArray();

        if (Intent.ACTION_SEND.equals(action) && mimeType.startsWith("image/")) {
            Uri uri = getParcelableExtraCompat(intent, Intent.EXTRA_STREAM, Uri.class);
            JSObject imgObj = readSharedImageUri(context, uri, mimeType);
            if (imgObj != null) images.put(imgObj);
        } else if (Intent.ACTION_SEND_MULTIPLE.equals(action) && mimeType.startsWith("image/")) {
            List<Uri> uris = getParcelableArrayListExtraCompat(intent, Intent.EXTRA_STREAM, Uri.class);
            if (uris != null) {
                int count = 0;
                for (Uri uri : uris) {
                    if (count >= MAX_SHARED_IMAGES) break;
                    JSObject imgObj = readSharedImageUri(context, uri, mimeType);
                    if (imgObj != null) {
                        images.put(imgObj);
                        count++;
                    }
                }
            }
        }

        boolean hasText = (text != null && !text.trim().isEmpty()) || (htmlText != null && !htmlText.trim().isEmpty());
        if (!hasText && images.length() == 0) return;

        JSObject payload = new JSObject();
        payload.put("action", action);
        payload.put("mimeType", mimeType);
        payload.put("subject", subject != null ? subject : "");
        payload.put("text", text != null ? text : "");
        payload.put("html", htmlText != null ? htmlText : "");
        payload.put("images", images);
        payload.put("receivedAt", System.currentTimeMillis());
        pendingSharePayload = payload;

        MynoteNativePlugin instance = activeInstance;
        if (instance != null && instance.getActivity() != null) {
            instance.getActivity().runOnUiThread(() -> {
                if (instance.getBridge() != null) {
                    instance.getBridge().triggerWindowJSEvent("xingyuenote-share-received");
                }
            });
        }
    }

    @SuppressWarnings("deprecation")
    private static <T> T getParcelableExtraCompat(Intent intent, String key, Class<T> clazz) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            return intent.getParcelableExtra(key, clazz);
        }
        Object raw = intent.getParcelableExtra(key);
        return clazz.isInstance(raw) ? clazz.cast(raw) : null;
    }

    @SuppressWarnings("deprecation")
    private static <T> List<T> getParcelableArrayListExtraCompat(Intent intent, String key, Class<T> clazz) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            return intent.getParcelableArrayListExtra(key, clazz);
        }
        List<Parcelable> raw = intent.getParcelableArrayListExtra(key);
        List<T> result = new ArrayList<>();
        if (raw != null) {
            for (Parcelable item : raw) {
                if (clazz.isInstance(item)) result.add(clazz.cast(item));
            }
        }
        return result;
    }

    private static JSObject readSharedImageUri(Context context, Uri uri, String fallbackMime) {
        if (uri == null) return null;
        ContentResolver resolver = context.getContentResolver();
        String resolvedMime = resolver.getType(uri);
        if (resolvedMime == null || resolvedMime.trim().isEmpty()) {
            resolvedMime = fallbackMime != null && !fallbackMime.isEmpty() ? fallbackMime : "image/jpeg";
        }
        try (InputStream in = resolver.openInputStream(uri)) {
            if (in == null) return null;
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[16 * 1024];
            int total = 0;
            int read;
            while ((read = in.read(buf)) != -1) {
                total += read;
                if (total > MAX_SHARED_IMAGE_BYTES) return null;
                out.write(buf, 0, read);
            }
            if (total <= 0) return null;
            JSObject obj = new JSObject();
            obj.put("mimeType", resolvedMime);
            obj.put("base64", Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP));
            String lastSegment = uri.getLastPathSegment();
            obj.put("name", lastSegment != null && !lastSegment.isEmpty() ? lastSegment : "shared-image");
            return obj;
        } catch (Exception ignored) {
            return null;
        }
    }

    @PluginMethod
    public void consumePendingSharePayload(PluginCall call) {
        JSObject payload = pendingSharePayload;
        pendingSharePayload = null;
        JSObject ret = new JSObject();
        ret.put("payload", payload != null ? payload : JSObject.NULL);
        call.resolve(ret);
    }

    @PluginMethod
    public void getRuntimeInfo(PluginCall call) {
        JSObject ret = new JSObject();
        boolean debuggable = (getContext().getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
        ret.put("debug", debuggable);
        ret.put("sdkInt", Build.VERSION.SDK_INT);
        call.resolve(ret);
    }

    private SecretKey getOrCreateSecureKey() throws Exception {
        KeyStore keyStore = KeyStore.getInstance(ANDROID_KEYSTORE);
        keyStore.load(null);
        if (keyStore.containsAlias(SECURE_KEY_ALIAS)) {
            KeyStore.Entry entry = keyStore.getEntry(SECURE_KEY_ALIAS, null);
            if (entry instanceof KeyStore.SecretKeyEntry) {
                return ((KeyStore.SecretKeyEntry) entry).getSecretKey();
            }
        }
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE);
        generator.init(new KeyGenParameterSpec.Builder(
            SECURE_KEY_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setRandomizedEncryptionRequired(true)
            .build());
        return generator.generateKey();
    }

    @PluginMethod
    public void secureSet(PluginCall call) {
        String key = call.getString("key");
        String value = call.getString("value");
        if (key == null || key.trim().isEmpty() || value == null) {
            call.reject("缺少安全存储键或值");
            return;
        }
        synchronized (SECURE_LOCK) {
            try {
                SecretKey secretKey = getOrCreateSecureKey();
                Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
                cipher.init(Cipher.ENCRYPT_MODE, secretKey);
                byte[] iv = cipher.getIV();
                byte[] encrypted = cipher.doFinal(value.getBytes(StandardCharsets.UTF_8));
                String packed = Base64.encodeToString(iv, Base64.NO_WRAP)
                    + ":"
                    + Base64.encodeToString(encrypted, Base64.NO_WRAP);
                SharedPreferences prefs = getContext().getSharedPreferences(SECURE_PREFS, Context.MODE_PRIVATE);
                prefs.edit().putString(key, packed).apply();
                call.resolve();
            } catch (Exception e) {
                call.reject("安全存储写入失败: " + e.getMessage());
            }
        }
    }

    @PluginMethod
    public void secureGet(PluginCall call) {
        String key = call.getString("key");
        if (key == null || key.trim().isEmpty()) {
            call.reject("缺少安全存储键");
            return;
        }
        JSObject ret = new JSObject();
        synchronized (SECURE_LOCK) {
            SharedPreferences prefs = getContext().getSharedPreferences(SECURE_PREFS, Context.MODE_PRIVATE);
            String packed = prefs.getString(key, null);
            if (packed == null) {
                ret.put("value", JSObject.NULL);
                call.resolve(ret);
                return;
            }
            try {
                int split = packed.indexOf(':');
                if (split <= 0) throw new IOException("密文格式无效");
                byte[] iv = Base64.decode(packed.substring(0, split), Base64.DEFAULT);
                byte[] encrypted = Base64.decode(packed.substring(split + 1), Base64.DEFAULT);
                SecretKey secretKey = getOrCreateSecureKey();
                Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
                cipher.init(Cipher.DECRYPT_MODE, secretKey, new GCMParameterSpec(128, iv));
                byte[] plain = cipher.doFinal(encrypted);
                ret.put("value", new String(plain, StandardCharsets.UTF_8));
            } catch (Exception e) {
                // A reset or invalidated Keystore key must not crash the app; drop the unreadable record.
                prefs.edit().remove(key).apply();
                ret.put("value", JSObject.NULL);
            }
            call.resolve(ret);
        }
    }

    @PluginMethod
    public void secureRemove(PluginCall call) {
        String key = call.getString("key");
        if (key == null || key.trim().isEmpty()) {
            call.reject("缺少安全存储键");
            return;
        }
        synchronized (SECURE_LOCK) {
            SharedPreferences prefs = getContext().getSharedPreferences(SECURE_PREFS, Context.MODE_PRIVATE);
            prefs.edit().remove(key).apply();
            call.resolve();
        }
    }

    @PluginMethod
    public void setSystemBarsStyle(PluginCall call) {
        boolean dark = Boolean.TRUE.equals(call.getBoolean("dark", false));
        Activity activity = getActivity();
        if (activity instanceof MainActivity) {
            activity.runOnUiThread(() -> {
                ((MainActivity) activity).applySystemBarsStyle(dark);
                call.resolve();
            });
            return;
        }
        call.resolve();
    }

    @PluginMethod
    public void getSafeAreaInsets(PluginCall call) {
        JSObject ret = new JSObject();
        Activity activity = getActivity();
        if (activity instanceof MainActivity) {
            MainActivity main = (MainActivity) activity;
            ret.put("top", main.getSafeTopDp());
            ret.put("bottom", main.getSafeBottomDp());
            ret.put("imeBottom", main.getImeBottomDp());
            main.pushSafeAreaInsetsToWebView();
        } else {
            ret.put("top", 0);
            ret.put("bottom", 0);
            ret.put("imeBottom", 0);
        }
        call.resolve(ret);
    }

    @PluginMethod
    public void openExternalUrl(PluginCall call) {
        String rawUrl = call.getString("url", "").trim();
        if (!(rawUrl.startsWith("https://") || rawUrl.startsWith("http://") || rawUrl.startsWith("mailto:"))) {
            call.reject("仅允许打开 http(s) 或 mailto 链接");
            return;
        }
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(rawUrl));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            call.resolve();
        } catch (Exception e) {
            call.reject("无法调起系统浏览器: " + e.getMessage());
        }
    }

    private static String sanitizeFilename(String raw) {
        if (raw == null || raw.trim().isEmpty()) return "xingyuenote-export.bin";
        return raw.trim().replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]", "_");
    }

    @PluginMethod
    public void saveFile(PluginCall call) {
        String rawName = call.getString("filename", "xingyuenote-export.bin");
        String filename = sanitizeFilename(rawName);
        String mimeType = call.getString("mimeType", "application/octet-stream");
        String base64 = call.getString("base64Data");
        boolean share = Boolean.TRUE.equals(call.getBoolean("share", false));

        if (base64 == null) {
            call.reject("缺少导出文件内容");
            return;
        }
        final byte[] bytes;
        try {
            bytes = Base64.decode(base64, Base64.DEFAULT);
        } catch (IllegalArgumentException e) {
            call.reject("导出数据编码无效: " + e.getMessage());
            return;
        }

        if (share) {
            try {
                shareBytes(filename, mimeType, bytes);
                JSObject ret = new JSObject();
                ret.put("saved", true);
                ret.put("shared", true);
                ret.put("location", filename);
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("调起系统分享失败: " + e.getMessage());
            }
            return;
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            try {
                Uri uri = writeToMediaStoreDownloads(filename, mimeType, bytes);
                JSObject ret = new JSObject();
                ret.put("saved", true);
                ret.put("uri", uri.toString());
                ret.put("location", "Download/XingYueNote/" + filename);
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("写入系统下载目录失败: " + e.getMessage());
            }
            return;
        }

        pendingSaveBytes = bytes;
        pendingShareMime = mimeType;
        pendingShareName = filename;
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType(mimeType != null && !mimeType.isEmpty() ? mimeType : "*/*");
        intent.putExtra(Intent.EXTRA_TITLE, filename);
        startActivityForResult(call, intent, "handleCreateDocResult");
    }

    @ActivityCallback
    private void handleCreateDocResult(PluginCall call, ActivityResult result) {
        byte[] bytes = pendingSaveBytes;
        String savedName = pendingShareName != null ? pendingShareName : "export";
        pendingSaveBytes = null;
        pendingShareMime = null;
        pendingShareName = null;

        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null || result.getData().getData() == null) {
            call.reject("已取消保存文件");
            return;
        }
        if (bytes == null) {
            call.reject("导出数据已过期，请重试");
            return;
        }
        Uri uri = result.getData().getData();
        try {
            ContentResolver resolver = getContext().getContentResolver();
            try (OutputStream out = resolver.openOutputStream(uri)) {
                if (out == null) throw new IOException("无法打开目标文件输出流");
                out.write(bytes);
                out.flush();
            }
            JSObject ret = new JSObject();
            ret.put("saved", true);
            ret.put("uri", uri.toString());
            ret.put("location", savedName);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("保存文件失败: " + e.getMessage());
        }
    }

    private Uri writeToMediaStoreDownloads(String filename, String mimeType, byte[] bytes) throws IOException {
        ContentResolver resolver = getContext().getContentResolver();
        ContentValues values = new ContentValues();
        values.put(MediaStore.Downloads.DISPLAY_NAME, filename);
        values.put(MediaStore.Downloads.MIME_TYPE, mimeType != null && !mimeType.isEmpty() ? mimeType : "application/octet-stream");
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/XingYueNote");
            values.put(MediaStore.Downloads.IS_PENDING, 1);
        }
        Uri collection = MediaStore.Downloads.EXTERNAL_CONTENT_URI;
        Uri itemUri = resolver.insert(collection, values);
        if (itemUri == null) {
            throw new IOException("MediaStore 未返回目标 URI");
        }
        try {
            try (OutputStream out = resolver.openOutputStream(itemUri)) {
                if (out == null) throw new IOException("无法打开下载输出流");
                out.write(bytes);
                out.flush();
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ContentValues done = new ContentValues();
                done.put(MediaStore.Downloads.IS_PENDING, 0);
                resolver.update(itemUri, done, null, null);
            }
            return itemUri;
        } catch (IOException err) {
            resolver.delete(itemUri, null, null);
            throw err;
        }
    }

    private void shareBytes(String filename, String mimeType, byte[] bytes) throws IOException {
        File cacheDir = new File(getContext().getCacheDir(), "exports");
        ensureDirectory(cacheDir, "无法创建缓存目录");
        File file = new File(cacheDir, filename);
        try (FileOutputStream fos = new FileOutputStream(file)) {
            fos.write(bytes);
            fos.flush();
        }
        String authority = getContext().getPackageName() + ".fileprovider";
        Uri shareUri = FileProvider.getUriForFile(getContext(), authority, file);
        Intent send = new Intent(Intent.ACTION_SEND);
        send.setType(mimeType != null && !mimeType.isEmpty() ? mimeType : "*/*");
        send.putExtra(Intent.EXTRA_STREAM, shareUri);
        send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        Intent chooser = Intent.createChooser(send, filename);
        chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        getActivity().startActivity(chooser);
    }

    @PluginMethod
    public void openFile(PluginCall call) {
        String rawName = call.getString("filename", "attachment.bin");
        String filename = sanitizeFilename(rawName);
        String mimeType = call.getString("mimeType", "application/octet-stream");
        String base64 = call.getString("base64Data");
        boolean share = Boolean.TRUE.equals(call.getBoolean("share", false));
        if (base64 == null) {
            call.reject("缺少待打开文件内容");
            return;
        }
        executor.execute(() -> {
            try {
                byte[] bytes = Base64.decode(base64, Base64.DEFAULT);
                File cacheDir = new File(getContext().getCacheDir(), "exports");
                ensureDirectory(cacheDir, "无法创建缓存目录");
                File file = new File(cacheDir, filename);
                try (FileOutputStream fos = new FileOutputStream(file)) {
                    fos.write(bytes);
                    fos.flush();
                }
                launchFileIntent(file, filename, mimeType, share);
                JSObject ret = new JSObject();
                ret.put("opened", true);
                ret.put("path", file.getAbsolutePath());
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("打开附件失败: " + e.getMessage());
            }
        });
    }

    private void launchFileIntent(File file, String displayName, String mimeType, boolean share) {
        String authority = getContext().getPackageName() + ".fileprovider";
        Uri uri = FileProvider.getUriForFile(getContext(), authority, file);
        String resolvedMime = (mimeType != null && !mimeType.trim().isEmpty()) ? mimeType : "*/*";
        Activity activity = getActivity();
        if (activity == null) {
            throw new IllegalStateException("当前无活动窗口");
        }
        activity.runOnUiThread(() -> {
            if (share) {
                Intent send = new Intent(Intent.ACTION_SEND);
                send.setType(resolvedMime);
                send.putExtra(Intent.EXTRA_STREAM, uri);
                send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                Intent chooser = Intent.createChooser(send, displayName);
                chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                activity.startActivity(chooser);
                return;
            }
            Intent viewIntent = new Intent(Intent.ACTION_VIEW);
            viewIntent.setDataAndType(uri, resolvedMime);
            viewIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            try {
                activity.startActivity(viewIntent);
            } catch (Exception noHandler) {
                Intent chooser = Intent.createChooser(viewIntent, displayName);
                chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                activity.startActivity(chooser);
            }
        });
    }

    private static String validateSha256(String raw) throws IOException {
        if (raw == null) throw new IOException("缺少附件哈希值");
        String hash = raw.trim().toLowerCase(Locale.ROOT);
        if (hash.length() != 64 || !hash.matches("[0-9a-f]{64}")) {
            throw new IOException("无效的附件 SHA-256 哈希值");
        }
        return hash;
    }

    private static String sanitizeExt(String rawExt) {
        if (rawExt == null) return "bin";
        String cleaned = rawExt.trim().replaceFirst("^\\.+", "").replaceAll("[^A-Za-z0-9]", "").toLowerCase(Locale.ROOT);
        if (cleaned.length() > 12) cleaned = cleaned.substring(0, 12);
        return cleaned.isEmpty() ? "bin" : cleaned;
    }

    private static void ensureDirectory(File dir, String errMsg) throws IOException {
        if (dir.isDirectory()) return;
        if (!dir.mkdirs() && !dir.isDirectory()) {
            throw new IOException(errMsg);
        }
    }

    private File getVaultAttachmentsRoot() throws IOException {
        File root = new File(new File(getContext().getFilesDir(), "vault"), "attachments");
        ensureDirectory(root, "无法创建本地附件目录");
        return root;
    }

    private File resolveVaultAttachmentFile(String hash, String safeExt) throws IOException {
        File root = getVaultAttachmentsRoot();
        File bucket = new File(root, hash.substring(0, 2));
        ensureDirectory(bucket, "无法创建附件分桶目录");
        return new File(bucket, hash + "." + safeExt);
    }

    private File findExistingVaultAttachment(String hash, String preferredExt) throws IOException {
        File root = getVaultAttachmentsRoot();
        File bucket = new File(root, hash.substring(0, 2));
        File preferred = new File(bucket, hash + "." + preferredExt);
        if (preferred.isFile()) return preferred;
        File[] children = bucket.listFiles();
        if (children != null) {
            String prefix = hash + ".";
            for (File child : children) {
                if (child.isFile() && child.getName().startsWith(prefix)) return child;
            }
        }
        return null;
    }

    @PluginMethod
    public void vaultPutAttachment(PluginCall call) {
        String rawSha = call.getString("sha256");
        String rawExt = call.getString("ext", "bin");
        String base64 = call.getString("base64Data");
        if (base64 == null) {
            call.reject("缺少附件数据");
            return;
        }
        executor.execute(() -> {
            try {
                String hash = validateSha256(rawSha);
                String safeExt = sanitizeExt(rawExt);
                File existing = findExistingVaultAttachment(hash, safeExt);
                if (existing != null) {
                    JSObject ret = new JSObject();
                    ret.put("path", existing.getAbsolutePath());
                    ret.put("size", existing.length());
                    ret.put("deduplicated", true);
                    call.resolve(ret);
                    return;
                }
                byte[] bytes = Base64.decode(base64, Base64.DEFAULT);
                if (bytes.length > MAX_VAULT_FILE_BYTES) {
                    throw new IOException("附件体积超出 512 MiB 本地限制");
                }
                File target = resolveVaultAttachmentFile(hash, safeExt);
                File tmpDir = new File(getVaultAttachmentsRoot(), ".tmp");
                ensureDirectory(tmpDir, "无法创建附件临时目录");
                File tmp = new File(tmpDir, hash + "-" + System.nanoTime() + ".tmp");
                try (FileOutputStream fos = new FileOutputStream(tmp)) {
                    fos.write(bytes);
                    fos.flush();
                    try { fos.getFD().sync(); } catch (Exception ignored) {}
                }
                if (target.isFile() && target.length() > 0) {
                    tmp.delete();
                } else if (!tmp.renameTo(target)) {
                    if (target.isFile() && target.length() > 0) {
                        tmp.delete();
                    } else {
                        tmp.delete();
                        throw new IOException("提交附件文件失败");
                    }
                }
                JSObject ret = new JSObject();
                ret.put("path", target.getAbsolutePath());
                ret.put("size", bytes.length);
                ret.put("deduplicated", false);
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("写入本地附件失败: " + e.getMessage());
            }
        });
    }

    private static final long MAX_BRIDGE_BASE64_BYTES = 64L * 1024L * 1024L;

    @PluginMethod
    public void vaultGetAttachment(PluginCall call) {
        String rawSha = call.getString("sha256");
        String rawExt = call.getString("ext", "bin");
        executor.execute(() -> {
            try {
                String hash = validateSha256(rawSha);
                String safeExt = sanitizeExt(rawExt);
                File file = findExistingVaultAttachment(hash, safeExt);
                JSObject ret = new JSObject();
                if (file == null) {
                    ret.put("base64Data", JSObject.NULL);
                    call.resolve(ret);
                    return;
                }
                long fileLen = file.length();
                if (fileLen > MAX_BRIDGE_BASE64_BYTES) {
                    call.reject("附件体积超过 64 MiB，无法直接加载到预览内存，请使用外部应用打开");
                    return;
                }
                ByteArrayOutputStream out = new ByteArrayOutputStream((int) Math.max(0, fileLen));
                try (FileInputStream fis = new FileInputStream(file)) {
                    byte[] buf = new byte[16384];
                    int n;
                    while ((n = fis.read(buf)) != -1) out.write(buf, 0, n);
                }
                ret.put("base64Data", Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP));
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("读取本地附件失败: " + e.getMessage());
            }
        });
    }

    @PluginMethod
    public void vaultHasAttachment(PluginCall call) {
        String rawSha = call.getString("sha256");
        String rawExt = call.getString("ext", "bin");
        executor.execute(() -> {
            try {
                String hash = validateSha256(rawSha);
                String safeExt = sanitizeExt(rawExt);
                JSObject ret = new JSObject();
                ret.put("exists", findExistingVaultAttachment(hash, safeExt) != null);
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("检查本地附件失败: " + e.getMessage());
            }
        });
    }

    @PluginMethod
    public void vaultDeleteAttachment(PluginCall call) {
        String rawSha = call.getString("sha256");
        String rawExt = call.getString("ext", "bin");
        executor.execute(() -> {
            try {
                String hash = validateSha256(rawSha);
                String safeExt = sanitizeExt(rawExt);
                File file = findExistingVaultAttachment(hash, safeExt);
                boolean deleted = file != null && file.delete();
                JSObject ret = new JSObject();
                ret.put("deleted", deleted);
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("删除本地附件失败: " + e.getMessage());
            }
        });
    }

    @PluginMethod
    public void vaultOpenAttachment(PluginCall call) {
        String rawSha = call.getString("sha256");
        String rawExt = call.getString("ext", "bin");
        String displayName = sanitizeFilename(call.getString("displayName", "attachment." + sanitizeExt(rawExt)));
        String mimeType = call.getString("mimeType", "application/octet-stream");
        boolean share = Boolean.TRUE.equals(call.getBoolean("share", false));
        executor.execute(() -> {
            try {
                String hash = validateSha256(rawSha);
                String safeExt = sanitizeExt(rawExt);
                File source = findExistingVaultAttachment(hash, safeExt);
                if (source == null) {
                    call.reject("本地附件文件不存在，可能尚未从云端下载");
                    return;
                }
                File openDir = new File(new File(getVaultAttachmentsRoot(), ".open"), hash.substring(0, 8));
                ensureDirectory(openDir, "无法创建附件打开目录");
                File launchFile = new File(openDir, displayName);
                if (!launchFile.exists() || launchFile.length() != source.length()) {
                    try (FileInputStream in = new FileInputStream(source); FileOutputStream out = new FileOutputStream(launchFile)) {
                        byte[] buf = new byte[16384];
                        int n;
                        while ((n = in.read(buf)) != -1) out.write(buf, 0, n);
                        out.flush();
                    }
                }
                launchFileIntent(launchFile, displayName, mimeType, share);
                JSObject ret = new JSObject();
                ret.put("opened", true);
                ret.put("path", launchFile.getAbsolutePath());
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("打开本地附件失败: " + e.getMessage());
            }
        });
    }

    @PluginMethod
    public void vaultGetInfo(PluginCall call) {
        executor.execute(() -> {
            try {
                File root = getVaultAttachmentsRoot();
                long fileCount = 0;
                long totalBytes = 0;
                File[] buckets = root.listFiles();
                if (buckets != null) {
                    for (File bucket : buckets) {
                        if (bucket.getName().startsWith(".") || !bucket.isDirectory()) continue;
                        File[] files = bucket.listFiles();
                        if (files == null) continue;
                        for (File f : files) {
                            if (f.isFile()) {
                                fileCount++;
                                totalBytes += f.length();
                            }
                        }
                    }
                }
                JSObject ret = new JSObject();
                ret.put("rootDir", root.getAbsolutePath());
                ret.put("fileCount", fileCount);
                ret.put("totalBytes", totalBytes);
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("读取附件库信息失败: " + e.getMessage());
            }
        });
    }

    @PluginMethod
    public void printHtml(PluginCall call) {
        String title = sanitizeFilename(call.getString("title", "星月笔记页面"));
        String html = call.getString("html");
        if (html == null) {
            call.reject("缺少打印内容");
            return;
        }
        getActivity().runOnUiThread(() -> {
            try {
                if (activePrintWebView != null) {
                    try { activePrintWebView.destroy(); } catch (Exception ignored) {}
                    activePrintWebView = null;
                }
                WebView printView = new WebView(getContext());
                activePrintWebView = printView;
                printView.getSettings().setJavaScriptEnabled(false);
                printView.getSettings().setAllowFileAccess(false);
                printView.setWebViewClient(new WebViewClient() {
                    @Override
                    public void onPageFinished(WebView view, String url) {
                        PrintManager pm = (PrintManager) getContext().getSystemService(Context.PRINT_SERVICE);
                        if (pm == null) {
                            call.reject("系统打印服务不可用");
                            return;
                        }
                        PrintDocumentAdapter adapter = view.createPrintDocumentAdapter(title);
                        pm.print(title, adapter, new PrintAttributes.Builder().build());
                        call.resolve();
                    }
                });
                printView.loadDataWithBaseURL(null, html, "text/html", "UTF-8", null);
            } catch (Exception e) {
                call.reject("调起系统打印失败: " + e.getMessage());
            }
        });
    }

    private static boolean isLoopbackHost(String host) {
        String lower = host.replaceAll("^\\[|\\]$", "").toLowerCase(Locale.ROOT);
        return "localhost".equals(lower) || "127.0.0.1".equals(lower) || "::1".equals(lower);
    }

    private static boolean isForbiddenMetadataHost(String host) {
        String lower = host.replaceAll("^\\[|\\]$", "").toLowerCase(Locale.ROOT);
        return "metadata.google.internal".equals(lower)
            || "metadata.goog".equals(lower)
            || "169.254.169.254".equals(lower)
            || "fd00:ec2::254".equals(lower);
    }

    private static boolean isDisallowedIp(InetAddress addr, boolean allowLoopback, boolean allowPrivateLan) {
        if (addr.isAnyLocalAddress() || addr.isMulticastAddress()) return true;
        if (addr.isLinkLocalAddress()) return true;
        if (addr.isLoopbackAddress()) return !allowLoopback;
        if (addr.isSiteLocalAddress()) return !allowPrivateLan;
        if (addr instanceof Inet4Address) {
            byte[] b = addr.getAddress();
            int a = b[0] & 0xFF;
            int second = b[1] & 0xFF;
            if (a == 0 || (a == 169 && second == 254)) return true;
            if (a == 100 && second >= 64 && second <= 127) return !allowPrivateLan;
        } else if (addr instanceof Inet6Address) {
            byte[] b = addr.getAddress();
            int first = b[0] & 0xFF;
            if ((first & 0xFE) == 0xFC) return !allowPrivateLan;
        }
        return false;
    }

    private static URL validateTargetUrl(String raw, boolean isRedirect, boolean initialWasHttps, String initialHost) throws IOException {
        URL parsed = new URL(raw.trim());
        String scheme = parsed.getProtocol().toLowerCase(Locale.ROOT);
        if (!"https".equals(scheme) && !"http".equals(scheme)) {
            throw new IOException("请求地址必须以 http:// 或 https:// 开头");
        }
        if (initialWasHttps && "http".equals(scheme)) {
            throw new IOException("已阻止从 HTTPS 降级重定向到明文 HTTP");
        }
        String host = parsed.getHost();
        if (host == null || host.isEmpty()) throw new IOException("请求地址缺少主机名");
        if (isForbiddenMetadataHost(host)) {
            throw new IOException("已阻止访问云元数据或保留地址");
        }
        boolean loopback = isLoopbackHost(host);
        boolean sameHost = host.equalsIgnoreCase(initialHost);
        boolean allowLoopback = isRedirect ? (loopback && sameHost) : loopback;
        boolean allowPrivateLan = isRedirect ? sameHost : !loopback;
        String bareHost = host.replaceAll("^\\[|\\]$", "");
        if (Patterns.IP_ADDRESS.matcher(bareHost).matches() || bareHost.contains(":")) {
            InetAddress ip = InetAddress.getByName(bareHost);
            if (isDisallowedIp(ip, allowLoopback, allowPrivateLan)) {
                throw new IOException("已阻止访问受限内网或保留 IP 地址");
            }
        } else if (isRedirect && !sameHost) {
            try {
                for (InetAddress ip : InetAddress.getAllByName(host)) {
                    if (isDisallowedIp(ip, false, false)) {
                        throw new IOException("已阻止重定向到内网或保留 IP 地址");
                    }
                }
            } catch (IOException e) {
                if (e.getMessage() != null && e.getMessage().contains("已阻止")) throw e;
            }
        }
        return parsed;
    }

    private static boolean shouldStripHeaderOnCrossOrigin(String name) {
        String lower = name.toLowerCase(Locale.ROOT);
        return "authorization".equals(lower)
            || "proxy-authorization".equals(lower)
            || "cookie".equals(lower)
            || "cookie2".equals(lower)
            || "x-api-key".equals(lower);
    }

    private static String originKey(URL url) {
        String scheme = url.getProtocol().toLowerCase(Locale.ROOT);
        int port = url.getPort() > 0 ? url.getPort() : ("https".equals(scheme) ? 443 : 80);
        return scheme + "://" + url.getHost().toLowerCase(Locale.ROOT) + ":" + port;
    }

    private static boolean isRedirectStatus(int status) {
        return status == 301 || status == 302 || status == 303 || status == 307 || status == 308;
    }

    private static String resolveRedirectLocation(URL base, String location) throws IOException {
        try {
            return base.toURI().resolve(location).toURL().toString();
        } catch (Exception e) {
            return new URL(base, location).toString();
        }
    }

    @PluginMethod
    public void webdavRequest(PluginCall call) {
        String rawUrl = call.getString("url", "").trim();
        String method = call.getString("method", "GET").trim().toUpperCase(Locale.ROOT);
        JSObject headersObj = call.getObject("headers", new JSObject());
        String body = call.getString("body");

        if (!(rawUrl.toLowerCase(Locale.ROOT).startsWith("https://") || rawUrl.toLowerCase(Locale.ROOT).startsWith("http://"))) {
            call.reject("请求地址必须以 http:// 或 https:// 开头");
            return;
        }
        if (!ALLOWED_METHODS.contains(method)) {
            call.reject("不允许的 HTTP 方法: " + method);
            return;
        }

        ExecutorService targetExecutor = rawUrl.contains("/api/lan/head") ? longPollExecutor : executor;
        targetExecutor.execute(() -> {
            try {
                JSObject result;
                if ("PROPFIND".equals(method) || "MKCOL".equals(method)) {
                    result = executeRawHttpMethod(rawUrl, method, headersObj, body);
                } else {
                    result = executeStandardHttp(rawUrl, method, headersObj, body);
                }
                call.resolve(result);
            } catch (Exception e) {
                call.reject("网络请求失败: " + e.getMessage());
            }
        });
    }

    @PluginMethod
    public void webdavUploadFile(PluginCall call) {
        String rawUrl = call.getString("url", "").trim();
        String method = call.getString("method", "PUT").trim().toUpperCase(Locale.ROOT);
        JSObject headersObj = call.getObject("headers", new JSObject());
        String rawSha = call.getString("sha256");
        String rawExt = call.getString("ext", "bin");
        if (!"PUT".equals(method) && !"POST".equals(method)) {
            call.reject("文件上传仅允许 PUT 或 POST 方法");
            return;
        }
        executor.execute(() -> {
            try {
                String hash = validateSha256(rawSha);
                String safeExt = sanitizeExt(rawExt);
                File file = findExistingVaultAttachment(hash, safeExt);
                if (file == null) throw new IOException("待上传本地附件不存在");
                if (file.length() > MAX_VAULT_FILE_BYTES) throw new IOException("待上传附件超出 512 MiB 限制");

                URL initialUrl = validateTargetUrl(rawUrl, false, false, "");
                boolean initialWasHttps = "https".equalsIgnoreCase(initialUrl.getProtocol());
                String initialHost = initialUrl.getHost();
                String initialOrigin = originKey(initialUrl);
                URL currentUrl = initialUrl;
                int hops = 0;

                while (true) {
                    boolean sameOrigin = originKey(currentUrl).equals(initialOrigin);
                    HttpURLConnection conn = (HttpURLConnection) currentUrl.openConnection();
                    conn.setConnectTimeout(TIMEOUT_MS);
                    conn.setReadTimeout(TIMEOUT_MS);
                    conn.setInstanceFollowRedirects(false);
                    conn.setRequestMethod(method);
                    conn.setDoOutput(true);
                    conn.setFixedLengthStreamingMode(file.length());
                    Iterator<String> keys = headersObj.keys();
                    while (keys.hasNext()) {
                        String key = keys.next();
                        if (!sameOrigin && shouldStripHeaderOnCrossOrigin(key)) continue;
                        String val = headersObj.getString(key);
                        if (val != null) conn.setRequestProperty(key, val);
                    }
                    try (FileInputStream fis = new FileInputStream(file); OutputStream os = conn.getOutputStream()) {
                        byte[] buf = new byte[32768];
                        int n;
                        while ((n = fis.read(buf)) != -1) os.write(buf, 0, n);
                        os.flush();
                    }
                    int status = conn.getResponseCode();
                    if (isRedirectStatus(status)) {
                        String loc = conn.getHeaderField("Location");
                        conn.disconnect();
                        if (hops >= MAX_REDIRECTS) throw new IOException("重定向次数过多，已中止上传");
                        if (loc == null || loc.isEmpty()) throw new IOException("重定向响应缺少 Location 头");
                        currentUrl = validateTargetUrl(resolveRedirectLocation(currentUrl, loc), true, initialWasHttps, initialHost);
                        hops++;
                        continue;
                    }
                    JSObject resHeaders = new JSObject();
                    for (Map.Entry<String, List<String>> entry : conn.getHeaderFields().entrySet()) {
                        if (entry.getKey() != null && entry.getValue() != null && !entry.getValue().isEmpty()) {
                            resHeaders.put(entry.getKey().toLowerCase(Locale.ROOT), String.join(", ", entry.getValue()));
                        }
                    }
                    conn.disconnect();
                    JSObject ret = new JSObject();
                    ret.put("status", status);
                    ret.put("ok", status >= 200 && status < 300);
                    ret.put("bytes", file.length());
                    ret.put("headers", resHeaders);
                    call.resolve(ret);
                    return;
                }
            } catch (Exception e) {
                call.reject("上传附件失败: " + e.getMessage());
            }
        });
    }

    @PluginMethod
    public void webdavDownloadFile(PluginCall call) {
        String rawUrl = call.getString("url", "").trim();
        JSObject headersObj = call.getObject("headers", new JSObject());
        String rawSha = call.getString("sha256");
        String rawExt = call.getString("ext", "bin");
        executor.execute(() -> {
            try {
                String hash = validateSha256(rawSha);
                String safeExt = sanitizeExt(rawExt);
                File existing = findExistingVaultAttachment(hash, safeExt);
                if (existing != null && existing.length() > 0) {
                    JSObject ret = new JSObject();
                    ret.put("status", 200);
                    ret.put("ok", true);
                    ret.put("bytes", existing.length());
                    ret.put("headers", new JSObject());
                    call.resolve(ret);
                    return;
                }
                URL initialUrl = validateTargetUrl(rawUrl, false, false, "");
                boolean initialWasHttps = "https".equalsIgnoreCase(initialUrl.getProtocol());
                String initialHost = initialUrl.getHost();
                String initialOrigin = originKey(initialUrl);
                URL currentUrl = initialUrl;
                int hops = 0;

                while (true) {
                    boolean sameOrigin = originKey(currentUrl).equals(initialOrigin);
                    HttpURLConnection conn = (HttpURLConnection) currentUrl.openConnection();
                    conn.setConnectTimeout(TIMEOUT_MS);
                    conn.setReadTimeout(TIMEOUT_MS);
                    conn.setInstanceFollowRedirects(false);
                    conn.setRequestMethod("GET");
                    conn.setRequestProperty("Connection", "close");
                    Iterator<String> keys = headersObj.keys();
                    while (keys.hasNext()) {
                        String key = keys.next();
                        if (!sameOrigin && shouldStripHeaderOnCrossOrigin(key)) continue;
                        String val = headersObj.getString(key);
                        if (val != null) conn.setRequestProperty(key, val);
                    }
                    int status = conn.getResponseCode();
                    if (isRedirectStatus(status)) {
                        String loc = conn.getHeaderField("Location");
                        conn.disconnect();
                        if (hops >= MAX_REDIRECTS) throw new IOException("重定向次数过多，已中止下载");
                        if (loc == null || loc.isEmpty()) throw new IOException("重定向响应缺少 Location 头");
                        currentUrl = validateTargetUrl(resolveRedirectLocation(currentUrl, loc), true, initialWasHttps, initialHost);
                        hops++;
                        continue;
                    }
                    JSObject resHeaders = new JSObject();
                    for (Map.Entry<String, List<String>> entry : conn.getHeaderFields().entrySet()) {
                        if (entry.getKey() != null && entry.getValue() != null && !entry.getValue().isEmpty()) {
                            resHeaders.put(entry.getKey().toLowerCase(Locale.ROOT), String.join(", ", entry.getValue()));
                        }
                    }
                    boolean ok = status >= 200 && status < 300;
                    if (!ok) {
                        conn.disconnect();
                        JSObject ret = new JSObject();
                        ret.put("status", status);
                        ret.put("ok", false);
                        ret.put("bytes", 0);
                        ret.put("headers", resHeaders);
                        call.resolve(ret);
                        return;
                    }
                    File target = resolveVaultAttachmentFile(hash, safeExt);
                    File tmpDir = new File(getVaultAttachmentsRoot(), ".tmp");
                    ensureDirectory(tmpDir, "无法创建附件临时目录");
                    File tmp = new File(tmpDir, hash + "-dl-" + System.nanoTime() + ".tmp");
                    long total = 0;
                    try (InputStream is = conn.getInputStream(); FileOutputStream fos = new FileOutputStream(tmp)) {
                        byte[] buf = new byte[32768];
                        int n;
                        while ((n = is.read(buf)) != -1) {
                            total += n;
                            if (total > MAX_VAULT_FILE_BYTES) {
                                throw new IOException("远端附件体积超出 512 MiB 安全限制");
                            }
                            fos.write(buf, 0, n);
                        }
                        fos.flush();
                    } catch (IOException err) {
                        tmp.delete();
                        conn.disconnect();
                        throw err;
                    }
                    conn.disconnect();
                    if (target.isFile() && target.length() > 0) {
                        tmp.delete();
                    } else if (!tmp.renameTo(target)) {
                        if (target.isFile() && target.length() > 0) {
                            tmp.delete();
                        } else {
                            tmp.delete();
                            throw new IOException("提交下载附件失败");
                        }
                    }
                    JSObject ret = new JSObject();
                    ret.put("status", status);
                    ret.put("ok", true);
                    ret.put("bytes", total);
                    ret.put("headers", resHeaders);
                    call.resolve(ret);
                    return;
                }
            } catch (Exception e) {
                call.reject("下载附件失败: " + e.getMessage());
            }
        });
    }

    private JSObject executeStandardHttp(String rawUrl, String method, JSObject headersObj, String body) throws IOException {
        URL initialUrl = validateTargetUrl(rawUrl, false, false, "");
        boolean initialWasHttps = "https".equalsIgnoreCase(initialUrl.getProtocol());
        String initialHost = initialUrl.getHost();
        String initialOrigin = originKey(initialUrl);
        URL currentUrl = initialUrl;
        String currentMethod = method;
        String currentBody = body;
        int hops = 0;

        while (true) {
            boolean sameOrigin = originKey(currentUrl).equals(initialOrigin);
            HttpURLConnection conn = (HttpURLConnection) currentUrl.openConnection();
            conn.setConnectTimeout(TIMEOUT_MS);
            conn.setReadTimeout(TIMEOUT_MS);
            conn.setInstanceFollowRedirects(false);
            conn.setRequestMethod(currentMethod);
            Iterator<String> keys = headersObj.keys();
            while (keys.hasNext()) {
                String key = keys.next();
                if (!sameOrigin && shouldStripHeaderOnCrossOrigin(key)) continue;
                String val = headersObj.getString(key);
                if (val != null) conn.setRequestProperty(key, val);
            }
            if (currentBody != null && !"GET".equals(currentMethod) && !"HEAD".equals(currentMethod)) {
                conn.setDoOutput(true);
                byte[] payload = currentBody.getBytes(StandardCharsets.UTF_8);
                try (OutputStream os = conn.getOutputStream()) {
                    os.write(payload);
                }
            }
            int status = conn.getResponseCode();
            if (isRedirectStatus(status)) {
                String loc = conn.getHeaderField("Location");
                conn.disconnect();
                if (hops >= MAX_REDIRECTS) throw new IOException("重定向次数过多，已中止请求");
                if (loc == null || loc.isEmpty()) throw new IOException("重定向响应缺少 Location 头");
                currentUrl = validateTargetUrl(resolveRedirectLocation(currentUrl, loc), true, initialWasHttps, initialHost);
                if (status == 301 || status == 302 || status == 303) {
                    if (!"HEAD".equals(currentMethod)) currentMethod = "GET";
                    currentBody = null;
                }
                hops++;
                continue;
            }
            InputStream stream = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
            String text = stream != null ? readBoundedText(stream) : "";
            JSObject resHeaders = new JSObject();
            for (Map.Entry<String, List<String>> entry : conn.getHeaderFields().entrySet()) {
                if (entry.getKey() != null && entry.getValue() != null && !entry.getValue().isEmpty()) {
                    resHeaders.put(entry.getKey().toLowerCase(Locale.ROOT), String.join(", ", entry.getValue()));
                }
            }
            conn.disconnect();
            JSObject ret = new JSObject();
            ret.put("status", status);
            ret.put("ok", status >= 200 && status < 300);
            ret.put("text", text);
            ret.put("headers", resHeaders);
            return ret;
        }
    }

    /**
     * Android's HttpURLConnection rejects WebDAV methods (PROPFIND/MKCOL).
     * Execute HTTP/1.1 directly over Socket/SSLSocket for those methods, with redirect handling.
     */
    private JSObject executeRawHttpMethod(String rawUrl, String method, JSObject headersObj, String body) throws IOException {
        URL initialUrl = validateTargetUrl(rawUrl, false, false, "");
        boolean initialWasHttps = "https".equalsIgnoreCase(initialUrl.getProtocol());
        String initialHost = initialUrl.getHost();
        String initialOrigin = originKey(initialUrl);
        URL currentUrl = initialUrl;
        for (int hops = 0; hops <= MAX_REDIRECTS; hops++) {
            boolean sameOrigin = originKey(currentUrl).equals(initialOrigin);
            JSObject res = executeRawHttpMethodOnce(currentUrl, method, headersObj, body, sameOrigin);
            int status = res.optInt("status", 0);
            if (!isRedirectStatus(status)) return res;
            if (hops >= MAX_REDIRECTS) throw new IOException("重定向次数过多，已中止请求");
            JSObject hdrs = res.getJSObject("headers");
            String loc = hdrs != null ? hdrs.optString("location", "") : "";
            if (loc.isEmpty()) return res;
            currentUrl = validateTargetUrl(resolveRedirectLocation(currentUrl, loc), true, initialWasHttps, initialHost);
        }
        throw new IOException("重定向次数过多，已中止请求");
    }

    private JSObject executeRawHttpMethodOnce(URL url, String method, JSObject headersObj, String body, boolean sameOrigin) throws IOException {
        boolean tls = "https".equalsIgnoreCase(url.getProtocol());
        String host = url.getHost();
        int port = url.getPort() > 0 ? url.getPort() : (tls ? 443 : 80);
        String path = (url.getPath() == null || url.getPath().isEmpty()) ? "/" : url.getPath();
        if (url.getQuery() != null && !url.getQuery().isEmpty()) {
            path = path + "?" + url.getQuery();
        }

        byte[] payload = body != null ? body.getBytes(StandardCharsets.UTF_8) : new byte[0];
        Socket socket = null;
        try {
            if (tls) {
                SSLSocketFactory factory = (SSLSocketFactory) SSLSocketFactory.getDefault();
                Socket rawSocket = new Socket();
                try {
                    rawSocket.connect(new InetSocketAddress(host, port), TIMEOUT_MS);
                    rawSocket.setSoTimeout(TIMEOUT_MS);
                } catch (IOException connectError) {
                    try { rawSocket.close(); } catch (IOException ignored) {}
                    throw connectError;
                }
                SSLSocket ssl;
                try {
                    ssl = (SSLSocket) factory.createSocket(rawSocket, host, port, true);
                } catch (IOException wrapError) {
                    try { rawSocket.close(); } catch (IOException ignored) {}
                    throw wrapError;
                }
                SSLParameters sslParameters = ssl.getSSLParameters();
                sslParameters.setEndpointIdentificationAlgorithm("HTTPS");
                if (!Patterns.IP_ADDRESS.matcher(host).matches() && !host.startsWith("[")) {
                    sslParameters.setServerNames(Collections.singletonList(new SNIHostName(host)));
                }
                ssl.setSSLParameters(sslParameters);
                ssl.setSoTimeout(TIMEOUT_MS);
                ssl.startHandshake();
                if (!HttpsURLConnection.getDefaultHostnameVerifier().verify(host, ssl.getSession())) {
                    try { ssl.close(); } catch (IOException ignored) {}
                    throw new IOException("TLS 证书与目标主机不匹配: " + host);
                }
                socket = ssl;
            } else {
                NetworkSecurityPolicy policy = NetworkSecurityPolicy.getInstance();
                boolean cleartextAllowed = Build.VERSION.SDK_INT >= Build.VERSION_CODES.N
                    ? policy.isCleartextTrafficPermitted(host)
                    : policy.isCleartextTrafficPermitted();
                if (!cleartextAllowed) {
                    throw new IOException("Cleartext HTTP traffic to " + host + " is not permitted");
                }
                socket = new Socket();
                socket.connect(new InetSocketAddress(host, port), TIMEOUT_MS);
                socket.setSoTimeout(TIMEOUT_MS);
            }

            StringBuilder req = new StringBuilder();
            req.append(method).append(' ').append(path).append(" HTTP/1.1\r\n");
            req.append("Host: ").append(host).append((url.getPort() > 0) ? (":" + port) : "").append("\r\n");
            req.append("Connection: close\r\n");
            boolean hasContentLength = false;
            Iterator<String> keys = headersObj.keys();
            while (keys.hasNext()) {
                String k = keys.next();
                if (!sameOrigin && shouldStripHeaderOnCrossOrigin(k)) continue;
                String v = headersObj.getString(k);
                if (v == null) continue;
                String cleanK = k.replaceAll("[\\r\\n]", "");
                String cleanV = v.replaceAll("[\\r\\n]", "");
                if ("content-length".equalsIgnoreCase(cleanK)) hasContentLength = true;
                req.append(cleanK).append(": ").append(cleanV).append("\r\n");
            }
            if (!hasContentLength && payload.length > 0) {
                req.append("Content-Length: ").append(payload.length).append("\r\n");
            }
            req.append("\r\n");

            OutputStream os = socket.getOutputStream();
            os.write(req.toString().getBytes(StandardCharsets.ISO_8859_1));
            if (payload.length > 0) os.write(payload);
            os.flush();

            BufferedInputStream in = new BufferedInputStream(socket.getInputStream());
            String headerBlock = readHeadersBlock(in);
            String[] lines = headerBlock.split("\r\n");
            int status = 0;
            if (lines.length > 0) {
                String[] parts = lines[0].split(" ", 3);
                if (parts.length >= 2) status = Integer.parseInt(parts[1].trim());
            }
            JSObject resHeaders = new JSObject();
            boolean chunked = false;
            int contentLength = -1;
            for (int i = 1; i < lines.length; i++) {
                int idx = lines[i].indexOf(':');
                if (idx <= 0) continue;
                String k = lines[i].substring(0, idx).trim().toLowerCase(Locale.ROOT);
                String v = lines[i].substring(idx + 1).trim();
                resHeaders.put(k, v);
                if ("transfer-encoding".equals(k) && v.toLowerCase(Locale.ROOT).contains("chunked")) chunked = true;
                if ("content-length".equals(k)) {
                    try { contentLength = Integer.parseInt(v); } catch (NumberFormatException ignored) {}
                }
            }
            String text = chunked ? readChunkedText(in) : readExactOrEofText(in, contentLength);
            JSObject ret = new JSObject();
            ret.put("status", status);
            ret.put("ok", status >= 200 && status < 300);
            ret.put("text", text);
            ret.put("headers", resHeaders);
            return ret;
        } finally {
            if (socket != null) {
                try { socket.close(); } catch (IOException ignored) {}
            }
        }
    }

    private static String readHeadersBlock(InputStream in) throws IOException {
        ByteArrayOutputStream buf = new ByteArrayOutputStream();
        int prev3 = 0, prev2 = 0, prev1 = 0, cur;
        while ((cur = in.read()) != -1) {
            buf.write(cur);
            if (buf.size() > 65536) throw new IOException("响应头过大");
            if (prev3 == '\r' && prev2 == '\n' && prev1 == '\r' && cur == '\n') break;
            prev3 = prev2;
            prev2 = prev1;
            prev1 = cur;
        }
        return new String(buf.toByteArray(), StandardCharsets.ISO_8859_1);
    }

    private static String readBoundedText(InputStream in) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int total = 0;
        int n;
        while ((n = in.read(buf)) != -1) {
            total += n;
            if (total > MAX_RESPONSE_BYTES) throw new IOException("远端响应体积超出 64 MiB 安全限制");
            out.write(buf, 0, n);
        }
        return new String(out.toByteArray(), StandardCharsets.UTF_8);
    }

    private static String readExactOrEofText(InputStream in, int expected) throws IOException {
        if (expected == 0) return "";
        if (expected > MAX_RESPONSE_BYTES) throw new IOException("远端响应体积超出 64 MiB 安全限制");
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int total = 0;
        while (expected < 0 || total < expected) {
            int maxRead = expected > 0 ? Math.min(buf.length, expected - total) : buf.length;
            int n = in.read(buf, 0, maxRead);
            if (n == -1) break;
            total += n;
            if (total > MAX_RESPONSE_BYTES) throw new IOException("远端响应体积超出 64 MiB 安全限制");
            out.write(buf, 0, n);
        }
        return new String(out.toByteArray(), StandardCharsets.UTF_8);
    }

    private static String readChunkedText(InputStream in) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        int total = 0;
        while (true) {
            String sizeLine = readCrLfLine(in);
            if (sizeLine == null) break;
            int semi = sizeLine.indexOf(';');
            String hex = (semi >= 0 ? sizeLine.substring(0, semi) : sizeLine).trim();
            if (hex.isEmpty()) continue;
            int size = Integer.parseInt(hex, 16);
            if (size == 0) break;
            if (total + size > MAX_RESPONSE_BYTES) throw new IOException("远端响应体积超出 64 MiB 安全限制");
            byte[] buf = new byte[size];
            int read = 0;
            while (read < size) {
                int n = in.read(buf, read, size - read);
                if (n == -1) throw new IOException("分块响应意外结束");
                read += n;
            }
            out.write(buf);
            total += size;
            readCrLfLine(in);
        }
        return new String(out.toByteArray(), StandardCharsets.UTF_8);
    }

    private static String readCrLfLine(InputStream in) throws IOException {
        ByteArrayOutputStream buf = new ByteArrayOutputStream();
        int prev = 0, cur;
        while ((cur = in.read()) != -1) {
            if (prev == '\r' && cur == '\n') {
                byte[] bytes = buf.toByteArray();
                return new String(bytes, 0, Math.max(0, bytes.length - 1), StandardCharsets.ISO_8859_1);
            }
            buf.write(cur);
            if (buf.size() > 8192) throw new IOException("分块行过长");
            prev = cur;
        }
        return buf.size() > 0 ? new String(buf.toByteArray(), StandardCharsets.ISO_8859_1) : null;
    }

    private static volatile boolean notificationPromptAttempted = false;

    @PluginMethod
    public void startAudioRecording(PluginCall call) {
        if (getPermissionState("microphone") != PermissionState.GRANTED) {
            requestPermissionForAlias("microphone", call, "microphonePermsCallback");
            return;
        }
        maybeRequestNotificationsThenStart(call);
    }

    @PermissionCallback
    private void microphonePermsCallback(PluginCall call) {
        if (getPermissionState("microphone") == PermissionState.GRANTED) {
            maybeRequestNotificationsThenStart(call);
        } else {
            JSObject ret = new JSObject();
            ret.put("ok", false);
            ret.put("error", "未授予麦克风权限，无法录制语音笔记");
            call.resolve(ret);
        }
    }

    private void maybeRequestNotificationsThenStart(PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
            && !notificationPromptAttempted
            && getPermissionState("notifications") != PermissionState.GRANTED) {
            notificationPromptAttempted = true;
            requestPermissionForAlias("notifications", call, "notificationsPermsCallback");
            return;
        }
        startAudioRecordingInternal(call);
    }

    @PermissionCallback
    private void notificationsPermsCallback(PluginCall call) {
        // Start recording even if user declines notification permission
        startAudioRecordingInternal(call);
    }

    private void startAudioRecordingInternal(PluginCall call) {
        executor.execute(() -> {
            String error = AudioRecordingService.startRecordingSync(getContext().getApplicationContext());
            JSObject ret = new JSObject();
            ret.put("ok", error == null);
            if (error != null) ret.put("error", error);
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void stopAudioRecording(PluginCall call) {
        executor.execute(() -> {
            AudioRecordingService.StopResult res =
                AudioRecordingService.stopRecordingSync(getContext().getApplicationContext(), false);
            JSObject ret = new JSObject();
            if (res.error != null || res.file == null) {
                ret.put("ok", false);
                ret.put("error", res.error != null ? res.error : "停止录音失败");
                call.resolve(ret);
                return;
            }
            try {
                byte[] bytes = readAllFileBytes(res.file);
                String base64 = Base64.encodeToString(bytes, Base64.NO_WRAP);
                ret.put("ok", true);
                ret.put("base64", base64);
                ret.put("mime", "audio/mp4");
                ret.put("name", res.file.getName());
                ret.put("durationSec", res.durationSec);
                ret.put("size", bytes.length);
            } catch (Exception e) {
                ret.put("ok", false);
                ret.put("error", e.getMessage() != null ? e.getMessage() : "读取录音文件失败");
            } finally {
                //noinspection ResultOfMethodCallIgnored
                res.file.delete();
            }
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void pauseAudioRecording(PluginCall call) {
        executor.execute(() -> {
            String error = AudioRecordingService.pauseRecordingSync(getContext().getApplicationContext());
            JSObject ret = new JSObject();
            ret.put("ok", error == null);
            if (error != null) ret.put("error", error);
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void resumeAudioRecording(PluginCall call) {
        executor.execute(() -> {
            String error = AudioRecordingService.resumeRecordingSync(getContext().getApplicationContext());
            JSObject ret = new JSObject();
            ret.put("ok", error == null);
            if (error != null) ret.put("error", error);
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void cancelAudioRecording(PluginCall call) {
        executor.execute(() -> {
            AudioRecordingService.stopRecordingSync(getContext().getApplicationContext(), true);
            JSObject ret = new JSObject();
            ret.put("ok", true);
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void getAudioRecordingStatus(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("recording", AudioRecordingService.isRecording());
        ret.put("paused", AudioRecordingService.isPaused());
        ret.put("elapsedSec", AudioRecordingService.getElapsedSec());
        call.resolve(ret);
    }

    @PluginMethod
    public void consumePendingAudioRecording(PluginCall call) {
        executor.execute(() -> {
            JSObject ret = new JSObject();
            AudioRecordingService.PendingRecording pending =
                AudioRecordingService.consumePendingRecordingSync(getContext().getApplicationContext());
            if (pending == null || pending.file == null || !pending.file.exists()) {
                ret.put("found", false);
                call.resolve(ret);
                return;
            }
            try {
                byte[] bytes = readAllFileBytes(pending.file);
                ret.put("found", true);
                ret.put("base64", Base64.encodeToString(bytes, Base64.NO_WRAP));
                ret.put("mime", "audio/mp4");
                ret.put("name", pending.name);
                ret.put("durationSec", pending.durationSec);
                ret.put("reason", pending.reason);
            } catch (Exception e) {
                ret.put("found", false);
                ret.put("error", e.getMessage());
            } finally {
                //noinspection ResultOfMethodCallIgnored
                pending.file.delete();
            }
            call.resolve(ret);
        });
    }

    // Native Android MediaPlayer playback (bypasses WebView blob/data MP4 decoding issues)
    private static final Object AUDIO_PLAY_LOCK = new Object();
    private static MediaPlayer activeAudioPlayer;
    private static String activeAudioKey;
    private static boolean activeAudioCompleted;
    private static File activeAudioTempFile;

    private static void releaseActiveAudioPlayerLocked() {
        if (activeAudioPlayer != null) {
            try {
                if (activeAudioPlayer.isPlaying()) activeAudioPlayer.stop();
            } catch (Exception ignored) {
            }
            try {
                activeAudioPlayer.release();
            } catch (Exception ignored) {
            }
            activeAudioPlayer = null;
        }
        activeAudioKey = null;
        activeAudioCompleted = false;
        if (activeAudioTempFile != null) {
            try {
                //noinspection ResultOfMethodCallIgnored
                activeAudioTempFile.delete();
            } catch (Exception ignored) {
            }
            activeAudioTempFile = null;
        }
    }

    private static void applyPlayerSpeedLocked(MediaPlayer mp, float speed) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            try {
                float clamped = Math.max(0.5f, Math.min(3.0f, speed));
                PlaybackParams params = mp.getPlaybackParams();
                if (params == null) params = new PlaybackParams();
                params.setSpeed(clamped);
                mp.setPlaybackParams(params);
            } catch (Exception ignored) {
            }
        }
    }

    @PluginMethod
    public void audioPlayerPlay(PluginCall call) {
        String key = call.getString("key", "");
        String rawSha = call.getString("sha256");
        String rawExt = call.getString("ext", "m4a");
        String base64Data = call.getString("base64Data");
        int positionMs = call.getInt("positionMs", -1);
        double speedDouble = call.getDouble("speed", 1.0);
        float speed = (float) speedDouble;

        executor.execute(() -> {
            JSObject ret = new JSObject();
            synchronized (AUDIO_PLAY_LOCK) {
                try {
                    if (activeAudioPlayer != null && key != null && !key.isEmpty() && key.equals(activeAudioKey)) {
                        if (positionMs >= 0) {
                            activeAudioPlayer.seekTo(positionMs);
                        } else if (activeAudioCompleted) {
                            activeAudioPlayer.seekTo(0);
                        }
                        activeAudioCompleted = false;
                        applyPlayerSpeedLocked(activeAudioPlayer, speed);
                        if (!activeAudioPlayer.isPlaying()) {
                            activeAudioPlayer.start();
                        }
                        ret.put("ok", true);
                        ret.put("durationMs", Math.max(0, activeAudioPlayer.getDuration()));
                        ret.put("positionMs", Math.max(0, activeAudioPlayer.getCurrentPosition()));
                        ret.put("playing", true);
                        call.resolve(ret);
                        return;
                    }

                    releaseActiveAudioPlayerLocked();

                    File sourceFile = null;
                    File tempFile = null;
                    String safeExt = sanitizeExt(rawExt);
                    if (rawSha != null && !rawSha.trim().isEmpty()) {
                        try {
                            sourceFile = findExistingVaultAttachment(validateSha256(rawSha), safeExt);
                        } catch (Exception ignored) {
                        }
                    }
                    if (sourceFile == null && base64Data != null && !base64Data.isEmpty()) {
                        File dir = new File(getContext().getCacheDir(), "audio_play");
                        if (!dir.exists()) dir.mkdirs();
                        tempFile = new File(dir, "play_" + System.nanoTime() + "." + safeExt);
                        byte[] bytes = Base64.decode(base64Data, Base64.DEFAULT);
                        try (FileOutputStream fos = new FileOutputStream(tempFile)) {
                            fos.write(bytes);
                            fos.flush();
                        }
                        sourceFile = tempFile;
                    }
                    if (sourceFile == null || !sourceFile.exists() || sourceFile.length() == 0) {
                        if (tempFile != null) tempFile.delete();
                        ret.put("ok", false);
                        ret.put("error", "找不到本地音频文件");
                        call.resolve(ret);
                        return;
                    }

                    MediaPlayer mp = new MediaPlayer();
                    mp.setAudioAttributes(new AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_MEDIA)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                        .build());
                    mp.setDataSource(sourceFile.getAbsolutePath());
                    mp.prepare();
                    mp.setOnCompletionListener(player -> {
                        synchronized (AUDIO_PLAY_LOCK) {
                            if (activeAudioPlayer == player) {
                                activeAudioCompleted = true;
                            }
                        }
                    });
                    if (positionMs > 0) {
                        mp.seekTo(Math.min(positionMs, Math.max(0, mp.getDuration())));
                    }
                    applyPlayerSpeedLocked(mp, speed);
                    mp.start();

                    activeAudioPlayer = mp;
                    activeAudioKey = key;
                    activeAudioCompleted = false;
                    activeAudioTempFile = tempFile;

                    ret.put("ok", true);
                    ret.put("durationMs", Math.max(0, mp.getDuration()));
                    ret.put("positionMs", Math.max(0, mp.getCurrentPosition()));
                    ret.put("playing", true);
                } catch (Exception e) {
                    releaseActiveAudioPlayerLocked();
                    ret.put("ok", false);
                    ret.put("error", e.getMessage() != null ? e.getMessage() : "原生音频播放失败");
                }
            }
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void audioPlayerPause(PluginCall call) {
        executor.execute(() -> {
            JSObject ret = new JSObject();
            synchronized (AUDIO_PLAY_LOCK) {
                if (activeAudioPlayer != null) {
                    try {
                        if (activeAudioPlayer.isPlaying()) activeAudioPlayer.pause();
                        ret.put("ok", true);
                        ret.put("positionMs", Math.max(0, activeAudioPlayer.getCurrentPosition()));
                        ret.put("durationMs", Math.max(0, activeAudioPlayer.getDuration()));
                    } catch (Exception e) {
                        ret.put("ok", false);
                        ret.put("error", e.getMessage());
                    }
                } else {
                    ret.put("ok", true);
                    ret.put("positionMs", 0);
                    ret.put("durationMs", 0);
                }
            }
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void audioPlayerSeek(PluginCall call) {
        int positionMs = call.getInt("positionMs", 0);
        executor.execute(() -> {
            JSObject ret = new JSObject();
            synchronized (AUDIO_PLAY_LOCK) {
                if (activeAudioPlayer != null) {
                    try {
                        int target = Math.max(0, Math.min(positionMs, Math.max(0, activeAudioPlayer.getDuration())));
                        activeAudioPlayer.seekTo(target);
                        activeAudioCompleted = false;
                        ret.put("ok", true);
                        ret.put("positionMs", target);
                    } catch (Exception e) {
                        ret.put("ok", false);
                        ret.put("error", e.getMessage());
                    }
                } else {
                    ret.put("ok", false);
                }
            }
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void audioPlayerSetSpeed(PluginCall call) {
        float speed = (float) call.getDouble("speed", 1.0).doubleValue();
        executor.execute(() -> {
            JSObject ret = new JSObject();
            synchronized (AUDIO_PLAY_LOCK) {
                if (activeAudioPlayer != null) {
                    applyPlayerSpeedLocked(activeAudioPlayer, speed);
                }
                ret.put("ok", true);
            }
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void audioPlayerStatus(PluginCall call) {
        JSObject ret = new JSObject();
        synchronized (AUDIO_PLAY_LOCK) {
            if (activeAudioPlayer != null) {
                try {
                    ret.put("ok", true);
                    ret.put("key", activeAudioKey != null ? activeAudioKey : "");
                    ret.put("playing", activeAudioPlayer.isPlaying());
                    ret.put("completed", activeAudioCompleted);
                    ret.put("positionMs", Math.max(0, activeAudioPlayer.getCurrentPosition()));
                    ret.put("durationMs", Math.max(0, activeAudioPlayer.getDuration()));
                } catch (Exception e) {
                    ret.put("ok", false);
                    ret.put("playing", false);
                }
            } else {
                ret.put("ok", true);
                ret.put("key", "");
                ret.put("playing", false);
                ret.put("completed", false);
                ret.put("positionMs", 0);
                ret.put("durationMs", 0);
            }
        }
        call.resolve(ret);
    }

    @PluginMethod
    public void audioPlayerStop(PluginCall call) {
        executor.execute(() -> {
            synchronized (AUDIO_PLAY_LOCK) {
                releaseActiveAudioPlayerLocked();
            }
            JSObject ret = new JSObject();
            ret.put("ok", true);
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void scanQrCode(PluginCall call) {
        if (getPermissionState("camera") != PermissionState.GRANTED) {
            requestPermissionForAlias("camera", call, "cameraPermissionCallback");
            return;
        }
        launchNativeQrScanner(call);
    }

    @PermissionCallback
    private void cameraPermissionCallback(PluginCall call) {
        if (getPermissionState("camera") != PermissionState.GRANTED) {
            call.reject("未获得相机权限，请在系统设置中允许星月笔记使用相机");
            return;
        }
        launchNativeQrScanner(call);
    }

    private void launchNativeQrScanner(PluginCall call) {
        Activity activity = getActivity();
        if (activity == null) {
            call.reject("当前页面不可用，无法打开相机");
            return;
        }
        ScanOptions options = new ScanOptions();
        options.setCaptureActivity(PortraitCaptureActivity.class);
        options.setDesiredBarcodeFormats(ScanOptions.QR_CODE);
        options.setPrompt("将电脑上的配对二维码放入框内");
        options.setBeepEnabled(false);
        options.setOrientationLocked(true);
        options.setBarcodeImageEnabled(false);
        Intent intent = options.createScanIntent(activity);
        startActivityForResult(call, intent, "onQrScanResult");
    }

    @ActivityCallback
    private void onQrScanResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        ScanIntentResult parsed = ScanIntentResult.parseActivityResult(result.getResultCode(), result.getData());
        JSObject ret = new JSObject();
        if (parsed == null || parsed.getContents() == null || parsed.getContents().trim().isEmpty()) {
            ret.put("cancelled", true);
            ret.put("rawValue", "");
        } else {
            ret.put("cancelled", false);
            ret.put("rawValue", parsed.getContents().trim());
        }
        call.resolve(ret);
    }

    private static byte[] readAllFileBytes(File file) throws IOException {
        long len = file.length();
        if (len > MAX_RESPONSE_BYTES) {
            throw new IOException("录音文件超出 64 MiB 限制");
        }
        ByteArrayOutputStream out = new ByteArrayOutputStream((int) Math.max(1024, len));
        try (InputStream in = new BufferedInputStream(new FileInputStream(file))) {
            byte[] buf = new byte[16384];
            int n;
            while ((n = in.read(buf)) != -1) {
                out.write(buf, 0, n);
            }
        }
        return out.toByteArray();
    }

    // ------------------------------------------------------------------
    // Native SQLite Single-File Store (<filesDir>/vault/xingyuenote.db)
    // ------------------------------------------------------------------
    private static final Object SQLITE_LOCK = new Object();
    private static SQLiteDatabase nativeSqliteDb = null;

    private SQLiteDatabase getNativeSqliteDbLocked() throws IOException {
        if (nativeSqliteDb != null && nativeSqliteDb.isOpen()) {
            return nativeSqliteDb;
        }
        File vaultDir = new File(getContext().getFilesDir(), "vault");
        ensureDirectory(vaultDir, "无法创建本地数据库目录");
        File dbFile = new File(vaultDir, "xingyuenote.db");
        SQLiteDatabase db = SQLiteDatabase.openOrCreateDatabase(dbFile, null);
        db.enableWriteAheadLogging();
        try (Cursor c = db.rawQuery("PRAGMA busy_timeout = 5000", null)) {
            c.moveToFirst();
        }
        try (Cursor c = db.rawQuery("PRAGMA synchronous = NORMAL", null)) {
            c.moveToFirst();
        }
        db.execSQL(
            "CREATE TABLE IF NOT EXISTS kv_records (" +
            "  store TEXT NOT NULL," +
            "  id TEXT NOT NULL," +
            "  parent_id TEXT," +
            "  sha256 TEXT," +
            "  json TEXT NOT NULL," +
            "  PRIMARY KEY (store, id)" +
            ")"
        );
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_kv_store_parent ON kv_records (store, parent_id)");
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_kv_store_sha256 ON kv_records (store, sha256)");
        nativeSqliteDb = db;
        return db;
    }

    @PluginMethod
    public void sqliteGet(PluginCall call) {
        String store = call.getString("store", "");
        String id = call.getString("id", "");
        sqliteExecutor.execute(() -> {
            synchronized (SQLITE_LOCK) {
                try {
                    SQLiteDatabase db = getNativeSqliteDbLocked();
                    String json = null;
                    try (Cursor c = db.rawQuery(
                        "SELECT json FROM kv_records WHERE store = ? AND id = ?",
                        new String[] { store, id }
                    )) {
                        if (c.moveToFirst()) json = c.getString(0);
                    }
                    JSObject ret = new JSObject();
                    ret.put("json", json != null ? json : org.json.JSONObject.NULL);
                    call.resolve(ret);
                } catch (Exception e) {
                    call.reject("SQLite 读取失败: " + e.getMessage());
                }
            }
        });
    }

    @PluginMethod
    public void sqliteGetAll(PluginCall call) {
        String store = call.getString("store", "");
        String parentId = call.getString("parentId", null);
        sqliteExecutor.execute(() -> {
            synchronized (SQLITE_LOCK) {
                try {
                    SQLiteDatabase db = getNativeSqliteDbLocked();
                    JSArray rows = new JSArray();
                    String sql = parentId != null
                        ? "SELECT json FROM kv_records WHERE store = ? AND parent_id = ?"
                        : "SELECT json FROM kv_records WHERE store = ?";
                    String[] args = parentId != null
                        ? new String[] { store, parentId }
                        : new String[] { store };
                    try (Cursor c = db.rawQuery(sql, args)) {
                        while (c.moveToNext()) {
                            rows.put(c.getString(0));
                        }
                    }
                    JSObject ret = new JSObject();
                    ret.put("rows", rows);
                    call.resolve(ret);
                } catch (Exception e) {
                    call.reject("SQLite 查询失败: " + e.getMessage());
                }
            }
        });
    }

    @PluginMethod
    public void sqliteFindBySha256(PluginCall call) {
        String store = call.getString("store", "");
        String sha256 = call.getString("sha256", "");
        sqliteExecutor.execute(() -> {
            synchronized (SQLITE_LOCK) {
                try {
                    SQLiteDatabase db = getNativeSqliteDbLocked();
                    String json = null;
                    try (Cursor c = db.rawQuery(
                        "SELECT json FROM kv_records WHERE store = ? AND sha256 = ? LIMIT 1",
                        new String[] { store, sha256 }
                    )) {
                        if (c.moveToFirst()) json = c.getString(0);
                    }
                    JSObject ret = new JSObject();
                    ret.put("json", json != null ? json : org.json.JSONObject.NULL);
                    call.resolve(ret);
                } catch (Exception e) {
                    call.reject("SQLite 按哈希查询失败: " + e.getMessage());
                }
            }
        });
    }

    @PluginMethod
    public void sqliteListIds(PluginCall call) {
        String store = call.getString("store", "");
        sqliteExecutor.execute(() -> {
            synchronized (SQLITE_LOCK) {
                try {
                    SQLiteDatabase db = getNativeSqliteDbLocked();
                    JSArray ids = new JSArray();
                    try (Cursor c = db.rawQuery(
                        "SELECT id FROM kv_records WHERE store = ?",
                        new String[] { store }
                    )) {
                        while (c.moveToNext()) {
                            ids.put(c.getString(0));
                        }
                    }
                    JSObject ret = new JSObject();
                    ret.put("ids", ids);
                    call.resolve(ret);
                } catch (Exception e) {
                    call.reject("SQLite 列举 ID 失败: " + e.getMessage());
                }
            }
        });
    }

    @PluginMethod
    public void sqliteCount(PluginCall call) {
        String store = call.getString("store", "");
        sqliteExecutor.execute(() -> {
            synchronized (SQLITE_LOCK) {
                try {
                    SQLiteDatabase db = getNativeSqliteDbLocked();
                    long count = 0;
                    try (Cursor c = db.rawQuery(
                        "SELECT COUNT(*) FROM kv_records WHERE store = ?",
                        new String[] { store }
                    )) {
                        if (c.moveToFirst()) count = c.getLong(0);
                    }
                    JSObject ret = new JSObject();
                    ret.put("count", count);
                    call.resolve(ret);
                } catch (Exception e) {
                    call.reject("SQLite 统计失败: " + e.getMessage());
                }
            }
        });
    }

    @PluginMethod
    public void sqliteExecBatch(PluginCall call) {
        JSArray ops = call.getArray("ops");
        if (ops == null || ops.length() == 0) {
            JSObject ret = new JSObject();
            ret.put("ok", true);
            call.resolve(ret);
            return;
        }
        sqliteExecutor.execute(() -> {
            synchronized (SQLITE_LOCK) {
                SQLiteDatabase db = null;
                boolean inTx = false;
                try {
                    db = getNativeSqliteDbLocked();
                    db.beginTransactionNonExclusive();
                    inTx = true;
                    SQLiteStatement putStmt = db.compileStatement(
                        "INSERT INTO kv_records (store, id, parent_id, sha256, json) VALUES (?, ?, ?, ?, ?) " +
                        "ON CONFLICT(store, id) DO UPDATE SET " +
                        "parent_id = excluded.parent_id, sha256 = excluded.sha256, json = excluded.json"
                    );
                    SQLiteStatement delStmt = db.compileStatement(
                        "DELETE FROM kv_records WHERE store = ? AND id = ?"
                    );
                    SQLiteStatement clearStmt = db.compileStatement(
                        "DELETE FROM kv_records WHERE store = ?"
                    );
                    try {
                        for (int i = 0; i < ops.length(); i++) {
                            org.json.JSONObject item = ops.getJSONObject(i);
                            String op = item.optString("op", "");
                            String store = item.optString("store", "");
                            if ("put".equals(op)) {
                                String id = item.getString("id");
                                String json = item.getString("json");
                                putStmt.clearBindings();
                                putStmt.bindString(1, store);
                                putStmt.bindString(2, id);
                                if (item.has("parentId") && !item.isNull("parentId")) {
                                    putStmt.bindString(3, item.getString("parentId"));
                                } else {
                                    putStmt.bindNull(3);
                                }
                                if (item.has("sha256") && !item.isNull("sha256")) {
                                    putStmt.bindString(4, item.getString("sha256"));
                                } else {
                                    putStmt.bindNull(4);
                                }
                                putStmt.bindString(5, json);
                                putStmt.executeInsert();
                            } else if ("delete".equals(op)) {
                                String id = item.getString("id");
                                delStmt.clearBindings();
                                delStmt.bindString(1, store);
                                delStmt.bindString(2, id);
                                delStmt.executeUpdateDelete();
                            } else if ("clear".equals(op)) {
                                clearStmt.clearBindings();
                                clearStmt.bindString(1, store);
                                clearStmt.executeUpdateDelete();
                            } else {
                                throw new IllegalArgumentException("未知 SQLite 批处理操作: " + op);
                            }
                        }
                    } finally {
                        putStmt.close();
                        delStmt.close();
                        clearStmt.close();
                    }
                    db.setTransactionSuccessful();
                    JSObject ret = new JSObject();
                    ret.put("ok", true);
                    call.resolve(ret);
                } catch (Exception e) {
                    call.reject("SQLite 事务执行失败: " + e.getMessage());
                } finally {
                    if (inTx && db != null) {
                        try { db.endTransaction(); } catch (Exception ignored) {}
                    }
                }
            }
        });
    }

    // ------------------------------------------------------------------
    // In-App Android APK Updater (Official GitHub Releases only)
    // ------------------------------------------------------------------
    private static final long MAX_APK_BYTES = 200L * 1024L * 1024L;
    private static final Object APK_UPDATE_LOCK = new Object();
    private static volatile String apkUpdateStatus = "idle";
    private static volatile long apkDownloadedBytes = 0L;
    private static volatile long apkTotalBytes = 0L;
    private static volatile int apkPercent = 0;
    private static volatile String apkErrorMessage = "";
    private static volatile String apkDownloadedPath = "";
    private static volatile boolean apkCancelRequested = false;

    private static boolean isAllowedApkDownloadHost(String host) {
        if (host == null) return false;
        String h = host.toLowerCase(Locale.ROOT);
        return h.equals("github.com")
            || h.endsWith(".githubusercontent.com")
            || h.endsWith(".github.com");
    }

    private JSObject buildApkStatusObject() {
        JSObject ret = new JSObject();
        ret.put("status", apkUpdateStatus);
        ret.put("downloadedBytes", apkDownloadedBytes);
        ret.put("totalBytes", apkTotalBytes);
        ret.put("percent", apkPercent);
        ret.put("error", apkErrorMessage);
        ret.put("filePath", apkDownloadedPath);
        return ret;
    }

    private void emitApkProgress() {
        notifyListeners("apkUpdateProgress", buildApkStatusObject());
    }

    private String launchApkInstallerInternal(File apkFile) {
        Context context = getContext();
        if (context == null || apkFile == null || !apkFile.exists()) {
            return "安装包文件不存在，请重新下载";
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
            && !context.getPackageManager().canRequestPackageInstalls()) {
            Intent permIntent = new Intent(
                Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.parse("package:" + context.getPackageName())
            );
            permIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            context.startActivity(permIntent);
            return "permission_required";
        }
        Uri contentUri = FileProvider.getUriForFile(
            context,
            context.getPackageName() + ".fileprovider",
            apkFile
        );
        Intent installIntent = new Intent(Intent.ACTION_VIEW);
        installIntent.setDataAndType(contentUri, "application/vnd.android.package-archive");
        installIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        context.startActivity(installIntent);
        return "ok";
    }

    @PluginMethod
    public void getApkDownloadStatus(PluginCall call) {
        call.resolve(buildApkStatusObject());
    }

    @PluginMethod
    public void cancelApkDownload(PluginCall call) {
        apkCancelRequested = true;
        JSObject ret = new JSObject();
        ret.put("ok", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void installDownloadedApk(PluginCall call) {
        String path = apkDownloadedPath;
        if (path == null || path.isEmpty()) {
            call.reject("尚未下载安装包");
            return;
        }
        File apkFile = new File(path);
        if (!apkFile.exists()) {
            call.reject("安装包已失效，请重新下载");
            return;
        }
        try {
            String outcome = launchApkInstallerInternal(apkFile);
            if ("permission_required".equals(outcome)) {
                apkUpdateStatus = "permission_required";
                emitApkProgress();
                call.resolve(buildApkStatusObject());
                return;
            }
            if (!"ok".equals(outcome)) {
                call.reject(outcome);
                return;
            }
            apkUpdateStatus = "installing";
            emitApkProgress();
            call.resolve(buildApkStatusObject());
        } catch (Exception e) {
            call.reject("无法拉起系统安装界面: " + e.getMessage());
        }
    }

    @PluginMethod
    public void downloadAndInstallApk(PluginCall call) {
        String rawUrl = call.getString("url", "");
        String version = call.getString("version", "latest");
        if (rawUrl == null || rawUrl.trim().isEmpty()) {
            call.reject("缺少安装包下载地址");
            return;
        }
        URI initialUri;
        try {
            initialUri = new URI(rawUrl.trim());
        } catch (Exception e) {
            call.reject("无效的下载地址");
            return;
        }
        if (!"https".equalsIgnoreCase(initialUri.getScheme()) || !isAllowedApkDownloadHost(initialUri.getHost())) {
            call.reject("仅允许从官方 GitHub Releases（HTTPS）下载安装包");
            return;
        }
        synchronized (APK_UPDATE_LOCK) {
            if ("downloading".equals(apkUpdateStatus)) {
                call.resolve(buildApkStatusObject());
                return;
            }
            apkUpdateStatus = "downloading";
            apkDownloadedBytes = 0L;
            apkTotalBytes = 0L;
            apkPercent = 0;
            apkErrorMessage = "";
            apkCancelRequested = false;
        }
        emitApkProgress();

        String safeVersion = (version == null ? "latest" : version).replaceAll("[^A-Za-z0-9._-]", "_");
        executor.execute(() -> {
            File partFile = null;
            try {
                File updatesDir = new File(getContext().getCacheDir(), "updates");
                ensureDirectory(updatesDir, "无法创建更新缓存目录");
                File finalFile = new File(updatesDir, "xingyuenote-" + safeVersion + ".apk");
                partFile = new File(updatesDir, "xingyuenote-" + safeVersion + ".apk.part");

                // Clean up older cached APKs
                File[] existing = updatesDir.listFiles();
                if (existing != null) {
                    for (File f : existing) {
                        if (!f.equals(finalFile) && !f.equals(partFile)) {
                            //noinspection ResultOfMethodCallIgnored
                            f.delete();
                        }
                    }
                }

                String currentUrl = rawUrl.trim();
                HttpURLConnection conn = null;
                for (int redirect = 0; redirect <= MAX_REDIRECTS; redirect++) {
                    URI hop = new URI(currentUrl);
                    if (!"https".equalsIgnoreCase(hop.getScheme())) {
                        throw new IOException("下载跳转必须使用 HTTPS 协议");
                    }
                    conn = (HttpURLConnection) new URL(currentUrl).openConnection();
                    conn.setInstanceFollowRedirects(false);
                    conn.setConnectTimeout(TIMEOUT_MS);
                    conn.setReadTimeout(60_000);
                    conn.setRequestMethod("GET");
                    conn.setRequestProperty("User-Agent", "XingYueNote-Android-Updater");
                    int code = conn.getResponseCode();
                    if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) {
                        String loc = conn.getHeaderField("Location");
                        conn.disconnect();
                        if (loc == null || loc.trim().isEmpty()) {
                            throw new IOException("下载跳转缺少目标地址");
                        }
                        currentUrl = hop.resolve(loc.trim()).toString();
                        continue;
                    }
                    if (code < 200 || code >= 300) {
                        conn.disconnect();
                        throw new IOException("下载失败（HTTP " + code + "）");
                    }
                    break;
                }
                if (conn == null) {
                    throw new IOException("无法建立下载连接");
                }

                long contentLength = conn.getContentLengthLong();
                if (contentLength > MAX_APK_BYTES) {
                    conn.disconnect();
                    throw new IOException("安装包体积超过安全上限");
                }
                apkTotalBytes = Math.max(0L, contentLength);
                emitApkProgress();

                try (InputStream in = new BufferedInputStream(conn.getInputStream());
                     OutputStream out = new FileOutputStream(partFile)) {
                    byte[] buf = new byte[32 * 1024];
                    long received = 0L;
                    long lastEmit = 0L;
                    int n;
                    while ((n = in.read(buf)) != -1) {
                        if (apkCancelRequested) {
                            throw new IOException("已取消下载");
                        }
                        received += n;
                        if (received > MAX_APK_BYTES) {
                            throw new IOException("安装包体积超过安全上限");
                        }
                        out.write(buf, 0, n);
                        apkDownloadedBytes = received;
                        if (apkTotalBytes > 0L) {
                            apkPercent = (int) Math.min(100L, (received * 100L) / apkTotalBytes);
                        }
                        long now = System.currentTimeMillis();
                        if (now - lastEmit >= 150L) {
                            lastEmit = now;
                            emitApkProgress();
                        }
                    }
                    out.flush();
                } finally {
                    conn.disconnect();
                }

                if (finalFile.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    finalFile.delete();
                }
                if (!partFile.renameTo(finalFile)) {
                    throw new IOException("保存安装包文件失败");
                }
                apkDownloadedPath = finalFile.getAbsolutePath();
                apkPercent = 100;

                String launchOutcome = launchApkInstallerInternal(finalFile);
                if ("permission_required".equals(launchOutcome)) {
                    apkUpdateStatus = "permission_required";
                } else if ("ok".equals(launchOutcome)) {
                    apkUpdateStatus = "installing";
                } else {
                    apkUpdateStatus = "error";
                    apkErrorMessage = launchOutcome;
                }
                emitApkProgress();
                call.resolve(buildApkStatusObject());
            } catch (Exception e) {
                if (partFile != null && partFile.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    partFile.delete();
                }
                if (apkCancelRequested) {
                    apkUpdateStatus = "idle";
                    apkErrorMessage = "";
                } else {
                    apkUpdateStatus = "error";
                    apkErrorMessage = e.getMessage() != null ? e.getMessage() : "下载失败";
                }
                emitApkProgress();
                call.reject(apkCancelRequested ? "已取消下载" : apkErrorMessage);
            }
        });
    }
}
