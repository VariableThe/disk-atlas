package com.variablethe.diskatlas;

import static org.junit.Assert.*;

import android.content.Context;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import org.junit.Test;
import org.junit.runner.RunWith;

/** Inspects the installed regular APK's own merged manifest; no grants or scans. */
@RunWith(AndroidJUnit4.class)
public final class RegularStoragePackagingTest {
    @Test public void regularPreviewRequestsNoPermissionsAndCannotEnableSharedAccess() throws Exception {
        Context app = InstrumentationRegistry.getInstrumentation().getTargetContext();
        assertEquals("com.variablethe.diskatlas.androidpreview", app.getPackageName());
        var info = app.getPackageManager().getPackageInfo(app.getPackageName(), PackageManager.GET_PERMISSIONS);
        assertTrue(info.requestedPermissions == null || info.requestedPermissions.length == 0);
        assertNotNull(info.applicationInfo);
        assertEquals(26, info.applicationInfo.minSdkVersion);
        assertEquals(35, info.applicationInfo.targetSdkVersion);
        assertEquals(0, info.applicationInfo.flags & ApplicationInfo.FLAG_ALLOW_BACKUP);
        assertFalse(SharedStorageVariant.enabled());
        assertFalse(SharedStorageVariant.granted());
    }
}
