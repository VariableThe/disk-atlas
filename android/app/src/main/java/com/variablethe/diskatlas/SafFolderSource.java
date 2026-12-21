package com.variablethe.diskatlas;

import android.content.ContentResolver;
import android.database.Cursor;
import android.net.Uri;
import android.os.CancellationSignal;
import android.os.OperationCanceledException;
import android.provider.DocumentsContract;
import android.provider.DocumentsContract.Document;

/** Uses only the tree the system picker granted. No streams, filesystem paths or writes. */
final class SafFolderSource implements FolderIndex.Source {
    private static final String[] COLUMNS = {
        Document.COLUMN_DOCUMENT_ID, Document.COLUMN_DISPLAY_NAME, Document.COLUMN_MIME_TYPE,
        Document.COLUMN_SIZE, Document.COLUMN_LAST_MODIFIED
    };
    private final ContentResolver resolver;
    private final Uri tree;
    private final String rootId;
    private final CancellationSignal cancel;

    SafFolderSource(ContentResolver resolver, Uri tree, CancellationSignal cancel) {
        if (!isTree(tree)) throw new IllegalArgumentException("A folder selection is required.");
        this.resolver = resolver;
        this.tree = tree;
        this.rootId = DocumentsContract.getTreeDocumentId(tree);
        this.cancel = cancel;
    }

    static boolean isTree(Uri uri) {
        if (uri == null || !ContentResolver.SCHEME_CONTENT.equals(uri.getScheme()) ||
            !LocalFolderScope.AUTHORITY.equals(uri.getAuthority()) || !DocumentsContract.isTreeUri(uri)) return false;
        try {
            return LocalFolderScope.subfolderId(DocumentsContract.getTreeDocumentId(uri));
        } catch (IllegalArgumentException invalidSelection) {
            return false;
        }
    }

    @Override public FolderIndex.Document root() {
        Uri document = DocumentsContract.buildDocumentUriUsingTree(tree, rootId);
        try (Cursor cursor = resolver.query(document, COLUMNS, null, null, null, cancel)) {
            return cursor != null && cursor.moveToFirst() ? read(cursor, rootId) : null;
        }
    }

    @Override public boolean children(String parentId, FolderIndex.Children visitor) {
        Uri children = DocumentsContract.buildChildDocumentsUriUsingTree(tree, parentId);
        try (Cursor cursor = resolver.query(children, COLUMNS, null, null, null, cancel)) {
            if (cursor == null) return false;
            while (cursor.moveToNext()) {
                cancel.throwIfCanceled();
                String id = string(cursor, Document.COLUMN_DOCUMENT_ID);
                // Reject paths outside the selected subtree even if a provider
                // returns a malformed row; never derive an OS filesystem path.
                if (!visitor.visit(read(cursor, LocalFolderScope.childId(parentId, id) ? id : null))) break;
            }
            return true;
        } catch (OperationCanceledException cancelled) {
            throw cancelled;
        } catch (RuntimeException providerError) {
            return false;
        }
    }

    private static FolderIndex.Document read(Cursor cursor, String id) {
        Long size = nonnegative(cursor, Document.COLUMN_SIZE);
        Long milliseconds = nonnegative(cursor, Document.COLUMN_LAST_MODIFIED);
        return new FolderIndex.Document(
            id, string(cursor, Document.COLUMN_DISPLAY_NAME),
            Document.MIME_TYPE_DIR.equals(string(cursor, Document.COLUMN_MIME_TYPE)), size,
            milliseconds == null || milliseconds == 0 ? null : milliseconds / 1000
        );
    }

    private static String string(Cursor cursor, String column) {
        int index = cursor.getColumnIndex(column);
        return index < 0 || cursor.isNull(index) ? null : cursor.getString(index);
    }

    private static Long nonnegative(Cursor cursor, String column) {
        int index = cursor.getColumnIndex(column);
        if (index < 0 || cursor.isNull(index)) return null;
        String value = cursor.getString(index);
        try {
            long number = Long.parseLong(value);
            return number >= 0 ? number : null;
        } catch (NumberFormatException ignored) {
            return null;
        }
    }
}
