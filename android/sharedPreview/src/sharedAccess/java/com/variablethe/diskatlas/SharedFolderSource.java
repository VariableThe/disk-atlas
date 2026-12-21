package com.variablethe.diskatlas;

import static java.nio.file.LinkOption.NOFOLLOW_LINKS;

import java.io.IOException;
import java.nio.file.DirectoryStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.SecureDirectoryStream;
import java.nio.file.attribute.BasicFileAttributeView;
import java.nio.file.attribute.BasicFileAttributes;
import java.util.ArrayDeque;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.function.BooleanSupplier;

/** Metadata-only. Secure, descriptor-relative listing or no shared scan at all. */
final class SharedFolderSource implements FolderIndex.Source {
    private static final String ROOT = "shared-root";

    private static final class Anchor {
        final Anchor parent;
        final Path name;
        final Object key;
        Anchor(Anchor parent, Path name, Object key) {
            this.parent = parent;
            this.name = name;
            this.key = key;
        }
    }

    private final Path root;
    private final BooleanSupplier permission, cancelled;
    private final Map<String, Anchor> directories = new HashMap<>();
    private final Set<Object> seen = new HashSet<>();
    private Object rootKey;
    private int nextId;

    SharedFolderSource(Path root, BooleanSupplier permission, BooleanSupplier cancelled) {
        this.root = root.toAbsolutePath().normalize();
        this.permission = permission;
        this.cancelled = cancelled;
    }

    private void requireAccess() {
        if (!permission.getAsBoolean()) throw new SecurityException("Shared-storage access is off.");
    }

    @Override public FolderIndex.Document root() {
        requireAccess();
        if (cancelled.getAsBoolean()) return null;
        if (root.getNameCount() <= 1) throw new IllegalStateException("Primary shared storage is unavailable.");
        try (SecureDirectoryStream<Path> descriptor = openRoot()) {
            rootKey = ownAttributes(descriptor).fileKey();
            seen.clear();
            seen.add(rootKey);
            directories.clear();
            directories.put(ROOT, new Anchor(null, null, rootKey));
            nextId = 0;
            return new FolderIndex.Document(ROOT, "Primary shared storage", true, null, null);
        } catch (IOException | UnsupportedOperationException unavailable) {
            throw new IllegalStateException("Secure shared-storage listing is unavailable.");
        }
    }

    @Override public boolean children(String folderId, FolderIndex.Children visitor) {
        requireAccess();
        if (cancelled.getAsBoolean()) return true;
        Anchor folder = directories.remove(folderId);
        if (folder == null) return false;
        SecureDirectoryStream<Path> descriptor = null;
        try {
            descriptor = openRoot();
            ArrayDeque<Anchor> components = new ArrayDeque<>();
            for (Anchor p = folder; p.parent != null; p = p.parent) components.addFirst(p);
            for (Anchor part : components) {
                requireAccess();
                if (cancelled.getAsBoolean()) return true;
                SecureDirectoryStream<Path> previous = descriptor;
                descriptor = previous.newDirectoryStream(part.name, NOFOLLOW_LINKS);
                previous.close();
                BasicFileAttributes actual = ownAttributes(descriptor);
                if (!actual.isDirectory() || !part.key.equals(actual.fileKey())) return false;
            }
            for (Path candidate : descriptor) {
                requireAccess();
                if (cancelled.getAsBoolean()) return true;
                Path leaf = candidate.getFileName();
                if (!visibleSharedName(leaf)) {
                    if (!visitor.visit(excluded())) break;
                    continue;
                }
                BasicFileAttributes metadata;
                try {
                    BasicFileAttributeView view = descriptor.getFileAttributeView(leaf,
                        BasicFileAttributeView.class, NOFOLLOW_LINKS);
                    metadata = view == null ? null : view.readAttributes();
                } catch (IOException unavailable) {
                    metadata = null;
                }
                if (metadata == null || (!metadata.isRegularFile() && !metadata.isDirectory()) ||
                    metadata.isSymbolicLink() || metadata.fileKey() == null || !seen.add(metadata.fileKey())) {
                    if (!visitor.visit(excluded())) break;
                    continue;
                }
                String id = "entry-" + (++nextId);
                boolean folderEntry = metadata.isDirectory();
                Long bytes = folderEntry || metadata.size() < 0 ? null : metadata.size();
                if (!visitor.visit(new FolderIndex.Document(id, leaf.toString(), folderEntry, bytes, null))) break;
                if (folderEntry) directories.put(id, new Anchor(folder, leaf, metadata.fileKey()));
            }
            requireAccess(); // Do not send a completed map after observing revocation.
            return true;
        } catch (IOException | UnsupportedOperationException unavailable) {
            return false;
        } finally {
            if (descriptor != null) {
                try { descriptor.close(); }
                catch (IOException ignored) { /* No new file work is done after this listing. */ }
            }
        }
    }

    private SecureDirectoryStream<Path> openRoot() throws IOException {
        requireAccess();
        BasicFileAttributes before = Files.readAttributes(root, BasicFileAttributes.class, NOFOLLOW_LINKS);
        if (!before.isDirectory() || before.isSymbolicLink() || before.fileKey() == null ||
            (rootKey != null && !rootKey.equals(before.fileKey()))) throw new IOException("Root identity changed.");
        return requireSecureStream(Files.newDirectoryStream(root), before.fileKey());
    }

    static SecureDirectoryStream<Path> requireSecureStream(DirectoryStream<Path> opened, Object expectedKey)
            throws IOException {
        boolean trusted = false;
        try {
            if (!(opened instanceof SecureDirectoryStream<?>)) throw new StorageOverview.SharedListingUnsupported();
            SecureDirectoryStream<Path> descriptor = (SecureDirectoryStream<Path>) opened;
            BasicFileAttributes actual = ownAttributes(descriptor);
            trusted = actual.isDirectory() && expectedKey.equals(actual.fileKey());
            if (!trusted) throw new IOException("Root identity changed.");
            return descriptor;
        } finally {
            if (!trusted) opened.close();
        }
    }

    private static BasicFileAttributes ownAttributes(SecureDirectoryStream<Path> descriptor) throws IOException {
        BasicFileAttributeView view = descriptor.getFileAttributeView(BasicFileAttributeView.class);
        if (view == null) throw new IOException("Metadata unavailable.");
        return view.readAttributes();
    }

    static boolean visibleSharedName(Path leaf) {
        if (leaf == null || leaf.isAbsolute() || leaf.getNameCount() != 1) return false;
        String name = leaf.toString();
        if (name.isEmpty() || name.startsWith(".") || name.contains("/") || name.contains("\\") ||
            name.codePoints().anyMatch(Character::isISOControl)) return false;
        return switch (name.toLowerCase(Locale.ROOT)) {
            case "android", "data", "obb", "system", "proc", "lost.dir", "lost+found" -> false;
            default -> true;
        };
    }

    private static FolderIndex.Document excluded() {
        return new FolderIndex.Document(null, "Excluded entry", false, null, null);
    }
}
