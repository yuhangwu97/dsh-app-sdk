package io.github.yuhangwu97.dshapp;

import com.fasterxml.jackson.databind.json.JsonMapper;
import com.sun.net.httpserver.HttpServer;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.List;
import java.util.concurrent.ConcurrentLinkedQueue;

import static org.junit.jupiter.api.Assertions.*;

class DshClientOpsAndSyncTest {
    private record RecordedRequest(String method, String path, String authorization, String requestId, String body) {}
    private record QueuedReply(int status, String contentType, String requestId, String body) {}

    private final ConcurrentLinkedQueue<RecordedRequest> requests = new ConcurrentLinkedQueue<>();
    private final ConcurrentLinkedQueue<QueuedReply> replies = new ConcurrentLinkedQueue<>();
    private final JsonMapper json = new JsonMapper();
    private HttpServer server;
    private String base;
    private DshGateway gateway;
    private DshClient client;

    @BeforeEach void start() throws IOException {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/", exchange -> {
            try (exchange) {
                requests.add(new RecordedRequest(
                        exchange.getRequestMethod(),
                        exchange.getRequestURI().toString(),
                        exchange.getRequestHeaders().getFirst("Authorization"),
                        exchange.getRequestHeaders().getFirst("X-Request-Id"),
                        new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8)));
                var reply = replies.remove();
                exchange.getResponseHeaders().set("Content-Type", reply.contentType());
                if (reply.requestId() != null) {
                    exchange.getResponseHeaders().set("X-Request-Id", reply.requestId());
                }
                exchange.sendResponseHeaders(reply.status(), 0);
                exchange.getResponseBody().write(reply.body().getBytes(StandardCharsets.UTF_8));
            }
        });
        server.start();
        base = "http://127.0.0.1:" + server.getAddress().getPort();
        gateway = new DshGateway(base);
        client = gateway.session("editor-session");
    }

    @AfterEach void stop() {
        server.stop(0);
    }

    @Test void syncReportPartialParses409CompletedReceiptsAndValidatesPrefix() throws Exception {
        var batch = List.of(
                DshClient.Change.create("doc-1", "Alpha"),
                DshClient.Change.remove("doc-2", "r2"),
                DshClient.Change.update("doc-3", "Gamma", "stale-rev"));
        var req = DshClient.SyncRequest.withPartialReceipts(batch, false);

        replies.add(new QueuedReply(409, "application/json; charset=utf-8", "req-conflict-1", """
                {"error":{"code":"REVISION_CONFLICT",
                  "completed":[
                    {"id":"doc-1","status":"created","revision":"r1"},
                    {"id":"doc-2","status":"removed"}
                  ]}}
                """));

        var ex = assertThrows(DshException.class, () -> client.sync(req));
        assertEquals(409, ex.status());
        assertEquals("REVISION_CONFLICT", ex.code());
        assertEquals("req-conflict-1", ex.requestId());
        assertEquals(List.of(
                new DshClient.SyncResult("doc-1", "created", "r1"),
                new DshClient.SyncResult("doc-2", "removed", null)), ex.completed());
        assertThrows(UnsupportedOperationException.class, () -> ex.completed().clear());

        var sent = requests.remove();
        assertEquals("POST", sent.method());
        assertEquals("/v1/sync", sent.path());
        assertTrue(json.readTree(sent.body()).get("reportPartial").asBoolean());

        // Empty completed array when conflict happens on item 0.
        replies.add(new QueuedReply(409, "application/json", "req-conflict-0",
                "{\"error\":{\"code\":\"REVISION_CONFLICT\",\"completed\":[]}}"));
        var zeroEx = assertThrows(DshException.class, () -> client.sync(req));
        assertEquals("REVISION_CONFLICT", zeroEx.code());
        assertTrue(zeroEx.completed().isEmpty());

        // Preflight conflict with no completed field.
        replies.add(new QueuedReply(409, "application/json", null,
                "{\"error\":{\"code\":\"REVISION_CONFLICT\"}}"));
        var preflightEx = assertThrows(DshException.class, () -> client.sync(req));
        assertEquals("REVISION_CONFLICT", preflightEx.code());
        assertTrue(preflightEx.completed().isEmpty());

        // Reject malformed partial receipts (wrong id order or invalid revision).
        replies.add(new QueuedReply(409, "application/json", "bad-order",
                "{\"error\":{\"code\":\"REVISION_CONFLICT\",\"completed\":[{\"id\":\"wrong\",\"status\":\"created\",\"revision\":\"r1\"}]}}"));
        assertEquals("INVALID_RESPONSE", assertThrows(DshException.class, () -> client.sync(req)).code());

        // Default SyncRequest omits reportPartial for wire compatibility.
        replies.add(new QueuedReply(200, "application/json", null, """
                {"dryRun":false,"created":1,"updated":0,"unchanged":0,"removed":0,
                 "results":[{"id":"doc-1","status":"created","revision":"r1"}]}
                """));
        client.sync(new DshClient.SyncRequest(List.of(DshClient.Change.create("doc-1", "Alpha")), false));
        var plainReq = requests.remove();
        while (!"/v1/sync".equals(plainReq.path()) || plainReq.body().contains("reportPartial")) {
            plainReq = requests.remove();
        }
        assertFalse(json.readTree(plainReq.body()).has("reportPartial"));
    }

    @Test void healthzAndReadyzHandle200And503AndGatewayErrors() {
        replies.add(new QueuedReply(200, "application/json; charset=utf-8", "h-ok", "{\"status\":\"ok\"}"));
        replies.add(new QueuedReply(503, "application/json; charset=utf-8", "h-bad", "{\"status\":\"unhealthy\"}"));
        replies.add(new QueuedReply(200, "application/json; charset=utf-8", "r-ok", "{\"status\":\"ready\"}"));
        replies.add(new QueuedReply(503, "application/json; charset=utf-8", "r-bad", "{\"status\":\"not_ready\"}"));
        replies.add(new QueuedReply(404, "application/json; charset=utf-8", "h-404", "{\"error\":{\"code\":\"NOT_FOUND\"}}"));
        replies.add(new QueuedReply(503, "application/json; charset=utf-8", "r-503", "{\"error\":{\"code\":\"NOT_CONFIGURED\"}}"));

        assertTrue(gateway.healthz());
        assertFalse(client.healthz());
        assertTrue(gateway.readyz("ready-check-1"));
        assertFalse(client.readyz());

        var notFound = assertThrows(DshException.class, gateway::healthz);
        assertEquals(404, notFound.status());
        assertEquals("NOT_FOUND", notFound.code());
        assertEquals("h-404", notFound.requestId());

        var notConfigured = assertThrows(DshException.class, gateway::readyz);
        assertEquals(503, notConfigured.status());
        assertEquals("NOT_CONFIGURED", notConfigured.code());
        assertEquals("r-503", notConfigured.requestId());

        var first = requests.remove();
        assertEquals("GET", first.method());
        assertEquals("/healthz", first.path());
        assertNull(first.authorization());

        requests.remove(); // client.healthz
        var readyReq = requests.remove();
        assertEquals("GET", readyReq.method());
        assertEquals("/readyz", readyReq.path());
        assertEquals("ready-check-1", readyReq.requestId());
        assertNull(readyReq.authorization());
    }

    @Test void metricsSupportsOpenAndBearerAuthAnd401And403() {
        String prom = "# TYPE dsh_requests_total counter\ndsh_requests_total 42\n";
        replies.add(new QueuedReply(200, "text/plain; version=0.0.4; charset=utf-8", "m-1", prom));
        replies.add(new QueuedReply(200, "text/plain; version=0.0.4; charset=utf-8", "m-2", prom));
        replies.add(new QueuedReply(401, "application/json; charset=utf-8", "m-401", "{\"error\":{\"code\":\"UNAUTHORIZED\"}}"));
        replies.add(new QueuedReply(403, "application/json; charset=utf-8", "m-403", "{\"error\":{\"code\":\"DENIED\"}}"));

        assertEquals(prom, gateway.metrics());
        assertEquals(prom, client.metrics("prom-secret-123"));

        var unauth = assertThrows(DshException.class, gateway::metrics);
        assertEquals(401, unauth.status());
        assertEquals("UNAUTHORIZED", unauth.code());
        assertEquals("m-401", unauth.requestId());

        var denied = assertThrows(DshException.class, () -> gateway.metrics("wrong-token"));
        assertEquals(403, denied.status());
        assertEquals("DENIED", denied.code());
        assertEquals("m-403", denied.requestId());

        var openReq = requests.remove();
        assertEquals("GET", openReq.method());
        assertEquals("/metrics", openReq.path());
        assertNull(openReq.authorization());

        var authReq = requests.remove();
        assertEquals("Bearer prom-secret-123", authReq.authorization());

        // Configured default metricsToken on DshGateway is sent and redacted from toString().
        var authedGateway = new DshGateway(base, Duration.ofSeconds(10), "default-prom-token");
        assertFalse(authedGateway.toString().contains("default-prom-token"));
        replies.add(new QueuedReply(200, "text/plain; charset=utf-8", null, prom));
        assertEquals(prom, authedGateway.metrics());
        // Skip the two error requests queued earlier.
        requests.remove();
        requests.remove();
        assertEquals("Bearer default-prom-token", requests.remove().authorization());

        assertThrows(IllegalArgumentException.class, () -> gateway.metrics("bad token\n"));
    }

    @Test void propagatesRequestIdAndSanitizesUntrustedResponseRequestIds() {
        replies.add(new QueuedReply(403, "application/json", "trace-abc:1/2", "{\"error\":{\"code\":\"DENIED\"}}"));
        replies.add(new QueuedReply(403, "application/json", "unsafe header value", "{\"error\":{\"code\":\"DENIED\"}}"));

        var traced = client.withRequestId("trace-abc:1/2");
        var ex1 = assertThrows(DshException.class, () -> traced.run("hello"));
        assertEquals("trace-abc:1/2", ex1.requestId());
        assertEquals("trace-abc:1/2", requests.remove().requestId());

        // Original client remains unchanged without X-Request-Id, and unsafe response header is sanitized to null.
        var ex2 = assertThrows(DshException.class, () -> client.run("hello"));
        assertNull(ex2.requestId());
        assertNull(requests.remove().requestId());

        assertThrows(IllegalArgumentException.class, () -> client.withRequestId(""));
        assertThrows(IllegalArgumentException.class, () -> client.withRequestId("bad id with space"));
        assertThrows(IllegalArgumentException.class, () -> client.withRequestId("x".repeat(129)));
    }
}
