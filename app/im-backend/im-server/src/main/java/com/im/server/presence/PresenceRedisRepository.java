package com.im.server.presence;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.core.io.ClassPathResource;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.script.DefaultRedisScript;
import org.springframework.stereotype.Repository;

import java.util.ArrayList;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

@Repository
public class PresenceRedisRepository {
    public static final String PREFIX = "im:{presence}:";
    public static final String CHANNEL = PREFIX + "changed";
    private static final List<String> KEYS = List.of(PREFIX + "expiry", PREFIX + "online", PREFIX + "version", CHANNEL);
    private static final DefaultRedisScript<String> SCRIPT = new DefaultRedisScript<>();
    static {
        SCRIPT.setLocation(new ClassPathResource("presence.lua"));
        SCRIPT.setResultType(String.class);
    }
    private final StringRedisTemplate redis;
    private final ObjectMapper json;

    public PresenceRedisRepository(StringRedisTemplate redis, ObjectMapper json) {
        this.redis = redis;
        this.json = json;
    }

    public boolean touch(String operation, Long userId, String sessionId, String clientId,
                         String deviceType, long ttlMillis, long expiresAt) {
        return execute(operation, List.of(userId.toString(), sessionId, Long.toString(ttlMillis),
                clientId, deviceType, Long.toString(expiresAt))).path("accepted").asBoolean();
    }

    public void disconnect(Long userId, String sessionId) {
        execute("disconnect", List.of(userId.toString(), sessionId));
    }

    public PresenceSnapshot snapshot(Collection<Long> userIds) {
        JsonNode result = execute("snapshot", userIds.stream().map(Object::toString).toList());
        Map<String, String> users = new LinkedHashMap<>();
        result.path("users").fields().forEachRemaining(entry -> users.put(entry.getKey(), entry.getValue().asText()));
        return new PresenceSnapshot(users, result.path("timestamp").asLong(), result.path("version").asLong());
    }

    public void cleanupExpired() { execute("cleanup", List.of()); }

    private JsonNode execute(String operation, List<String> args) {
        List<String> arguments = new ArrayList<>(List.of(PREFIX, operation));
        arguments.addAll(args);
        String result = redis.execute(SCRIPT, KEYS, arguments.toArray());
        if (result == null) throw new IllegalStateException("Redis presence script returned no result");
        try { return json.readTree(result); }
        catch (JsonProcessingException e) { throw new IllegalStateException("Invalid Redis presence result", e); }
    }
}
