package io.github.gititit11.pdfshrink;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import android.provider.Settings;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import androidx.core.content.FileProvider;
import androidx.webkit.WebViewAssetLoader;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * APK 에 넣은 웹앱(pdf/)을 띄운다.
 *
 * WebViewAssetLoader 로 https://appassets.androidplatform.net/assets/ 주소에 얹어 연다
 * (file:// 로 열면 워커와 모듈 스크립트가 막힌다).
 *
 * 웹앱과는 window.PdfApp 으로 이야기한다.
 *  - 다른 앱에서 공유로 받은 PDF: 캐시에 복사해 두고 /incoming/ 주소로 내준다. 웹앱이 takeShared() 로 목록을 가져간다
 *  - 줄인 PDF 저장·공유: 웹앱이 begin() → chunk()(base64 조각) → finish(save|share) 로 넘긴다
 *  - 앱 업데이트: check() · install() (디지타마와 같은 방식)
 */
public class MainActivity extends Activity {
    private static final String ORIGIN = "https://appassets.androidplatform.net";
    private static final String START = ORIGIN + "/assets/index.html";
    // 앱 업데이트: 깃허브 액션이 APK 와 함께 올리는 version.json 으로 새 버전을 알아낸다
    private static final String RELEASE = "https://github.com/Gititit11/digitama/releases/download/pdf-latest/";
    private static final String APK_NAME = "pdf-shrink.apk";
    private static final int PICK = 1, SAVE_AS = 2;

    private WebView web;
    private ValueCallback<Uri[]> pickCallback;   // 파일 고르기 창의 답을 기다리는 웹앱
    private File pendingApk;                     // 설치 허용을 켜러 설정에 다녀오는 동안 기다리는 APK
    private String saveAsToken;                  // 옛 안드로이드에서 '저장할 곳 고르기' 를 기다리는 파일

    private File incomingDir, outDir;
    private final List<JSONObject> shared = new ArrayList<>(); // 웹앱이 아직 안 가져간 공유 파일
    private final Map<String, Outgoing> outgoing = new HashMap<>();
    private final AtomicInteger seq = new AtomicInteger(); // 받은 파일·넘기는 파일 번호 (여러 스레드에서 쓴다)

    private static class Outgoing {
        final File file;
        final String name;
        final OutputStream out;
        Outgoing(File file, String name, OutputStream out) { this.file = file; this.name = name; this.out = out; }
    }

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        incomingDir = new File(getCacheDir(), "incoming");
        outDir = new File(getCacheDir(), "share");
        if (saved == null) {
            // 지난번에 받거나 만든 파일은 지운다 (캐시가 쌓이지 않게)
            clear(incomingDir);
            clear(outDir);
        }
        incomingDir.mkdirs();
        outDir.mkdirs();

        web = new WebView(this);
        web.setBackgroundColor(0xFF0A2540);
        setContentView(web);

        final WebViewAssetLoader assets = new WebViewAssetLoader.Builder()
                .addPathHandler("/assets/", new WebViewAssetLoader.AssetsPathHandler(this))
                .build();

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true); // 고른 압축 정도를 기억한다
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(true); // 파일 고르기 창이 주는 content:// 를 읽는다

        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
                Uri u = req.getUrl();
                String path = u.getPath();
                if (ORIGIN.equals(u.getScheme() + "://" + u.getHost()) && path != null && path.startsWith("/incoming/")) {
                    return incoming(path.substring("/incoming/".length()));
                }
                return assets.shouldInterceptRequest(u);
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                Uri u = req.getUrl();
                if (u.getHost() != null && u.getHost().equals(Uri.parse(ORIGIN).getHost())) return false;
                // 바깥 링크(pdf-lib·PDF.js 소개)는 브라우저로 연다
                try { startActivity(new Intent(Intent.ACTION_VIEW, u)); } catch (Exception e) { /* 열 앱이 없으면 그만 */ }
                return true;
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (pickCallback != null) pickCallback.onReceiveValue(null);
                pickCallback = callback;
                Intent i = new Intent(Intent.ACTION_GET_CONTENT);
                i.addCategory(Intent.CATEGORY_OPENABLE);
                i.setType("application/pdf");
                if (params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE) i.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                try {
                    startActivityForResult(i, PICK);
                } catch (ActivityNotFoundException e) {
                    pickCallback = null;
                    callback.onReceiveValue(null);
                    return false;
                }
                return true;
            }
        });

        web.addJavascriptInterface(new Bridge(), "PdfApp");

        if (saved != null) web.restoreState(saved);
        else web.loadUrl(START);
        receive(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        receive(intent);
    }

    @Override
    protected void onActivityResult(int code, int result, Intent data) {
        super.onActivityResult(code, result, data);
        if (code == PICK) {
            ValueCallback<Uri[]> cb = pickCallback;
            pickCallback = null;
            if (cb == null) return;
            List<Uri> uris = result == RESULT_OK ? urisOf(data) : new ArrayList<>();
            cb.onReceiveValue(uris.isEmpty() ? null : uris.toArray(new Uri[0]));
        } else if (code == SAVE_AS) {
            String token = saveAsToken;
            saveAsToken = null;
            Outgoing o = token != null ? outgoing.remove(token) : null;
            if (o == null) return;
            if (result != RESULT_OK || data == null || data.getData() == null) {
                done(token, "cancel", "");
                return;
            }
            final Uri dest = data.getData();
            new Thread(() -> {
                try (InputStream in = new FileInputStream(o.file); OutputStream out = getContentResolver().openOutputStream(dest)) {
                    copy(in, out);
                    done(token, "saved", "");
                } catch (Exception e) {
                    done(token, "fail", String.valueOf(e.getMessage()));
                }
            }).start();
        }
    }

    // 뒤로 가기: 비교 창이 열려 있으면 그것부터 닫는다
    @Override
    public void onBackPressed() {
        web.evaluateJavascript("window.pdfAppBack ? window.pdfAppBack() : false", value -> {
            if (!"true".equals(value)) finish();
        });
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        web.saveState(out);
    }

    @Override
    protected void onPause() {
        web.onPause();
        super.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        web.onResume();
        // 설정에서 '이 앱에서 설치 허용' 을 켜고 돌아오면 바로 설치 화면을 띄운다
        if (pendingApk != null && canInstall()) {
            File f = pendingApk;
            pendingApk = null;
            openInstaller(f);
        }
    }

    /* ---------- 다른 앱에서 받은 PDF ---------- */

    private void receive(Intent intent) {
        if (intent == null) return;
        String action = intent.getAction();
        final List<Uri> uris = new ArrayList<>();
        if (Intent.ACTION_SEND.equals(action)) {
            Uri u = intent.getParcelableExtra(Intent.EXTRA_STREAM);
            if (u != null) uris.add(u);
            else uris.addAll(urisOf(intent));
        } else if (Intent.ACTION_SEND_MULTIPLE.equals(action)) {
            ArrayList<Uri> list = intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
            if (list != null) uris.addAll(list);
        } else if (Intent.ACTION_VIEW.equals(action) && intent.getData() != null) {
            uris.add(intent.getData());
        }
        if (uris.isEmpty()) return;
        // 같은 공유를 화면을 돌릴 때 또 받지 않게 지운다
        intent.setAction(null);
        new Thread(() -> {
            int got = 0;
            for (Uri u : uris) {
                try {
                    String name = displayName(u);
                    String id = seq.incrementAndGet() + ".pdf";
                    File f = new File(incomingDir, id);
                    try (InputStream in = getContentResolver().openInputStream(u); OutputStream out = new FileOutputStream(f)) {
                        if (in == null) throw new Exception("못 읽음");
                        copy(in, out);
                    }
                    JSONObject o = new JSONObject();
                    o.put("url", "/incoming/" + id);
                    o.put("name", name);
                    o.put("size", f.length());
                    synchronized (shared) { shared.add(o); }
                    got++;
                } catch (Exception e) { /* 못 읽은 파일은 건너뛴다 */ }
            }
            if (got > 0) callJs("pdfAppShared", "");
            else callJs("pdfAppToast", JSONObject.quote("받은 파일을 읽지 못했어"));
        }).start();
    }

    private WebResourceResponse incoming(String id) {
        if (!id.matches("\\d+\\.pdf")) return null;
        File f = new File(incomingDir, id);
        try {
            return new WebResourceResponse("application/pdf", null, new FileInputStream(f));
        } catch (Exception e) {
            return null;
        }
    }

    private String displayName(Uri u) {
        String name = null;
        if (ContentResolver.SCHEME_CONTENT.equals(u.getScheme())) {
            try (Cursor c = getContentResolver().query(u, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
                if (c != null && c.moveToFirst()) name = c.getString(0);
            } catch (Exception e) { /* 이름을 몰라도 된다 */ }
        }
        if (name == null) name = u.getLastPathSegment();
        if (name == null || name.isEmpty()) name = "문서.pdf";
        if (!name.toLowerCase().endsWith(".pdf")) name += ".pdf";
        return name;
    }

    private static List<Uri> urisOf(Intent data) {
        List<Uri> out = new ArrayList<>();
        if (data == null) return out;
        ClipData clip = data.getClipData();
        if (clip != null) {
            for (int i = 0; i < clip.getItemCount(); i++) {
                Uri u = clip.getItemAt(i).getUri();
                if (u != null) out.add(u);
            }
        }
        if (out.isEmpty() && data.getData() != null) out.add(data.getData());
        return out;
    }

    /* ---------- 웹앱과 이야기하는 창구 (window.PdfApp) ---------- */

    private class Bridge {
        @JavascriptInterface
        public String version() {
            try {
                return getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
            } catch (Exception e) {
                return "";
            }
        }

        /** 공유로 받았는데 웹앱이 아직 안 가져간 파일들: [{url, name, size}] */
        @JavascriptInterface
        public String takeShared() {
            synchronized (shared) {
                JSONArray a = new JSONArray();
                for (JSONObject o : shared) a.put(o);
                shared.clear();
                return a.toString();
            }
        }

        /** 줄인 PDF 넘기기 시작. 돌려준 표를 chunk·finish 에 쓴다 */
        @JavascriptInterface
        public String begin(String name) {
            try {
                String safe = name.replaceAll("[\\\\/:*?\"<>|\\x00-\\x1f]", "_");
                if (safe.isEmpty()) safe = "압축.pdf";
                int n = seq.incrementAndGet();
                File dir = new File(outDir, String.valueOf(n));
                dir.mkdirs();
                File f = new File(dir, safe);
                String token = "t" + n;
                synchronized (outgoing) {
                    outgoing.put(token, new Outgoing(f, safe, new FileOutputStream(f)));
                }
                return token;
            } catch (Exception e) {
                return "";
            }
        }

        @JavascriptInterface
        public boolean chunk(String token, String b64) {
            Outgoing o;
            synchronized (outgoing) { o = outgoing.get(token); }
            if (o == null) return false;
            try {
                o.out.write(Base64.decode(b64, Base64.DEFAULT));
                return true;
            } catch (Exception e) {
                return false;
            }
        }

        /** action: save(다운로드 폴더에 저장) 또는 share(다른 앱으로 보내기). 결과는 window.onPdfAppDone(표, 상태, 설명) */
        @JavascriptInterface
        public void finish(String token, String action) {
            Outgoing o;
            synchronized (outgoing) { o = outgoing.get(token); }
            if (o == null) { done(token, "fail", ""); return; }
            try {
                o.out.close();
            } catch (Exception e) {
                synchronized (outgoing) { outgoing.remove(token); }
                done(token, "fail", String.valueOf(e.getMessage()));
                return;
            }
            if ("share".equals(action)) {
                synchronized (outgoing) { outgoing.remove(token); }
                runOnUiThread(() -> share(token, o));
            } else {
                save(token, o);
            }
        }

        @JavascriptInterface
        public void check() {
            new Thread(() -> {
                String arg = "null";
                try {
                    String body = new String(get(RELEASE + "version.json", null), "UTF-8");
                    arg = JSONObject.quote(new JSONObject(body).toString());
                } catch (Exception e) { /* 인터넷이 없으면 조용히 넘어간다 */ }
                callJs("onAppUpdate", arg);
            }).start();
        }

        @JavascriptInterface
        public void install() {
            new Thread(() -> {
                try {
                    File dir = new File(getCacheDir(), "updates");
                    dir.mkdirs();
                    File apk = new File(dir, APK_NAME);
                    get(RELEASE + APK_NAME, apk);
                    runOnUiThread(() -> {
                        if (canInstall()) openInstaller(apk);
                        else {
                            pendingApk = apk;
                            callJs("onAppUpdateProgress", "'perm'");
                            startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                                    Uri.parse("package:" + getPackageName())));
                        }
                    });
                } catch (Exception e) {
                    callJs("onAppUpdateProgress", "'fail'");
                }
            }).start();
        }
    }

    /* ---------- 저장·공유 ---------- */

    // 안드로이드 10 이상은 묻지 않고 다운로드 폴더에 넣는다. 그 아래는 저장할 곳을 고르게 한다
    private void save(String token, Outgoing o) {
        if (Build.VERSION.SDK_INT >= 29) {
            synchronized (outgoing) { outgoing.remove(token); }
            new Thread(() -> {
                Uri uri = null;
                try {
                    ContentValues v = new ContentValues();
                    v.put(MediaStore.MediaColumns.DISPLAY_NAME, o.name);
                    v.put(MediaStore.MediaColumns.MIME_TYPE, "application/pdf");
                    v.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
                    v.put(MediaStore.MediaColumns.IS_PENDING, 1);
                    ContentResolver r = getContentResolver();
                    uri = r.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
                    if (uri == null) throw new Exception("다운로드 폴더에 못 씀");
                    try (InputStream in = new FileInputStream(o.file); OutputStream out = r.openOutputStream(uri)) {
                        copy(in, out);
                    }
                    v.clear();
                    v.put(MediaStore.MediaColumns.IS_PENDING, 0);
                    r.update(uri, v, null, null);
                    String finalName = o.name;
                    try (Cursor c = r.query(uri, new String[]{MediaStore.MediaColumns.DISPLAY_NAME}, null, null, null)) {
                        if (c != null && c.moveToFirst()) finalName = c.getString(0);
                    } catch (Exception e) { /* 이름은 처음 것으로 */ }
                    done(token, "saved", finalName);
                } catch (Exception e) {
                    if (uri != null) try { getContentResolver().delete(uri, null, null); } catch (Exception ignored) { }
                    done(token, "fail", String.valueOf(e.getMessage()));
                }
            }).start();
        } else {
            runOnUiThread(() -> {
                Intent i = new Intent(Intent.ACTION_CREATE_DOCUMENT);
                i.addCategory(Intent.CATEGORY_OPENABLE);
                i.setType("application/pdf");
                i.putExtra(Intent.EXTRA_TITLE, o.name);
                try {
                    saveAsToken = token;
                    startActivityForResult(i, SAVE_AS);
                } catch (ActivityNotFoundException e) {
                    saveAsToken = null;
                    synchronized (outgoing) { outgoing.remove(token); }
                    done(token, "fail", "저장할 곳을 고를 수 없어");
                }
            });
        }
    }

    private void share(String token, Outgoing o) {
        try {
            Uri uri = FileProvider.getUriForFile(this, getPackageName() + ".files", o.file);
            Intent send = new Intent(Intent.ACTION_SEND);
            send.setType("application/pdf");
            send.putExtra(Intent.EXTRA_STREAM, uri);
            send.setClipData(ClipData.newRawUri(o.name, uri));
            send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            startActivity(Intent.createChooser(send, "줄인 PDF 보내기"));
            done(token, "shared", "");
        } catch (Exception e) {
            done(token, "fail", String.valueOf(e.getMessage()));
        }
    }

    private void done(String token, String status, String detail) {
        callJs("onPdfAppDone", JSONObject.quote(token) + "," + JSONObject.quote(status) + "," + JSONObject.quote(detail));
    }

    /* ---------- 앱 업데이트 ---------- */

    private boolean canInstall() {
        return Build.VERSION.SDK_INT < 26 || getPackageManager().canRequestPackageInstalls();
    }

    private void openInstaller(File apk) {
        try {
            Uri uri = FileProvider.getUriForFile(this, getPackageName() + ".files", apk);
            Intent i = new Intent(Intent.ACTION_VIEW);
            i.setDataAndType(uri, "application/vnd.android.package-archive");
            i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(i);
            callJs("onAppUpdateProgress", "'done'");
        } catch (Exception e) {
            callJs("onAppUpdateProgress", "'fail'");
        }
    }

    // 주소에서 받는다. out 이 있으면 파일로 쓰면서 진행률(%)을 웹앱에 알리고, 없으면 내용을 돌려준다
    private byte[] get(String url, File out) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setInstanceFollowRedirects(true); // 깃허브 릴리스는 다른 주소로 넘겨서 내려준다
        c.setUseCaches(false);
        c.setConnectTimeout(15000);
        c.setReadTimeout(30000);
        try {
            if (c.getResponseCode() != 200) throw new Exception("HTTP " + c.getResponseCode());
            long total = c.getContentLengthLong();
            try (InputStream in = c.getInputStream();
                 OutputStream os = out != null ? new FileOutputStream(out) : new ByteArrayOutputStream()) {
                byte[] buf = new byte[16384];
                long done = 0;
                int n, last = -1;
                while ((n = in.read(buf)) > 0) {
                    os.write(buf, 0, n);
                    done += n;
                    if (out != null && total > 0) {
                        int pct = (int) (done * 100 / total);
                        if (pct != last && pct % 5 == 0) { last = pct; callJs("onAppUpdateProgress", String.valueOf(pct)); }
                    }
                }
                return out != null ? null : ((ByteArrayOutputStream) os).toByteArray();
            }
        } finally {
            c.disconnect();
        }
    }

    /* ---------- 도우미 ---------- */

    private static void copy(InputStream in, OutputStream out) throws Exception {
        if (out == null) throw new Exception("쓸 곳이 없음");
        byte[] buf = new byte[65536];
        int n;
        while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
    }

    private static void clear(File dir) {
        File[] files = dir.listFiles();
        if (files == null) return;
        for (File f : files) {
            if (f.isDirectory()) clear(f);
            f.delete();
        }
    }

    private void callJs(String fn, String arg) {
        runOnUiThread(() -> web.evaluateJavascript(
                "window." + fn + " && window." + fn + "(" + arg + ")", null));
    }
}
