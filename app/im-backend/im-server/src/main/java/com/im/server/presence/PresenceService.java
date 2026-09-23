package com.im.server.presence;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;

import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.Set;

/** The only source of ONLINE/OFFLINE. Local WebSocket registries only route messages. */
@Service
public class PresenceService {
    private static final Logger log = LoggerFactory.getLogger(PresenceService.class);
    private final PresenceRedisRepository repository;
    private final PresenceAudience audience;
    private final long ttlMillis;

    public PresenceService(PresenceRedisRepository repository, PresenceAudience audience,
                           @Value("${im.presence.session-ttl-ms:90000}") long ttlMillis) {
        if (ttlMillis < 60000) throw new IllegalArgumentException("Presence TTL must cover the 30s heartbeat");
        this.repository = repository;
        this.audience = audience;
        this.ttlMillis = ttlMillis;
    }

    public void userConnected(Long userId, String sessionId, String clientId, String deviceType, long expiresAt) {
        if (!repository.touch("connect", userId, sessionId, clientId, deviceType, ttlMillis, expiresAt)) {
            throw new IllegalStateException("Cannot register an expired presence session");
        }
        log.info("Presence session connected: userId={} sessionId={}", userId, sessionId);
    }

    public void userDisconnected(Long userId, String sessionId, String reason) {
        repository.disconnect(userId, sessionId);
        log.info("Presence session disconnected: userId={} sessionId={} reason={}", userId, sessionId, reason);
    }

    public boolean heartbeat(Long userId, String sessionId, String clientId, String deviceType, long expiresAt) {
        return repository.touch("heartbeat", userId, sessionId, clientId, deviceType, ttlMillis, expiresAt);
    }

    public boolean isOnline(Long userId) { return "ONLINE".equals(getOnlineStatus(userId)); }
    public String getOnlineStatus(Long userId) { return getOnlineStatuses(List.of(userId)).get(userId.toString()); }
    public Map<String, String> getOnlineStatuses(Collection<Long> userIds) { return repository.snapshot(userIds).users(); }

    public PresenceSnapshot getSnapshotForUser(Long viewerId) {
        PresenceSnapshot snapshot = repository.snapshot(audience.visibleUserIds(viewerId));
        log.debug("Presence snapshot: viewerId={} userCount={}", viewerId, snapshot.users().size());
        return snapshot;
    }

    public Set<Long> getPresenceSubscribers(Long userId) { return audience.getPresenceSubscribers(userId); }
    public boolean canViewPresence(Long viewerId, Long targetId) { return audience.canViewPresence(viewerId, targetId); }

    /** Bounded due-user index lookup, never SCAN/KEYS or a full-directory poll. */
    @Scheduled(fixedDelayString = "${im.presence.cleanup-interval-ms:5000}")
    public void cleanupExpired() { repository.cleanupExpired(); }
}
