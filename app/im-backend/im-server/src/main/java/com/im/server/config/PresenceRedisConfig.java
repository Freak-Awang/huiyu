package com.im.server.config;

import com.im.server.presence.PresenceRedisRepository;
import com.im.server.presence.PresenceWebSocketBridge;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.data.redis.connection.RedisConnectionFactory;
import org.springframework.data.redis.listener.ChannelTopic;
import org.springframework.data.redis.listener.RedisMessageListenerContainer;

@Configuration
public class PresenceRedisConfig {
    @Bean
    public RedisMessageListenerContainer presenceRedisListener(RedisConnectionFactory factory, PresenceWebSocketBridge bridge) {
        RedisMessageListenerContainer container = new RedisMessageListenerContainer();
        container.setConnectionFactory(factory);
        container.addMessageListener(bridge, new ChannelTopic(PresenceRedisRepository.CHANNEL));
        return container;
    }
}
