package io.github.yuhangwu97.dshapp.spring;

import io.github.yuhangwu97.dshapp.DshGateway;
import org.junit.jupiter.api.Test;
import org.springframework.boot.WebApplicationType;
import org.springframework.boot.autoconfigure.EnableAutoConfiguration;
import org.springframework.boot.builder.SpringApplicationBuilder;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

import java.time.Duration;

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
        }
    }

    @Test void respectsAnExistingUserBean() {
        try (var context = app().sources(Custom.class).run("--dsh.gateway.base-url=https://example.org")) {
            assertSame(context.getBean("custom"), context.getBean(DshGateway.class));
            assertEquals(Duration.ofSeconds(90), context.getBean(DshAppProperties.class).timeout());
        }
    }
}
