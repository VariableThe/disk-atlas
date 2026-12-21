package com.variablethe.diskatlas;

import static org.junit.Assert.*;
import android.os.Build;
import android.os.SystemClock;
import android.webkit.WebView;
import android.widget.FrameLayout;
import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.Test;
import org.junit.runner.RunWith;

/** Actual packaged regular WebView, in the capture workflow's 320-dp portrait emulator. */
@RunWith(AndroidJUnit4.class)
public final class NarrowNavigationTest {
    @Test public void narrowViewportKeepsEveryRegularViewReachable() throws Exception {
        assertEquals(35, Build.VERSION.SDK_INT);
        assertTrue("Only a disposable emulator is permitted",
            "ranchu".equals(Build.HARDWARE) || "goldfish".equals(Build.HARDWARE));
        try (ActivityScenario<MainActivity> app = ActivityScenario.launch(MainActivity.class)) {
            long deadline = SystemClock.uptimeMillis() + 15_000;
            while (!"true".equals(js(app, "Boolean(document.body?.classList.contains('android-layout') && " +
                    "document.getElementById('mode')?.textContent.includes('Android preview') && " +
                    "document.querySelectorAll('#nav button:not([hidden])').length === 6)"))) {
                assertTrue("Packaged regular WebView did not become ready", SystemClock.uptimeMillis() < deadline);
                Thread.sleep(100);
            }
            assertEquals("The AVD must really be narrow and must not clip document width", "true",
                js(app, "Boolean(innerWidth >= 300 && innerWidth <= 340 && " +
                    "document.documentElement.scrollWidth <= innerWidth + 1 && " +
                    "document.getElementById('overview-shared-access').hidden)"));
            assertEquals("Install-free demo provides only sample metadata", "true", js(app,
                "(()=>{document.getElementById('demo').click();return /Demo disk/.test(document.getElementById('hero-title').textContent)})()"));
            for (String view : new String[]{"largest", "copies", "age", "search", "review", "atlas"}) {
                assertEquals("Visible, horizontally reachable and selectable view: " + view, "true", js(app,
                    "(()=>{const b=document.querySelector('#nav [data-view=" + view + "]');" +
                    "if(!b||b.hidden||b.disabled)return false;b.scrollIntoView({block:'center'});" +
                    "const r=b.getBoundingClientRect();if(r.left<0||r.right>innerWidth+1||r.height<=0||r.top<0||r.bottom>innerHeight+1)return false;" +
                    "b.click();return b.getAttribute('aria-current')==='page' && " +
                    "document.querySelectorAll('#nav [aria-current=page]').length===1;})()"));
            }
        }
    }

    private static String js(ActivityScenario<MainActivity> app, String expression) throws InterruptedException {
        CountDownLatch done = new CountDownLatch(1);
        AtomicReference<String> answer = new AtomicReference<>();
        app.onActivity(activity -> {
            FrameLayout content = activity.findViewById(android.R.id.content);
            ((WebView) content.getChildAt(0)).evaluateJavascript(expression, value -> {
                answer.set(value);
                done.countDown();
            });
        });
        assertTrue("Packaged regular WebView did not reply", done.await(3, TimeUnit.SECONDS));
        return answer.get();
    }
}
