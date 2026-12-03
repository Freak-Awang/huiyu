package com.im.server.websocket;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;
import org.springframework.web.socket.TextMessage;
import org.springframework.web.socket.WebSocketSession;

import java.io.IOException;
import java.util.Collection;
import java.util.HashSet;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;

/**
 * WebSocket Session 管理器，负责维护 userId 与 WebSocketSession 的映射关系。
 *
 * <p>设计要点：</p>
 * <ul>
 *   <li>使用 ConcurrentHashMap 保证并发安全，每个 userId 可持有多个 session（支持多端登录）。</li>
 *   <li>addSession/removeSession 管理 session 生命周期；removeSession 仅在用户无剩余 session 时返回 true。</li>
 *   <li>sendToSession 方法使用 synchronized 保证单 session 的消息发送串行化，防止并发写入导致帧乱序。</li>
 *   <li>sendToUser 将消息发送到该用户的所有活跃 session，实现多端同步。</li>
 * </ul>
 */
@Component
public class WebSocketSessionManager {

    private static final Logger log = LoggerFactory.getLogger(WebSocketSessionManager.class);

    // userId → Set<WebSocketSession>：同一用户多端登录时持有多个 session
    private final ConcurrentHashMap<Long, Set<WebSocketSession>> sessions = new ConcurrentHashMap<>();

    /**
     * 注册 session：若该用户首次连接则创建新的 Set，后续连接追加到已有 Set。
     */
    public void addSession(Long userId, WebSocketSession session) {
        sessions.compute(userId, (id, existing) -> {
            Set<WebSocketSession> next = existing == null ? ConcurrentHashMap.newKeySet() : existing;
            next.add(session);
            return next;
        });
    }

    /**
     * 移除 session。
     *
     * @return true 表示这是该用户在当前节点的最后一个 session；不用于推导 Presence。
     *         false 表示用户仍有其他活跃 session 或 session 不存在。
     */
    public boolean removeSession(Long userId, WebSocketSession session) {
        java.util.concurrent.atomic.AtomicBoolean removedLast = new java.util.concurrent.atomic.AtomicBoolean();
        sessions.computeIfPresent(userId, (id, existing) -> {
            if (existing.remove(session) && existing.isEmpty()) {
                removedLast.set(true);
                return null;
            }
            return existing;
        });
        return removedLast.get();
    }

    /**
     * 获取用户的全部 session 快照（不可变集合）。
     */
    public Collection<WebSocketSession> getSessions(Long userId) {
        Set<WebSocketSession> userSessions = sessions.get(userId);
        return userSessions == null ? Set.of() : Set.copyOf(userSessions);
    }

    /**
     * 当前节点有连接的用户，只用于消息路由；不是全局 Presence。
     */
    public Set<Long> getConnectedUserIds() {
        return Set.copyOf(sessions.keySet());
    }

    /**
     * 当前节点是否有可路由连接。在线状态必须通过 PresenceService 查询。
     */
    public boolean hasLocalSessions(Long userId) {
        return sessions.containsKey(userId);
    }

    public void closeSessionsForToken(Long userId, String revocationKey) {
        for (WebSocketSession session : getSessions(userId)) {
            Object value = session.getAttributes().get("authorization");
            if (value instanceof WebSocketTicketService.Authorization authorization
                    && authorization.revocationKey().equals(revocationKey)) {
                try { session.close(); }
                catch (IOException e) { log.warn("Failed to close login session={}", session.getId(), e); }
            }
        }
    }

    /**
     * 向用户的所有 session 广播消息，实现多端同步接收。
     */
    public void sendToUser(Long userId, String message) {
        for (WebSocketSession session : getSessions(userId)) {
            sendToSession(session, message);
        }
    }

    /**
     * 强制关闭用户的所有 session（如管理员踢下线场景）。
     */
    public void closeSessionsForUser(Long userId) {
        Set<WebSocketSession> userSessions = sessions.get(userId);
        if (userSessions == null) {
            return;
        }
        for (WebSocketSession session : new HashSet<>(userSessions)) { // 拷贝后遍历，避免并发修改
            try {
                if (session.isOpen()) {
                    session.close();
                }
            } catch (IOException e) {
                log.warn("Failed to close session={} for userId={}", session.getId(), userId, e);
            }
        }
    }

    /**
     * 向单个 session 发送文本消息，使用 synchronized 保证同一 session 的发送串行化。
     * WebSocket 规范要求同一 session 的消息必须串行发送，否则可能帧乱序。
     */
    public void sendToSession(WebSocketSession session, String message) {
        boolean closeOnError = false;
        synchronized (session) {
            try {
                if (session.isOpen()) {
                    session.sendMessage(new TextMessage(message));
                }
            } catch (IOException | IllegalStateException e) {
                log.error("Failed to send message to session={}", session.getId(), e);
                closeOnError = true;
            }
        }
        // Close outside synchronized(session) so synchronous Tomcat afterConnectionClosed
        // cannot acquire other locks (e.g. P2pTransferRegistry.controlLock) while holding session.
        if (closeOnError) {
            try {
                session.close(org.springframework.web.socket.CloseStatus.SERVER_ERROR);
            } catch (IOException closeError) {
                log.warn("Failed to close unwritable session={}", session.getId(), closeError);
            }
        }
    }
}
