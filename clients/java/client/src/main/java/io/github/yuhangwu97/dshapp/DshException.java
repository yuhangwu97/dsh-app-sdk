package io.github.yuhangwu97.dshapp;

import java.util.List;

/** Safe to inspect. Does not retain the original response, session, request or underlying cause. */
public final class DshException extends RuntimeException {
    private final int status;
    private final String code;
    private final String requestId;
    private final List<DshClient.SyncResult> completed;

    DshException(int status, String code) {
        this(status, code, null, List.of());
    }

    DshException(int status, String code, String requestId) {
        this(status, code, requestId, List.of());
    }

    DshException(int status, String code, String requestId, List<DshClient.SyncResult> completed) {
        super("DSH App gateway " + status + " " + code);
        this.status = status;
        this.code = code;
        this.requestId = requestId;
        this.completed = completed == null || completed.isEmpty() ? List.of() : List.copyOf(completed);
    }

    /** Zero if no HTTP response was available. May be 200 for a terminal SSE error event. */
    public int status() { return status; }

    public String code() { return code; }

    /** Sanitized {@code X-Request-Id} returned by the gateway, or {@code null} when unavailable. */
    public String requestId() { return requestId; }

    /**
     * Partial sync receipts returned on {@code REVISION_CONFLICT} when {@code reportPartial} is enabled.
     * Always non-null and unmodifiable; empty when no partial receipts were returned.
     */
    public List<DshClient.SyncResult> completed() { return completed; }
}
