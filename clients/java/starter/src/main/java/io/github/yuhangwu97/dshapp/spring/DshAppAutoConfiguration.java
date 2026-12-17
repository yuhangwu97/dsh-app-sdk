package io.github.yuhangwu97.dshapp.spring;

import io.github.yuhangwu97.dshapp.DshGateway;
import org.springframework.boot.autoconfigure.AutoConfiguration;
import org.springframework.boot.autoconfigure.condition.ConditionalOnMissingBean;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.context.annotation.Bean;

@AutoConfiguration
@ConditionalOnProperty(prefix = "dsh.gateway", name = "base-url")
@EnableConfigurationProperties(DshAppProperties.class)
public class DshAppAutoConfiguration {
    @Bean
    @ConditionalOnMissingBean
    DshGateway dshGateway(DshAppProperties properties) {
        return new DshGateway(properties.baseUrl(), properties.timeout(), properties.metricsToken());
    }
}
