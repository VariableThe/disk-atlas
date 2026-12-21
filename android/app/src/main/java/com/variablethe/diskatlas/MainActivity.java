package com.variablethe.diskatlas;

import android.app.Activity;
import android.app.AlertDialog;
import android.app.usage.StorageStatsManager;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.CancellationSignal;
import android.os.OperationCanceledException;
import android.os.Process;
import android.os.storage.StorageManager;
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

/** An isolated local atlas. A shared-storage scan exists only in the separate opt-in preview. */
public final class MainActivity extends Activity {
    private static final String ORIGIN = "https://appassets.androidplatform.net";
    private static final String ENTRY = ORIGIN + "/assets/index.html";
    private static final int PICK_TREE = 312;
    private static final int PAGE = 192;
    private static final Set<String> METHODS = new HashSet<>(Arrays.asList(
        "choose_folder", "rescan", "scan_status", "scan_page", "cancel", "storage_overview",
        "request_shared_storage_access", "scan_shared_storage"
    ));
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final ExecutorService overviewWorker = Executors.newSingleThreadExecutor();
    private boolean overviewPending;
    private boolean sharedSnapshot;
    private final PreviewScanSession session = new PreviewScanSession();
    private AlertDialog sharedConfirmation;
    private boolean sharedScanConfirmation, sharedPromptDeclined, sharedUnsupported;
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
        final boolean shared;
        Scan(boolean shared) { this.shared = shared; }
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
        if (Build.VERSION.SDK_INT >= 30) getWindow().setDecorFitsSystemWindows(false);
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
        if (Build.VERSION.SDK_INT >= 30) {
            View content = findViewById(android.R.id.content);
            content.setOnApplyWindowInsetsListener((view, insets) -> {
                int consumed = WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() |
                    WindowInsets.Type.ime();
                Insets safe = insets.getInsets(consumed);
                int homeGesture = insets.getInsets(WindowInsets.Type.mandatorySystemGestures()).bottom;
                // Size the WebView itself to the usable rectangle; padding the WebView
                // alone does not place its document viewport outside the system bars.
                view.setPadding(safe.left, safe.top, safe.right, Math.max(safe.bottom, homeGesture));
                // Dispatch changes, but don't ask WebView to apply these same edges again.
                return new WindowInsets.Builder(insets).setInsets(consumed, Insets.NONE).build();
            });
            content.post(content::requestApplyInsets);
        }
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
            discardRevokedShared();
            if ("storage_overview".equals(method)) {
                requestStorageOverview(id, reply);
                return;
            }
            JSONObject value = switch (method) {
                case "choose_folder" -> { choose(); yield null; }
                case "rescan" -> {
                    // This command is SAF-only. Shared rescans must explicitly confirm shared scope.
                    if (sharedSnapshot || previousTree == null) {
                        throw new IllegalStateException("Choose a folder first.");
                    }
                    startScan(previousTree);
                    yield null;
                }
                case "request_shared_storage_access" -> { confirmShared(true); yield null; }
                case "scan_shared_storage" -> { confirmShared(false); yield null; }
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

    /** One Settings-style capacity read, not a recursive file scan or a permission request. */
    private void requestStorageOverview(int id, JavaScriptReplyProxy reply) {
        if (overviewPending) throw new IllegalStateException("Storage overview is already loading.");
        overviewPending = true;
        overviewWorker.execute(() -> {
            StorageOverview.Capacity capacity = StorageOverview.read(Build.VERSION.SDK_INT, () -> {
                StorageStatsManager stats = getSystemService(StorageStatsManager.class);
                if (stats == null) return null;
                return new StorageOverview.Meter() {
                    @Override public long total() throws java.io.IOException {
                        return stats.getTotalBytes(StorageManager.UUID_DEFAULT);
                    }
                    @Override public long free() throws java.io.IOException {
                        return stats.getFreeBytes(StorageManager.UUID_DEFAULT);
                    }
                };
            });
            runOnUiThread(() -> {
                overviewPending = false;
                if (destroyed) return;
                discardRevokedShared();
                Uri scope = previousTree;
                boolean shared = sharedSnapshot;
                boolean granted = SharedStorageVariant.granted();
                StorageOverview.Coverage map = StorageOverview.coverage(
                    shared ? "shared_storage" : "selected_folder",
                    "ready".equals(phase) && !session.pickerOpen() ? result : null,
                    () -> shared ? granted :
                        scope != null && checkUriPermission(scope, Process.myPid(), Process.myUid(),
                        Intent.FLAG_GRANT_READ_URI_PERMISSION) == PackageManager.PERMISSION_GRANTED);
                try {
                    JSONObject snapshot = new JSONObject()
                        .put("scope", "primary_internal")
                        .put("availability", capacity.availability)
                        .put("total_bytes", jsonBytes(capacity.totalBytes))
                        .put("free_bytes", jsonBytes(capacity.freeBytes))
                        .put("used_bytes", jsonBytes(capacity.usedBytes))
                        .put("free_includes_reclaimable_cache", true)
                        .put("whole_device_mapped", false)
                        .put("unscanned_bytes", JSONObject.NULL)
                        .put("shared_capability", SharedStorageVariant.enabled())
                        .put("shared_granted", granted)
                        .put("shared_access", !SharedStorageVariant.enabled() ? "unavailable" : sharedUnsupported ? "unsupported" :
                            granted ? "ready" : "needs_permission")
                        .put("coverage", new JSONObject()
                            .put("scope", map.scope)
                            .put("logical_bytes", jsonBytes(map.logicalBytes))
                            .put("files", map.files).put("folders", map.folders)
                            .put("completion", map.completion).put("limited", map.limited));
                    if (capacity.reason != null) snapshot.put("reason", capacity.reason);
                    reply.postMessage(new JSONObject().put("id", id).put("result", snapshot).toString());
                } catch (JSONException unexpected) {
                    respondError(reply, id, "The storage overview is unavailable.");
                }
            });
        });
    }

    private static Object jsonBytes(Long bytes) {
        String decimal = StorageOverview.decimalBytes(bytes);
        return decimal == null ? JSONObject.NULL : decimal;
    }

    private void choose() {
        requireIdle();
        sharedPromptDeclined = false;
        retireSharedResult();
        session.openPicker();
        try {
            Intent pick = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
            pick.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_PREFIX_URI_PERMISSION);
            pick.putExtra(Intent.EXTRA_LOCAL_ONLY, true); // A provider can still honor its own policies.
            startActivityForResult(pick, PICK_TREE);
        } catch (ActivityNotFoundException unavailable) {
            session.closePicker();
            phase = "idle";
            throw new IllegalStateException("A system folder picker is unavailable.");
        }
    }

    @Override protected void onActivityResult(int request, int status, Intent data) {
        super.onActivityResult(request, status, data);
        if (request != PICK_TREE || destroyed || !session.closePicker()) return;
        phase = "picker_closed";
        if (status != RESULT_OK || data == null) return;
        if (!SafFolderSource.isTree(data.getData())) {
            phase = "error";
            scanError = "Choose a subfolder under local storage, not a storage root, an app folder or a cloud provider.";
            return;
        }
        startScan(data.getData());
    }

    private void confirmShared(boolean openSettings) {
        if (!SharedStorageVariant.enabled()) {
            throw new IllegalStateException("Shared storage requires the separate Android shared-storage preview.");
        }
        requireIdle();
        if (!session.canScanShared()) {
            throw new IllegalStateException("Return to Disk Atlas before using shared storage.");
        }
        if (!openSettings && sharedUnsupported) {
            throw new IllegalStateException("Secure shared-storage mapping is unavailable. Choose a folder instead.");
        }
        if (!openSettings && !SharedStorageVariant.granted()) {
            throw new IllegalStateException("Allow shared storage in Android settings first, or choose a folder.");
        }
        retireSharedResult();
        AlertDialog dialog = new AlertDialog.Builder(this)
            .setTitle(openSettings ? "Allow shared storage?" : "Scan shared storage?")
            .setMessage(openSettings
                ? "Android grants read and write access with All files access. Disk Atlas only lists shared storage names and sizes. It does not open or change files."
                : "Scan the primary shared storage while this app remains open. Private app and system folders, hidden entries and links are excluded.")
            .setNegativeButton("Not now", null)
            .setPositiveButton(openSettings ? "Open Android settings" : "Scan shared storage", (prompt, choice) -> {
                sharedConfirmation = null;
                sharedScanConfirmation = false;
                if (openSettings) {
                    if (!SharedStorageVariant.openSettings(this)) {
                        Toast.makeText(this, "Android storage settings are unavailable.", Toast.LENGTH_SHORT).show();
                    }
                } else if (session.canScanShared() && SharedStorageVariant.granted()) {
                    startScan(null, true);
                } else {
                    sharedPromptDeclined = true;
                    Toast.makeText(this, "Shared storage access is off.", Toast.LENGTH_SHORT).show();
                }
            }).create();
        sharedPromptDeclined = false;
        sharedScanConfirmation = !openSettings;
        sharedConfirmation = dialog;
        dialog.setOnDismissListener(closed -> {
            if (sharedConfirmation == dialog) {
                sharedPromptDeclined = sharedScanConfirmation;
                sharedScanConfirmation = false;
                sharedConfirmation = null;
            }
        });
        dialog.show();
    }

    private void requireIdle() {
        if (active != null || sharedConfirmation != null || session.pickerOpen()) {
            throw new IllegalStateException("Wait for the active scan or folder picker.");
        }
    }

    private void startScan(Uri tree) { startScan(tree, false); }

    private void startScan(Uri tree, boolean shared) {
        requireIdle();
        if (shared) session.beginSharedScan();
        retireSharedResult();
        sharedPromptDeclined = false;
        Scan scan = new Scan(shared);
        active = scan;
        phase = "running";
        result = null;
        worker.execute(() -> {
            try {
                FolderIndex.Source source = scan.shared ? SharedStorageVariant.source(scan.cancelled::get) :
                    new SafFolderSource(getContentResolver(), tree, scan.signal);
                FolderIndex.Result next = FolderIndex.scan(source, scan.cancelled::get, scan.progress::set);
                runOnUiThread(() -> completeScan(scan, tree, next, false));
            } catch (StorageOverview.SharedListingUnsupported unsupported) {
                runOnUiThread(() -> {
                    if (!destroyed && active == scan && scan.shared && !scan.cancelled.get()) sharedUnsupported = true;
                    completeScan(scan, tree, null, true);
                });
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
        } else if (error || (scan.shared && (!session.canScanShared() || !SharedStorageVariant.granted()))) {
            phase = "error";
            scanError = scan.shared
                ? (sharedUnsupported ? "Secure shared-storage listing is unsupported. Device totals and selected folders still work."
                    : "Shared storage is unavailable. Device totals and selected folders still work.")
                : "The selected folder is unavailable. Choose it again.";
        } else {
            phase = "ready";
            sharedSnapshot = scan.shared;
            // Only the currently completed SAF scope can be rescanned as a folder.
            // A successful shared result replaces it; a cancelled/failed shared attempt never does.
            previousTree = scan.shared ? null : selectedTree;
            result = next;
            generated = System.currentTimeMillis() / 1000;
            revision++;
        }
    }

    private JSONObject status() throws JSONException {
        if (session.pickerOpen()) return new JSONObject().put("phase", "choosing");
        if (sharedScanConfirmation && sharedConfirmation != null) {
            return new JSONObject().put("phase", "shared_confirmation");
        }
        if (sharedPromptDeclined) return new JSONObject().put("phase", "shared_closed");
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
            .put("scope", sharedSnapshot ? "shared_storage" : "folder")
            .put("root", result.nodes.get(0).name).put("startup_data", false)
            .put("generated", generated).put("completion", result.partial() ? "partial" : "complete")
            .put("examined", result.examined).put("errors", result.errors).put("skipped", result.skipped)
            .put("files", result.files).put("folders", result.folders).put("unindexed", 0)
            .put("unknown_size", result.unknownSize).put("limited", result.capped || result.bytesCapped)
            .put("logical_only", true).put("warnings", warnings);
        return response.put("snapshot", snapshot).put("count", result.nodes.size()).put("revision", revision);
    }

    private JSONObject page(int requestedRevision, int offset) throws JSONException {
        if (result == null || (sharedSnapshot && !session.canScanShared()) ||
            requestedRevision != revision || offset < 0 || offset >= result.nodes.size() || offset % PAGE != 0) {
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

    private boolean discardRevokedShared() {
        boolean sharedRunning = active != null && active.shared;
        if ((!sharedSnapshot && !sharedRunning) || SharedStorageVariant.granted()) return false;
        if (sharedRunning) active.cancel();
        retireSharedResult();
        if (!session.requestRetirement()) return false;
        if (web != null) web.setVisibility(View.INVISIBLE);
        updateSharedUi();
        return true;
    }

    private void retireSharedResult() {
        if (!sharedSnapshot) return;
        sharedSnapshot = false;
        result = null;
        if ("ready".equals(phase)) phase = "idle";
        revision++;
    }

    @Override protected void onStart() {
        super.onStart();
        session.start();
    }

    @Override protected void onStop() {
        if (active != null && active.shared) active.cancel();
        if (sharedConfirmation != null) sharedConfirmation.dismiss();
        retireSharedResult();
        if (session.stop() && web != null) web.setVisibility(View.INVISIBLE);
        // Never recreate here. The document picker still has to deliver its pending SAF result.
        super.onStop();
    }

    @Override protected void onResume() {
        super.onResume();
        if (!discardRevokedShared()) updateSharedUi();
    }

    private void updateSharedUi() {
        if (!SharedStorageVariant.enabled() || web == null || !session.started()) return;
        long receipt = session.pendingRetirement();
        if (receipt == 0) {
            web.evaluateJavascript("window.dispatchEvent(new Event('atlas-shared-access-updated'))", null);
            return;
        }
        // No paths/data are interpolated. Restore the same WebView only after its local
        // dispatcher had a chance to drop the shared projection and its in-flight pages.
        web.evaluateJavascript("window.dispatchEvent(new Event('atlas-shared-map-retired'))", value -> {
            if (!destroyed && "true".equals(value) && session.finishRetirement(receipt)) {
                web.setVisibility(View.VISIBLE);
            }
        });
    }

    @Override protected void onDestroy() {
        destroyed = true;
        if (active != null) active.cancel();
        worker.shutdownNow();
        overviewWorker.shutdownNow();
        if (sharedConfirmation != null) sharedConfirmation.dismiss();
        if (web != null) web.destroy();
        super.onDestroy();
    }
}
