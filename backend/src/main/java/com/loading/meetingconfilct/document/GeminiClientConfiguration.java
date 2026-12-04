package com.loading.meetingconfilct.document;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.web.client.RestClient;

@Configuration(proxyBeanMethods = false)
class GeminiClientConfiguration {

    @Bean
    RestClient geminiRestClient(
            @Value("${GEMINI_ANALYSIS_GATEWAY_URL:}") String gatewayUrl,
            @Value("${GEMINI_ANALYSIS_GATEWAY_TOKEN:}") String gatewayToken) {
        SimpleClientHttpRequestFactory factory = new SimpleClientHttpRequestFactory();
        factory.setConnectTimeout(5_000);
        factory.setReadTimeout(60_000);

        RestClient.Builder client = RestClient.builder().requestFactory(factory);
        if (gatewayUrl.isBlank()) {
            client.baseUrl("https://generativelanguage.googleapis.com");
        } else {
            // 세 Gemini 기능이 같은 게이트웨이 연결 설정을 사용한다.
            client.baseUrl(gatewayUrl.strip().replaceFirst("/+$", ""))
                    .defaultHeader("cf-aig-authorization", "Bearer " + gatewayToken.strip())
                    .defaultHeader("cf-aig-collect-log-payload", "false")
                    .defaultHeader("cf-aig-skip-cache", "true");
        }
        return client.build();
    }
}