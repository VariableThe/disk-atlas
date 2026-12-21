package com.variablethe.diskatlas;

import static org.junit.Assert.*;
import android.app.Activity;
import android.app.Instrumentation;
import android.app.UiAutomation;
import android.content.Intent;
import android.content.IntentFilter;
import android.os.Build;
import android.os.ParcelFileDescriptor;
import android.os.SystemClock;
import android.provider.DocumentsContract;
import android.view.accessibility.AccessibilityNodeInfo;
import android.webkit.WebView;
import android.widget.FrameLayout;
import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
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

    /** Runs only on a fresh emulator, with a fixture explicitly staged by its test job. */
    @Test public void systemProviderScansAndRescansOnlySelectedFolder() throws Exception {
        Assume.assumeTrue("Test requires the disposable CI folder fixture",
            "true".equals(InstrumentationRegistry.getArguments().getString("atlasProviderFixture")));
        assertTrue("SAF fixture is only for an emulator",
            "ranchu".equals(Build.HARDWARE) || "goldfish".equals(Build.HARDWARE));
        Instrumentation instrumentation = InstrumentationRegistry.getInstrumentation();
        AtomicInteger launches = new AtomicInteger();
        Instrumentation.ActivityMonitor picker = new Instrumentation.ActivityMonitor() {
            @Override public Instrumentation.ActivityResult onStartActivity(Intent intent) {
                if (Intent.ACTION_OPEN_DOCUMENT_TREE.equals(intent.getAction())) {
                    // Hint only: the real DocumentsUI chooser and confirmation still grant the URI.
                    intent.putExtra(DocumentsContract.EXTRA_INITIAL_URI, DocumentsContract.buildDocumentUri(
                        "com.android.externalstorage.documents", "primary:Documents/DiskAtlasFixture"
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
            awaitPage(app, "Real provider fixture totals and selected display name", scanned("16 B"));
            assertEquals("Exactly one native folder selection", 1, launches.get());

            // Only an exact synthetic file on the ephemeral emulator is changed.
            try (ParcelFileDescriptor.AutoCloseInputStream done = new ParcelFileDescriptor.AutoCloseInputStream(
                    ui.executeShellCommand("sh -c 'printf 123456789 > /sdcard/Documents/DiskAtlasFixture/five.txt'"))) {
                assertEquals(-1, done.read());
            }
            javascript(app, "document.getElementById('rescan').click()");
            awaitPage(app, "Rescan reads updated metadata using the same grant", scanned("20 B"));
            assertEquals("Rescan does not reopen the picker", 1, launches.get());
            app.recreate();
            awaitPage(app, "Recreated UI keeps no saved scan", "Boolean(document.getElementById('rescan')?.hidden && " +
                "document.querySelector('#scan-source strong')?.textContent === 'No scan yet')");
        } finally {
            instrumentation.removeMonitor(picker);
        }
    }

    private static String scanned(String bytes) {
        return "Boolean(document.querySelector('#scan-source strong')?.textContent === 'DiskAtlasFixture' && " +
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
