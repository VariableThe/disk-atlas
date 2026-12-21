package com.variablethe.diskatlas;

import static org.junit.Assert.*;
import android.accessibilityservice.AccessibilityService;
import android.app.Instrumentation;
import android.app.UiAutomation;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.SystemClock;
import android.provider.DocumentsContract;
import android.provider.MediaStore;
import android.provider.Settings;
import android.util.Log;
import android.view.View;
import android.view.accessibility.AccessibilityNodeInfo;
import android.webkit.WebView;
import android.widget.FrameLayout;
import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.Assume;
import org.junit.Test;
import org.junit.runner.RunWith;

/** Standard Android UI, only the freshly created emulator and its test-owned MediaStore record. */
@RunWith(AndroidJUnit4.class)
public final class SharedStorageUserFlowTest {
    private static final String APP = "com.variablethe.diskatlas.sharedpreview";
    private static final String ANDROID_SETTINGS = "com.android.settings";
    private static final String SETTINGS_SWITCH = "Allow access to manage all files";
    private static final String TEST_FILE = "atlas-capture-synthetic.txt";
    private static final String NO_MAP = "Boolean(document.getElementById('rescan')?.hidden && " +
        "document.getElementById('summary')?.hidden && !document.getElementById('storage-overview')?.hidden && " +
        "!document.getElementById('choose')?.disabled && " +
        "document.querySelector('#scan-source strong')?.textContent === 'No scan yet')";
    private static final String NO_ACCESS = "Boolean(!document.getElementById('overview-shared-access')?.hidden && " +
        "document.getElementById('overview-shared-scan')?.hidden && " +
        "document.getElementById('overview-shared-state')?.textContent.includes('Access is off'))";
    private static final String READY = "Boolean(!document.getElementById('overview-shared-scan')?.hidden && " +
        "!document.getElementById('overview-shared-scan')?.disabled && " +
        "document.getElementById('storage-overview')?.getAttribute('aria-busy')==='false' && " +
        "document.getElementById('overview-shared-state')?.textContent.includes('Access is on'))";
    private static final String SHARED_MAP = "Boolean(!document.getElementById('rescan')?.hidden && " +
        "!document.getElementById('rescan')?.disabled && " +
        "document.getElementById('rescan')?.textContent === 'Rescan shared storage' && " +
        "document.getElementById('overview-coverage-title')?.textContent === 'Shared storage map')";
    private static final String UNSUPPORTED = "Boolean(document.getElementById('overview-shared-scan')?.hidden && " +
        "document.getElementById('overview-shared-state')?.textContent.includes('can’t list shared storage safely'))";

    @Test public void sharedSettingsDeclineGrantPickerRetirementAndRevoke() throws Exception {
        Assume.assumeTrue("The ordinary test suite must not request a real device setting change",
            "true".equals(InstrumentationRegistry.getArguments().getString("atlasSharedDisposable")));

        assertEquals(35, Build.VERSION.SDK_INT);
        assertTrue("Only a fresh Android 15 emulator is permitted",
            "ranchu".equals(Build.HARDWARE) || "goldfish".equals(Build.HARDWARE));
        assertEquals("en", Locale.getDefault().getLanguage());
        Instrumentation instrumentation = InstrumentationRegistry.getInstrumentation();
        Context context = instrumentation.getTargetContext();
        assertEquals(APP, context.getPackageName());
        assertFalse("No initial broad grant on the clean emulator", Environment.isExternalStorageManager());
        UiAutomation ui = instrumentation.getUiAutomation();
        ContentResolver resolver = context.getContentResolver();
        String folder = "AtlasCaptureFixture" + Long.toUnsignedString(System.nanoTime(), 36);
        String relative = "Download/" + folder;
        Uri fixture = fixture(resolver, relative);
        AtomicInteger pickerStarts = new AtomicInteger();
        AtomicInteger settingsStarts = new AtomicInteger();
        Instrumentation.ActivityMonitor monitor = new Instrumentation.ActivityMonitor() {
            @Override public Instrumentation.ActivityResult onStartActivity(Intent intent) {
                if (Intent.ACTION_OPEN_DOCUMENT_TREE.equals(intent.getAction())) {
                    // Hint only. DocumentsUI still controls its real selection and consent.
                    intent.putExtra(DocumentsContract.EXTRA_INITIAL_URI, DocumentsContract.buildDocumentUri(
                        "com.android.externalstorage.documents", "primary:" + relative));
                    pickerStarts.incrementAndGet();
                } else if (Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION.equals(intent.getAction())
                        && Uri.fromParts("package", APP, null).equals(intent.getData())) {
                    settingsStarts.incrementAndGet();
                }
                return null;
            }
        };
        instrumentation.addMonitor(monitor);
        String outcome;
        try (ActivityScenario<MainActivity> app = ActivityScenario.launch(MainActivity.class)) {
            await(app, "initial optional capability is off", NO_ACCESS);
            await(app, "only Android totals are shown before consent", NO_MAP);

            click(app, "overview-shared-permission");
            waitText(ui, APP, "Allow shared storage?", false);
            waitText(ui, APP, "Not now", true);
            await(app, "in-app decline did not enable access or scan", NO_ACCESS);
            assertEquals(0, settingsStarts.get());

            openSettings(app, ui);
            awaitText(ui, ANDROID_SETTINGS, SETTINGS_SWITCH);
            back(ui); // Denial through Android Settings: do not change the switch.
            await(app, "leaving Settings without granting access still does not scan", NO_MAP);
            assertFalse(Environment.isExternalStorageManager());
            assertEquals(1, settingsStarts.get());

            openSettings(app, ui);
            waitText(ui, ANDROID_SETTINGS, SETTINGS_SWITCH, true);
            awaitGrant(true);
            back(ui);
            await(app, "returning from normal system grant", READY);
            await(app, "grant alone did not start a scan", NO_MAP);
            assertEquals(2, settingsStarts.get());

            click(app, "overview-shared-scan");
            awaitText(ui, APP, "Private app and system folders, hidden entries and links are excluded.");
            waitText(ui, APP, "Not now", true);
            await(app, "declining the real in-app scan confirmation did not start a scan", NO_MAP);

            startShared(app, ui, "overview-shared-scan");
            outcome = waitForSharedOutcome(app);
            WebView initially = web(app); // Capture identity, not contents; compare across OS activities.

            if ("supported".equals(outcome)) {
                assertDummyInSharedSearch(app);
                click(app, "rescan");
                awaitText(ui, APP, "Private app and system folders, hidden entries and links are excluded.");
                waitText(ui, APP, "Not now", true);
                await(app, "canceling shared Rescan did not expose the retired map or a prior folder", NO_MAP);

                startShared(app, ui, "overview-shared-scan");
                await(app, "the primary shared root maps again after explicit consent", SHARED_MAP);
                click(app, "choose");
                awaitText(ui, ".documentsui", "Use this folder");
                back(ui);
                await(app, "a canceled full-screen picker leaves no stale shared map", NO_MAP);
                assertSame("Do not recreate the WebView to retire shared data", initially, web(app));

                startShared(app, ui, "overview-shared-scan");
                await(app, "a new explicit shared scan completed", SHARED_MAP);
                chooseFixture(app, ui, folder);
                assertSame("The same full-screen picker switch must deliver the actual folder grant", initially, web(app));

                startShared(app, ui, "overview-shared-scan");
                await(app, "shared view before outside Settings revocation", SHARED_MAP);
            } else {
                await(app, "unsupported actual primary shared root left no usable shared index", NO_MAP);
                assertEquals("Folder map", text(app, "overview-coverage-title"));
            }

            // Open the genuine system page while the same app is on screen, without using its
            // button (which already clears the DOM). Revoke with the stock UI, not shell privileges.
            app.onActivity(activity -> activity.startActivity(new Intent(
                Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION, Uri.fromParts("package", APP, null))));
            waitText(ui, ANDROID_SETTINGS, SETTINGS_SWITCH, true);
            awaitGrant(false);
            back(ui);
            await(app, "returning from native revocation did not publish old shared metadata", NO_MAP);
            assertSame("No recreation is needed to retire shared state", initially, web(app));
            assertFalse(Environment.isExternalStorageManager());
            // Unsupported builds may still label the provider unsupported after revocation.
            assertEquals("true", js(app, "Boolean(document.getElementById('overview-shared-scan')?.hidden)"));

            chooseFixture(app, ui, folder);
            assertSame("Selected-folder SAF remains functional after broad permission is removed", initially, web(app));
            assertEquals("Only deliberate system folder requests were launched",
                "supported".equals(outcome) ? 3 : 1, pickerStarts.get());
        } finally {
            instrumentation.removeMonitor(monitor);
            // Only the MediaStore record created by this test. The app itself never modifies data.
            assertEquals(1, resolver.delete(fixture, null, null));
        }
        // Read by the one-time capture gate. Never print fixture contents, storage names or paths.
        Log.i("DiskAtlasSharedCapture", "ATLAS_ANDROID_SHARED_ROOT=" + outcome);
    }

    private static void chooseFixture(ActivityScenario<MainActivity> app, UiAutomation ui, String folder)
            throws Exception {
        click(app, "choose");
        waitText(ui, ".documentsui", "Use this folder", true);
        waitText(ui, ".documentsui", "Allow", true);
        await(app, "real selected-folder result after returning from DocumentsUI",
            "Boolean(document.querySelector('#scan-source strong')?.textContent === '" + folder + "' && " +
            "!document.getElementById('rescan')?.hidden && !document.getElementById('rescan')?.disabled && " +
            "document.getElementById('rescan')?.textContent === 'Rescan folder' && " +
            "document.getElementById('summary')?.textContent.includes('17 B'))");
    }

    private static void assertDummyInSharedSearch(ActivityScenario<MainActivity> app) throws Exception {
        js(app, "document.querySelector('#nav [data-view=search]').click()");
        await(app, "native shared map has a live search input", "Boolean(document.getElementById('search-input'))");
        js(app, "(()=>{const i=document.getElementById('search-input');i.value='" + TEST_FILE +
            "';i.dispatchEvent(new Event('input',{bubbles:true}));})()");
        await(app, "known synthetic record is really in the primary shared-root map",
            "Boolean(document.querySelector('#view-body .row')?.textContent.includes('" + TEST_FILE +
            "') && document.querySelector('#view-body .row')?.textContent.includes('17 B'))");
        js(app, "document.querySelector('#nav [data-view=atlas]').click()");
    }

    private static Uri fixture(ContentResolver resolver, String path) throws IOException {
        ContentValues values = new ContentValues();
        values.put(MediaStore.MediaColumns.RELATIVE_PATH, path + "/");
        values.put(MediaStore.MediaColumns.DISPLAY_NAME, TEST_FILE);
        values.put(MediaStore.MediaColumns.MIME_TYPE, "text/plain");
        values.put(MediaStore.MediaColumns.IS_PENDING, 1);
        Uri uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
        assertNotNull("Own one disposable record", uri);
        boolean recorded = false;
        try {
            try (OutputStream out = resolver.openOutputStream(uri, "wt")) {
                assertNotNull(out);
                out.write("12345678901234567".getBytes(StandardCharsets.UTF_8));
            }
            values.clear();
            values.put(MediaStore.MediaColumns.IS_PENDING, 0);
            assertEquals(1, resolver.update(uri, values, null, null));
            recorded = true;
            return uri;
        } finally {
            if (!recorded) resolver.delete(uri, null, null);
        }
    }

    private static void openSettings(ActivityScenario<MainActivity> app, UiAutomation ui) throws Exception {
        click(app, "overview-shared-permission");
        awaitText(ui, APP, "Allow shared storage?");
        waitText(ui, APP, "Open Android settings", true);
    }

    private static void startShared(ActivityScenario<MainActivity> app, UiAutomation ui, String control) throws Exception {
        await(app, "the optional action is enabled after its native status refresh", READY);
        click(app, control);
        awaitText(ui, APP, "Private app and system folders, hidden entries and links are excluded.");
        waitText(ui, APP, "Scan shared storage", true);
    }

    private static String waitForSharedOutcome(ActivityScenario<MainActivity> app) throws Exception {
        long deadline = SystemClock.uptimeMillis() + 20_000;
        do {
            String state = js(app, "(" + SHARED_MAP + ") ? 'supported' : ((" + UNSUPPORTED + ") ? 'unsupported' : '')");
            if ("\"supported\"".equals(state)) return "supported";
            if ("\"unsupported\"".equals(state)) return "unsupported";
            Thread.sleep(100);
        } while (SystemClock.uptimeMillis() < deadline);
        fail("The real shared root did not reach a verified map or the explicit fail-closed unsupported state");
        return "";
    }

    private static void awaitGrant(boolean granted) throws InterruptedException {
        long deadline = SystemClock.uptimeMillis() + 8_000;
        do {
            if (Environment.isExternalStorageManager() == granted) return;
            Thread.sleep(125);
        } while (SystemClock.uptimeMillis() < deadline);
        fail("Android Settings did not apply its real All files access switch");
    }

    private static void back(UiAutomation ui) {
        assertTrue("Return from the visible system screen", ui.performGlobalAction(AccessibilityService.GLOBAL_ACTION_BACK));
    }

    private static void awaitText(UiAutomation ui, String packageName, String label) throws InterruptedException {
        waitText(ui, packageName, label, false);
    }

    private static void waitText(UiAutomation ui, String packageName, String label, boolean click)
            throws InterruptedException {
        long deadline = SystemClock.uptimeMillis() + 12_000;
        do {
            AccessibilityNodeInfo root = ui.getRootInActiveWindow();
            if (root != null && allowed(packageName, root.getPackageName())) {
                for (AccessibilityNodeInfo node : root.findAccessibilityNodeInfosByText(label)) {
                    // Android's framework dialog buttons sometimes transform their case for display.
                    if (!node.isVisibleToUser() || node.getText() == null ||
                        (!node.getText().toString().contains(label) && !label.equalsIgnoreCase(node.getText().toString()))) continue;
                    if (!click) return;
                    if (!label.equalsIgnoreCase(node.getText().toString())) continue;
                    for (AccessibilityNodeInfo action = node; action != null && allowed(packageName, action.getPackageName());
                            action = action.getParent()) {
                        if (action.isVisibleToUser() && action.isEnabled() && action.isClickable() &&
                            action.performAction(AccessibilityNodeInfo.ACTION_CLICK)) return;
                    }
                }
            }
            Thread.sleep(125);
        } while (SystemClock.uptimeMillis() < deadline);
        fail("Expected scoped Android UI control: " + label);
    }

    private static boolean allowed(String scope, CharSequence packageName) {
        return packageName != null && (scope.equals(".documentsui")
            ? packageName.toString().endsWith(".documentsui")
            : scope.contentEquals(packageName));
    }

    private static void click(ActivityScenario<MainActivity> app, String id) throws Exception {
        assertEquals("Enabled web control: " + id, "true", js(app,
            "(()=>{const b=document.getElementById('" + id + "');if(!b||b.hidden||b.disabled)return false;b.click();return true;})()"));
    }

    private static String text(ActivityScenario<MainActivity> app, String id) throws Exception {
        return new org.json.JSONTokener(js(app, "document.getElementById('" + id + "')?.textContent")).nextValue().toString();
    }

    private static void await(ActivityScenario<MainActivity> app, String phase, String expression) throws Exception {
        long deadline = SystemClock.uptimeMillis() + 17_000;
        do {
            if ("true".equals(js(app, expression))) return;
            Thread.sleep(125);
        } while (SystemClock.uptimeMillis() < deadline);
        fail("WebView phase not reached: " + phase);
    }

    private static WebView web(ActivityScenario<MainActivity> app) {
        AtomicReference<WebView> captured = new AtomicReference<>();
        app.onActivity(activity -> {
            FrameLayout content = activity.findViewById(android.R.id.content);
            View child = content.getChildAt(0);
            assertTrue(child instanceof WebView);
            captured.set((WebView)child);
        });
        return captured.get();
    }

    private static String js(ActivityScenario<MainActivity> app, String expression) throws InterruptedException {
        CountDownLatch done = new CountDownLatch(1);
        AtomicReference<String> result = new AtomicReference<>();
        app.onActivity(activity -> {
            FrameLayout content = activity.findViewById(android.R.id.content);
            ((WebView)content.getChildAt(0)).evaluateJavascript(expression, value -> {
                result.set(value);
                done.countDown();
            });
        });
        assertTrue("Shared WebView reply timed out", done.await(3, TimeUnit.SECONDS));
        return result.get();
    }
}
