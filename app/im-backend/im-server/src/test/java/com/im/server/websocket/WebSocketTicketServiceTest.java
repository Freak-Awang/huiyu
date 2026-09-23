package com.im.server.websocket;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.im.common.entity.SysUser;
import com.im.common.util.JwtUtil;
import com.im.server.mapper.UserMapper;
import com.im.server.security.AuthenticatedUser;
import com.im.server.security.TokenAuthenticationService;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.ValueOperations;
import java.time.Duration;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

class WebSocketTicketServiceTest {
    private final StringRedisTemplate redis = mock(StringRedisTemplate.class);
    @SuppressWarnings("unchecked")
    private final ValueOperations<String, String> values = mock(ValueOperations.class);
    private final UserMapper users = mock(UserMapper.class);
    private final JwtUtil jwt = mock(JwtUtil.class);
    private final TokenAuthenticationService auth = mock(TokenAuthenticationService.class);
    private final ObjectMapper json = new ObjectMapper();
    private final WebSocketTicketService service = new WebSocketTicketService(redis, users, jwt, auth, json);
    private final WebSocketTicketService.Authorization authorization = new WebSocketTicketService.Authorization(
            42L, 3, "blacklist:hashed-token", System.currentTimeMillis() + 60000);
    @BeforeEach
    void setup() {
        when(redis.opsForValue()).thenReturn(values);
        SysUser user = new SysUser(); user.setId(42L); user.setStatus(1); user.setTokenVersion(3);
        when(users.selectById(42L)).thenReturn(user);
    }
    @Test
    void ticketBindsLoginWithoutStoringRawToken() throws Exception {
        when(auth.authenticate("test-token")).thenReturn(new AuthenticatedUser(42L, "test", "USER", 3));
        when(auth.revocationKey("test-token")).thenReturn(authorization.revocationKey());
        when(jwt.getExpiresAt("test-token")).thenReturn(authorization.expiresAt());
        String ticket = service.issue(42L, "test-token");
        assertThat(ticket).hasSizeBetween(40, 64);
        verify(values).set("ws-ticket:" + ticket, json.writeValueAsString(authorization), Duration.ofSeconds(30));
    }
    @Test
    void consumesOnceAndRevalidatesCurrentAccount() throws Exception {
        when(values.getAndDelete(anyString())).thenReturn(json.writeValueAsString(authorization)).thenReturn(null);
        assertThat(service.consume("a".repeat(43))).isEqualTo(authorization);
        assertThat(service.consume("a".repeat(43))).isNull();
    }
    @Test
    void rejectsRevokedExpiredAndChangedVersionCredentials() {
        when(redis.hasKey(authorization.revocationKey())).thenReturn(true);
        assertThat(service.isValid(authorization)).isFalse();
        when(redis.hasKey(authorization.revocationKey())).thenReturn(false);
        assertThat(service.isValid(new WebSocketTicketService.Authorization(42L, 3, "hash", 1))).isFalse();
        assertThat(service.isValid(new WebSocketTicketService.Authorization(42L, 2, "hash", authorization.expiresAt()))).isFalse();
        when(users.selectById(42L)).thenReturn(null);
        assertThat(service.isValid(authorization)).isFalse();
    }
    @Test
    void legacyTicketsMustBeReissuedAfterUpgrade() {
        when(values.getAndDelete(anyString())).thenReturn("42");
        assertThat(service.consume("a".repeat(43))).isNull();
    }
}
