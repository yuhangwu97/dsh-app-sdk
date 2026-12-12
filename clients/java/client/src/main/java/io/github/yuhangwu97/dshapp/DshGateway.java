package io.github.yuhangwu97.dshapp;

import java.net.URI;
import java.net.URISyntaxException;
import java.net.http.HttpClient;
import java.time.Duration;
import java.util.Set;
import java.util.regex.Pattern;

/** Thread-safe connection pool. Supply a trusted gateway address once and a session per request. */
public final class DshGateway {
    private static final Pattern TOKEN = Pattern.compile("[a-zA-Z0-9._~+/-]+=*");
    private static final Set<String> DEMO = Set.of("demo-session", "demo-editor");
    private final String baseUrl;
    private final Duration timeout;
    private final boolean loopback;
    private final HttpClient http;

    public DshGateway(String baseUrl) {
        this(baseUrl, Duration.ofSeconds(90));
    }

    public DshGateway(String baseUrl, Duration timeout) {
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
        this.baseUrl = uri.toASCIIString().replaceFirst("/+$", "");
        this.timeout = timeout;
        this.http = HttpClient.newBuilder().connectTimeout(timeout)
                .followRedirects(HttpClient.Redirect.NEVER).build();
    }

    /** Pass the raw gateway session without the Bearer prefix. Never supply a model API key. */
    public DshClient session(String token) {
        if (token == null || !TOKEN.matcher(token).matches() || (!loopback && DEMO.contains(token))) {
            throw new IllegalArgumentException("Invalid DSH gateway session");
        }
        return new DshClient(http, baseUrl, token, timeout);
    }
}
