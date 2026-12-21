package com.variablethe.diskatlas;

import android.app.Activity;
import java.util.function.BooleanSupplier;

/** The regular APK neither declares nor requests broader storage access. */
final class SharedStorageVariant {
    private SharedStorageVariant() {}
    static boolean enabled() { return false; }
    static boolean granted() { return false; }
    static boolean openSettings(Activity activity) { return false; }
    static FolderIndex.Source source(BooleanSupplier cancelled) {
        throw new SecurityException("Shared storage is not enabled in the regular build.");
    }
}
