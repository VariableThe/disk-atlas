package com.variablethe.diskatlas;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.CancellationSignal;
import android.os.OperationCanceledException;
import android.view.View;
import android.view.WindowInsets;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;
import androidx.webkit.JavaScriptReplyProxy;
import androidx.webkit.WebViewAssetLoader;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import java.io.ByteArrayInputStream;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** An isolated local atlas, with only the system folder picker as a source of tree grants. */
public final class MainActivity extends Activity {
    private static final String ORIGIN = "https://appassets.androidplatform.net";
    private static final String ENTRY = ORIGIN + "/assets/index.html";
    private static final int PICK_TREE = 312;
    private static final int PAGE = 192;
    private static final Set<String> METHODS = new HashSet<>(Arrays.asList(
        "choose_folder", "rescan", "scan_status", "scan_page", "cancel"
    ));
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private WebView web;
    private Uri previousTree;
    private Scan active;
    private FolderIndex.Result result;
    private String phase = "idle";
    private String scanError;
    private int revision;
    private long generated;
    private boolean destroyed;

    private static final class Scan {
        final CancellationSignal signal = new CancellationSignal();
        final AtomicBoolean cancelled = new AtomicBoolean();
        final AtomicInteger progress = new AtomicInteger();
        void cancel() {
            if (cancelled.compareAndSet(false, true)) {
                // A provider's cancel callback must not hold the UI thread.
                new Thread(signal::cancel, "atlas-cancel").start();
            }
        }
    }

    @Override protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        WebViewAssetLoader loader = new WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", new WebViewAssetLoader.AssetsPathHandler(this))
            .build();
        web = new WebView(this);
        web.setBackgroundColor(Color.rgb(10, 11, 15));
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
            web.setOnApplyWindowInsetsListener((view, insets) -> {
                Insets safe = insets.getInsets(WindowInsets.Type.systemBars() |
                    WindowInsets.Type.ime() | WindowInsets.Type.displayCutout());
                view.setPadding(safe.left, safe.top, safe.right, safe.bottom);
                return insets;
            });
        }
        web.getSettings().setJavaScriptEnabled(true); // Bundle under a fixed, local origin only.
        web.getSettings().setDomStorageEnabled(true); // The shared UI stores appearance preferences only.
        web.getSettings().setAllowFileAccess(false);
        web.getSettings().setAllowContentAccess(false);
        web.getSettings().setBlockNetworkLoads(true);
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri url = request.getUrl();
                return !localOrigin(url) || !"/assets/index.html".equals(url.getPath());
            }

            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri url = request.getUrl();
                if (localOrigin(url) && url.getPath() != null && url.getPath().startsWith("/assets/")) {
                    WebResourceResponse response = loader.shouldInterceptRequest(url);
                    if (response != null) {
                        if (url.getPath().endsWith(".mjs")) response.setMimeType("application/javascript");
                        Map<String, String> headers = new HashMap<>();
                        headers.put("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
                            "img-src 'self' data:; connect-src 'none'; object-src 'none'; frame-src 'none'; " +
                            "worker-src 'none'; base-uri 'none'; form-action 'none'");
                        headers.put("X-Content-Type-Options", "nosniff");
                        response.setResponseHeaders(headers);
                        return response;
                    }
                }
                return new WebResourceResponse("text/plain", "UTF-8", 403, "Blocked", Collections.emptyMap(),
                    new ByteArrayInputStream(new byte[0]));
            }
        });
        setContentView(web);
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            Toast.makeText(this, "Update Android System WebView to scan a folder.", Toast.LENGTH_LONG).show();
            web.loadUrl(ENTRY + "?demo=1");
            return;
        }
        WebViewCompat.addWebMessageListener(web, "diskAtlasAndroid", Collections.singleton(ORIGIN),
            (view, message, origin, mainFrame, reply) -> {
                if (mainFrame && localOrigin(origin) && !destroyed) receive(message.getData(), reply);
            });
        web.loadUrl(ENTRY);
    }

    private static boolean localOrigin(Uri uri) {
        return "https".equals(uri.getScheme()) && "appassets.androidplatform.net".equals(uri.getHost()) &&
            (uri.getPort() == -1 || uri.getPort() == 443) && uri.getUserInfo() == null;
    }

    private void receive(String raw, JavaScriptReplyProxy reply) {
        if (raw == null || raw.length() > 512) return;
        int id = 0;
        try {
            JSONObject request = new JSONObject(raw);
            id = request.getInt("id");
            String method = request.getString("method");
            if (id < 1 || !METHODS.contains(method) ||
                request.length() != ("scan_page".equals(method) ? 4 : 2)) throw new JSONException("Bad request");
            JSONObject value = switch (method) {
                case "choose_folder" -> { choose(); yield null; }
                case "rescan" -> {
                    if (previousTree == null) throw new IllegalStateException("Choose a folder first.");
                    startScan(previousTree);
                    yield null;
                }
                case "cancel" -> { if (active != null) active.cancel(); yield null; }
                case "scan_status" -> status();
                case "scan_page" -> page(request.getInt("revision"), request.getInt("offset"));
                default -> throw new JSONException("Unknown method");
            };
            reply.postMessage(new JSONObject().put("id", id).put("result", value == null ? JSONObject.NULL : value).toString());
        } catch (JSONException malformed) {
            respondError(reply, id, "The Android app did not accept that command.");
        } catch (IllegalStateException busy) {
            respondError(reply, id, busy.getMessage());
        }
    }

    private static void respondError(JavaScriptReplyProxy reply, int id, String message) {
        try {
            reply.postMessage(new JSONObject().put("id", id).put("error", message).toString());
        } catch (JSONException ignored) {
            // All values above are primitive and safe to serialize.
        }
    }

    private void choose() {
        requireIdle();
        phase = "choosing";
        try {
            Intent pick = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
            pick.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_PREFIX_URI_PERMISSION);
            pick.putExtra(Intent.EXTRA_LOCAL_ONLY, true); // A provider can still honor its own policies.
            startActivityForResult(pick, PICK_TREE);
        } catch (ActivityNotFoundException unavailable) {
            phase = "idle";
            throw new IllegalStateException("A system folder picker is unavailable.");
        }
    }

    @Override protected void onActivityResult(int request, int status, Intent data) {
        super.onActivityResult(request, status, data);
        if (request != PICK_TREE || !"choosing".equals(phase) || destroyed) return;
        phase = "picker_closed";
        if (status != RESULT_OK || data == null) return;
        if (!SafFolderSource.isTree(data.getData())) {
            phase = "error";
            scanError = "Choose a subfolder under local storage, not a storage root, an app folder or a cloud provider.";
            return;
        }
        startScan(data.getData());
    }

    private void requireIdle() {
        if (active != null || "choosing".equals(phase)) {
            throw new IllegalStateException("Wait for the active scan or folder picker.");
        }
    }

    private void startScan(Uri tree) {
        requireIdle();
        Scan scan = new Scan();
        active = scan;
        phase = "running";
        result = null;
        worker.execute(() -> {
            try {
                FolderIndex.Result next = FolderIndex.scan(
                    new SafFolderSource(getContentResolver(), tree, scan.signal),
                    scan.cancelled::get, scan.progress::set
                );
                runOnUiThread(() -> completeScan(scan, tree, next, false));
            } catch (OperationCanceledException stopped) {
                runOnUiThread(() -> completeScan(scan, tree, null, false));
            } catch (RuntimeException providerError) {
                runOnUiThread(() -> completeScan(scan, tree, null, true));
            }
        });
    }

    private void completeScan(Scan scan, Uri selectedTree, FolderIndex.Result next, boolean error) {
        if (destroyed || active != scan) return;
        active = null;
        if (scan.cancelled.get() || (next == null && !error)) {
            phase = "stopped";
        } else if (error) {
            phase = "error";
            scanError = "The selected folder is unavailable. Choose it again.";
        } else {
            phase = "ready";
            previousTree = selectedTree; // This activity only; no persisting paths or grants.
            result = next;
            generated = System.currentTimeMillis() / 1000;
            revision++;
        }
    }

    private JSONObject status() throws JSONException {
        JSONObject response = new JSONObject().put("phase", phase);
        if (active != null) {
            return response.put("visited", active.progress.get()).put("cancelling", active.cancelled.get());
        }
        if ("error".equals(phase)) return response.put("message", scanError);
        if ("stopped".equals(phase)) return response.put("completion", "cancelled");
        if (result == null) return response;
        JSONArray warnings = new JSONArray();
        for (FolderIndex.Warning warning : result.warnings) {
            warnings.put(new JSONObject().put("node", warning.node).put("reason", warning.reason));
        }
        JSONObject snapshot = new JSONObject()
            .put("scope", "folder").put("root", result.nodes.get(0).name).put("startup_data", false)
            .put("generated", generated).put("completion", result.partial() ? "partial" : "complete")
            .put("examined", result.examined).put("errors", result.errors).put("skipped", result.skipped)
            .put("files", result.files).put("folders", result.folders).put("unindexed", 0)
            .put("unknown_size", result.unknownSize).put("limited", result.capped || result.bytesCapped)
            .put("logical_only", true).put("warnings", warnings);
        return response.put("snapshot", snapshot).put("count", result.nodes.size()).put("revision", revision);
    }

    private JSONObject page(int requestedRevision, int offset) throws JSONException {
        if (result == null || requestedRevision != revision || offset < 0 || offset >= result.nodes.size() || offset % PAGE != 0) {
            throw new IllegalStateException("The scan is no longer available.");
        }
        JSONArray page = new JSONArray();
        for (int i = offset; i < Math.min(offset + PAGE, result.nodes.size()); i++) {
            FolderIndex.Node node = result.nodes.get(i);
            page.put(new JSONObject().put("parent", node.parent == null ? JSONObject.NULL : node.parent)
                .put("name", node.name).put("kind", node.kind).put("logical", node.logical)
                .put("allocated", JSONObject.NULL).put("modified", node.modified == null ? JSONObject.NULL : node.modified)
                .put("size_unknown", node.sizeUnknown).put("incomplete", node.incomplete).put("hard_link_alias", false));
        }
        return new JSONObject().put("nodes", page);
    }

    @Override protected void onDestroy() {
        destroyed = true;
        if (active != null) active.cancel();
        worker.shutdownNow();
        if (web != null) web.destroy();
        super.onDestroy();
    }
}
