package com.variablethe.diskatlas;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.Settings;
import java.util.function.BooleanSupplier;

/** Compiled only into the separately consented shared-access sideload flavor. */
final class SharedStorageVariant {
    private SharedStorageVariant() {}
    static boolean enabled() { return Build.VERSION.SDK_INT >= 30; }
    static boolean granted() {
        if (!enabled()) return false;
        try { return Environment.isExternalStorageManager(); }
        catch (RuntimeException unavailable) { return false; }
    }

    static boolean openSettings(Activity activity) {
        if (!enabled()) return false;
        try {
            activity.startActivity(new Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION,
                Uri.fromParts("package", activity.getPackageName(), null)));
            return true;
        } catch (ActivityNotFoundException | SecurityException unavailable) {
            return false;
        }
    }

    static FolderIndex.Source source(BooleanSupplier cancelled) {
        if (!granted()) throw new SecurityException("Shared storage access is off.");
        return new SharedFolderSource(Environment.getExternalStorageDirectory().toPath(),
            SharedStorageVariant::granted, cancelled);
    }
}
