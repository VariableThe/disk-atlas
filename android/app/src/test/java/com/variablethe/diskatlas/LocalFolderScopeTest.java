package com.variablethe.diskatlas;

import static org.junit.Assert.*;
import org.junit.Test;

public final class LocalFolderScopeTest {
    @Test public void allowsASpecificLocalFolderNotVolumeRootsOrAndroidAppData() {
        assertTrue(LocalFolderScope.subfolderId("primary:Documents/My notes"));
        assertTrue(LocalFolderScope.subfolderId("DEAD-0123:Pictures"));
        assertFalse(LocalFolderScope.subfolderId("primary:"));
        assertFalse(LocalFolderScope.subfolderId("primary:Android"));
        assertFalse(LocalFolderScope.subfolderId("primary:Android/data/a"));
        assertFalse(LocalFolderScope.subfolderId("primary:Documents/../Android"));
        assertFalse(LocalFolderScope.subfolderId("primary:/Pictures"));
        assertFalse(LocalFolderScope.subfolderId("/storage/emulated/0"));
    }

    @Test public void usesWholePathComponentsAndDoesNotChaseExternalIds() {
        assertTrue(LocalFolderScope.childId("primary:Pictures", "primary:Pictures/Example/1.jpg"));
        assertFalse(LocalFolderScope.childId("primary:Pictures", "primary:PicturesExtra/1.jpg"));
        assertFalse(LocalFolderScope.childId("primary:Pictures", "ABCD-0021:Pictures/1.jpg"));
        assertFalse(LocalFolderScope.childId("primary:Pictures", "primary:Pictures/../Elsewhere/1.jpg"));
    }
}
