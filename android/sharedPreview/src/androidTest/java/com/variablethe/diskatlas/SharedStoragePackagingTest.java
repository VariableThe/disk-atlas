package com.variablethe.diskatlas;

import static org.junit.Assert.*;

import android.content.Context;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.util.Log;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import java.io.File;
import java.io.IOException;
import java.nio.file.DirectoryStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.SecureDirectoryStream;
import java.nio.file.attribute.BasicFileAttributeView;
import java.util.Iterator;
import java.util.concurrent.atomic.AtomicBoolean;
import org.junit.Test;
import org.junit.runner.RunWith;

/** Beta instrumentation. Never grants access or visits files outside its new app-owned fixture. */
@RunWith(AndroidJUnit4.class)
public final class SharedStoragePackagingTest {
    private static final String TAG = "DiskAtlasStorageProof";

    @Test public void sharedSidecarHasItsOwnIdentityAndOnlyTheDeclaredSpecialAccess() throws Exception {
        Context app = InstrumentationRegistry.getInstrumentation().getTargetContext();
        assertEquals("com.variablethe.diskatlas.sharedpreview", app.getPackageName());
        var info = app.getPackageManager().getPackageInfo(app.getPackageName(), PackageManager.GET_PERMISSIONS);
        assertArrayEquals(new String[]{"android.permission.MANAGE_EXTERNAL_STORAGE"}, info.requestedPermissions);
        assertNotNull(info.applicationInfo);
        assertEquals(30, info.applicationInfo.minSdkVersion);
        assertEquals(35, info.applicationInfo.targetSdkVersion);
        assertEquals(0, info.applicationInfo.flags & ApplicationInfo.FLAG_ALLOW_BACKUP);
        assertTrue(SharedStorageVariant.enabled());
    }

    @Test public void anUnanchoredDirectoryFailsClosedWithoutEnumeration() throws Exception {
        AtomicBoolean closed = new AtomicBoolean(false);
        DirectoryStream<Path> plain = new DirectoryStream<Path>() {
            @Override public Iterator<Path> iterator() { throw new AssertionError("unanchored listing must never run"); }
            @Override public void close() { closed.set(true); }
        };
        try {
            SharedFolderSource.requireSecureStream(plain, new Object());
            fail("a plain stream must not be accepted");
        } catch (StorageOverview.SharedListingUnsupported expected) {
            assertTrue(closed.get());
        }
    }

    @Test public void androidExternalProviderMapsOnlyAnOwnedSyntheticFixtureOrReportsUnsupported() throws Exception {
        Context app = InstrumentationRegistry.getInstrumentation().getTargetContext();
        File owned = app.getExternalFilesDir(null); // App-specific, not the user's shared-storage root.
        assertNotNull("An app-owned external fixture is needed for this capability check.", owned);
        Path fixture = Files.createTempDirectory(owned.toPath(), "atlas-synthetic-");
        Path permitted = fixture.resolve("Documents"), blocked = fixture.resolve("Android");
        Path note = permitted.resolve("fixture.bin"), protectedRecord = blocked.resolve("never-enumerate.bin");
        try {
            Files.createDirectory(permitted);
            Files.createDirectory(blocked);
            Files.write(note, new byte[17]);
            Files.write(protectedRecord, new byte[101]);
            boolean secure;
            try (DirectoryStream<Path> opened = Files.newDirectoryStream(fixture)) {
                if (!(opened instanceof SecureDirectoryStream<?>)) secure = false;
                else {
                    var view = ((SecureDirectoryStream<Path>) opened).getFileAttributeView(BasicFileAttributeView.class);
                    secure = view != null && view.readAttributes().fileKey() != null;
                }
            }
            if (!secure) {
                try {
                    SharedFolderSource source = new SharedFolderSource(fixture, () -> true, () -> false);
                    FolderIndex.scan(source, () -> false, ignored -> {});
                    fail("unsupported provider must not yield a shared map");
                } catch (IllegalStateException blockedTraversal) {
                    Log.i(TAG, "ATLAS_ANDROID_DESCRIPTOR_CAPABILITY=unsupported");
                }
                return;
            }
            // Local fixture only: the production Settings grant is neither requested nor faked.
            AtomicBoolean fixtureAuthorized = new AtomicBoolean(true);
            FolderIndex.Result map = FolderIndex.scan(
                new SharedFolderSource(fixture, fixtureAuthorized::get, () -> false), () -> false, ignored -> {});
            assertNotNull(map);
            assertEquals(1, map.files);
            assertEquals(17L, map.nodes.get(0).logical);
            assertTrue(map.partial()); // The synthetic protected directory is explicitly excluded.
            assertFalse(map.nodes.stream().anyMatch(node -> node.name.contains("never-enumerate")));
            Log.i(TAG, "ATLAS_ANDROID_DESCRIPTOR_CAPABILITY=supported_on_fixture");
            try {
                FolderIndex.scan(new SharedFolderSource(fixture, fixtureAuthorized::get, () -> false),
                    () -> false, ignored -> fixtureAuthorized.set(false));
                fail("revoking during metadata traversal must discard the scan");
            } catch (SecurityException expected) {
                assertEquals("Shared-storage access is off.", expected.getMessage());
            }
        } finally {
            // Only the exact paths this test synthesized, never a recursive delete.
            Files.deleteIfExists(note);
            Files.deleteIfExists(protectedRecord);
            Files.deleteIfExists(permitted);
            Files.deleteIfExists(blocked);
            Files.deleteIfExists(fixture);
        }
    }
}
