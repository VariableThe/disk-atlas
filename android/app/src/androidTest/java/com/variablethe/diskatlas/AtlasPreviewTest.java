package com.variablethe.diskatlas;

import static org.junit.Assert.*;
import android.app.Activity;
import android.app.Instrumentation;
import android.app.UiAutomation;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.content.IntentFilter;
import android.graphics.Insets;
import android.os.Build;
import android.net.Uri;
import android.os.SystemClock;
import android.provider.DocumentsContract;
import android.provider.MediaStore;
import android.view.View;
import android.view.WindowInsets;
import android.view.accessibility.AccessibilityNodeInfo;
import android.webkit.WebView;
import android.widget.FrameLayout;
import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.Assume;
import org.junit.Test;
import org.junit.runner.RunWith;

@RunWith(AndroidJUnit4.class)
public final class AtlasPreviewTest {
    @Test public void sharedWebViewLaunchesScopedSystemFolderPicker() throws Exception {
        Instrumentation instrumentation = InstrumentationRegistry.getInstrumentation();
        Instrumentation.ActivityMonitor picker = instrumentation.addMonitor(
            new IntentFilter(Intent.ACTION_OPEN_DOCUMENT_TREE),
            new Instrumentation.ActivityResult(Activity.RESULT_CANCELED, null), true
        );
        try (ActivityScenario<MainActivity> app = ActivityScenario.launch(MainActivity.class)) {
            String ready = "false";
            for (int i = 0; i < 100 && !"true".equals(ready); i++) {
                ready = javascript(app, "Boolean(document.getElementById('device')?.hidden && " +
                    "document.getElementById('mode')?.textContent.includes('Android preview'))");
                Thread.sleep(100);
            }
            assertEquals("The packaged shared UI must load with its Android bridge", "true", ready);
            assertEquals("true", javascript(app, "Boolean(document.getElementById('history-settings').hidden && " +
                "document.querySelector('[data-view=mounts]').hidden && !document.getElementById('choose').disabled)"));
            javascript(app, "document.getElementById('choose').click()");
            for (int i = 0; i < 75 && picker.getHits() == 0; i++) Thread.sleep(100);
            assertEquals("The real UI should request Android's SAF folder picker", 1, picker.getHits());
        } finally {
            instrumentation.removeMonitor(picker);
        }
    }

    @Test public void webViewportFitsInsideNativeBarsAndGestureArea() throws Exception {
        Assume.assumeTrue("This inset path requires API 30+", Build.VERSION.SDK_INT >= 30);
        try (ActivityScenario<MainActivity> app = ActivityScenario.launch(MainActivity.class)) {
            awaitPage(app, "Shared UI is laid out in the Android shell",
                "Boolean(document.body.classList.contains('android-layout') && innerWidth > 0)");
            app.onActivity(activity -> {
                View decor = activity.getWindow().getDecorView();
                FrameLayout content = activity.findViewById(android.R.id.content);
                WebView web = (WebView) content.getChildAt(0);
                WindowInsets insets = decor.getRootWindowInsets();
                assertNotNull("Read actual window insets", insets);
                Insets safe = insets.getInsets(WindowInsets.Type.systemBars() |
                    WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                int bottom = Math.max(safe.bottom,
                    insets.getInsets(WindowInsets.Type.mandatorySystemGestures()).bottom);
                assertTrue("This window should expose a real system inset", safe.top > 0 || bottom > 0);
                assertEquals(safe.left, content.getPaddingLeft());
                assertEquals(safe.top, content.getPaddingTop());
                assertEquals(safe.right, content.getPaddingRight());
                assertEquals(bottom, content.getPaddingBottom());
                assertEquals("Do not also inset the WebView", 0, web.getPaddingTop());
                assertEquals("Do not also inset the WebView", 0, web.getPaddingBottom());
                int[] windowAt = new int[2];
                int[] webAt = new int[2];
                decor.getLocationOnScreen(windowAt);
                web.getLocationOnScreen(webAt);
                assertEquals("Web content starts below the status bar/cutout", windowAt[1] + safe.top, webAt[1]);
                assertEquals("Web content ends above nav gestures/buttons",
                    windowAt[1] + decor.getHeight() - bottom, webAt[1] + web.getHeight());
                assertEquals(windowAt[0] + safe.left, webAt[0]);
                assertEquals(windowAt[0] + decor.getWidth() - safe.right, webAt[0] + web.getWidth());
            });
        }
    }

    /** Runs only on a fresh emulator, with a fixture explicitly staged by its test job. */
    @Test public void systemProviderScansAndRescansOnlySelectedFolder() throws Exception {
        Assume.assumeTrue("Test requires the disposable CI folder fixture",
            "true".equals(InstrumentationRegistry.getArguments().getString("atlasProviderFixture")));
        assertTrue("SAF fixture is only for an Android 35+ emulator", Build.VERSION.SDK_INT >= 35 &&
            ("ranchu".equals(Build.HARDWARE) || "goldfish".equals(Build.HARDWARE)));
        Instrumentation instrumentation = InstrumentationRegistry.getInstrumentation();
        ContentResolver resolver = instrumentation.getTargetContext().getContentResolver();
        String folder = "DiskAtlasFixture-" + Long.toUnsignedString(System.nanoTime(), 36);
        String subfolder = "Download/" + folder;
        Uri five = createFixture(resolver, subfolder + "/", "five.txt", "12345");
        createFixture(resolver, subfolder + "/Nested/", "eleven.txt", "ABCDEFGHIJK");
        createFixture(resolver, subfolder + "/", "zero.txt", "");
        AtomicInteger launches = new AtomicInteger();
        Instrumentation.ActivityMonitor picker = new Instrumentation.ActivityMonitor() {
            @Override public Instrumentation.ActivityResult onStartActivity(Intent intent) {
                if (Intent.ACTION_OPEN_DOCUMENT_TREE.equals(intent.getAction())) {
                    // Hint only: the real DocumentsUI chooser and confirmation still grant the URI.
                    intent.putExtra(DocumentsContract.EXTRA_INITIAL_URI, DocumentsContract.buildDocumentUri(
                        "com.android.externalstorage.documents", "primary:" + subfolder
                    ));
                    launches.incrementAndGet();
                }
                return null;
            }
        };
        instrumentation.addMonitor(picker);
        UiAutomation ui = instrumentation.getUiAutomation();
        try (ActivityScenario<MainActivity> app = ActivityScenario.launch(MainActivity.class)) {
            awaitPage(app, "Packaged Android controls", "Boolean(document.getElementById('device')?.hidden && " +
                "document.getElementById('mode')?.textContent.includes('Android preview'))");
            javascript(app, "document.getElementById('choose').click()");
            clickPickerAction(ui, "Use this folder");
            clickPickerAction(ui, "Allow");
            awaitPage(app, "Real provider fixture totals and selected display name", scanned(folder, "16 B"));
            assertEquals("Exactly one native folder selection", 1, launches.get());

            // Mutate only the test-owned record in the ephemeral MediaStore.
            writeFixture(resolver, five, "123456789");
            javascript(app, "document.getElementById('rescan').click()");
            awaitPage(app, "Rescan reads updated metadata using the same grant", scanned(folder, "20 B"));
            assertEquals("Rescan does not reopen the picker", 1, launches.get());
            app.recreate();
            awaitPage(app, "Recreated UI keeps no saved scan", "Boolean(document.getElementById('rescan')?.hidden && " +
                "document.querySelector('#scan-source strong')?.textContent === 'No scan yet')");
        } finally {
            instrumentation.removeMonitor(picker);
        }
    }

    @android.annotation.TargetApi(29)
    private static Uri createFixture(ContentResolver resolver, String directory, String name, String contents) throws IOException {
        ContentValues values = new ContentValues();
        values.put(MediaStore.MediaColumns.RELATIVE_PATH, directory);
        values.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
        values.put(MediaStore.MediaColumns.MIME_TYPE, "text/plain");
        values.put(MediaStore.MediaColumns.IS_PENDING, 1);
        Uri uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
        assertNotNull("Create the disposable test-owned download", uri);
        writeFixture(resolver, uri, contents);
        values.clear();
        values.put(MediaStore.MediaColumns.IS_PENDING, 0);
        assertEquals(1, resolver.update(uri, values, null, null));
        return uri;
    }

    private static void writeFixture(ContentResolver resolver, Uri record, String contents) throws IOException {
        try (OutputStream out = resolver.openOutputStream(record, "wt")) {
            assertNotNull("Open the test-owned download", out);
            out.write(contents.getBytes(StandardCharsets.UTF_8));
        }
    }

    private static String scanned(String folder, String bytes) {
        return "Boolean(document.querySelector('#scan-source strong')?.textContent === '" + folder + "' && " +
            "!document.getElementById('rescan')?.disabled && " +
            "document.getElementById('summary')?.textContent.includes('" + bytes + "') && " +
            "document.getElementById('summary')?.textContent.includes('Unavailable') && " +
            "document.getElementById('file-foot')?.textContent === '5 entries examined')";
    }

    private static void awaitPage(ActivityScenario<MainActivity> app, String description, String script) throws Exception {
        long deadline = SystemClock.uptimeMillis() + 20_000;
        String observed;
        do {
            observed = javascript(app, script);
            if ("true".equals(observed)) return;
            Thread.sleep(125);
        } while (SystemClock.uptimeMillis() < deadline);
        fail(description + ": " + observed);
    }

    private static void clickPickerAction(UiAutomation ui, String label) throws InterruptedException {
        long deadline = SystemClock.uptimeMillis() + 15_000;
        do {
            AccessibilityNodeInfo root = ui.getRootInActiveWindow();
            if (root != null && root.getPackageName() != null &&
                    root.getPackageName().toString().endsWith(".documentsui")) {
                for (AccessibilityNodeInfo match : root.findAccessibilityNodeInfosByText(label)) {
                    if (match.getText() == null || !label.equalsIgnoreCase(match.getText().toString())) continue;
                    for (AccessibilityNodeInfo button = match; button != null; button = button.getParent()) {
                        if (button.isEnabled() && button.isClickable() &&
                            button.performAction(AccessibilityNodeInfo.ACTION_CLICK)) return;
                    }
                }
            }
            Thread.sleep(125);
        } while (SystemClock.uptimeMillis() < deadline);
        fail("Android DocumentsUI did not offer " + label);
    }

    private static String javascript(ActivityScenario<MainActivity> app, String script) throws Exception {
        CountDownLatch complete = new CountDownLatch(1);
        AtomicReference<String> result = new AtomicReference<>();
        app.onActivity(activity -> {
            FrameLayout frame = activity.findViewById(android.R.id.content);
            ((WebView) frame.getChildAt(0)).evaluateJavascript(script, value -> {
                result.set(value);
                complete.countDown();
            });
        });
        assertTrue("WebView reply timed out", complete.await(3, TimeUnit.SECONDS));
        return result.get();
    }
}
