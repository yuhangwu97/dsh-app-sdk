package io.github.yuhangwu97.dshapp;

/** Safe to inspect. Does not retain the original response, session, request or underlying cause. */
public final class DshException extends RuntimeException {
    private final int status;
    private final String code;

    DshException(int status, String code) {
        super("DSH App gateway " + status + " " + code);
        this.status = status;
        this.code = code;
    }

    /** Zero if no HTTP response was available. */
    public int status() { return status; }

    public String code() { return code; }
}
