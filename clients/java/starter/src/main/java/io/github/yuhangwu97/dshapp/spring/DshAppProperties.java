package io.github.yuhangwu97.dshapp.spring;

import java.time.Duration;
import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.boot.context.properties.bind.DefaultValue;

@ConfigurationProperties("dsh.gateway")
public record DshAppProperties(String baseUrl, @DefaultValue("90s") Duration timeout) {}
