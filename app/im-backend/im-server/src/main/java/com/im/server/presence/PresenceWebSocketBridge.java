package com.im.server.presence;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.im.server.websocket.WebSocketSessionManager;
import com.im.server.websocket.WebSocketTicketService;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.data.redis.connection.Message;
import org.springframework.data.redis.connection.MessageListener;
import org.springframework.data.redis.connection.SubscriptionListener;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.web.socket.CloseStatus;
import org.springframework.web.socket.WebSocketSession;

import java.io.IOException;
import java.util.Map;
import java.util.UUID;

/** Adapts authoritative presence to the existing socket transport, including legacy clients. */
@Component
public class PresenceWebSocketBridge implements MessageListener, SubscriptionListener {
    private static final Logger log = LoggerFactory.getLogger(PresenceWebSocketBridge.class);
    private final PresenceService presence;
    private final WebSocketSessionManager sessions;
    private final WebSocketTicketService tickets;
    private final ObjectMapper json;

    public PresenceWebSocketBridge(PresenceService presence, WebSocketSessionManager sessions,
                                   WebSocketTicketService tickets, ObjectMapper json) {
        this.presence = presence;
        this.sessions = sessions;
        this.tickets = tickets;
        this.json = json;
    }

    public void connected(WebSocketSession session) {
        CloseStatus closeStatus = null;
        boolean registered = false;
        synchronized (session) {
            if (!session.isOpen()) return;
            var authorization = authorization(session);
            if (!tickets.isValid(authorization)) {
                closeStatus = CloseStatus.POLICY_VIOLATION;
            } else {
                String id = UUID.randomUUID().toString();
                session.getAttributes().put("presenceSessionId", id);
                try {
                    presence.userConnected(authorization.userId(), id, attribute(session, "clientId"),
                            attribute(session, "deviceType"), authorization.expiresAt());
                    sessions.addSession(authorization.userId(), session);
                    registered = true;
                } catch (RuntimeException e) {
                    log.error("Presence registration failed: sessionId={}", id, e);
                    disconnected(session, "registration_failed");
                    closeStatus = CloseStatus.SERVER_ERROR;
                }
            }
        }
        if (closeStatus != null) {
            close(session, closeStatus);
            return;
        }
        if (registered) {
            try {
                sendSnapshot(session);
            } catch (RuntimeException e) {
                log.error("Presence snapshot delivery failed: session={}", session.getId(), e);
                disconnected(session, "registration_failed");
                close(session, CloseStatus.SERVER_ERROR);
            }
        }
    }

    public boolean heartbeat(WebSocketSession session) {
        CloseStatus closeStatus = null;
        boolean valid = false;
        synchronized (session) {
            var authorization = authorization(session);
            String id = attribute(session, "presenceSessionId");
            try {
                valid = !id.isEmpty() && tickets.isValid(authorization)
                        && presence.heartbeat(authorization.userId(), id, attribute(session, "clientId"),
                        attribute(session, "deviceType"), authorization.expiresAt());
            } catch (RuntimeException e) {
                log.error("Presence heartbeat failed: sessionId={}", id, e);
                disconnected(session, "heartbeat_failed");
                closeStatus = CloseStatus.SERVER_ERROR;
            }
            if (closeStatus == null && !valid) {
                disconnected(session, "lease_or_auth_expired");
                closeStatus = CloseStatus.POLICY_VIOLATION;
            }
        }
        if (closeStatus != null) {
            close(session, closeStatus);
        }
        return valid;
    }

    public void disconnected(WebSocketSession session, String reason) {
        synchronized (session) {
            Long userId = (Long) session.getAttributes().get("userId");
            String id = (String) session.getAttributes().remove("presenceSessionId");
            if (userId != null) sessions.removeSession(userId, session);
            if (id == null || userId == null) return;
            try { presence.userDisconnected(userId, id, reason); }
            catch (RuntimeException e) {
                // The Redis lease still expires if Redis is temporarily unavailable.
                log.error("Presence disconnect deferred to TTL: userId={} sessionId={}", userId, id, e);
            }
        }
    }

    public void sendSnapshot(WebSocketSession session) {
        if (!session.isOpen()) return;
        Long viewerId = (Long) session.getAttributes().get("userId");
        PresenceSnapshot snapshot = presence.getSnapshotForUser(viewerId);
        if (modern(session)) {
            sessions.sendToSession(session, json.valueToTree(Map.of("cmd", "PRESENCE_SNAPSHOT", "data", snapshot)).toString());
        } else {
            ObjectNode data = json.createObjectNode();
            snapshot.users().forEach((id, status) -> legacyStatus(data.putObject(id), status));
            sendLegacy(session, null, data);
        }
    }

    /** Read-only compatibility adapter. Legacy manual status commands cannot change presence. */
    public void legacyQuery(WebSocketSession session, JsonNode request, String seq) {
        Long lastQueryAt = (Long) session.getAttributes().get("lastLegacyPresenceQueryAt");
        long now = System.currentTimeMillis();
        if (lastQueryAt != null && now - lastQueryAt < 1000L) {
            return;
        }
        session.getAttributes().put("lastLegacyPresenceQueryAt", now);
        Long viewer = (Long) session.getAttributes().get("userId");
        PresenceSnapshot snapshot = presence.getSnapshotForUser(viewer);
        ObjectNode data = json.createObjectNode();
        if (request != null && request.has("status")) {
            data.put("userId", viewer.toString());
            legacyStatus(data, snapshot.users().getOrDefault(viewer.toString(), "OFFLINE"));
        } else {
            snapshot.users().forEach((id, status) -> legacyStatus(data.putObject(id), status));
        }
        sendLegacy(session, seq, data);
    }

    @Override
    public void onMessage(Message message, byte[] pattern) {
        try {
            JsonNode event = json.readTree(message.getBody());
            JsonNode data = event.path("data");
            Long userId = Long.valueOf(data.path("userId").asText());
            String status = data.path("status").asText();
            log.info("Presence changed: userId={} newStatus={} version={}", userId, status, data.path("version").asLong());
            String payload = event.toString();
            for (Long viewer : presence.getPresenceSubscribers(userId)) {
                for (WebSocketSession session : sessions.getSessions(viewer)) {
                    if (modern(session)) sessions.sendToSession(session, payload);
                    else {
                        ObjectNode legacy = json.createObjectNode().put("userId", userId.toString());
                        legacyStatus(legacy, status);
                        sendLegacy(session, null, legacy);
                    }
                }
            }
        } catch (Exception e) {
            // Do not mass-disconnect every local socket on a transient DB/delivery error;
            // Redis reconnect recovery is handled separately by onChannelSubscribed().
            log.error("Presence event delivery failed; skipping broadcast for this event", e);
        }
    }

    @Override
    public void onChannelSubscribed(byte[] channel, long count) {
        // Pub/Sub has no replay. A new socket also resets the revision baseline after Redis recovery.
        for (Long userId : sessions.getConnectedUserIds()) {
            sessions.closeSessionsForUser(userId);
        }
    }

    /** Validate revoked/expired tokens even when the client stops sending frames. No lease renewal. */
    @Scheduled(fixedDelay = 30000)
    public void validateConnections() {
        for (Long userId : sessions.getConnectedUserIds()) {
            for (WebSocketSession session : sessions.getSessions(userId)) {
                try {
                    if (!session.isOpen() || !tickets.isValid(authorization(session))) {
                        disconnected(session, "auth_expired");
                        close(session, CloseStatus.POLICY_VIOLATION);
                    }
                } catch (RuntimeException e) {
                    log.error("Presence authorization check failed: session={}", session.getId(), e);
                    close(session, CloseStatus.SERVER_ERROR);
                }
            }
        }
    }

    private void sendLegacy(WebSocketSession session, String seq, ObjectNode data) {
        ObjectNode event = json.createObjectNode().put("cmd", "ONLINE_STATUS");
        if (seq != null) event.put("seq", seq);
        event.set("data", data);
        sessions.sendToSession(session, event.toString());
    }
    private void legacyStatus(ObjectNode node, String status) {
        node.put("online", "ONLINE".equals(status)).put("status", status.toLowerCase(java.util.Locale.ROOT));
    }
    private boolean modern(WebSocketSession session) { return Boolean.TRUE.equals(session.getAttributes().get("presenceProtocol")); }
    private String attribute(WebSocketSession session, String key) { return (String) session.getAttributes().getOrDefault(key, ""); }
    private WebSocketTicketService.Authorization authorization(WebSocketSession session) {
        return (WebSocketTicketService.Authorization) session.getAttributes().get("authorization");
    }
    private void close(WebSocketSession session, CloseStatus status) {
        try { session.close(status); }
        catch (IOException e) { log.warn("Cannot close presence socket: session={}", session.getId(), e); }
    }
}
