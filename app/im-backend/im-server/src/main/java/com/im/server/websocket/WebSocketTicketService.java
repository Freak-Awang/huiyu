package com.im.server.websocket;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.im.common.entity.SysUser;
import com.im.common.util.JwtUtil;
import com.im.server.mapper.UserMapper;
import com.im.server.security.TokenAuthenticationService;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Service;

import java.security.SecureRandom;
import java.time.Duration;
import java.util.Base64;

/** One-use tickets bind the socket to a login, without persisting or logging its raw JWT. */
@Service
public class WebSocketTicketService {
    public record Authorization(Long userId, int tokenVersion, String revocationKey, long expiresAt) { }
    private static final String PREFIX = "ws-ticket:";
    private static final Duration TTL = Duration.ofSeconds(30);
    private final SecureRandom random = new SecureRandom();
    private final StringRedisTemplate redis;
    private final UserMapper users;
    private final JwtUtil jwt;
    private final TokenAuthenticationService authentication;
    private final ObjectMapper json;

    public WebSocketTicketService(StringRedisTemplate redis, UserMapper users, JwtUtil jwt,
                                  TokenAuthenticationService authentication, ObjectMapper json) {
        this.redis = redis;
        this.users = users;
        this.jwt = jwt;
        this.authentication = authentication;
        this.json = json;
    }

    public String issue(Long userId, String token) {
        var current = authentication.authenticate(token);
        if (!current.userId().equals(userId)) throw new IllegalArgumentException("Ticket identity mismatch");
        Authorization authorization = new Authorization(userId, current.tokenVersion(),
                authentication.revocationKey(token), jwt.getExpiresAt(token));
        byte[] bytes = new byte[32];
        random.nextBytes(bytes);
        String ticket = Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
        try { redis.opsForValue().set(PREFIX + ticket, json.writeValueAsString(authorization), TTL); }
        catch (JsonProcessingException e) { throw new IllegalStateException("Cannot encode ticket authorization", e); }
        return ticket;
    }

    public Authorization consume(String ticket) {
        if (ticket == null || ticket.length() < 40 || ticket.length() > 64) return null;
        String value = redis.opsForValue().getAndDelete(PREFIX + ticket);
        if (value == null) return null;
        try {
            Authorization authorization = json.readValue(value, Authorization.class);
            return isValid(authorization) ? authorization : null;
        } catch (JsonProcessingException e) {
            // Pre-upgrade tickets only contained a user ID. A fresh ticket is required.
            return null;
        }
    }

    public boolean isValid(Authorization authorization) {
        if (authorization == null || authorization.userId() == null || authorization.revocationKey() == null
                || authorization.expiresAt() <= System.currentTimeMillis()
                || Boolean.TRUE.equals(redis.hasKey(authorization.revocationKey()))) return false;
        SysUser user = users.selectById(authorization.userId());
        return user != null && Integer.valueOf(1).equals(user.getStatus())
                && (user.getTokenVersion() == null ? 0 : user.getTokenVersion()) == authorization.tokenVersion();
    }
}
