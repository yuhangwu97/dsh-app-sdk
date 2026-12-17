package io.github.yuhangwu97.dshapp;

import com.sun.net.httpserver.HttpServer;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

import static org.junit.jupiter.api.Assertions.*;

class DshClientEventsTest {
    private static final String RUN = """
            {"text":"ok","receipts":["order"],"executedTools":["order"],"modelCalls":2,
             "usage":{"inputTokens":4,"outputTokens":3,"totalTokens":7,"cacheReadTokens":null}}
            """;

    private HttpServer server;
    private String base;
    private DshClient client;

    @BeforeEach void start() throws IOException {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.start();
        base = "http://127.0.0.1:" + server.getAddress().getPort() + "/api";
        client = new DshGateway(base).session("session-sse");
    }

    @AfterEach void stop() {
        server.stop(0);
    }

    @Test void streamsStatusAndHeartbeatIncrementallyBeforeResponse() {
        var statusReceived = new CountDownLatch(1);
        var seenAccept = new AtomicReference<String>();
        server.createContext("/api/v1/run", exchange -> {
            try (exchange) {
                exchange.getRequestBody().readAllBytes();
                seenAccept.set(exchange.getRequestHeaders().getFirst("Accept"));
                exchange.getResponseHeaders().set("Content-Type", "text/event-stream; charset=utf-8");
                exchange.getResponseHeaders().set("X-Request-Id", "sse-req-1");
                exchange.sendResponseHeaders(200, 0);
                OutputStream out = exchange.getResponseBody();
                out.write("\uFEFF: keep-alive comment\r\nevent: status\r\ndata: {\"status\":\"processing\"}\r\n\r\n"
                        .getBytes(StandardCharsets.UTF_8));
                out.flush();
                // Proves the client delivers the status event incrementally before the stream finishes.
                assertTrue(statusReceived.await(5, TimeUnit.SECONDS));
                out.write("event: heartbeat\ndata: {}\n\n".getBytes(StandardCharsets.UTF_8));
                out.flush();
                out.write(("event: response\ndata: " + RUN.replace("\n", " ") + "\n\n")
                        .getBytes(StandardCharsets.UTF_8));
                out.flush();
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        });

        var events = new CopyOnWriteArrayList<GatewayEvent>();
        var result = client.run("Check order", event -> {
            events.add(event);
            if (event.isStatus()) {
                statusReceived.countDown();
            }
        });

        assertEquals("text/event-stream", seenAccept.get());
        assertEquals("ok", result.text());
        assertEquals(2, events.size());
        assertEquals(GatewayEvent.status("processing"), events.get(0));
        assertTrue(events.get(0).isStatus());
        assertEquals("processing", events.get(0).status());
        assertEquals(GatewayEvent.heartbeat(), events.get(1));
        assertTrue(events.get(1).isHeartbeat());
        assertNull(events.get(1).status());
    }

    @Test void supportsSseAcrossAllSixGatewayRoutes() {
        registerSse("/api/v1/chat", RUN);
        registerSse("/api/v1/team", RUN);
        registerSse("/api/v1/search", "[{\"id\":\"doc#1\",\"revision\":\"r1\",\"text\":\"hello\"}]");
        registerSse("/api/v1/ask", "{\"answer\":\"7 days\",\"citations\":[{\"id\":\"doc#1\",\"revision\":\"r1\"}]}");
        registerSse("/api/v1/sync", """
                {"dryRun":false,"created":1,"updated":0,"unchanged":0,"removed":0,
                 "results":[{"id":"doc#1","status":"created","revision":"r1"}]}
                """);

        var events = new ArrayList<GatewayEvent>();
        assertEquals("ok", client.chat("t1", "hi", events::add).text());
        assertEquals("ok", client.team("delegate", events::add).text());
        assertEquals(1, client.search("hello", 5, events::add).size());
        assertEquals("7 days", client.ask("returns", "when", events::add).answer());
        assertEquals(1, client.sync(List.of(DshClient.Change.create("doc#1", "hello")), false, events::add).created());
        assertEquals(5, events.size());
        assertTrue(events.stream().allMatch(GatewayEvent::isStatus));
    }

    @Test void throwsDshExceptionOnPost200SseErrorEvent() {
        server.createContext("/api/v1/run", exchange -> {
            try (exchange) {
                exchange.getRequestBody().readAllBytes();
                exchange.getResponseHeaders().set("Content-Type", "text/event-stream; charset=utf-8");
                exchange.getResponseHeaders().set("X-Request-Id", "err-sse-42");
                exchange.sendResponseHeaders(200, 0);
                exchange.getResponseBody().write("""
                        event: status
                        data: {"status":"processing"}

                        event: error
                        data: {"error":{"code":"DENIED"}}

                        """.getBytes(StandardCharsets.UTF_8));
            }
        });

        var events = new ArrayList<GatewayEvent>();
        var ex = assertThrows(DshException.class, () -> client.run("secret", events::add));
        assertEquals(200, ex.status());
        assertEquals("DENIED", ex.code());
        assertEquals("err-sse-42", ex.requestId());
        assertEquals(List.of(GatewayEvent.status("processing")), events);
    }

    @Test void throwsDshExceptionWithCompletedReceiptsOnSseRevisionConflict() {
        server.createContext("/api/v1/sync", exchange -> {
            try (exchange) {
                exchange.getRequestBody().readAllBytes();
                exchange.getResponseHeaders().set("Content-Type", "text/event-stream; charset=utf-8");
                exchange.getResponseHeaders().set("X-Request-Id", "sync-sse-conflict");
                exchange.sendResponseHeaders(200, 0);
                exchange.getResponseBody().write("""
                        event: status
                        data: {"status":"processing"}

                        event: error
                        data: {"error":{"code":"REVISION_CONFLICT","completed":[{"id":"doc-1","status":"created","revision":"r1"}]}}

                        """.getBytes(StandardCharsets.UTF_8));
            }
        });

        var req = DshClient.SyncRequest.withPartialReceipts(List.of(
                DshClient.Change.create("doc-1", "A"),
                DshClient.Change.update("doc-2", "B", "stale")), false);
        var ex = assertThrows(DshException.class, () -> client.sync(req, e -> {}));
        assertEquals(200, ex.status());
        assertEquals("REVISION_CONFLICT", ex.code());
        assertEquals("sync-sse-conflict", ex.requestId());
        assertEquals(List.of(new DshClient.SyncResult("doc-1", "created", "r1")), ex.completed());
    }

    @Test void handlesPreStreamHttpJsonErrorsOnSseCalls() {
        server.createContext("/api/v1/run", exchange -> {
            try (exchange) {
                exchange.getRequestBody().readAllBytes();
                exchange.getResponseHeaders().set("Content-Type", "application/json; charset=utf-8");
                exchange.getResponseHeaders().set("X-Request-Id", "pre-401");
                exchange.sendResponseHeaders(401, 0);
                exchange.getResponseBody().write("{\"error\":{\"code\":\"UNAUTHORIZED\"}}"
                        .getBytes(StandardCharsets.UTF_8));
            }
        });

        var ex = assertThrows(DshException.class, () -> client.run("hello", e -> fail("Should not emit events")));
        assertEquals(401, ex.status());
        assertEquals("UNAUTHORIZED", ex.code());
        assertEquals("pre-401", ex.requestId());
    }

    @Test void rejectsIncompleteMalformedAndOversizedStreams() {
        server.createContext("/api/v1/run", exchange -> {
            try (exchange) {
                exchange.getRequestBody().readAllBytes();
                exchange.getResponseHeaders().set("Content-Type", "text/event-stream; charset=utf-8");
                exchange.sendResponseHeaders(200, 0);
                exchange.getResponseBody().write("event: status\ndata: {\"status\":\"processing\"}\n\n"
                        .getBytes(StandardCharsets.UTF_8));
            }
        });
        assertEquals("INCOMPLETE_STREAM",
                assertThrows(DshException.class, () -> client.run("hello", e -> {})).code());

        server.createContext("/api/v1/team", exchange -> {
            try (exchange) {
                exchange.getRequestBody().readAllBytes();
                exchange.getResponseHeaders().set("Content-Type", "text/event-stream; charset=utf-8");
                exchange.sendResponseHeaders(200, 0);
                exchange.getResponseBody().write("event: unknown\ndata: {}\n\n".getBytes(StandardCharsets.UTF_8));
            }
        });
        assertEquals("INVALID_RESPONSE",
                assertThrows(DshException.class, () -> client.team("hello", e -> {})).code());

        server.createContext("/api/v1/ask", exchange -> {
            try (exchange) {
                exchange.getRequestBody().readAllBytes();
                exchange.getResponseHeaders().set("Content-Type", "text/event-stream; charset=utf-8");
                exchange.sendResponseHeaders(200, 0);
                exchange.getResponseBody().write(("event: response\ndata: " + " ".repeat(4 * 1024 * 1024 + 32) + "\n\n")
                        .getBytes(StandardCharsets.UTF_8));
            }
        });
        assertEquals("RESPONSE_TOO_LARGE",
                assertThrows(DshException.class, () -> client.ask("q", "what", e -> {})).code());

        assertThrows(IllegalArgumentException.class, () -> client.run("hello", null));
    }

    @Test void boundsTotalDurationOfStalledSseStream() {
        var release = new CountDownLatch(1);
        server.createContext("/slow/v1/run", exchange -> {
            try (exchange) {
                exchange.getRequestBody().readAllBytes();
                exchange.getResponseHeaders().set("Content-Type", "text/event-stream; charset=utf-8");
                exchange.sendResponseHeaders(200, 0);
                exchange.getResponseBody().write("event: status\ndata: {\"status\":\"processing\"}\n\n"
                        .getBytes(StandardCharsets.UTF_8));
                exchange.getResponseBody().flush();
                try {
                    release.await(5, TimeUnit.SECONDS);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
            }
        });
        var slowClient = new DshGateway(base.replace("/api", "/slow"), Duration.ofMillis(250)).session("session-slow");
        try {
            var ex = assertThrows(DshException.class, () -> slowClient.run("hello", e -> {}));
            assertEquals("TIMEOUT", ex.code());
        } finally {
            release.countDown();
        }
    }

    private void registerSse(String path, String responseJson) {
        server.createContext(path, exchange -> {
            try (exchange) {
                exchange.getRequestBody().readAllBytes();
                exchange.getResponseHeaders().set("Content-Type", "text/event-stream; charset=utf-8");
                exchange.sendResponseHeaders(200, 0);
                String body = "event: status\ndata: {\"status\":\"processing\"}\n\n"
                        + "event: response\ndata: " + responseJson.replace("\n", " ") + "\n\n";
                exchange.getResponseBody().write(body.getBytes(StandardCharsets.UTF_8));
            }
        });
    }
}
