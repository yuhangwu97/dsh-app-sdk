package io.github.yuhangwu97.dshapp.spring;

import java.time.Duration;
import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.boot.context.properties.bind.ConstructorBinding;
import org.springframework.boot.context.properties.bind.DefaultValue;

@ConfigurationProperties("dsh.gateway")
public record DshAppProperties(
        String baseUrl,
        @DefaultValue("90s") Duration timeout,
        String metricsToken) {
    @ConstructorBinding
    public DshAppProperties {}

    public DshAppProperties(String baseUrl, Duration timeout) {
        this(baseUrl, timeout, null);
    }

    @Override
    public String toString() {
        return "DshAppProperties[baseUrl=" + baseUrl
                + ", timeout=" + timeout
                + ", metricsToken=" + (metricsToken != null ? "[REDACTED]" : "null") + "]";
    }
}
