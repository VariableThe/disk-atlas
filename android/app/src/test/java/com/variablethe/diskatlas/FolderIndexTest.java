package com.variablethe.diskatlas;

import static org.junit.Assert.*;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicBoolean;
import org.junit.Test;

public final class FolderIndexTest {
    private static FolderIndex.Document folder(String id, String name) {
        return new FolderIndex.Document(id, name, true, null, null);
    }

    private static FolderIndex.Document file(String id, String name, Long bytes) {
        return new FolderIndex.Document(id, name, false, bytes, null);
    }

    private static FolderIndex.Source fixture(Map<String, List<FolderIndex.Document>> tree) {
        return new FolderIndex.Source() {
            @Override public FolderIndex.Document root() { return folder("root-id", "Selected folder"); }
            @Override public boolean children(String id, FolderIndex.Children visitor) {
                if (!tree.containsKey(id)) return false;
                for (FolderIndex.Document doc : tree.get(id)) if (!visitor.visit(doc)) break;
                return true;
            }
        };
    }

    @Test public void reportsLogicalSizesAndUnreadableCoverageWithoutDoubleCountingAnAlias() {
        FolderIndex.Result result = FolderIndex.scan(fixture(Map.of(
            "root-id", List.of(folder("sub", "nested"), folder("offline", "offline"),
                file("a", "a.bin", 2048L), file("unknown", "missing-size", null)),
            "sub", List.of(file("b", "b/bin", 1024L), file("a", "second alias", 2048L))
        )), () -> false, ignored -> { });
        assertEquals(7, result.examined);
        assertEquals(3, result.files);
        assertEquals(3, result.folders);
        assertEquals(1, result.unknownSize);
        assertEquals(1, result.skipped);
        assertEquals(1, result.errors);
        assertEquals(3072, result.nodes.get(0).logical);
        assertTrue(result.nodes.get(0).incomplete);
        assertTrue(result.partial());
        assertFalse(result.nodes.isEmpty());
        for (FolderIndex.Node node : result.nodes) assertFalse(node.name.contains("/"));
    }

    @Test public void stopsAtLimitAndLeavesUsefulClearlyPartialTotals() {
        FolderIndex.Result result = FolderIndex.scanWithLimit(fixture(Map.of(
            "root-id", List.of(file("a", "a", 512L), file("b", "b", 1024L))
        )), () -> false, ignored -> { }, 2);
        assertEquals(2, result.examined);
        assertEquals(2, result.nodes.size());
        assertEquals(512, result.nodes.get(0).logical);
        assertTrue(result.capped);
        assertTrue(result.partial());
    }

    @Test public void cancellationDoesNotReturnOrReplaceTheMap() {
        AtomicBoolean cancelled = new AtomicBoolean();
        FolderIndex.Result result = FolderIndex.scan(fixture(Map.of(
            "root-id", List.of(file("a", "a", 512L), file("b", "b", 1024L))
        )), cancelled::get, ignored -> cancelled.set(true));
        assertNull(result);
    }

    @Test public void fullyReportedFolderTotalsAndParentOrderAreStable() {
        FolderIndex.Result result = FolderIndex.scan(fixture(Map.of(
            "root-id", List.of(folder("sub", "nested"), file("empty", "empty", 0L)),
            "sub", List.of(file("b", "file", 2048L))
        )), () -> false, ignored -> { });
        assertFalse(result.partial());
        assertEquals(2048, result.nodes.get(0).logical);
        assertEquals(2048, result.nodes.get(1).logical);
        assertEquals(0, result.nodes.get(2).logical);
        assertNull(result.nodes.get(0).parent);
        for (int i = 1; i < result.nodes.size(); i++) assertTrue(result.nodes.get(i).parent < i);
    }
}
