package io.github.yuhangwu97.dshapp;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.core.JsonParser;
import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.MapperFeature;
import com.fasterxml.jackson.databind.cfg.CoercionAction;
import com.fasterxml.jackson.databind.cfg.CoercionInputShape;
import com.fasterxml.jackson.databind.json.JsonMapper;
import com.fasterxml.jackson.databind.type.LogicalType;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.net.http.HttpTimeoutException;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.regex.Pattern;

/**
 * Synchronous JSON and Server-Sent Events (SSE) calls for one authenticated gateway session.
 * See {@link DshGateway#session}.
 */
public final class DshClient {
    private static final JsonMapper JSON = JsonMapper.builder()
            .withCoercionConfig(LogicalType.Textual, config -> config
                    .setCoercion(CoercionInputShape.Integer, CoercionAction.Fail)
                    .setCoercion(CoercionInputShape.Float, CoercionAction.Fail)
                    .setCoercion(CoercionInputShape.Boolean, CoercionAction.Fail))
            .disable(MapperFeature.ALLOW_COERCION_OF_SCALARS)
            .disable(DeserializationFeature.ACCEPT_FLOAT_AS_INT)
            .enable(JsonParser.Feature.STRICT_DUPLICATE_DETECTION)
            .enable(DeserializationFeature.FAIL_ON_NULL_FOR_PRIMITIVES)
            .enable(DeserializationFeature.FAIL_ON_TRAILING_TOKENS).build();
    private static final Pattern TOOL = Pattern.compile("[a-zA-Z][a-zA-Z0-9_]{0,63}");
    private static final Set<String> CODES = Set.of(
            "INVALID_INPUT", "UNAUTHORIZED", "DENIED", "NOT_FOUND", "METHOD_NOT_ALLOWED",
            "MEMORY_CONFLICT", "REVISION_CONFLICT", "BODY_TOO_LARGE", "UNSUPPORTED_MEDIA_TYPE",
            "INSUFFICIENT_EVIDENCE", "TENANT_BUSY", "QUOTA_EXCEEDED", "RUNTIME_FAILED",
            "INVALID_OUTPUT", "MODEL_UNAVAILABLE", "MISSING_RECEIPT", "MODEL_LIMIT",
            "DELEGATION_LIMIT", "TOOL_FAILED", "NOT_CONFIGURED", "ABORTED", "TIMEOUT");
    private static final Set<String> SYNC_STATUSES = Set.of("created", "updated", "unchanged", "removed");
    private static final ScheduledExecutorService STREAM_TIMEOUTS =
            Executors.newSingleThreadScheduledExecutor(r -> {
                Thread t = new Thread(r, "dsh-sse-timeout");
                t.setDaemon(true);
                return t;
            });

    private final HttpClient http;
    private final String baseUrl;
    private final String token;
    private final Duration timeout;
    private final String metricsToken;
    private final String requestId;

    DshClient(HttpClient http, String baseUrl, String token, Duration timeout) {
        this(http, baseUrl, token, timeout, null, null);
    }

    DshClient(HttpClient http, String baseUrl, String token, Duration timeout,
              String metricsToken, String requestId) {
        this.http = http;
        this.baseUrl = baseUrl;
        this.token = token;
        this.timeout = timeout;
        this.metricsToken = metricsToken;
        this.requestId = requestId;
    }

    /** Callback receiving validated SSE {@code status} and {@code heartbeat} progress events. */
    @FunctionalInterface
    public interface EventListener {
        void onEvent(GatewayEvent event);
    }

    public record Usage(long inputTokens, long outputTokens, long totalTokens,
                        @JsonProperty(required = true) Long cacheReadTokens) {
        public Usage {
            check(inputTokens >= 0 && outputTokens >= 0 && totalTokens >= 0
                    && totalTokens == inputTokens + outputTokens
                    && (cacheReadTokens == null || cacheReadTokens >= 0 && cacheReadTokens <= inputTokens));
        }
    }

    public record RunResult(String text, List<String> receipts, List<String> executedTools,
                            int modelCalls, @JsonProperty(required = true) Usage usage) {
        public RunResult {
            required(text);
            receipts = List.copyOf(receipts);
            executedTools = List.copyOf(executedTools);
            check(modelCalls > 0 && receipts.stream().allMatch(TOOL.asMatchPredicate())
                    && executedTools.stream().allMatch(TOOL.asMatchPredicate()));
        }
    }

    public record Passage(String id, String revision, String text) {
        public Passage { required(id); required(revision); required(text); }
    }

    public record Citation(String id, String revision) {
        public Citation { required(id); required(revision); }
    }

    public record Answer(String answer, List<Citation> citations) {
        public Answer {
            required(answer);
            citations = List.copyOf(citations);
            check(!citations.isEmpty());
        }
    }

    @JsonInclude(JsonInclude.Include.NON_NULL)
    public record Change(String op, String id, String markdown, String expectedRevision) {
        public Change {
            required(id);
            if (expectedRevision != null) required(expectedRevision);
            if ("upsert".equals(op)) required(markdown);
            else check("remove".equals(op) && markdown == null && expectedRevision != null);
        }

        public static Change create(String id, String markdown) {
            return new Change("upsert", id, markdown, null);
        }

        public static Change update(String id, String markdown, String revision) {
            return new Change("upsert", id, markdown, required(revision));
        }

        public static Change remove(String id, String revision) {
            return new Change("remove", id, null, required(revision));
        }
    }

    public record SyncRequest(
            List<Change> changes,
            boolean dryRun,
            @JsonInclude(JsonInclude.Include.NON_DEFAULT) boolean reportPartial) {
        public SyncRequest {
            changes = List.copyOf(changes);
            check(!changes.isEmpty() && changes.size() <= 100
                    && changes.stream().map(Change::id).distinct().count() == changes.size());
        }

        public SyncRequest(List<Change> changes, boolean dryRun) {
            this(changes, dryRun, false);
        }

        public static SyncRequest of(List<Change> changes, boolean dryRun) {
            return new SyncRequest(changes, dryRun, false);
        }

        public static SyncRequest withPartialReceipts(List<Change> changes, boolean dryRun) {
            return new SyncRequest(changes, dryRun, true);
        }
    }

    public record SyncResult(String id, String status, String revision) {}

    public record SyncReport(boolean dryRun, int created, int updated, int unchanged,
                             int removed, List<SyncResult> results) {
        public SyncReport {
            results = List.copyOf(results);
            int c = 0, u = 0, same = 0, r = 0;
            for (var item : results) {
                required(item.id());
                switch (item.status()) {
                    case "created" -> c++;
                    case "updated" -> u++;
                    case "unchanged" -> same++;
                    case "removed" -> r++;
                    default -> throw new IllegalArgumentException("Unknown sync status");
                }
                if ("removed".equals(item.status()) || dryRun && !"unchanged".equals(item.status())) {
                    check(item.revision() == null);
                } else {
                    required(item.revision());
                }
            }
            check(c == created && u == updated && same == unchanged && r == removed);
        }
    }

    private record Parsed<T>(T value, String requestId) {}

    /**
     * Returns an immutable view of this client that sends {@code X-Request-Id} on every request.
     * Safe to use concurrently for distinct per-request correlation IDs on the same session.
     */
    public DshClient withRequestId(String requestId) {
        DshGateway.validateRequestId(requestId);
        return new DshClient(http, baseUrl, token, timeout, metricsToken, requestId);
    }

    public RunResult run(String input) {
        return post("run", Map.of("input", required(input)), RunResult.class, null).value();
    }

    public RunResult run(String input, EventListener listener) {
        return postEvents("run", Map.of("input", required(input)), RunResult.class,
                requireListener(listener), null).value();
    }

    public RunResult chat(String thread, String input) {
        check(required(thread).length() <= 256);
        return post("chat", Map.of("thread", thread, "input", required(input)), RunResult.class, null).value();
    }

    public RunResult chat(String thread, String input, EventListener listener) {
        check(required(thread).length() <= 256);
        return postEvents("chat", Map.of("thread", thread, "input", required(input)), RunResult.class,
                requireListener(listener), null).value();
    }

    public RunResult team(String input) {
        return post("team", Map.of("input", required(input)), RunResult.class, null).value();
    }

    public RunResult team(String input, EventListener listener) {
        return postEvents("team", Map.of("input", required(input)), RunResult.class,
                requireListener(listener), null).value();
    }

    public List<Passage> search(String query, int limit) {
        check(limit >= 1 && limit <= 50);
        var parsed = post("search", Map.of("query", required(query), "limit", limit), Passage[].class, null);
        return validatePassages(parsed, limit);
    }

    public List<Passage> search(String query, int limit, EventListener listener) {
        check(limit >= 1 && limit <= 50);
        var parsed = postEvents("search", Map.of("query", required(query), "limit", limit), Passage[].class,
                requireListener(listener), null);
        return validatePassages(parsed, limit);
    }

    public Answer ask(String query, String question) {
        return post("ask", Map.of("query", required(query), "question", required(question)), Answer.class, null).value();
    }

    public Answer ask(String query, String question, EventListener listener) {
        return postEvents("ask", Map.of("query", required(query), "question", required(question)), Answer.class,
                requireListener(listener), null).value();
    }

    /** Set dryRun to true to preview. Writes require an authorized editor session. */
    public SyncReport sync(List<Change> changes, boolean dryRun) {
        return sync(new SyncRequest(changes, dryRun, false));
    }

    /** Streaming variant of {@link #sync(List, boolean)}. */
    public SyncReport sync(List<Change> changes, boolean dryRun, EventListener listener) {
        return sync(new SyncRequest(changes, dryRun, false), listener);
    }

    /** Execute a typed {@link SyncRequest}, optionally enabling {@code reportPartial} conflict receipts. */
    public SyncReport sync(SyncRequest request) {
        check(request != null);
        var parsed = post("sync", request, SyncReport.class, request);
        return validateSyncReport(request, parsed);
    }

    /** Streaming variant of {@link #sync(SyncRequest)}. */
    public SyncReport sync(SyncRequest request, EventListener listener) {
        check(request != null);
        var parsed = postEvents("sync", request, SyncReport.class, requireListener(listener), request);
        return validateSyncReport(request, parsed);
    }

    /** Liveness probe calling {@code GET /healthz}. Returns {@code true} on 200 ok, {@code false} on 503 unhealthy. */
    public boolean healthz() {
        return probeHealth(http, baseUrl, timeout, "/healthz", "ok", "unhealthy", requestId);
    }

    /** Readiness probe calling {@code GET /readyz}. Returns {@code true} on 200 ready, {@code false} on 503 not_ready. */
    public boolean readyz() {
        return probeHealth(http, baseUrl, timeout, "/readyz", "ready", "not_ready", requestId);
    }

    /** Scrapes Prometheus exposition text from {@code GET /metrics}, using the gateway's default metrics token if configured. */
    public String metrics() {
        return fetchMetrics(http, baseUrl, timeout, metricsToken, requestId);
    }

    /** Scrapes Prometheus exposition text from {@code GET /metrics} with an explicit Bearer token (or {@code null}). */
    public String metrics(String bearerToken) {
        if (bearerToken != null) DshGateway.validateBearerToken(bearerToken);
        return fetchMetrics(http, baseUrl, timeout, bearerToken, requestId);
    }

    @Override
    public String toString() {
        return "DshClient";
    }

    private static List<Passage> validatePassages(Parsed<Passage[]> parsed, int limit) {
        var hits = parsed.value();
        if (hits.length > limit || Arrays.asList(hits).contains(null)) throw invalid(200, parsed.requestId());
        return List.of(hits);
    }

    private static SyncReport validateSyncReport(SyncRequest request, Parsed<SyncReport> parsed) {
        var report = parsed.value();
        var batch = request.changes();
        if (report.dryRun() != request.dryRun() || report.results().size() != batch.size()) {
            throw invalid(200, parsed.requestId());
        }
        for (int i = 0; i < batch.size(); i++) {
            var result = report.results().get(i);
            var change = batch.get(i);
            if (!change.id().equals(result.id())
                    || "remove".equals(change.op()) != "removed".equals(result.status())) {
                throw invalid(200, parsed.requestId());
            }
        }
        return report;
    }

    private <T> Parsed<T> post(String route, Object data, Class<T> type, SyncRequest syncContext) {
        var request = buildPostRequest(route, data, "application/json");
        var response = sendBytes(http, request, timeout);
        int status = response.statusCode();
        String respRequestId = extractRequestId(response);
        if (status >= 300 && status < 400) throw new DshException(status, "REDIRECT_REFUSED", respRequestId);
        if (!hasSingleMediaType(response, "application/json")) {
            throw invalid(status, respRequestId);
        }
        if (status != 200) {
            throw parseError(status, response.body(), respRequestId, syncContext);
        }
        try {
            T value = JSON.readValue(response.body(), type);
            if (value == null) throw invalid(status, respRequestId);
            return new Parsed<>(value, respRequestId);
        } catch (IOException | IllegalArgumentException e) {
            // Do not propagate parser errors that might include private response data.
            throw invalid(status, respRequestId);
        }
    }

    private <T> Parsed<T> postEvents(String route, Object data, Class<T> type,
                                     EventListener listener, SyncRequest syncContext) {
        var request = buildPostRequest(route, data, "text/event-stream");
        long deadlineNanos = System.nanoTime() + timeout.toNanos();
        HttpResponse<InputStream> response = sendStream(http, request, timeout);
        int status = response.statusCode();
        String respRequestId = extractRequestId(response);
        InputStream stream = response.body();
        AtomicBoolean timedOut = new AtomicBoolean(false);
        ScheduledFuture<?> timer = null;
        try {
            if (status >= 300 && status < 400) {
                throw new DshException(status, "REDIRECT_REFUSED", respRequestId);
            }
            long remainingNanos = deadlineNanos - System.nanoTime();
            if (remainingNanos <= 0) {
                throw new DshException(status, "TIMEOUT", respRequestId);
            }
            timer = STREAM_TIMEOUTS.schedule(() -> {
                timedOut.set(true);
                try {
                    stream.close();
                } catch (IOException ignored) {
                }
            }, remainingNanos, TimeUnit.NANOSECONDS);

            if (status != 200) {
                if (!hasSingleMediaType(response, "application/json")) {
                    throw invalid(status, respRequestId);
                }
                byte[] errorBody = readBoundedBytes(stream, status, respRequestId, timedOut);
                throw parseError(status, errorBody, respRequestId, syncContext);
            }
            if (!hasSingleMediaType(response, "text/event-stream")) {
                throw invalid(status, respRequestId);
            }
            T result = readEventStream(stream, type, listener, respRequestId, syncContext, timedOut, deadlineNanos);
            return new Parsed<>(result, respRequestId);
        } finally {
            if (timer != null) timer.cancel(false);
            try {
                stream.close();
            } catch (IOException ignored) {
            }
        }
    }

    private <T> T readEventStream(InputStream stream, Class<T> type, EventListener listener,
                                  String respRequestId, SyncRequest syncContext,
                                  AtomicBoolean timedOut, long deadlineNanos) {
        var reader = new LimitedLineReader(stream, LimitedBody.MAX_BYTES, respRequestId);
        String eventName = "";
        var data = new StringBuilder();
        boolean firstLine = true;
        try {
            while (true) {
                if (timedOut.get() || System.nanoTime() >= deadlineNanos) {
                    throw new DshException(200, "TIMEOUT", respRequestId);
                }
                String line = reader.readLine();
                if (line == null) {
                    if (timedOut.get() || System.nanoTime() >= deadlineNanos) {
                        throw new DshException(200, "TIMEOUT", respRequestId);
                    }
                    throw new DshException(200, "INCOMPLETE_STREAM", respRequestId);
                }
                if (firstLine) {
                    if (line.startsWith("\uFEFF")) {
                        line = line.substring(1);
                    }
                    firstLine = false;
                }
                if (!line.isEmpty()) {
                    if (line.charAt(0) == ':') {
                        continue; // SSE comment
                    }
                    int colon = line.indexOf(':');
                    String field;
                    String value;
                    if (colon < 0) {
                        field = line;
                        value = "";
                    } else {
                        field = line.substring(0, colon);
                        value = line.substring(colon + 1);
                        if (!value.isEmpty() && value.charAt(0) == ' ') {
                            value = value.substring(1);
                        }
                    }
                    if ("event".equals(field)) {
                        eventName = value;
                    } else if ("data".equals(field)) {
                        data.append(value).append('\n');
                    }
                    continue;
                }
                if (eventName.isEmpty() && data.length() == 0) {
                    continue; // keep-alive or comment block
                }
                byte[] payload = data.toString().getBytes(StandardCharsets.UTF_8);
                switch (eventName) {
                    case "status" -> {
                        validateStatusEvent(payload, respRequestId);
                        listener.onEvent(GatewayEvent.status("processing"));
                    }
                    case "heartbeat" -> {
                        validateHeartbeatEvent(payload, respRequestId);
                        listener.onEvent(GatewayEvent.heartbeat());
                    }
                    case "response" -> {
                        try {
                            T value = JSON.readValue(payload, type);
                            if (value == null) throw invalid(200, respRequestId);
                            return value;
                        } catch (IOException | IllegalArgumentException e) {
                            throw invalid(200, respRequestId);
                        }
                    }
                    case "error" -> throw parseError(200, payload, respRequestId, syncContext);
                    default -> throw invalid(200, respRequestId);
                }
                eventName = "";
                data.setLength(0);
            }
        } catch (DshException e) {
            throw e;
        } catch (CharacterCodingException e) {
            throw invalid(200, respRequestId);
        } catch (IOException e) {
            if (timedOut.get() || System.nanoTime() >= deadlineNanos) {
                throw new DshException(200, "TIMEOUT", respRequestId);
            }
            if (Thread.currentThread().isInterrupted()) {
                throw new DshException(200, "INTERRUPTED", respRequestId);
            }
            throw new DshException(200, "TRANSPORT_ERROR", respRequestId);
        }
    }

    private static void validateStatusEvent(byte[] payload, String requestId) {
        try {
            JsonNode node = JSON.readTree(payload);
            if (!node.isObject() || node.size() != 1
                    || !node.path("status").isTextual()
                    || !"processing".equals(node.path("status").asText())) {
                throw invalid(200, requestId);
            }
        } catch (IOException e) {
            throw invalid(200, requestId);
        }
    }

    private static void validateHeartbeatEvent(byte[] payload, String requestId) {
        try {
            JsonNode node = JSON.readTree(payload);
            if (!node.isObject() || !node.isEmpty()) {
                throw invalid(200, requestId);
            }
        } catch (IOException e) {
            throw invalid(200, requestId);
        }
    }

    private HttpRequest buildPostRequest(String route, Object data, String accept) {
        byte[] body;
        try {
            body = JSON.writeValueAsBytes(data);
        } catch (IOException e) {
            throw new IllegalArgumentException("Invalid DSH request");
        }
        var builder = HttpRequest.newBuilder(URI.create(baseUrl + "/v1/" + route))
                .timeout(timeout)
                .header("Authorization", "Bearer " + token)
                .header("Content-Type", "application/json")
                .header("Accept", accept)
                .POST(HttpRequest.BodyPublishers.ofByteArray(body));
        if (requestId != null) {
            builder.header("X-Request-Id", requestId);
        }
        return builder.build();
    }

    static boolean probeHealth(HttpClient http, String baseUrl, Duration timeout,
                               String path, String okStatus, String unhealthyStatus, String requestId) {
        var builder = HttpRequest.newBuilder(URI.create(baseUrl + path))
                .timeout(timeout)
                .header("Accept", "application/json")
                .GET();
        if (requestId != null) {
            builder.header("X-Request-Id", requestId);
        }
        var response = sendBytes(http, builder.build(), timeout);
        int status = response.statusCode();
        String respRequestId = extractRequestId(response);
        if (status >= 300 && status < 400) throw new DshException(status, "REDIRECT_REFUSED", respRequestId);
        if (!hasSingleMediaType(response, "application/json")) {
            throw invalid(status, respRequestId);
        }
        if (status == 200) {
            JsonNode node = parseJsonObject(response.body(), status, respRequestId);
            if (node.size() == 1 && node.path("status").isTextual()
                    && okStatus.equals(node.path("status").asText())) {
                return true;
            }
            throw invalid(status, respRequestId);
        }
        if (status == 503) {
            JsonNode node = parseJsonObject(response.body(), status, respRequestId);
            if (node.size() == 1 && node.path("status").isTextual()
                    && unhealthyStatus.equals(node.path("status").asText())) {
                return false;
            }
            throw parseError(status, response.body(), respRequestId, null);
        }
        throw parseError(status, response.body(), respRequestId, null);
    }

    static String fetchMetrics(HttpClient http, String baseUrl, Duration timeout,
                               String bearerToken, String requestId) {
        var builder = HttpRequest.newBuilder(URI.create(baseUrl + "/metrics"))
                .timeout(timeout)
                .header("Accept", "text/plain; version=0.0.4, text/plain")
                .GET();
        if (bearerToken != null) {
            builder.header("Authorization", "Bearer " + bearerToken);
        }
        if (requestId != null) {
            builder.header("X-Request-Id", requestId);
        }
        var response = sendBytes(http, builder.build(), timeout);
        int status = response.statusCode();
        String respRequestId = extractRequestId(response);
        if (status >= 300 && status < 400) throw new DshException(status, "REDIRECT_REFUSED", respRequestId);
        if (status == 200) {
            if (!hasSingleMediaType(response, "text/plain")) {
                throw invalid(status, respRequestId);
            }
            try {
                return decodeUtf8Strict(response.body());
            } catch (CharacterCodingException e) {
                throw invalid(status, respRequestId);
            }
        }
        if (!hasSingleMediaType(response, "application/json")) {
            throw invalid(status, respRequestId);
        }
        throw parseError(status, response.body(), respRequestId, null);
    }

    private static JsonNode parseJsonObject(byte[] body, int status, String requestId) {
        try {
            JsonNode node = JSON.readTree(body);
            if (node == null || !node.isObject()) throw invalid(status, requestId);
            return node;
        } catch (IOException e) {
            throw invalid(status, requestId);
        }
    }

    private static DshException parseError(int status, byte[] body, String requestId, SyncRequest syncContext) {
        try {
            JsonNode root = JSON.readTree(body);
            JsonNode errorNode = root.path("error");
            if (!errorNode.isObject()) return invalid(status, requestId);
            JsonNode codeNode = errorNode.get("code");
            if (codeNode == null || !codeNode.isTextual()) return invalid(status, requestId);
            String code = codeNode.asText();
            if (!CODES.contains(code)) return invalid(status, requestId);

            JsonNode completedNode = errorNode.get("completed");
            if (completedNode != null && !completedNode.isNull()) {
                if (!"REVISION_CONFLICT".equals(code) || !completedNode.isArray()) {
                    return invalid(status, requestId);
                }
                List<SyncResult> completed = parseCompletedReceipts(completedNode, syncContext);
                if (completed == null) return invalid(status, requestId);
                return new DshException(status, code, requestId, completed);
            }
            return new DshException(status, code, requestId);
        } catch (IOException | IllegalArgumentException e) {
            return invalid(status, requestId);
        }
    }

    private static List<SyncResult> parseCompletedReceipts(JsonNode arrayNode, SyncRequest syncContext) {
        try {
            SyncResult[] items = JSON.treeToValue(arrayNode, SyncResult[].class);
            if (items == null || Arrays.asList(items).contains(null)) return null;
            if (syncContext != null) {
                var batch = syncContext.changes();
                if (items.length >= batch.size()) return null;
                for (int i = 0; i < items.length; i++) {
                    var item = items[i];
                    var change = batch.get(i);
                    if (item.id() == null || item.id().isBlank()
                            || item.status() == null || !SYNC_STATUSES.contains(item.status())
                            || !change.id().equals(item.id())
                            || "remove".equals(change.op()) != "removed".equals(item.status())) {
                        return null;
                    }
                    if ("removed".equals(item.status()) || (syncContext.dryRun() && !"unchanged".equals(item.status()))) {
                        if (item.revision() != null) return null;
                    } else if (item.revision() == null || item.revision().isBlank()) {
                        return null;
                    }
                }
            } else {
                for (var item : items) {
                    if (item.id() == null || item.id().isBlank()
                            || item.status() == null || !SYNC_STATUSES.contains(item.status())) {
                        return null;
                    }
                    if ("removed".equals(item.status()) && item.revision() != null) return null;
                    if (item.revision() != null && item.revision().isBlank()) return null;
                }
            }
            return List.of(items);
        } catch (IOException e) {
            return null;
        }
    }

    private static byte[] readBoundedBytes(InputStream in, int status, String requestId, AtomicBoolean timedOut) {
        var out = new ByteArrayOutputStream();
        byte[] buf = new byte[4096];
        int total = 0;
        try {
            int n;
            while ((n = in.read(buf)) != -1) {
                total += n;
                if (total > LimitedBody.MAX_BYTES) {
                    throw new DshException(status, "RESPONSE_TOO_LARGE", requestId);
                }
                out.write(buf, 0, n);
            }
            return out.toByteArray();
        } catch (DshException e) {
            throw e;
        } catch (IOException e) {
            if (timedOut.get()) throw new DshException(status, "TIMEOUT", requestId);
            if (Thread.currentThread().isInterrupted()) throw new DshException(status, "INTERRUPTED", requestId);
            throw new DshException(status, "TRANSPORT_ERROR", requestId);
        }
    }

    private static HttpResponse<byte[]> sendBytes(HttpClient http, HttpRequest request, Duration timeout) {
        var pending = http.sendAsync(request, LimitedBody::new);
        try {
            return pending.get(timeout.toNanos(), TimeUnit.NANOSECONDS);
        } catch (InterruptedException e) {
            pending.cancel(true);
            Thread.currentThread().interrupt();
            throw new DshException(0, "INTERRUPTED");
        } catch (TimeoutException e) {
            pending.cancel(true);
            throw new DshException(0, "TIMEOUT");
        } catch (ExecutionException e) {
            if (e.getCause() instanceof DshException safe) throw safe;
            if (e.getCause() instanceof HttpTimeoutException) throw new DshException(0, "TIMEOUT");
            throw new DshException(0, "TRANSPORT_ERROR");
        }
    }

    private static HttpResponse<InputStream> sendStream(HttpClient http, HttpRequest request, Duration timeout) {
        var pending = http.sendAsync(request, HttpResponse.BodyHandlers.ofInputStream());
        try {
            return pending.get(timeout.toNanos(), TimeUnit.NANOSECONDS);
        } catch (InterruptedException e) {
            pending.cancel(true);
            Thread.currentThread().interrupt();
            throw new DshException(0, "INTERRUPTED");
        } catch (TimeoutException e) {
            pending.cancel(true);
            throw new DshException(0, "TIMEOUT");
        } catch (ExecutionException e) {
            if (e.getCause() instanceof DshException safe) throw safe;
            if (e.getCause() instanceof HttpTimeoutException) throw new DshException(0, "TIMEOUT");
            throw new DshException(0, "TRANSPORT_ERROR");
        }
    }

    private static boolean hasSingleMediaType(HttpResponse<?> response, String expected) {
        var content = response.headers().allValues("Content-Type");
        return content.size() == 1 && expected.equalsIgnoreCase(content.get(0).split(";", 2)[0].trim());
    }

    private static String extractRequestId(HttpResponse<?> response) {
        var values = response.headers().allValues("X-Request-Id");
        if (values.size() != 1) return null;
        return sanitizeRequestId(values.get(0));
    }

    static String sanitizeRequestId(String raw) {
        if (raw == null || !DshGateway.REQUEST_ID.matcher(raw).matches()) return null;
        return raw;
    }

    private static String decodeUtf8Strict(byte[] bytes) throws CharacterCodingException {
        return StandardCharsets.UTF_8.newDecoder()
                .onMalformedInput(CodingErrorAction.REPORT)
                .onUnmappableCharacter(CodingErrorAction.REPORT)
                .decode(ByteBuffer.wrap(bytes))
                .toString();
    }

    private static EventListener requireListener(EventListener listener) {
        check(listener != null);
        return listener;
    }

    private static String required(String s) {
        check(s != null && !s.isBlank());
        return s;
    }

    private static void check(boolean ok) {
        if (!ok) throw new IllegalArgumentException("Invalid DSH field");
    }

    private static DshException invalid(int status, String requestId) {
        return new DshException(status, "INVALID_RESPONSE", requestId);
    }

    /**
     * Incremental UTF-8 line reader enforcing a strict total byte cap across the SSE stream.
     * Supports LF, CRLF, and bare CR endings without reading ahead past flushed frames.
     */
    private static final class LimitedLineReader {
        private final InputStream in;
        private final String requestId;
        private final byte[] buf = new byte[4096];
        private int pos;
        private int len;
        private int remaining;
        private boolean skipNextLf;

        LimitedLineReader(InputStream in, int maxBytes, String requestId) {
            this.in = in;
            this.remaining = maxBytes;
            this.requestId = requestId;
        }

        String readLine() throws IOException {
            var lineBytes = new ByteArrayOutputStream(128);
            boolean sawAny = false;
            while (true) {
                int b = readByte();
                if (b == -1) {
                    if (!sawAny) return null;
                    return decodeUtf8Strict(lineBytes.toByteArray());
                }
                if (skipNextLf) {
                    skipNextLf = false;
                    if (b == '\n') {
                        continue;
                    }
                }
                sawAny = true;
                if (b == '\n') {
                    return decodeUtf8Strict(lineBytes.toByteArray());
                }
                if (b == '\r') {
                    skipNextLf = true;
                    return decodeUtf8Strict(lineBytes.toByteArray());
                }
                lineBytes.write(b);
            }
        }

        private int readByte() throws IOException {
            if (pos >= len) {
                len = in.read(buf);
                pos = 0;
                if (len <= 0) return -1;
            }
            if (--remaining < 0) {
                throw new DshException(200, "RESPONSE_TOO_LARGE", requestId);
            }
            return buf[pos++] & 0xFF;
        }
    }
}
