package com.variablethe.diskatlas;

import static org.junit.Assert.*;
import android.app.Activity;
import android.app.Instrumentation;
import android.content.Intent;
import android.content.IntentFilter;
import android.webkit.WebView;
import android.widget.FrameLayout;
import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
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
