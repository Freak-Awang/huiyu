package com.im.server.presence;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.im.server.websocket.WebSocketSessionManager;
import com.im.server.websocket.WebSocketTicketService;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.web.socket.CloseStatus;
import org.springframework.web.socket.WebSocketSession;

import java.util.HashMap;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

class PresenceWebSocketBridgeTest {
    private final PresenceService presence = mock(PresenceService.class);
    private final WebSocketSessionManager sessions = mock(WebSocketSessionManager.class);
    private final WebSocketTicketService tickets = mock(WebSocketTicketService.class);
    private final ObjectMapper json = new ObjectMapper();
    private final PresenceWebSocketBridge bridge = new PresenceWebSocketBridge(presence, sessions, tickets, json);
    private final WebSocketSession socket = mock(WebSocketSession.class);
    private final Map<String, Object> attributes = new HashMap<>();

    @BeforeEach
    void setup() {
        attributes.put("userId", 1L);
        attributes.put("authorization", new WebSocketTicketService.Authorization(1L, 0, "hash", Long.MAX_VALUE));
        attributes.put("clientId", "desktop-installation"); attributes.put("deviceType", "desktop");
        attributes.put("presenceProtocol", true);
        when(socket.getAttributes()).thenReturn(attributes); when(socket.isOpen()).thenReturn(true);
        when(tickets.isValid(any())).thenReturn(true);
        when(presence.getSnapshotForUser(1L)).thenReturn(new PresenceSnapshot(Map.of("1", "ONLINE", "2", "OFFLINE"), 123, 9));
    }

    @Test
    void aSocketClosedBeforeRegistrationCannotCreateAGhostLease() {
        when(socket.isOpen()).thenReturn(false);
        bridge.connected(socket);
        verifyNoInteractions(presence, sessions);
    }

    @Test
    void registersBeforeSendingSnapshotAndNeverReusesConnectionId() throws Exception {
        bridge.connected(socket);
        String first = attributes.get("presenceSessionId").toString();
        var order = inOrder(presence, sessions);
        order.verify(presence).userConnected(1L, first, "desktop-installation", "desktop", Long.MAX_VALUE);
        order.verify(sessions).addSession(1L, socket);
        order.verify(presence).getSnapshotForUser(1L);
        ArgumentCaptor<String> payload = ArgumentCaptor.forClass(String.class);
        order.verify(sessions).sendToSession(eq(socket), payload.capture());
        assertThat(json.readTree(payload.getValue()).path("cmd").asText()).isEqualTo("PRESENCE_SNAPSHOT");
        bridge.disconnected(socket, "close"); bridge.disconnected(socket, "duplicate");
        verify(presence, times(1)).userDisconnected(1L, first, "close");
        bridge.connected(socket);
        assertThat(attributes.get("presenceSessionId")).isNotEqualTo(first);
    }

    @Test
    void rejectedAndExpiredAuthenticationCannotRenewPresence() throws Exception {
        when(tickets.isValid(any())).thenReturn(false);
        bridge.connected(socket);
        verify(presence, never()).userConnected(any(), any(), any(), any(), anyLong());
        verify(socket).close(CloseStatus.POLICY_VIOLATION);
        attributes.put("presenceSessionId", "old");
        assertThat(bridge.heartbeat(socket)).isFalse();
        verify(presence).userDisconnected(1L, "old", "lease_or_auth_expired");
        verify(presence, never()).heartbeat(any(), any(), any(), any(), anyLong());
    }

    @Test
    void missingLeaseForcesReconnectInsteadOfRecreatingItFromHeartbeat() throws Exception {
        attributes.put("presenceSessionId", "old");
        when(presence.heartbeat(any(), any(), any(), any(), anyLong())).thenReturn(false);
        assertThat(bridge.heartbeat(socket)).isFalse();
        verify(socket).close(CloseStatus.POLICY_VIOLATION);
        verify(presence, never()).userConnected(any(), any(), any(), any(), anyLong());
    }

    @Test
    void legacyQueriesOnlyReadAuthoritativePresenceAndNeverApplyManualStatus() throws Exception {
        bridge.legacyQuery(socket, json.readTree("{\"status\":\"invisible\"}"), "4");
        ArgumentCaptor<String> payload = ArgumentCaptor.forClass(String.class);
        verify(sessions).sendToSession(eq(socket), payload.capture());
        var event = json.readTree(payload.getValue());
        assertThat(event.path("cmd").asText()).isEqualTo("ONLINE_STATUS");
        assertThat(event.path("data").path("online").asBoolean()).isTrue();
        verify(presence).getSnapshotForUser(1L);
        verifyNoMoreInteractions(presence);
    }

    @Test
    void redisSubscriptionRecoveryClosesSocketsForFreshSnapshotBaseline() {
        when(sessions.getConnectedUserIds()).thenReturn(java.util.Set.of(1L, 2L));
        bridge.onChannelSubscribed(new byte[0], 1);
        verify(sessions).closeSessionsForUser(1L); verify(sessions).closeSessionsForUser(2L);
    }
}
