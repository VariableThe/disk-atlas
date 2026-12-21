package com.variablethe.diskatlas;

import static org.junit.Assert.*;
import java.io.IOException;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.Test;

public final class StorageOverviewTest {
    private static StorageOverview.Meter meter(long total, long free) {
        return new StorageOverview.Meter() {
            @Override public long total() { return total; }
            @Override public long free() { return free; }
        };
    }

    @Test public void displayEstimatesWorkAcrossSupportedApiLevelsWithoutAFileMap() {
        for (int api : new int[]{26, 29, 30, 35, 36}) {
            StorageOverview.Capacity result = StorageOverview.read(api, () -> meter(200, 80));
            assertEquals("available", result.availability);
            assertEquals("120", StorageOverview.decimalBytes(result.usedBytes));
            StorageOverview.Coverage declined = StorageOverview.coverage("selected_folder", null, () -> false);
            assertEquals("not_mapped", declined.completion);
            assertNull(declined.logicalBytes);
        }
        assertEquals("unsupported", StorageOverview.read(25, () -> {
            throw new AssertionError("unsupported device must not ask for stats");
        }).availability);
    }

    @Test public void missingServiceDeniedSpaceAndInconsistentMetricsNeverInventNumbers() {
        StorageOverview.Capacity denied = StorageOverview.read(35, () -> {
            throw new SecurityException("synthetic details not emitted");
        });
        assertEquals("access_denied", denied.reason);
        assertNull(denied.totalBytes);
        assertNull(StorageOverview.read(35, () -> null).freeBytes);
        assertEquals("system_unavailable", StorageOverview.read(35, () -> new StorageOverview.Meter() {
            @Override public long total() { return 100; }
            @Override public long free() throws IOException { throw new IOException("no volume"); }
        }).reason);
        for (long[] inconsistent : new long[][] {{50, 51}, {50, -1}, {0, 0}, {-9, 0}}) {
            StorageOverview.Capacity invalid = StorageOverview.read(35, () -> meter(inconsistent[0], inconsistent[1]));
            assertEquals("inconsistent_readout", invalid.reason);
            assertNull(invalid.usedBytes);
        }
    }

    @Test public void decimalByteValuesKeepSixtyFourBitPrecisionWithoutAddingLogicalBytesToUsed() {
        StorageOverview.Capacity wide = StorageOverview.read(35, () -> meter(Long.MAX_VALUE, 1));
        assertEquals("9223372036854775807", StorageOverview.decimalBytes(wide.totalBytes));
        assertEquals("9223372036854775806", StorageOverview.decimalBytes(wide.usedBytes));
        StorageOverview.Coverage map = StorageOverview.coverage("selected_folder", selected(100, 1, false), () -> true);
        assertEquals("100", StorageOverview.decimalBytes(map.logicalBytes));
        assertEquals("complete", map.completion);
        StorageOverview.Capacity small = StorageOverview.read(35, () -> meter(55, 30));
        assertEquals("25", StorageOverview.decimalBytes(small.usedBytes));
        assertEquals("100", StorageOverview.decimalBytes(map.logicalBytes));
    }

    @Test public void duplicateRowsAreNotCountedTwiceAndPreviewLimitIsVisible() {
        FolderIndex.Result duplicate = selected(10, 2, true);
        StorageOverview.Coverage unique = StorageOverview.coverage("selected_folder", duplicate, () -> true);
        assertEquals(1, unique.files);
        assertEquals("10", StorageOverview.decimalBytes(unique.logicalBytes));
        assertEquals("partial", unique.completion);
        StorageOverview.Coverage capped = StorageOverview.coverage("selected_folder",
            selected(3, FolderIndex.ENTRY_LIMIT + 5, false), () -> true);
        assertEquals(FolderIndex.ENTRY_LIMIT - 1, capped.files);
        assertEquals(Long.toString(3L * (FolderIndex.ENTRY_LIMIT - 1)), StorageOverview.decimalBytes(capped.logicalBytes));
        assertEquals("partial", capped.completion);
        assertTrue(capped.limited);
    }

    @Test public void aRevokedOrUnavailableSelectedFolderSuppressesPreviouslyCachedCoverage() {
        FolderIndex.Result cached = selected(10, 1, false);
        for (StorageOverview.Coverage hidden : new StorageOverview.Coverage[] {
                StorageOverview.coverage("selected_folder", cached, () -> false),
                StorageOverview.coverage("selected_folder", cached, () -> { throw new SecurityException(); })}) {
            assertEquals("none", hidden.scope);
            assertNull(hidden.logicalBytes);
            assertEquals(0, hidden.files);
        }
        AtomicInteger calls = new AtomicInteger();
        StorageOverview.Coverage lostDuringRead = StorageOverview.coverage("selected_folder", cached,
            () -> calls.incrementAndGet() == 1);
        assertEquals(2, calls.get());
        assertNull(lostDuringRead.logicalBytes);
        assertEquals("not_mapped", lostDuringRead.completion);
        assertEquals("90", StorageOverview.decimalBytes(StorageOverview.read(35, () -> meter(110, 20)).usedBytes));
    }

    private static FolderIndex.Result selected(long length, int count, boolean sameDocument) {
        FolderIndex.Source source = new FolderIndex.Source() {
            @Override public FolderIndex.Document root() {
                return new FolderIndex.Document("tree", "Synthetic", true, null, null);
            }
            @Override public boolean children(String id, FolderIndex.Children visit) {
                for (int i = 0; i < count; i++) {
                    if (!visit.visit(new FolderIndex.Document(sameDocument ? "one" : "doc" + i, "Synthetic file",
                            false, length, null))) break;
                }
                return true;
            }
        };
        return FolderIndex.scan(source, () -> false, ignored -> {});
    }
}
