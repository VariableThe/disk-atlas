package com.variablethe.diskatlas;

import java.io.IOException;
import java.util.function.BooleanSupplier;
import java.util.function.Supplier;

/** Separates Android's physical-volume display estimate from any logical folder map. */
final class StorageOverview {
    private StorageOverview() {}

    /** Optional sidecar could not obtain a safe descriptor-relative directory stream. */
    static final class SharedListingUnsupported extends IllegalStateException {
        private static final long serialVersionUID = 1L;
        SharedListingUnsupported() { super("Secure shared-storage listing is unsupported."); }
    }

    interface Meter {
        long total() throws IOException;
        long free() throws IOException;
    }

    static final class Capacity {
        final String availability, reason;
        final Long totalBytes, freeBytes, usedBytes;
        Capacity(String availability, String reason, Long totalBytes, Long freeBytes, Long usedBytes) {
            this.availability = availability;
            this.reason = reason;
            this.totalBytes = totalBytes;
            this.freeBytes = freeBytes;
            this.usedBytes = usedBytes;
        }
    }

    static final class Coverage {
        final String scope, completion;
        final Long logicalBytes;
        final int files, folders;
        final boolean limited;
        Coverage(String scope, String completion, Long logicalBytes, int files, int folders, boolean limited) {
            this.scope = scope;
            this.completion = completion;
            this.logicalBytes = logicalBytes;
            this.files = files;
            this.folders = folders;
            this.limited = limited;
        }
    }

    private static final Coverage NO_MAP = new Coverage("none", "not_mapped", null, 0, 0, false);

    static Capacity read(int api, Supplier<Meter> source) {
        if (api < 26) return failed("unsupported", "unsupported_version");
        try {
            Meter meter = source.get();
            if (meter == null) return failed("unavailable", "system_unavailable");
            long total = meter.total();
            long free = meter.free();
            if (total <= 0 || free < 0 || free > total) return failed("unavailable", "inconsistent_readout");
            return new Capacity("available", null, total, free, total - free);
        } catch (SecurityException denied) {
            return failed("unavailable", "access_denied");
        } catch (IOException | RuntimeException unavailable) {
            return failed("unavailable", "system_unavailable");
        }
    }

    private static Capacity failed(String status, String reason) {
        return new Capacity(status, reason, null, null, null);
    }

    /** A scanned folder is not a physical-volume partition, even if its byte value is smaller. */
    static Coverage coverage(String scope, FolderIndex.Result result, BooleanSupplier stillAllowed) {
        if (result == null || result.nodes.isEmpty() || !allowed(stillAllowed)) return NO_MAP;
        Coverage summary = new Coverage(scope, result.partial() ? "partial" : "complete",
            result.nodes.get(0).logical, result.files, result.folders, result.capped || result.bytesCapped);
        return allowed(stillAllowed) ? summary : NO_MAP;
    }

    private static boolean allowed(BooleanSupplier permit) {
        try { return permit.getAsBoolean(); }
        catch (RuntimeException unavailable) { return false; }
    }

    static String decimalBytes(Long bytes) { return bytes == null ? null : bytes.toString(); }
}
