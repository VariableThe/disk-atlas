package com.variablethe.diskatlas;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.function.BooleanSupplier;
import java.util.function.IntConsumer;

/** Folds selected document metadata into the atlas; never sees file handles or URI grants. */
final class FolderIndex {
    static final int ENTRY_LIMIT = 24_000;
    private static final int DEPTH_LIMIT = 96;
    private static final int ID_BUDGET = 4_000_000;
    private static final long MAX_SAFE_BYTES = 9_007_199_254_740_991L;

    interface Children { boolean visit(Document document); }
    interface Source {
        Document root();
        boolean children(String folderId, Children visitor);
    }

    static final class Document {
        final String id;
        final String name;
        final boolean folder;
        final Long bytes;
        final Long modified;
        Document(String id, String name, boolean folder, Long bytes, Long modified) {
            this.id = id;
            this.name = printableName(name);
            this.folder = folder;
            this.bytes = bytes;
            this.modified = modified;
        }
    }

    static final class Node {
        final Integer parent;
        final String name;
        final String kind;
        final Long modified;
        final boolean sizeUnknown;
        boolean incomplete;
        long logical;
        Node(Integer parent, Document document) {
            this.parent = parent;
            name = document.name;
            kind = document.folder ? "folder" : "file";
            modified = document.modified;
            sizeUnknown = !document.folder && document.bytes == null;
            incomplete = sizeUnknown;
            logical = document.folder || sizeUnknown ? 0 : Math.min(document.bytes, MAX_SAFE_BYTES);
        }
    }

    static final class Warning {
        final int node;
        final String reason;
        Warning(int node, String reason) {
            this.node = node;
            this.reason = reason;
        }
    }

    static final class Result {
        final List<Node> nodes = new ArrayList<>();
        final List<Warning> warnings = new ArrayList<>();
        int examined, files, folders, skipped, errors, unknownSize;
        boolean capped, bytesCapped;
        boolean partial() { return capped || bytesCapped || unknownSize > 0 || errors > 0 || skipped > 0; }
        void warn(int node, String reason) {
            nodes.get(node).incomplete = true;
            if (warnings.size() < 32) warnings.add(new Warning(node, reason));
        }
    }

    private static final class Folder {
        final String id;
        final int node, depth;
        Folder(String id, int node, int depth) {
            this.id = id;
            this.node = node;
            this.depth = depth;
        }
    }

    static Result scan(Source source, BooleanSupplier cancelled, IntConsumer progress) {
        return scanWithLimit(source, cancelled, progress, ENTRY_LIMIT);
    }

    /** Returns null after cancellation; incomplete attempts never masquerade as complete. */
    static Result scanWithLimit(Source source, BooleanSupplier cancelled, IntConsumer progress, int limit) {
        if (cancelled.getAsBoolean()) return null;
        Document root = source.root();
        if (root == null || !root.folder || !usableId(root.id)) {
            throw new IllegalStateException("The selected folder is unavailable.");
        }
        Result result = new Result();
        result.nodes.add(new Node(null, root));
        result.folders = result.examined = 1;
        int[] idChars = { root.id.length() };
        Set<String> seen = new HashSet<>();
        seen.add(root.id);
        ArrayDeque<Folder> work = new ArrayDeque<>();
        work.addFirst(new Folder(root.id, 0, 0));
        while (!work.isEmpty() && !result.capped) {
            if (cancelled.getAsBoolean()) return null;
            Folder folder = work.removeFirst();
            boolean listed = source.children(folder.id, item -> {
                if (cancelled.getAsBoolean()) return false;
                if (result.examined == limit) {
                    result.capped = true;
                    result.warn(folder.node, "Preview scan limit reached; some entries were not counted");
                    return false;
                }
                progress.accept(++result.examined);
                if (!usableId(item.id) || !seen.add(item.id)) {
                    result.skipped++;
                    result.warn(folder.node, "An invalid or repeated document was skipped");
                    return true;
                }
                idChars[0] += item.id.length();
                if (idChars[0] > ID_BUDGET) {
                    result.capped = true;
                    result.warn(folder.node, "Provider metadata limit reached");
                    return false;
                }
                int nodeId = result.nodes.size();
                Node node = new Node(folder.node, item);
                result.nodes.add(node);
                if (item.folder) {
                    result.folders++;
                    if (folder.depth + 1 < DEPTH_LIMIT) {
                        work.addFirst(new Folder(item.id, nodeId, folder.depth + 1));
                    } else {
                        result.skipped++;
                        result.warn(nodeId, "Directory depth limit reached");
                    }
                } else {
                    result.files++;
                    if (node.sizeUnknown) {
                        result.unknownSize++;
                        result.warn(nodeId, "The provider did not report this file size");
                    } else if (item.bytes > MAX_SAFE_BYTES) {
                        result.bytesCapped = true;
                        result.warn(nodeId, "This file size is outside the display range");
                    }
                }
                return true;
            });
            if (!listed && !result.capped && !cancelled.getAsBoolean()) {
                result.errors++;
                result.warn(folder.node, "The provider could not list this folder");
            }
        }
        if (cancelled.getAsBoolean()) return null;
        for (int i = result.nodes.size() - 1; i > 0; i--) {
            Node child = result.nodes.get(i);
            Node parent = result.nodes.get(child.parent);
            if (MAX_SAFE_BYTES - parent.logical < child.logical) {
                result.bytesCapped = true;
                parent.logical = MAX_SAFE_BYTES;
                parent.incomplete = true;
            } else {
                parent.logical += child.logical;
            }
            parent.incomplete |= child.incomplete;
        }
        return result;
    }

    private static boolean usableId(String id) {
        return id != null && !id.isEmpty() && id.length() <= 4096;
    }

    private static String printableName(String name) {
        if (name == null || name.trim().isEmpty()) return "Unnamed document";
        StringBuilder result = new StringBuilder();
        name.codePoints().limit(255).forEach(c ->
            result.appendCodePoint(Character.isISOControl(c) || c == '/' || c == '\\' ? 0xfffd : c)
        );
        return result.toString();
    }
}
