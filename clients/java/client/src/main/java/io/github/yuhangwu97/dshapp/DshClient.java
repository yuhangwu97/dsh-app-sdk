package io.github.yuhangwu97.dshapp;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.core.JsonParser;
import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.MapperFeature;
import com.fasterxml.jackson.databind.cfg.CoercionAction;
import com.fasterxml.jackson.databind.cfg.CoercionInputShape;
import com.fasterxml.jackson.databind.json.JsonMapper;
import com.fasterxml.jackson.databind.type.LogicalType;

import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.net.http.HttpTimeoutException;
import java.time.Duration;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.regex.Pattern;

/** Synchronous JSON calls for one authenticated gateway session. See {@link DshGateway#session}. */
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
            "MEMORY_CONFLICT", "BODY_TOO_LARGE", "UNSUPPORTED_MEDIA_TYPE", "INSUFFICIENT_EVIDENCE",
            "TENANT_BUSY", "QUOTA_EXCEEDED", "RUNTIME_FAILED", "INVALID_OUTPUT", "MODEL_UNAVAILABLE",
            "MISSING_RECEIPT", "MODEL_LIMIT", "DELEGATION_LIMIT", "TOOL_FAILED", "NOT_CONFIGURED",
            "ABORTED", "TIMEOUT");

    private final HttpClient http;
    private final String baseUrl;
    private final String token;
    private final Duration timeout;

    DshClient(HttpClient http, String baseUrl, String token, Duration timeout) {
        this.http = http;
        this.baseUrl = baseUrl;
        this.token = token;
        this.timeout = timeout;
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

    public RunResult run(String input) {
        return post("run", Map.of("input", required(input)), RunResult.class);
    }

    public RunResult chat(String thread, String input) {
        check(required(thread).length() <= 256);
        return post("chat", Map.of("thread", thread, "input", required(input)), RunResult.class);
    }

    public RunResult team(String input) {
        return post("team", Map.of("input", required(input)), RunResult.class);
    }

    public List<Passage> search(String query, int limit) {
        check(limit >= 1 && limit <= 50);
        var hits = post("search", Map.of("query", required(query), "limit", limit), Passage[].class);
        if (hits.length > limit || Arrays.asList(hits).contains(null)) throw invalid(200);
        return List.of(hits);
    }

    public Answer ask(String query, String question) {
        return post("ask", Map.of("query", required(query), "question", required(question)), Answer.class);
    }

    /** Set dryRun to true to preview. Writes require an authorized editor session. */
    public SyncReport sync(List<Change> changes, boolean dryRun) {
        var batch = List.copyOf(changes);
        check(!batch.isEmpty() && batch.size() <= 100
                && batch.stream().map(Change::id).distinct().count() == batch.size());
        var report = post("sync", Map.of("changes", batch, "dryRun", dryRun), SyncReport.class);
        if (report.dryRun() != dryRun || report.results().size() != batch.size()) throw invalid(200);
        for (int i = 0; i < batch.size(); i++) {
            var result = report.results().get(i);
            var request = batch.get(i);
            if (!request.id().equals(result.id())
                    || "remove".equals(request.op()) != "removed".equals(result.status())) throw invalid(200);
        }
        return report;
    }

    private <T> T post(String route, Object data, Class<T> type) {
        byte[] body;
        try {
            body = JSON.writeValueAsBytes(data);
        } catch (IOException e) {
            throw new IllegalArgumentException("Invalid DSH request");
        }
        var request = HttpRequest.newBuilder(URI.create(baseUrl + "/v1/" + route))
                .timeout(timeout)
                .header("Authorization", "Bearer " + token)
                .header("Content-Type", "application/json")
                .header("Accept", "application/json")
                .POST(HttpRequest.BodyPublishers.ofByteArray(body)).build();
        var response = send(request);
        int status = response.statusCode();
        if (status >= 300 && status < 400) throw new DshException(status, "REDIRECT_REFUSED");
        var content = response.headers().allValues("Content-Type");
        if (content.size() != 1 || !"application/json".equalsIgnoreCase(content.get(0).split(";", 2)[0].trim())) {
            throw invalid(status);
        }
        try {
            if (status != 200) {
                String code = JSON.readTree(response.body()).path("error").path("code").asText("");
                throw CODES.contains(code) ? new DshException(status, code) : invalid(status);
            }
            T value = JSON.readValue(response.body(), type);
            if (value == null) throw invalid(status);
            return value;
        } catch (IOException e) {
            // Do not propagate parser errors that might include private response data.
            throw invalid(status);
        }
    }

    private HttpResponse<byte[]> send(HttpRequest request) {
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

    private static String required(String s) {
        check(s != null && !s.isBlank());
        return s;
    }

    private static void check(boolean ok) {
        if (!ok) throw new IllegalArgumentException("Invalid DSH field");
    }

    private static DshException invalid(int status) {
        return new DshException(status, "INVALID_RESPONSE");
    }
}
