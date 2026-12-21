package com.variablethe.diskatlas;

import static org.junit.Assert.*;
import java.nio.file.Files;
import java.nio.file.SecureDirectoryStream;
import java.nio.file.attribute.BasicFileAttributeView;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.After;
import org.junit.Assume;
import org.junit.Test;

public final class SharedFolderSourceTest {
    private final List<Path> ownedFixtures = new ArrayList<>();

    private Path fixture(String name) throws Exception {
        Path path = Files.createTempDirectory("atlas-shared-" + name);
        ownedFixtures.add(path);
        return path;
    }

    @After public void removeOnlyOwnedFixtures() throws Exception {
        for (Path root : ownedFixtures) {
            List<Path> owned;
            // Walk only the fixture this test created. Never follow its synthetic symbolic links.
            try (var paths = Files.walk(root)) {
                owned = paths.sorted(Comparator.reverseOrder()).toList();
            }
            for (Path path : owned) Files.deleteIfExists(path);
        }
    }

    private static void requireDescriptorFixture(Path root) throws Exception {
        try (var stream = Files.newDirectoryStream(root)) {
            Assume.assumeTrue("The host fixture filesystem has no SecureDirectoryStream",
                stream instanceof SecureDirectoryStream<?>);
            var attrs = ((SecureDirectoryStream<Path>) stream).getFileAttributeView(BasicFileAttributeView.class);
            Assume.assumeTrue("The host fixture filesystem has no stable directory identity",
                attrs != null && attrs.readAttributes().fileKey() != null);
        }
    }
    private static FolderIndex.Result scan(SharedFolderSource source) {
        return FolderIndex.scan(source, () -> false, ignored -> {});
    }

    @Test public void denyingSharedAccessDoesNotEvenReadAnUnavailableRoot() throws Exception {
        Path absent = fixture("denied-").resolve("missing");
        try {
            scan(new SharedFolderSource(absent, () -> false, () -> false));
            fail("expected a permission error before root reads");
        } catch (SecurityException denied) {
            assertEquals("Shared-storage access is off.", denied.getMessage());
        }
        assertFalse(Files.exists(absent));
    }

    @Test public void descriptorWalkCountsEachVisibleFileOnceAndSkipsPrivateOrExternalAliases() throws Exception {
        Path root = fixture("mapping-");
        requireDescriptorFixture(root);
        Path personal = Files.createDirectory(root.resolve("Documents"));
        Path system = Files.createDirectory(root.resolve("Android"));
        Files.write(system.resolve("synthetic-protected-record"), new byte[50]);
        Files.write(root.resolve(".synthetic-hidden"), new byte[72]);
        Path outside = fixture("unmapped-");
        Files.write(outside.resolve("synthetic-unrelated-record"), new byte[96]);
        Files.createSymbolicLink(root.resolve("other-volume-link"), outside);
        Path one = Files.write(personal.resolve("one"), new byte[17]);
        Files.createLink(personal.resolve("same-file"), one);
        Files.write(root.resolve("visible-root-file"), new byte[11]);
        FolderIndex.Result r = scan(new SharedFolderSource(root, () -> true, () -> false));
        assertEquals(2, r.files);
        assertEquals(28L, r.nodes.get(0).logical);
        assertTrue(r.partial());
        assertTrue(r.skipped >= 4);
        assertFalse(r.nodes.stream().anyMatch(n -> n.name.contains("protected") || n.name.contains("unrelated")));
    }

    @Test public void changingAnAlreadyListedDirectoryIdentityStopsThatBranch() throws Exception {
        Path root = fixture("replaced-");
        requireDescriptorFixture(root);
        Path old = Files.createDirectory(root.resolve("Docs"));
        SharedFolderSource s = new SharedFolderSource(root, () -> true, () -> false);
        FolderIndex.Document anchor = s.root();
        String[] dir = {null};
        assertTrue(s.children(anchor.id, doc -> { dir[0] = doc.id; return true; }));
        assertNotNull(dir[0]);
        Files.move(old, root.resolve("old-docs"));
        Path replacement = Files.createDirectory(root.resolve("Docs"));
        Files.write(replacement.resolve("replacement-marker"), new byte[100]);
        AtomicInteger visited = new AtomicInteger();
        assertFalse(s.children(dir[0], doc -> { visited.incrementAndGet(); return true; }));
        assertEquals(0, visited.get());
    }

    @Test public void revocationDiscardsTheMapAndABoundedScanDoesNotPretendWholeCoverage() throws Exception {
        Path root = fixture("revoked-");
        requireDescriptorFixture(root);
        for (int i=0; i<7; i++) Files.write(root.resolve("item-"+i), new byte[4]);
        AtomicBoolean granted = new AtomicBoolean(true);
        try {
            FolderIndex.scan(new SharedFolderSource(root, granted::get, () -> false), () -> false,
                visited -> granted.set(false));
            fail("revoked map must not be returned");
        } catch (SecurityException revoked) {
            assertEquals("Shared-storage access is off.", revoked.getMessage());
        }
        FolderIndex.Result capped = FolderIndex.scanWithLimit(
            new SharedFolderSource(root, () -> true, () -> false), () -> false, ignored -> {}, 4);
        assertEquals(3, capped.files);
        assertEquals(12L, capped.nodes.get(0).logical);
        assertTrue(capped.capped);
        assertTrue(capped.partial());
    }
}
