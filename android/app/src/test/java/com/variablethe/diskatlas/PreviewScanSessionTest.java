package com.variablethe.diskatlas;

import static org.junit.Assert.*;
import org.junit.Test;

public final class PreviewScanSessionTest {
    @Test public void regularPickerSurvivesStopAndIsConsumedOnlyOnce() {
        PreviewScanSession session = new PreviewScanSession();
        session.start();
        session.openPicker();
        assertTrue(session.pickerOpen());
        assertFalse(session.canScanShared());
        assertFalse(session.stop()); // Regular path never hides/rebuilds the WebView.
        assertTrue(session.pickerOpen());
        assertTrue(session.closePicker()); // Also valid before the resumed activity is visible.
        assertFalse(session.pickerOpen());
        assertFalse(session.closePicker());
    }

    @Test public void retiringSharedViewDoesNotConsumeSelectedFolderResult() {
        PreviewScanSession session = new PreviewScanSession();
        session.start();
        session.beginSharedScan();
        session.openPicker();
        assertTrue(session.stop());
        assertTrue(session.pickerOpen());
        assertEquals(0L, session.pendingRetirement());

        session.start();
        long receipt = session.pendingRetirement();
        assertTrue(receipt > 0);
        assertTrue(session.finishRetirement(receipt));
        assertTrue(session.pickerOpen());
        assertFalse(session.canScanShared());
        assertTrue(session.closePicker());
        assertTrue(session.canScanShared());
        assertFalse(session.stop());
    }

    @Test public void staleRetirementCallbacksCannotExposeAStoppedOrRestartedProjection() {
        PreviewScanSession session = new PreviewScanSession();
        session.start();
        session.beginSharedScan();
        assertTrue(session.requestRetirement());
        long beforeStop = session.pendingRetirement();
        assertFalse(session.canScanShared());
        assertFalse(session.requestRetirement());
        assertTrue(session.stop());
        assertFalse(session.finishRetirement(beforeStop));

        session.start();
        long afterStop = session.pendingRetirement();
        assertTrue(afterStop > beforeStop);
        assertFalse(session.finishRetirement(beforeStop));
        assertFalse(session.canScanShared());
        assertTrue(session.finishRetirement(afterStop));
        assertFalse(session.finishRetirement(afterStop));
        assertTrue(session.canScanShared());
    }

    @Test(expected = IllegalStateException.class)
    public void noSharedStartingInBackground() {
        new PreviewScanSession().beginSharedScan();
    }
}
