package com.im.server.service.impl;

import com.im.common.util.JwtUtil;
import com.im.server.security.AuthenticatedUser;
import com.im.server.security.TokenAuthenticationService;
import com.im.server.websocket.WebSocketSessionManager;
import org.junit.jupiter.api.Test;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.ValueOperations;
import org.springframework.test.util.ReflectionTestUtils;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

class AuthPresenceLogoutTest {
    @Test
    @SuppressWarnings("unchecked")
    void logoutRevokesAndClosesOnlyCurrentLogin() {
        AuthServiceImpl service = new AuthServiceImpl();
        TokenAuthenticationService auth = mock(TokenAuthenticationService.class);
        WebSocketSessionManager sessions = mock(WebSocketSessionManager.class);
        StringRedisTemplate redis = mock(StringRedisTemplate.class);
        ValueOperations<String, String> values = mock(ValueOperations.class);
        when(redis.opsForValue()).thenReturn(values);
        when(auth.authenticate("token")).thenReturn(new AuthenticatedUser(42L, "test", "USER", 0));
        when(auth.revocationKey("token")).thenReturn("blacklist:hash");
        ReflectionTestUtils.setField(service, "tokenAuthenticationService", auth);
        ReflectionTestUtils.setField(service, "sessionManager", sessions);
        ReflectionTestUtils.setField(service, "redisTemplate", redis);
        service.logout("token");
        verify(values).set(eq("blacklist:hash"), eq("1"), anyLong(), eq(java.util.concurrent.TimeUnit.MILLISECONDS));
        verify(sessions).closeSessionsForToken(42L, "blacklist:hash");
        verify(sessions, never()).closeSessionsForUser(anyLong());
    }

    @Test
    void simultaneousLoginsHaveIndependentTokens() {
        JwtUtil jwt = new JwtUtil();
        ReflectionTestUtils.setField(jwt, "secret", "presence-test-only-secret-at-least-32-characters");
        String first = jwt.generateToken(42L, "test", "USER", 0);
        String second = jwt.generateToken(42L, "test", "USER", 0);
        assertThat(first).isNotEqualTo(second);
        assertThat(jwt.getExpiresAt(first)).isGreaterThan(System.currentTimeMillis());
    }
}
