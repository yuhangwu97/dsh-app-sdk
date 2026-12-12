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
import java.util.concurrent.CountDownLatch;

import static org.junit.jupiter.api.Assertions.*;

class DshClientTest {
    private static final String CITE = """
            {"id":"policy#1","revision":"v1"}
            """;
    private static final String RUN = """
            {"text":"ok","receipts":["order"],"executedTools":["order"],"modelCalls":2,
             "usage":{"inputTokens":4,"outputTokens":3,"totalTokens":7,"cacheReadTokens":null}}
            """;
    private record Request(String path, String authorization, String body) {}
    private record Response(int status, String body) {}

    private final ConcurrentLinkedQueue<Request> requests = new ConcurrentLinkedQueue<>();
    private final ConcurrentLinkedQueue<Response> replies = new ConcurrentLinkedQueue<>();
    private final JsonMapper json = new JsonMapper();
    private HttpServer server;
    private DshClient client;
    private String base;

    @BeforeEach void start() throws IOException {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/", exchange -> {
            try (exchange) {
                requests.add(new Request(exchange.getRequestMethod() + " " + exchange.getRequestURI(),
                        exchange.getRequestHeaders().getFirst("Authorization"),
                        new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8)));
                var response = replies.remove();
                exchange.getResponseHeaders().set("Content-Type", "application/json; charset=utf-8");
                exchange.getResponseHeaders().set("Location", "/private-redirect");
                exchange.sendResponseHeaders(response.status(), 0); // chunked
                exchange.getResponseBody().write(response.body().getBytes(StandardCharsets.UTF_8));
            }
        });
        server.start();
        base = "http://127.0.0.1:" + server.getAddress().getPort() + "/api/";
        client = new DshGateway(base).session("session-a");
    }

    @AfterEach void stop() {
        server.stop(0);
    }

    private void ok(String body) { replies.add(new Response(200, body)); }

    private void expect(String path, String body) throws IOException {
        var request = requests.remove();
        assertEquals("POST /api/v1/" + path, request.path());
        assertEquals("Bearer session-a", request.authorization());
        assertEquals(json.readTree(body), json.readTree(request.body()));
    }

    @Test void agentCalls() throws Exception {
        ok(RUN);
        ok(RUN);
        ok(RUN);
        assertEquals(7, client.run("订单").usage().totalTokens());
        assertEquals(List.of("order"), client.team("order").receipts());
        assertEquals(2, client.chat("turn", "follow up").modelCalls());
        expect("run", "{\"input\":\"订单\"}");
        expect("team", "{\"input\":\"order\"}");
        expect("chat", "{\"thread\":\"turn\",\"input\":\"follow up\"}");
    }

    @Test void knowledgeCalls() throws Exception {
        ok("[{\"id\":\"policy#1\",\"revision\":\"v1\",\"text\":\"7 days\"}]");
        ok("{\"answer\":\"7 days\",\"citations\":[" + CITE + "]}");
        var passage = client.search("returns", 3).get(0);
        var answer = client.ask("returns", "When?");
        assertEquals(passage.text(), answer.answer());
        assertEquals(passage.revision(), answer.citations().get(0).revision());
        expect("search", "{\"query\":\"returns\",\"limit\":3}");
        expect("ask", "{\"query\":\"returns\",\"question\":\"When?\"}");
    }

    @Test void writesSendOnlyScopedChangesAndRevisions() throws Exception {
        var batch = List.of(DshClient.Change.create("new", "N"),
                DshClient.Change.update("edit", "U", "r1"), DshClient.Change.remove("old", "r2"));
        ok("""
                {"dryRun":true,"created":1,"updated":1,"removed":1,"unchanged":0,
                 "results":[{"id":"new","status":"created"},{"id":"edit","status":"updated"},
                 {"id":"old","status":"removed"}]}
                """);
        var report = client.sync(batch, true);
        assertTrue(report.dryRun());
        assertNull(report.results().get(0).revision());
        expect("sync", """
                {"changes":[{"op":"upsert","id":"new","markdown":"N"},
                            {"op":"upsert","id":"edit","markdown":"U","expectedRevision":"r1"},
                            {"op":"remove","id":"old","expectedRevision":"r2"}],"dryRun":true}
                """);
        ok("""
                {"dryRun":false,"created":1,"updated":0,"removed":0,"unchanged":0,
                 "results":[{"id":"other","status":"created","revision":"rev"}]}
                """);
        assertEquals("INVALID_RESPONSE", assertThrows(DshException.class,
                () -> client.sync(batch.subList(0, 1), false)).code());
    }

    @Test void isolatedSessionsOnASharedGateway() {
        var gateway = new DshGateway(base);
        ok(RUN);
        ok(RUN);
        gateway.session("first").run("hello");
        gateway.session("second").run("hello");
        assertEquals("Bearer first", requests.remove().authorization());
        assertEquals("Bearer second", requests.remove().authorization());
    }

    @Test void rejectsBadConfigurationAndInputBeforeSending() {
        for (var url : List.of("http://example.org", "https://user:pass@example.org",
                "https://example.org/?x=token", "https://example.org/#token", "file:///tmp", "https://")) {
            assertThrows(IllegalArgumentException.class, () -> new DshGateway(url));
        }
        var remote = new DshGateway("https://example.org");
        for (var token : List.of("demo-session", "demo-editor", "Bearer raw", "bad\nsession", "")) {
            var e = assertThrows(IllegalArgumentException.class, () -> remote.session(token));
            assertNull(e.getCause());
        }
        assertFalse(client.toString().contains("session-a"));
        assertThrows(IllegalArgumentException.class, () -> new DshGateway(base, Duration.ZERO));
        assertThrows(IllegalArgumentException.class, () -> client.chat("x".repeat(257), "ok"));
        assertThrows(IllegalArgumentException.class, () -> client.search("returns", 51));
        assertThrows(IllegalArgumentException.class, () -> client.sync(List.of(), false));
        assertThrows(IllegalArgumentException.class, () -> DshClient.Change.remove("old", ""));
        assertTrue(requests.isEmpty());
    }

    @Test void rejectsRedirectsAndSanitizesErrors() {
        replies.add(new Response(307, "{}"));
        replies.add(new Response(403, "{\"error\":{\"code\":\"DENIED\",\"detail\":\"secret\"}}"));
        replies.add(new Response(422, "{\"error\":{\"code\":\"REDACTED_USER_DATA\"}}"));
        var redirect = assertThrows(DshException.class, () -> client.run("private"));
        assertEquals("REDIRECT_REFUSED", redirect.code());
        assertEquals(1, requests.size());
        var denied = assertThrows(DshException.class, () -> client.run("private"));
        assertEquals("DENIED", denied.code());
        assertEquals(403, denied.status());
        assertFalse(denied.getMessage().contains("secret"));
        assertNull(denied.getCause());
        assertEquals("INVALID_RESPONSE", assertThrows(DshException.class, () -> client.run("private")).code());
    }

    @Test void checksPayloadsAndDoesNotRetainParserErrors() {
        for (var body : List.of("not-json secret", "null", RUN + "{}", RUN.replace("7", "9"),
                RUN.replace("\"ok\"", "123"), RUN.replace("\"ok\"", "\"ok\",\"text\":\"other\""))) {
            ok(body);
            var error = assertThrows(DshException.class, () -> client.run("hello"), body);
            assertEquals("INVALID_RESPONSE", error.code());
            assertNull(error.getCause());
        }
        ok("{\"answer\":\"secret\",\"citations\":[]}");
        assertThrows(DshException.class, () -> client.ask("test", "question"));
    }

    @Test void boundsTheTimeToReadTheBody() {
        var release = new CountDownLatch(1);
        server.createContext("/slow/v1/run", exchange -> {
            try (exchange) {
                exchange.getRequestBody().readAllBytes();
                exchange.getResponseHeaders().set("Content-Type", "application/json");
                exchange.sendResponseHeaders(200, 0);
                try {
                    release.await(5, java.util.concurrent.TimeUnit.SECONDS);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
            }
        });
        var gateway = new DshGateway(base.replace("/api/", "/slow/"), Duration.ofMillis(200));
        try {
            var api = gateway.session("session-b");
            assertEquals("TIMEOUT", assertThrows(DshException.class, () -> api.run("hello")).code());
        } finally {
            release.countDown();
        }
    }

    @Test void stopsReadingOversizedChunkedBody() {
        ok(" ".repeat(4 * 1024 * 1024 + 1));
        assertEquals("RESPONSE_TOO_LARGE", assertThrows(DshException.class, () -> client.run("hello")).code());
    }
}
