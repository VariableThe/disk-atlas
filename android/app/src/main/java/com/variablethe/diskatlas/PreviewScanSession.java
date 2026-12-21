package com.variablethe.diskatlas;

/** UI-thread state only. Retiring a shared projection cannot consume a pending folder grant. */
final class PreviewScanSession {
    private boolean started, pickerOpen, sharedMayBeInWebView;
    private long nextRetirement, pendingRetirement;

    boolean started() { return started; }

    void start() { started = true; }

    boolean stop() {
        started = false;
        // A callback queued during a previous foreground visit cannot show this WebView again.
        if (sharedMayBeInWebView) pendingRetirement = ++nextRetirement;
        return pendingRetirement != 0;
    }

    void openPicker() { pickerOpen = true; }

    boolean pickerOpen() { return pickerOpen; }

    boolean closePicker() {
        if (!pickerOpen) return false;
        pickerOpen = false;
        return true;
    }

    boolean canScanShared() { return started && !pickerOpen && pendingRetirement == 0; }

    void beginSharedScan() {
        if (!canScanShared()) throw new IllegalStateException("Return to Disk Atlas before using shared storage.");
        sharedMayBeInWebView = true;
    }

    boolean requestRetirement() {
        if (!sharedMayBeInWebView || pendingRetirement != 0) return false;
        pendingRetirement = ++nextRetirement;
        return true;
    }

    long pendingRetirement() { return started ? pendingRetirement : 0; }

    boolean finishRetirement(long receipt) {
        if (!started || receipt == 0 || receipt != pendingRetirement) return false;
        pendingRetirement = 0;
        sharedMayBeInWebView = false;
        return true;
    }
}
