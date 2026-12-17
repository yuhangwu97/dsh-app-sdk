package io.github.yuhangwu97.dshapp;

import java.net.URI;
import java.net.URISyntaxException;
import java.net.http.HttpClient;
import java.time.Duration;
import java.util.Set;
import java.util.regex.Pattern;

/** Thread-safe connection pool. Supply a trusted gateway address once and a session per request. */
public final class DshGateway {
    static final Pattern TOKEN = Pattern.compile("[a-zA-Z0-9._~+/-]+=*");
    static final Pattern REQUEST_ID = Pattern.compile("[a-zA-Z0-9._:/-]{1,128}");
    private static final Set<String> DEMO = Set.of("demo-session", "demo-editor");

    private final String baseUrl;
    private final Duration timeout;
    private final boolean loopback;
    private final String metricsToken;
    private final HttpClient http;

    public DshGateway(String baseUrl) {
        this(baseUrl, Duration.ofSeconds(90), null);
    }

    public DshGateway(String baseUrl, Duration timeout) {
        this(baseUrl, timeout, null);
    }

    public DshGateway(String baseUrl, Duration timeout, String metricsToken) {
        URI uri;
        try {
            uri = new URI(baseUrl == null ? "" : baseUrl).parseServerAuthority();
        } catch (URISyntaxException e) {
            throw new IllegalArgumentException("Invalid DSH gateway URL");
        }
        String host = uri.getHost();
        this.loopback = "localhost".equalsIgnoreCase(host)
                || "127.0.0.1".equals(host) || "[::1]".equals(host);
        if (host == null || uri.getUserInfo() != null || uri.getQuery() != null
                || uri.getFragment() != null || uri.getPort() > 65535 || uri.getPort() == 0
                || !("https".equalsIgnoreCase(uri.getScheme())
                     || loopback && "http".equalsIgnoreCase(uri.getScheme()))) {
            throw new IllegalArgumentException("Expected HTTPS gateway URL or HTTP on loopback");
        }
        if (timeout == null || timeout.compareTo(Duration.ofMillis(1)) < 0
                || timeout.compareTo(Duration.ofDays(1)) > 0) {
            throw new IllegalArgumentException("Expected a timeout between 1ms and 24h");
        }
        if (metricsToken != null) {
            validateBearerToken(metricsToken);
        }
        this.baseUrl = uri.toASCIIString().replaceFirst("/+$", "");
        this.timeout = timeout;
        this.metricsToken = metricsToken;
        this.http = HttpClient.newBuilder().connectTimeout(timeout)
                .followRedirects(HttpClient.Redirect.NEVER).build();
    }

    /** Pass the raw gateway session without the Bearer prefix. Never supply a model API key. */
    public DshClient session(String token) {
        return session(token, null);
    }

    /** Bind a session and optional {@code X-Request-Id} propagated on every request made by the returned client. */
    public DshClient session(String token, String requestId) {
        if (token == null || token.length() > 8192 || !TOKEN.matcher(token).matches()
                || (!loopback && DEMO.contains(token))) {
            throw new IllegalArgumentException("Invalid DSH gateway session");
        }
        if (requestId != null) {
            validateRequestId(requestId);
        }
        return new DshClient(http, baseUrl, token, timeout, metricsToken, requestId);
    }

    /** Liveness probe calling {@code GET /healthz}. Returns {@code true} on 200 ok, {@code false} on 503 unhealthy. */
    public boolean healthz() {
        return healthz(null);
    }

    /** Liveness probe calling {@code GET /healthz} with an optional {@code X-Request-Id}. */
    public boolean healthz(String requestId) {
        if (requestId != null) validateRequestId(requestId);
        return DshClient.probeHealth(http, baseUrl, timeout, "/healthz", "ok", "unhealthy", requestId);
    }

    /** Readiness probe calling {@code GET /readyz}. Returns {@code true} on 200 ready, {@code false} on 503 not_ready. */
    public boolean readyz() {
        return readyz(null);
    }

    /** Readiness probe calling {@code GET /readyz} with an optional {@code X-Request-Id}. */
    public boolean readyz(String requestId) {
        if (requestId != null) validateRequestId(requestId);
        return DshClient.probeHealth(http, baseUrl, timeout, "/readyz", "ready", "not_ready", requestId);
    }

    /** Scrapes Prometheus exposition text from {@code GET /metrics}, using the configured default metrics token if any. */
    public String metrics() {
        return metrics(metricsToken, null);
    }

    /** Scrapes Prometheus exposition text from {@code GET /metrics} with an explicit Bearer token (or {@code null} for unauthenticated). */
    public String metrics(String bearerToken) {
        return metrics(bearerToken, null);
    }

    /** Scrapes Prometheus exposition text from {@code GET /metrics} with an optional Bearer token and {@code X-Request-Id}. */
    public String metrics(String bearerToken, String requestId) {
        if (bearerToken != null) validateBearerToken(bearerToken);
        if (requestId != null) validateRequestId(requestId);
        return DshClient.fetchMetrics(http, baseUrl, timeout, bearerToken, requestId);
    }

    static void validateBearerToken(String token) {
        if (token.isEmpty() || token.length() > 8192 || !TOKEN.matcher(token).matches()) {
            throw new IllegalArgumentException("Invalid DSH bearer token");
        }
    }

    static void validateRequestId(String requestId) {
        if (requestId == null || !REQUEST_ID.matcher(requestId).matches()) {
            throw new IllegalArgumentException("Invalid DSH request ID");
        }
    }

    @Override
    public String toString() {
        return "DshGateway";
    }
}
