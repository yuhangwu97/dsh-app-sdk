package io.github.yuhangwu97.dshapp.spring;

import com.sun.net.httpserver.HttpServer;
import io.github.yuhangwu97.dshapp.DshGateway;
import org.junit.jupiter.api.Test;
import org.springframework.boot.WebApplicationType;
import org.springframework.boot.autoconfigure.EnableAutoConfiguration;
import org.springframework.boot.builder.SpringApplicationBuilder;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.concurrent.atomic.AtomicReference;

import static org.junit.jupiter.api.Assertions.*;

class DshAppAutoConfigurationTest {
    @Configuration(proxyBeanMethods = false)
    @EnableAutoConfiguration
    static class App {}

    @Configuration(proxyBeanMethods = false)
    static class Custom {
        @Bean DshGateway custom() { return new DshGateway("https://example.org"); }
    }

    private SpringApplicationBuilder app() {
        return new SpringApplicationBuilder(App.class).web(WebApplicationType.NONE)
                .properties("spring.main.banner-mode=off", "spring.main.log-startup-info=false");
    }

    @Test void noConfigurationDoesNotRegisterAClient() {
        try (var context = app().run()) {
            assertTrue(context.getBeansOfType(DshGateway.class).isEmpty());
        }
    }

    @Test void importsAndBindsProperties() {
        try (var context = app().run("--dsh.gateway.base-url=http://127.0.0.1:8787", "--dsh.gateway.timeout=8s")) {
            assertNotNull(context.getBean(DshGateway.class).session("demo-session"));
            assertEquals(Duration.ofSeconds(8), context.getBean(DshAppProperties.class).timeout());
            assertNull(context.getBean(DshAppProperties.class).metricsToken());
        }
    }

    @Test void bindsMetricsTokenAndMasksItInToString() throws Exception {
        var authHeader = new AtomicReference<String>();
        var server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/metrics", exchange -> {
            try (exchange) {
                authHeader.set(exchange.getRequestHeaders().getFirst("Authorization"));
                exchange.getResponseHeaders().set("Content-Type", "text/plain; version=0.0.4; charset=utf-8");
                exchange.sendResponseHeaders(200, 0);
                exchange.getResponseBody().write("up 1\n".getBytes(StandardCharsets.UTF_8));
            }
        });
        server.start();
        try (var context = app().run(
                "--dsh.gateway.base-url=http://127.0.0.1:" + server.getAddress().getPort(),
                "--dsh.gateway.metrics-token=prom-secret")) {
            var props = context.getBean(DshAppProperties.class);
            var gateway = context.getBean(DshGateway.class);
            assertEquals("prom-secret", props.metricsToken());
            assertFalse(props.toString().contains("prom-secret"));
            assertFalse(gateway.toString().contains("prom-secret"));
            assertEquals("up 1\n", gateway.metrics());
            assertEquals("Bearer prom-secret", authHeader.get());
        } finally {
            server.stop(0);
        }
    }

    @Test void respectsAnExistingUserBean() {
        try (var context = app().sources(Custom.class).run("--dsh.gateway.base-url=https://example.org")) {
            assertSame(context.getBean("custom"), context.getBean(DshGateway.class));
            assertEquals(Duration.ofSeconds(90), context.getBean(DshAppProperties.class).timeout());
        }
    }
}
