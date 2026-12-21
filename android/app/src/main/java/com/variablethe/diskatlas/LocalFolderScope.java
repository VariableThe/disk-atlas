package com.variablethe.diskatlas;

/** Only the Android system's local file provider, scoped to a real selected subdirectory. */
final class LocalFolderScope {
    static final String AUTHORITY = "com.android.externalstorage.documents";

    // ExternalStorageProvider documents use root:path/to/document; the
    // picker grant still supplies the actual authority for every query.
    static boolean subfolderId(String id) {
        if (id == null) return false;
        int split = id.indexOf(':');
        if (split <= 0 || split == id.length() - 1 || id.indexOf('\\') >= 0) return false;
        if (!id.substring(0, split).matches("[A-Za-z0-9_-]+")) return false;
        String[] segments = id.substring(split + 1).split("/", -1);
        if (segments[0].equalsIgnoreCase("Android")) return false;
        for (String segment : segments) {
            if (segment.isEmpty() || ".".equals(segment) || "..".equals(segment)
                || segment.codePoints().anyMatch(Character::isISOControl)) return false;
        }
        return true;
    }

    static boolean childId(String root, String id) {
        return subfolderId(root) && subfolderId(id) && id.startsWith(root + "/");
    }
}
