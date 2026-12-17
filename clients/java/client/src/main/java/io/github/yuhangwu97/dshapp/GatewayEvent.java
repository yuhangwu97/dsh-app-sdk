package io.github.yuhangwu97.dshapp;

/**
 * Progress event emitted by the gateway during a Server-Sent Events stream.
 * Only validated control events ({@code status} and {@code heartbeat}) are delivered to callers.
 */
public record GatewayEvent(String type, String data) {
    public static final String TYPE_STATUS = "status";
    public static final String TYPE_HEARTBEAT = "heartbeat";

    public GatewayEvent {
        if (type == null || type.isBlank()) {
            throw new IllegalArgumentException("Invalid gateway event type");
        }
        if (data == null) {
            data = "";
        }
    }

    public static GatewayEvent status(String status) {
        if (status == null || status.isBlank()) {
            throw new IllegalArgumentException("Invalid gateway status event");
        }
        return new GatewayEvent(TYPE_STATUS, status);
    }

    public static GatewayEvent heartbeat() {
        return new GatewayEvent(TYPE_HEARTBEAT, "");
    }

    public boolean isStatus() {
        return TYPE_STATUS.equals(type);
    }

    public boolean isHeartbeat() {
        return TYPE_HEARTBEAT.equals(type);
    }

    /** Returns the status string (for example {@code "processing"}) when this is a status event, or {@code null}. */
    public String status() {
        return isStatus() ? data : null;
    }
}
