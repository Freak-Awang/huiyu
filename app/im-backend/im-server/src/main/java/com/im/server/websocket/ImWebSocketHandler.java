package com.im.server.websocket;

import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.im.common.dto.SendMessageRequest;
import com.im.common.entity.ImConversation;
import com.im.common.entity.ImConversationMember;
import com.im.common.entity.ImMessage;
import com.im.common.entity.ImP2pShare;
import com.im.common.entity.SysUser;
import com.im.common.exception.BusinessException;
import com.im.common.util.ServerTime;
import com.im.server.config.P2pTransferProperties;
import com.im.server.mapper.ConversationMapper;
import com.im.server.mapper.ConversationMemberMapper;
import com.im.server.mapper.MessageMapper;
import com.im.server.mapper.UserMapper;
import com.im.server.service.MessageService;
import com.im.server.service.P2pShareService;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import com.im.server.presence.PresenceWebSocketBridge;
import org.springframework.stereotype.Component;
import org.springframework.web.socket.CloseStatus;
import org.springframework.web.socket.TextMessage;
import org.springframework.web.socket.WebSocketSession;
import org.springframework.web.socket.handler.TextWebSocketHandler;

import java.util.Iterator;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;

/**
 * WebSocket 核心消息处理器，负责连接建立/鉴权、消息分发、心跳、推送及在线状态管理。
 *
 * <p>基于 Spring TextWebSocketHandler，通过 JSON 协议（cmd 字段）进行消息分发：
 * MESSAGE_SEND（发送消息并落库+推送）、MESSAGE_ACK（投递确认）、
 * MESSAGE_READ（已读标记）、PRESENCE_SNAPSHOT/PRESENCE_CHANGED（服务端在线状态）、
 * PING/PONG（心跳保活）。</p>
 *
 * <p>连接建立时从 Session attributes 读取握手阶段注入的 userId，
 * 连接关闭时仅注销对应 Presence Session。</p>
 */
@Component
public class ImWebSocketHandler extends TextWebSocketHandler {

    private static final Logger log = LoggerFactory.getLogger(ImWebSocketHandler.class);

    // WebSocket JSON 协议命令字
    private static final String CMD_PING = "PING";
    private static final String CMD_PONG = "PONG";
    private static final String CMD_MESSAGE_SEND = "MESSAGE_SEND";
    private static final String CMD_MESSAGE_ACK = "MESSAGE_ACK";
    private static final String CMD_MESSAGE_RECEIVE = "MESSAGE_RECEIVE";
    private static final String CMD_MESSAGE_READ = "MESSAGE_READ";
    private static final String CMD_ONLINE_STATUS = "ONLINE_STATUS";
    private static final String CMD_TYPING_START = "typing.start";
    private static final String CMD_TYPING_STOP = "typing.stop";
    private static final String CMD_CLIENT_CAPABILITIES = "CLIENT_CAPABILITIES";
    private static final String CMD_P2P_PEER_STATUS = "P2P_PEER_STATUS";
    private static final String CMD_P2P_OFFER_CREATE = "P2P_OFFER_CREATE";
    private static final String CMD_P2P_SOURCE_REGISTER = "P2P_SOURCE_REGISTER";
    private static final String CMD_P2P_TRANSFER_REQUEST = "P2P_TRANSFER_REQUEST";
    private static final String CMD_P2P_SIGNAL = "P2P_SIGNAL";
    private static final String CMD_P2P_TRANSFER_CANCEL = "P2P_TRANSFER_CANCEL";
    private static final String CMD_P2P_TRANSFER_CLAIMED = "P2P_TRANSFER_CLAIMED";

    private final PresenceWebSocketBridge presence;
    private final MessageService messageService;
    private final ConversationMapper conversationMapper;
    private final ConversationMemberMapper conversationMemberMapper;
    private final MessageMapper messageMapper;
    private final UserMapper userMapper;
    private final WebSocketSessionManager sessionManager;
    private final P2pTransferRegistry p2pRegistry;
    private final P2pTransferProperties p2pProperties;
    private final ObjectMapper objectMapper;
    private final P2pShareService shareService;

    public ImWebSocketHandler(PresenceWebSocketBridge presence,
                              MessageService messageService,
                              ConversationMapper conversationMapper,
                              ConversationMemberMapper conversationMemberMapper,
                              MessageMapper messageMapper,
                              UserMapper userMapper,
                              WebSocketSessionManager sessionManager,
                              P2pTransferRegistry p2pRegistry,
                              P2pTransferProperties p2pProperties,
                              ObjectMapper objectMapper,
                              P2pShareService shareService) {
        this.presence = presence;
        this.messageService = messageService;
        this.conversationMapper = conversationMapper;
        this.conversationMemberMapper = conversationMemberMapper;
        this.messageMapper = messageMapper;
        this.userMapper = userMapper;
        this.sessionManager = sessionManager;
        this.p2pRegistry = p2pRegistry;
        this.p2pProperties = p2pProperties;
        this.objectMapper = objectMapper;
        this.shareService = shareService;
    }

    /**
     * 连接建立回调：从 Session attributes 取出握手阶段注入的 userId，
     * 委托 Presence 桥接层创建 Redis Session 并推送完整 Snapshot。
     */
    @Override
    public void afterConnectionEstablished(WebSocketSession session) {
        presence.connected(session);
    }

    /**
     * 文本消息入口：解析 JSON 中的 cmd 字段，按命令字分发到对应处理方法。
     *
     * <p>支持的命令：PING（心跳）、MESSAGE_SEND（发送消息→落库→ACK→推送给会话成员）、
     * MESSAGE_ACK（投递确认）、MESSAGE_READ（已读标记）、ONLINE_STATUS（旧客户端只读兼容查询）。</p>
     */
    @Override
    protected void handleTextMessage(WebSocketSession session, TextMessage message) {
        Long senderId = (Long) session.getAttributes().get("userId");
        if (senderId == null) {
            return;
        }

        String payload = message.getPayload();
        try {
            JsonNode root = objectMapper.readTree(payload);
            // cmd: 命令字，seq: 客户端请求序号（用于 ACK 回传实现请求-响应匹配）
            String cmd = root.has("cmd") ? root.get("cmd").asText() : null;
            String seq = root.has("seq") ? root.get("seq").asText() : null;

            if (cmd == null) {
                return;
            }

            switch (cmd) {
                case CMD_TYPING_START:
                case CMD_TYPING_STOP:
                    handleTyping(senderId, root, cmd);
                    break;
                case CMD_PING:
                    // 心跳：收到 PING 回复 PONG，保持长连接活跃
                    handlePing(session, seq);
                    break;
                case CMD_MESSAGE_SEND:
                    // 发送消息：落库、回 ACK、推送给会话其他成员
                    handleMessageSend(session, senderId, root, seq);
                    break;
                case CMD_MESSAGE_ACK:
                    // 客户端收到消息后的投递确认，更新消息状态
                    handleMessageAck(senderId, root);
                    break;
                case CMD_MESSAGE_READ:
                    // 会话已读标记，更新 lastReadMessageId
                    handleMessageRead(senderId, root);
                    break;
                case CMD_ONLINE_STATUS:
                    // 旧客户端只读兼容；手动 status 不能改变服务端 Presence。
                    presence.legacyQuery(session, root.get("data"), seq);
                    break;
                case CMD_CLIENT_CAPABILITIES:
                    handleClientCapabilities(session, senderId, root, seq);
                    break;
                case CMD_P2P_PEER_STATUS:
                    handleP2pPeerStatus(session, senderId, root, seq);
                    break;
                case CMD_P2P_OFFER_CREATE:
                    p2pRegistry.controlled(() -> handleP2pOfferCreate(session, senderId, root, seq));
                    break;
                case CMD_P2P_SOURCE_REGISTER:
                    p2pRegistry.controlled(() -> handleP2pSourceRegister(session, senderId, root, seq));
                    break;
                case CMD_P2P_TRANSFER_REQUEST:
                    p2pRegistry.controlled(() -> handleP2pTransferRequest(session, senderId, root, seq));
                    break;
                case CMD_P2P_SIGNAL:
                    p2pRegistry.controlled(() -> handleP2pSignal(session, root, seq));
                    break;
                case CMD_P2P_TRANSFER_CANCEL:
                    p2pRegistry.controlled(() -> handleP2pTransferCancel(session, root, seq));
                    break;
                case "P2P_ROUTE_END":
                    p2pRegistry.controlled(() -> handleP2pRouteEnd(session, root, seq, "P2P_ROUTE_END"));
                    break;
                case "P2P_SHARE_STOP":
                    p2pRegistry.controlled(() -> handleP2pShareStop(session, senderId, root, seq, "P2P_SHARE_STOP"));
                    break;
                case "P2P_SHARE_STATUS":
                    p2pRegistry.controlled(() -> handleP2pShareStatus(session, senderId, root, seq));
                    break;
                default:
                    log.debug("Unknown command: {}", cmd);
            }
        } catch (Exception e) {
            log.error("Error handling message from userId={}: {}", senderId, e.getMessage(), e);
        }
    }

    /**
     * 连接关闭回调：统一走断连处理逻辑。
     */
    @Override
    public void afterConnectionClosed(WebSocketSession session, CloseStatus status) {
        handleDisconnect(session);
    }

    /**
     * 传输异常回调：记录错误日志后按断连处理，确保资源清理。
     */
    @Override
    public void handleTransportError(WebSocketSession session, Throwable exception) {
        log.error("Transport error for session={}: {}", session.getId(), exception.getMessage());
        handleDisconnect(session);
    }

    /**
     * 清理 P2P 路由并注销当前 Presence Session；总体状态由 Redis 原子决定。
     */
    private void handleDisconnect(WebSocketSession session) {
        Long userId = (Long) session.getAttributes().get("userId");
        if (userId == null) {
            return;
        }

        P2pTransferRegistry.CleanupResult cleanup;
        p2pRegistry.controlLock().lock();
        try { cleanup = p2pRegistry.cleanupSession(session); }
        finally { p2pRegistry.unlockControl(); }
        for (P2pTransferRegistry.Route route : cleanup.removedRoutes()) {
            WebSocketSession peer = route.peerOf(session);
            if (peer != null && peer.isOpen()) {
                ObjectNode data = objectMapper.createObjectNode();
                data.put("routeId", route.routeId());
                data.put("transferId", route.transferId());
                data.put("reason", "peer_disconnected");
                sendCommand(peer, CMD_P2P_TRANSFER_CANCEL, null, data);
            }
            if (route.receiverSession().getId().equals(session.getId())
                    && p2pRegistry.getSource(route.transferId()) != null) {
                notifyP2pTransferClaim(route.receiverUserId(), route.transferId(), false, session);
            }
        }

        presence.disconnected(session, "socket_closed");
        if (cleanup.removedCapability()) {
            notifyP2pCapabilityChange(userId);
        }
    }

    /**
     * 心跳处理：收到 PING 回复 PONG，携带原始 seq 便于客户端计算 RTT。
     */
    private void handlePing(WebSocketSession session, String seq) {
        if (!presence.heartbeat(session)) return;
        try {
            ObjectNode response = objectMapper.createObjectNode();
            response.put("cmd", CMD_PONG);
            if (seq != null) {
                response.put("seq", seq);
            }
            sessionManager.sendToSession(session, objectMapper.writeValueAsString(response));
        } catch (Exception e) {
            log.error("Error sending PONG", e);
        }
    }

    /**
     * 消息发送处理：解析消息数据→调用 MessageService 落库（复用 HTTP 发送的校验和幂等逻辑）
     * →回 ACK 给发送方→推送给会话其他在线成员。
     */
    private void handleMessageSend(WebSocketSession session, Long senderId, JsonNode root, String seq) {
        String clientMsgId = root.path("data").path("clientMsgId").asText(null);
        try {
            // MessageService 统一处理 WebSocket 和 HTTP 发送，共享校验、幂等、投递行逻辑
            JsonNode data = root.get("data");
            if (data == null) {
                throw new BusinessException(400, "消息内容不能为空");
            }

            Long conversationId = data.hasNonNull("conversationId") ? data.get("conversationId").asLong() : null;
            String messageType = data.hasNonNull("messageType") ? data.get("messageType").asText() : "TEXT";
            String content = data.hasNonNull("content") ? data.get("content").asText() : null;

            if (conversationId == null || content == null) {
                throw new BusinessException(400, "会话或消息内容无效");
            }

            SendMessageRequest request = new SendMessageRequest();
            request.setConversationId(conversationId);
            request.setMessageType(messageType);
            request.setContent(content);
            request.setClientMsgId(clientMsgId);

            // 落库（含幂等校验）
            ImMessage msg = messageService.sendMessage(senderId, request);

            // 1. 回 ACK 给发送方，告知消息已入库
            sendAck(session, seq, msg, clientMsgId);

            // 2. 推送给会话中其他在线成员
            pushMessageToConversationMembers(conversationId, senderId, msg);

        } catch (Exception e) {
            log.error("Error processing MESSAGE_SEND from userId={}", senderId, e);
            ObjectNode reply = objectMapper.createObjectNode();
            reply.put("cmd", "MESSAGE_SEND_REPLY");
            if (seq != null) reply.put("seq", seq);
            ObjectNode result = reply.putObject("data");
            result.put("ok", false);
            result.put("status", "FAILED");
            result.put("clientMsgId", clientMsgId);
            result.put("code", e instanceof BusinessException business ? business.getCode() : 500);
            result.put("message", e instanceof BusinessException ? e.getMessage() : "消息发送失败，请重试");
            sessionManager.sendToSession(session, reply.toString());
        }
    }

    /**
     * 发送 ACK 给消息发送方，告知消息已入库（status=SENT）。
     * 携带 clientMsgId 供客户端做乐观更新去重，回传 seq 实现请求-响应匹配。
     * 直接发送到当前 session 而非广播，避免重连/多端场景下投递到错误连接。
     */
    private void sendAck(WebSocketSession session, String seq, ImMessage msg, String clientMsgId) {
        try {
            ObjectNode ack = objectMapper.createObjectNode();
            ack.put("cmd", CMD_MESSAGE_ACK);
            if (seq != null) {
                ack.put("seq", seq); // 回传请求序号
            }
            ObjectNode ackData = ack.putObject("data");
            ackData.put("messageId", msg.getId()); // 服务端生成的消息 ID
            if (clientMsgId != null) {
                ackData.put("clientMsgId", clientMsgId); // 客户端幂等 ID
            }
            ackData.put("status", "SENT");
            ackData.put("timestamp", System.currentTimeMillis());

            // 仅回给当前请求的 session，防止重连或并发替换导致 ACK 发到错误的连接
            sessionManager.sendToSession(session, objectMapper.writeValueAsString(ack));
        } catch (Exception e) {
            log.error("Error sending ACK for messageId={}", msg.getId(), e);
        }
    }

    /**
     * 投递确认：客户端收到消息后上报，标记该消息已送达。
     */
    private void handleMessageAck(Long userId, JsonNode root) {
        JsonNode data = root.get("data");
        Long messageId = data != null && data.hasNonNull("messageId") ? data.get("messageId").asLong() : null;
        if (messageId == null) {
            return;
        }
        messageService.acknowledgeMessage(userId, messageId);
    }

    /** Validate membership and forward only a newly constructed state event to online peers. */
    private void handleTyping(Long senderId, JsonNode root, String command) {
        JsonNode data = root.path("data");
        // Strict allowlist: reject content, length, draft, spoofed senderId, or other extra fields.
        if (!data.isObject() || data.size() != 1 || !data.has("conversationId")) return;
        for (Iterator<String> fields = root.fieldNames(); fields.hasNext();) {
            if (!Set.of("cmd", "seq", "data").contains(fields.next())) return;
        }
        JsonNode id = data.get("conversationId");
        if (!id.isTextual() && !id.isIntegralNumber()) return;
        try {
            long conversationId = Long.parseLong(id.asText());
            if (conversationId <= 0) return;
            List<ImConversationMember> members = conversationMemberMapper.selectList(
                    new LambdaQueryWrapper<ImConversationMember>()
                            .eq(ImConversationMember::getConversationId, conversationId));
            // senderId comes exclusively from the authenticated WebSocket session.
            if (members.stream().noneMatch(member -> senderId.equals(member.getUserId()))) return;
            TypingEvent event = new TypingEvent(Long.toString(conversationId), senderId.toString(),
                    System.currentTimeMillis());
            ObjectNode packet = objectMapper.createObjectNode();
            packet.put("cmd", command);
            packet.set("data", objectMapper.valueToTree(event));
            String payload = objectMapper.writeValueAsString(packet);
            for (Long memberId : members.stream().map(ImConversationMember::getUserId).distinct().toList()) {
                if (memberId != null && !senderId.equals(memberId) && sessionManager.hasLocalSessions(memberId)) {
                    sessionManager.sendToUser(memberId, payload);
                }
            }
            // No message service, Redis state, ACK, delivery queue, or offline replay.
        } catch (NumberFormatException ignored) {
            // Malformed IDs are ignored without logging the incoming payload.
        } catch (Exception ignored) {
            log.warn("Unable to forward typing state for userId={}", senderId);
        }
    }

    private void handleClientCapabilities(WebSocketSession session, Long userId, JsonNode root, String seq) {
        JsonNode data = root.get("data");
        int requestedVersion = data != null ? data.path("p2pFileVersion").asInt(0) : 0;
        int activeVersion = p2pProperties.isEnabled() ? Math.max(0, Math.min(2, requestedVersion)) : 0;
        p2pRegistry.registerCapability(userId, session, activeVersion);

        ObjectNode response = objectMapper.createObjectNode();
        response.put("ok", true);
        response.put("enabled", p2pProperties.isEnabled());
        response.put("p2pFileVersion", activeVersion);
        sendCommand(session, CMD_CLIENT_CAPABILITIES, seq, response);
        notifyP2pCapabilityChange(userId);
    }

    private void handleP2pPeerStatus(WebSocketSession session, Long userId, JsonNode root, String seq) {
        try {
            ensureP2pEnabled();
            Long conversationId = requiredLong(root.path("data"), "conversationId");
            Long peerId = directPeer(conversationId, userId);
            ObjectNode response = objectMapper.createObjectNode();
            response.put("ok", true);
            response.put("conversationId", conversationId);
            response.put("userId", peerId);
            response.put("available", p2pRegistry.hasCapableSession(peerId));
            response.put("p2pFileVersion", p2pRegistry.maxVersion(peerId));
            sendCommand(session, CMD_P2P_PEER_STATUS, seq, response);
        } catch (BusinessException e) {
            sendP2pError(session, CMD_P2P_PEER_STATUS, seq, e);
        }
    }

    private void handleP2pOfferCreate(WebSocketSession session, Long senderId, JsonNode root, String seq) {
        try {
            ensureP2pEnabled();
            if (!p2pRegistry.isCapable(session)) {
                throw new BusinessException(403, "P2P file transfer requires a compatible desktop client");
            }
            JsonNode data = requiredObject(root, "data");
            if (!hasOnlyFields(data, Set.of("version", "conversationId", "kind", "name", "totalSize", "fileCount",
                    "directoryCount", "sha256", "manifestSha256", "clientMsgId", "registrationId"))) {
                throw new BusinessException(400, "Only P2P attachment summary metadata is allowed");
            }
            int version = data.path("version").asInt(1);
            if (version != 1 && version != 2) throw new BusinessException(400, "Unsupported P2P version");
            if (p2pRegistry.version(session) < version) throw new BusinessException(409, "P2P_VERSION_UNSUPPORTED");
            Long conversationId = requiredLong(data, "conversationId");
            Long recipientId = directPeer(conversationId, senderId);
            if (p2pRegistry.maxVersion(recipientId) < version) {
                throw new BusinessException(409, p2pRegistry.maxVersion(recipientId) == 0
                        ? "The peer desktop client is offline" : "P2P_VERSION_UNSUPPORTED");
            }

            String kind = requiredText(data, "kind").toLowerCase();
            if (!"file".equals(kind) && !"folder".equals(kind)) {
                throw new BusinessException(400, "Invalid P2P attachment kind");
            }
            String name = requiredText(data, "name").trim();
            if (name.length() > 255) {
                throw new BusinessException(400, "Attachment name is too long");
            }
            long totalSize = requiredLong(data, "totalSize");
            int fileCount = data.path("fileCount").asInt(-1);
            int directoryCount = data.path("directoryCount").asInt(0);
            if (!data.path("fileCount").isIntegralNumber() || !data.path("fileCount").canConvertToInt()
                    || (version == 2 && (!data.path("directoryCount").isIntegralNumber()
                    || !data.path("directoryCount").canConvertToInt()))) {
                throw new BusinessException(400, "Invalid attachment entry counts");
            }
            validateP2pLimits(kind, totalSize, fileCount, directoryCount, version);
            String hashField = "file".equals(kind) ? "sha256" : "manifestSha256";
            String hash = requiredText(data, hashField).toLowerCase();
            if (!hash.matches("^[0-9a-f]{64}$")) {
                throw new BusinessException(400, "Invalid attachment checksum");
            }

            String transferId = "p2p_" + UUID.randomUUID().toString().replace("-", "");
            ObjectNode content = objectMapper.createObjectNode();
            content.put("version", version);
            content.put("transferMode", "p2p_lan");
            content.put("transferId", transferId);
            content.put("kind", kind);
            content.put("name", name);
            content.put("totalSize", totalSize);
            content.put("fileCount", fileCount);
            if (version >= 2) content.put("directoryCount", directoryCount);
            content.put(hashField, hash);
            if ("file".equals(kind)) {
                content.put("fileName", name);
                content.put("fileSize", totalSize);
            } else {
                content.put("folderName", name);
            }

            SendMessageRequest request = new SendMessageRequest();
            request.setConversationId(conversationId);
            request.setMessageType("file".equals(kind) ? "FILE" : "FOLDER");
            request.setContent(objectMapper.writeValueAsString(content));
            request.setClientMsgId(data.path("clientMsgId").asText(null));
            ImMessage message = messageService.sendP2pMessage(senderId, request);

            P2pMessageMetadata stored = parseStoredP2pMessage(message, senderId);
            JsonNode storedMetadata = shareService.metadata(message);
            if (!hash.equalsIgnoreCase(storedMetadata.path(hashField).asText())
                    || !kind.equals(storedMetadata.path("kind").asText())
                    || totalSize != storedMetadata.path("totalSize").asLong(-1)
                    || fileCount != storedMetadata.path("fileCount").asInt(-1)
                    || directoryCount != storedMetadata.path("directoryCount").asInt(0)
                    || version != storedMetadata.path("version").asInt(1)) {
                throw new BusinessException(409, "SOURCE_CONTENT_CHANGED");
            }
            ImP2pShare share = shareService.requireActive(stored.transferId());
            Long storedRecipient = directPeer(message.getConversationId(), senderId);
            p2pRegistry.registerSource(new P2pTransferRegistry.SourceRegistration(
                    stored.transferId(), message.getId(), message.getConversationId(), senderId,
                    storedRecipient, session, registrationId(data, session), UUID.randomUUID().toString()));

            ObjectNode response = objectMapper.createObjectNode();
            response.put("ok", true);
            response.put("transferId", stored.transferId());
            response.put("messageId", message.getId());
            response.put("conversationId", message.getConversationId());
            response.put("messageType", message.getMessageType());
            response.put("content", message.getContent());
            response.put("clientMsgId", message.getClientMsgId());
            response.put("status", message.getStatus());
            response.put("shareState", share.getState());
            response.put("revision", share.getRevision());
            response.put("createdAt", ServerTime.toIsoString(message.getCreateTime()));
            sendCommand(session, CMD_P2P_OFFER_CREATE, seq, response);
            pushMessageToConversationMembers(message.getConversationId(), senderId, message);
        } catch (BusinessException e) {
            sendP2pError(session, CMD_P2P_OFFER_CREATE, seq, e);
        } catch (Exception e) {
            log.error("Failed to create P2P offer for userId={}", senderId, e);
            sendP2pError(session, CMD_P2P_OFFER_CREATE, seq,
                    new BusinessException(500, "Failed to create P2P offer"));
        }
    }

    private void handleP2pSourceRegister(WebSocketSession session, Long senderId, JsonNode root, String seq) {
        try {
            ensureP2pEnabled();
            if (!p2pRegistry.isCapable(session)) {
                throw new BusinessException(403, "P2P file transfer requires a compatible desktop client");
            }
            JsonNode data = requiredObject(root, "data");
            Long messageId = requiredLong(data, "messageId");
            if (!hasOnlyFields(data, Set.of("messageId", "transferId", "registrationId", "version", "directoryCount", "sha256", "manifestSha256", "paused",
                    "kind", "name", "totalSize", "fileCount"))) {
                throw new BusinessException(400, "Only P2P source summary metadata is allowed");
            }
            String transferId = requiredText(data, "transferId");
            ImMessage message = messageMapper.selectById(messageId);
            P2pMessageMetadata metadata = parseStoredP2pMessage(message, senderId);
            if (!metadata.transferId().equals(transferId)) {
                throw new BusinessException(403, "Transfer does not belong to this message");
            }
            ImP2pShare share = shareService.requireActive(transferId);
            JsonNode storedContent = shareService.metadata(message);
            int version = storedContent.path("version").asInt(1);
            if (p2pRegistry.version(session) < version) throw new BusinessException(409, "P2P_VERSION_UNSUPPORTED");
            if (p2pRegistry.version(session) >= 2) {
                String hashField = "file".equals(storedContent.path("kind").asText()) ? "sha256" : "manifestSha256";
                if (data.path("version").asInt() != version
                        || (data.has("directoryCount") && data.path("directoryCount").asInt(-1) != storedContent.path("directoryCount").asInt(0))
                        || !storedContent.path(hashField).asText().equalsIgnoreCase(data.path(hashField).asText())) {
                    throw new BusinessException(409, "SOURCE_CONTENT_CHANGED");
                }
                for (String field : Set.of("kind", "name", "totalSize", "fileCount")) {
                    if (data.has(field) && !data.get(field).equals(storedContent.get(field))) {
                        throw new BusinessException(409, "SOURCE_CONTENT_CHANGED");
                    }
                }
            }
            Long recipientId = directPeer(message.getConversationId(), senderId);
            p2pRegistry.registerSource(new P2pTransferRegistry.SourceRegistration(
                    transferId, messageId, message.getConversationId(), senderId, recipientId, session,
                    registrationId(data, session), UUID.randomUUID().toString(), data.path("paused").asBoolean(false)));
            ObjectNode response = objectMapper.createObjectNode();
            response.put("ok", true);
            response.put("transferId", transferId);
            response.put("sourceGeneration", p2pRegistry.getSource(transferId).sourceGeneration());
            response.put("shareState", share.getState());
            response.put("revision", share.getRevision());
            sendCommand(session, CMD_P2P_SOURCE_REGISTER, seq, response);
            ObjectNode availability = response.deepCopy();
            availability.remove("ok");
            availability.put("messageId", messageId);
            availability.put("state", data.path("paused").asBoolean(false) ? "source_paused" : "available");
            for (WebSocketSession peer : p2pRegistry.getCapableSessions(recipientId)) {
                sendCommand(peer, "P2P_SHARE_STATE", null, availability);
            }
        } catch (BusinessException e) {
            sendP2pError(session, CMD_P2P_SOURCE_REGISTER, seq, e);
        }
    }

    private void handleP2pTransferRequest(WebSocketSession receiverSession, Long receiverId,
                                          JsonNode root, String seq) {
        try {
            ensureP2pEnabled();
            if (!p2pRegistry.isCapable(receiverSession)) {
                throw new BusinessException(403, "P2P file transfer requires a compatible desktop client");
            }
            JsonNode requestData = requiredObject(root, "data");
            if (!hasOnlyFields(requestData, Set.of("transferId"))) throw new BusinessException(400, "Invalid transfer request payload");
            String transferId = requiredText(requestData, "transferId");
            ImP2pShare share = shareService.requireActive(transferId);
            ImMessage message = shareService.requireMessage(share);
            if (!receiverId.equals(directPeer(message.getConversationId(), message.getSenderId()))) {
                throw new BusinessException(403, "Only the original recipient can receive this share");
            }
            if (p2pRegistry.version(receiverSession) < shareService.metadata(message).path("version").asInt(1)) {
                throw new BusinessException(409, "P2P_VERSION_UNSUPPORTED");
            }
            P2pTransferRegistry.SourceRegistration source = p2pRegistry.getSource(transferId);
            if (source == null) {
                throw new BusinessException(410, "The source file is no longer available");
            }
            if (source.paused()) throw new BusinessException(409, "SOURCE_PAUSED");
            P2pTransferRegistry.Route route = p2pRegistry.bindReceiver(source, receiverId, receiverSession);
            if (route == null) {
                throw new BusinessException(409, "This transfer is already being received on another device");
            }

            ObjectNode forwarded = objectMapper.createObjectNode();
            forwarded.put("transferId", transferId);
            forwarded.put("routeId", route.routeId());
            sendCommand(source.sourceSession(), CMD_P2P_TRANSFER_REQUEST, null, forwarded);

            ObjectNode response = forwarded.deepCopy();
            response.put("ok", true);
            response.put("state", "routing");
            sendCommand(receiverSession, CMD_P2P_TRANSFER_REQUEST, seq, response);

            for (WebSocketSession other : p2pRegistry.getCapableSessions(receiverId)) {
                if (!other.getId().equals(receiverSession.getId())) {
                    ObjectNode claimed = objectMapper.createObjectNode();
                    claimed.put("transferId", transferId);
                    claimed.put("claimed", true);
                    sendCommand(other, CMD_P2P_TRANSFER_CLAIMED, null, claimed);
                }
            }
        } catch (BusinessException e) {
            sendP2pError(receiverSession, CMD_P2P_TRANSFER_REQUEST, seq, e);
        }
    }

    private void handleP2pSignal(WebSocketSession session, JsonNode root, String seq) {
        try {
            ensureP2pEnabled();
            JsonNode data = requiredObject(root, "data");
            String routeId = requiredText(data, "routeId");
            JsonNode signal = data.get("signal");
            if (signal == null || !signal.isObject()
                    || objectMapper.writeValueAsBytes(signal).length > p2pProperties.getMaxSignalBytes()) {
                throw new BusinessException(400, "Invalid or oversized P2P signal");
            }
            P2pTransferRegistry.Route route = p2pRegistry.getRoute(routeId);
            if (route == null || !route.contains(session)) {
                throw new BusinessException(403, "Invalid P2P route");
            }
            shareService.requireActive(route.transferId());
            validateP2pSignal(route, session, signal);
            WebSocketSession peer = route.peerOf(session);
            if (peer == null || !peer.isOpen()) {
                throw new BusinessException(410, "The peer disconnected");
            }
            ObjectNode forwarded = objectMapper.createObjectNode();
            forwarded.put("routeId", routeId);
            forwarded.put("transferId", route.transferId());
            forwarded.put("fromRole", route.roleOf(session));
            forwarded.set("signal", signal);
            sendCommand(peer, CMD_P2P_SIGNAL, null, forwarded);
            if (seq != null) {
                ObjectNode response = objectMapper.createObjectNode();
                response.put("ok", true);
                response.put("routeId", routeId);
                sendCommand(session, CMD_P2P_SIGNAL, seq, response);
            }
        } catch (BusinessException e) {
            sendP2pError(session, CMD_P2P_SIGNAL, seq, e);
        } catch (Exception e) {
            sendP2pError(session, CMD_P2P_SIGNAL, seq,
                    new BusinessException(400, "Invalid P2P signal"));
        }
    }

    private void handleP2pTransferCancel(WebSocketSession session, JsonNode root, String seq) {
        JsonNode data = root.path("data");
        if (data.path("releaseSource").asBoolean(false) || data.path("routeId").asText().isBlank()) {
            handleP2pShareStop(session, (Long) session.getAttributes().get("userId"), root, seq, CMD_P2P_TRANSFER_CANCEL);
        } else {
            handleP2pRouteEnd(session, root, seq, CMD_P2P_TRANSFER_CANCEL);
        }
    }

    private void handleP2pRouteEnd(WebSocketSession session, JsonNode root, String seq, String command) {
        try {
            JsonNode data = requiredObject(root, "data");
            if (!hasOnlyFields(data, Set.of("transferId", "routeId", "reason", "releaseSource"))) {
                throw new BusinessException(400, "Invalid route control payload");
            }
            String routeId = requiredText(data, "routeId");
            String transferId = data.path("transferId").asText();
            if (transferId.isBlank() && CMD_P2P_TRANSFER_CANCEL.equals(command)) {
                P2pTransferRegistry.Route route = p2pRegistry.getRoute(routeId);
                if (route != null) transferId = route.transferId();
            }
            String reason = data.path("reason").asText("cancelled");
            if (!Set.of("paused", "cancelled", "completed", "failed", "peer_disconnected").contains(reason)) {
                throw new BusinessException(400, "Invalid route termination reason");
            }
            P2pTransferRegistry.EndedRoute ended = p2pRegistry.endRoute(routeId, transferId, session, reason);
            P2pTransferRegistry.Route route = ended.route();
            ObjectNode response = objectMapper.createObjectNode();
            response.put("ok", true); response.put("transferId", route.transferId()); response.put("routeId", routeId);
            response.put("reason", ended.reason()); response.put("alreadyEnded", ended.alreadyEnded());
            if (!ended.alreadyEnded()) {
                WebSocketSession peer = route.peerOf(session);
                if (peer != null && peer.isOpen()) {
                    ObjectNode event = response.deepCopy(); event.remove("ok");
                    sendCommand(peer, CMD_P2P_TRANSFER_CANCEL, null, event);
                }
                notifyP2pTransferClaim(route.receiverUserId(), route.transferId(), false, null);
            }
            sendCommand(session, command, seq, response);
        } catch (BusinessException e) { sendP2pError(session, command, seq, e); }
    }

    private void handleP2pShareStop(WebSocketSession session, Long userId, JsonNode root, String seq, String command) {
        try {
            JsonNode data = requiredObject(root, "data");
            if (!hasOnlyFields(data, Set.of("transferId", "routeId", "reason", "releaseSource"))) {
                throw new BusinessException(400, "Invalid share control payload");
            }
            String transferId = requiredText(data, "transferId");
            ImP2pShare share = shareService.stop(transferId, userId);
            ObjectNode response = objectMapper.createObjectNode();
            response.put("ok", true); response.put("transferId", transferId);
            response.put("shareState", share.getState()); response.put("revision", share.getRevision());
            sendCommand(session, command, seq, response);
        } catch (BusinessException e) { sendP2pError(session, command, seq, e); }
    }

    private void handleP2pShareStatus(WebSocketSession session, Long userId, JsonNode root, String seq) {
        try {
            ensureP2pEnabled();
            JsonNode data = requiredObject(root, "data");
            if (!hasOnlyFields(data, Set.of("transferId"))) throw new BusinessException(400, "Invalid share status payload");
            String transferId = requiredText(data, "transferId");
            ImP2pShare share = shareService.requireShare(transferId);
            ImMessage message = shareService.requireMessage(share);
            directPeer(message.getConversationId(), userId);
            P2pTransferRegistry.SourceRegistration source = p2pRegistry.getSource(transferId);
            int version = "RECALLED".equals(share.getState()) ? 0 : shareService.metadata(message).path("version").asInt(1);
            String state = !"ACTIVE".equals(share.getState()) ? share.getState().toLowerCase()
                    : p2pRegistry.version(session) < version ? "incompatible"
                    : source == null ? "source_offline" : source.paused() ? "source_paused"
                    : p2pRegistry.hasRoute(transferId) ? "source_busy" : "available";
            ObjectNode response = objectMapper.createObjectNode();
            response.put("ok", true); response.put("transferId", transferId); response.put("messageId", share.getMessageId());
            response.put("shareState", share.getState()); response.put("revision", share.getRevision());
            response.put("available", "available".equals(state)); response.put("state", state); response.put("p2pFileVersion", version);
            sendCommand(session, "P2P_SHARE_STATUS", seq, response);
        } catch (BusinessException e) { sendP2pError(session, "P2P_SHARE_STATUS", seq, e); }
    }

    private String registrationId(JsonNode data, WebSocketSession session) {
        String value = data.path("registrationId").asText(session.getId());
        if (value.isBlank() || value.length() > 128) throw new BusinessException(400, "Invalid source registration id");
        return value;
    }
    /**
     * 已读标记：客户端打开/滚动会话时上报，更新该用户在该会话中的 lastReadMessageId。
     */
    private void handleMessageRead(Long userId, JsonNode root) {
        JsonNode data = root.get("data");
        Long conversationId = data != null && data.hasNonNull("conversationId") ? data.get("conversationId").asLong() : null;
        Long lastReadMessageId = data != null && data.hasNonNull("lastReadMessageId") ? data.get("lastReadMessageId").asLong() : null;
        if (conversationId == null) {
            return;
        }
        messageService.markConversationRead(userId, conversationId, lastReadMessageId);
    }

    /**
     * 消息推送：查询会话成员列表，向除发送方外的所有在线成员推送 MESSAGE_RECEIVE。
     * 推送内容包含完整消息体（含发送者昵称/头像/签名），避免客户端额外查询。
     */
    private void pushMessageToConversationMembers(Long conversationId, Long senderId, ImMessage msg) {
        try {
            // 查询会话成员列表
            LambdaQueryWrapper<ImConversationMember> wrapper = new LambdaQueryWrapper<>();
            wrapper.eq(ImConversationMember::getConversationId, conversationId);
            List<ImConversationMember> members = conversationMemberMapper.selectList(wrapper);
            List<Long> memberIds = members.stream()
                    .map(ImConversationMember::getUserId)
                    .collect(Collectors.toList());

            // 构建 MESSAGE_RECEIVE 推送消息，包含发送者信息避免客户端额外查询
            ObjectNode receiveMsg = objectMapper.createObjectNode();
            receiveMsg.put("cmd", CMD_MESSAGE_RECEIVE);
            ObjectNode receiveData = receiveMsg.putObject("data");
            receiveData.put("messageId", msg.getId());
            receiveData.put("conversationId", conversationId);
            receiveData.put("senderId", senderId);
            SysUser sender = userMapper.selectById(senderId);
            receiveData.put("senderName", sender != null ? sender.getNickname() : "");
            receiveData.put("senderAvatar", sender != null ? sender.getAvatar() : "");
            receiveData.put("senderSignature", sender != null ? sender.getSignature() : "");
            receiveData.put("messageType", msg.getMessageType());
            receiveData.put("content", msg.getContent());
            receiveData.put("clientMsgId", msg.getClientMsgId());
            receiveData.put("status", msg.getStatus());
            receiveData.put("createdAt", ServerTime.toIsoString(msg.getCreateTime()));
            receiveData.put("timestamp", System.currentTimeMillis());

            String messageJson = objectMapper.writeValueAsString(receiveMsg);

            // 推送给会话中除发送方外的所有在线成员（若当前持有 P2P 控制锁则延后到解锁后发送）
            p2pRegistry.deferAfterUnlock(() -> {
                for (Long memberId : memberIds) {
                    if (!memberId.equals(senderId) && sessionManager.hasLocalSessions(memberId)) {
                        sessionManager.sendToUser(memberId, messageJson);
                    }
                }
            });
        } catch (Exception e) {
            log.error("Error pushing message to conversation members: conversationId={}", conversationId, e);
        }
    }

    private void notifyP2pCapabilityChange(Long userId) {
        if (!p2pProperties.isEnabled()) {
            return;
        }
        try {
            List<ImConversationMember> memberships = conversationMemberMapper.selectList(
                    new LambdaQueryWrapper<ImConversationMember>()
                            .eq(ImConversationMember::getUserId, userId));
            for (ImConversationMember membership : memberships) {
                ImConversation conversation = conversationMapper.selectById(membership.getConversationId());
                if (conversation == null || conversation.getType() == null || conversation.getType() != 1) {
                    continue;
                }
                List<ImConversationMember> members = conversationMemberMapper.selectList(
                        new LambdaQueryWrapper<ImConversationMember>()
                                .eq(ImConversationMember::getConversationId, conversation.getId()));
                ObjectNode data = objectMapper.createObjectNode();
                data.put("conversationId", conversation.getId());
                data.put("userId", userId);
                data.put("available", p2pRegistry.hasCapableSession(userId));
                data.put("p2pFileVersion", p2pRegistry.maxVersion(userId));
                for (ImConversationMember member : members) {
                    if (!member.getUserId().equals(userId)) {
                        for (WebSocketSession target : sessionManager.getSessions(member.getUserId())) {
                            sendCommand(target, CMD_P2P_PEER_STATUS, null, data);
                        }
                    }
                }
            }
        } catch (Exception e) {
            log.warn("Failed to publish P2P capability change for userId={}", userId);
        }
    }

    private void notifyP2pTransferClaim(Long receiverId, String transferId, boolean claimed,
                                        WebSocketSession excludedSession) {
        for (WebSocketSession target : p2pRegistry.getCapableSessions(receiverId)) {
            if (excludedSession != null && target.getId().equals(excludedSession.getId())) {
                continue;
            }
            ObjectNode data = objectMapper.createObjectNode();
            data.put("transferId", transferId);
            data.put("claimed", claimed);
            sendCommand(target, CMD_P2P_TRANSFER_CLAIMED, null, data);
        }
    }

    private void notifyP2pTransferUnavailable(Long receiverId, String transferId,
                                              WebSocketSession alreadyNotifiedSession) {
        for (WebSocketSession target : p2pRegistry.getCapableSessions(receiverId)) {
            if (alreadyNotifiedSession != null && target.getId().equals(alreadyNotifiedSession.getId())) {
                continue;
            }
            ObjectNode data = objectMapper.createObjectNode();
            data.put("transferId", transferId);
            data.put("reason", "source_cancelled");
            sendCommand(target, CMD_P2P_TRANSFER_CANCEL, null, data);
        }
    }

    private Long directPeer(Long conversationId, Long userId) {
        ImConversation conversation = conversationMapper.selectById(conversationId);
        if (conversation == null || conversation.getType() == null || conversation.getType() != 1) {
            throw new BusinessException(400, "P2P attachments are only supported in direct conversations");
        }
        List<ImConversationMember> members = conversationMemberMapper.selectList(
                new LambdaQueryWrapper<ImConversationMember>()
                        .eq(ImConversationMember::getConversationId, conversationId));
        if (members.size() != 2) {
            throw new BusinessException(409, "Direct conversation must contain exactly two members");
        }
        boolean member = members.stream().anyMatch(item -> item.getUserId().equals(userId));
        if (!member) {
            throw new BusinessException(403, "Not a member of this conversation");
        }
        return members.stream()
                .map(ImConversationMember::getUserId)
                .filter(id -> !id.equals(userId))
                .findFirst()
                .orElseThrow(() -> new BusinessException(409, "Direct conversation has no peer"));
    }

    private void validateP2pLimits(String kind, long totalSize, int fileCount, int directoryCount, int version) {
        if (totalSize < 0 || totalSize > P2pTransferProperties.MAX_SAFE_BYTE_COUNT || fileCount < 0 || directoryCount < 0
                || (version == 1 && (totalSize == 0 || fileCount == 0 || directoryCount != 0))) {
            throw new BusinessException(400, "Invalid P2P attachment size or entry counts");
        }
        if ("file".equals(kind)) {
            if (fileCount != 1 || directoryCount != 0) {
                throw new BusinessException(400, "Invalid P2P file entry counts");
            }
            return;
        }
        if (fileCount > p2pProperties.getMaxFolderFiles() || directoryCount > p2pProperties.getMaxFolderDirectories()) {
            throw new BusinessException(413, "P2P folder exceeds the transfer limit");
        }
    }

    private void validateP2pSignal(P2pTransferRegistry.Route route, WebSocketSession session,
                                   JsonNode signal) {
        if (signal.size() != 1) {
            throw new BusinessException(400, "P2P signal must contain exactly one payload");
        }
        if (signal.has("description")) {
            JsonNode description = signal.get("description");
            String type = description != null ? description.path("type").asText("") : "";
            String expectedType = "source".equals(route.roleOf(session)) ? "offer" : "answer";
            if (description == null || !description.isObject()
                    || !expectedType.equals(type) || !description.path("sdp").isTextual()
                    || !hasOnlyFields(description, Set.of("type", "sdp"))) {
                throw new BusinessException(400, "Invalid P2P session description");
            }
            return;
        }
        if (signal.has("candidate")) {
            JsonNode candidate = signal.get("candidate");
            if (candidate == null || !candidate.isObject() || !candidate.path("candidate").isTextual()
                    || !hasOnlyFields(candidate,
                    Set.of("candidate", "sdpMid", "sdpMLineIndex", "usernameFragment"))) {
                throw new BusinessException(400, "Invalid P2P ICE candidate");
            }
            return;
        }
        if (signal.has("control")) {
            JsonNode control = signal.get("control");
            if (!"source".equals(route.roleOf(session)) || control == null || !control.isObject()
                    || !"queued".equals(control.path("type").asText())
                    || !hasOnlyFields(control, Set.of("type"))) {
                throw new BusinessException(400, "Invalid P2P control signal");
            }
            return;
        }
        throw new BusinessException(400, "Unsupported P2P signal payload");
    }

    private boolean hasOnlyFields(JsonNode object, Set<String> allowedFields) {
        Iterator<String> fields = object.fieldNames();
        while (fields.hasNext()) {
            if (!allowedFields.contains(fields.next())) {
                return false;
            }
        }
        return true;
    }

    private P2pMessageMetadata parseStoredP2pMessage(ImMessage message, Long senderId) {
        if (message == null || !senderId.equals(message.getSenderId())) {
            throw new BusinessException(404, "P2P attachment message not found");
        }
        if ("RECALLED".equals(message.getStatus())) throw new BusinessException(410, "SHARE_RECALLED");
        try {
            JsonNode content = objectMapper.readTree(message.getContent());
            if (!"p2p_lan".equals(content.path("transferMode").asText())) {
                throw new BusinessException(400, "Message is not a P2P attachment");
            }
            String transferId = requiredText(content, "transferId");
            return new P2pMessageMetadata(transferId);
        } catch (BusinessException e) {
            throw e;
        } catch (Exception e) {
            throw new BusinessException(400, "Invalid P2P attachment message");
        }
    }

    private void ensureP2pEnabled() {
        if (!p2pProperties.isEnabled()) {
            throw new BusinessException(503, "P2P file transfer is disabled");
        }
    }

    private JsonNode requiredObject(JsonNode root, String field) {
        JsonNode value = root != null ? root.get(field) : null;
        if (value == null || !value.isObject()) {
            throw new BusinessException(400, field + " is required");
        }
        return value;
    }

    private String requiredText(JsonNode root, String field) {
        String value = root != null ? root.path(field).asText("").trim() : "";
        if (value.isBlank()) {
            throw new BusinessException(400, field + " is required");
        }
        return value;
    }

    private Long requiredLong(JsonNode root, String field) {
        JsonNode value = root != null ? root.get(field) : null;
        if (value != null && value.isTextual() && value.asText().matches("[0-9]{1,19}")) {
            try { return Long.parseLong(value.asText()); }
            catch (NumberFormatException ignored) { /* Reject overflow below. */ }
        }
        if (value == null || !value.isIntegralNumber() || !value.canConvertToLong()) {
            throw new BusinessException(400, field + " is required");
        }
        return value.asLong();
    }

    private void sendP2pError(WebSocketSession session, String command, String seq, BusinessException error) {
        ObjectNode response = objectMapper.createObjectNode();
        response.put("ok", false);
        response.put("code", error.getCode());
        response.put("message", error.getMessage());
        sendCommand(session, command, seq, response);
    }

    private void sendCommand(WebSocketSession session, String command, String seq, ObjectNode data) {
        try {
            ObjectNode response = objectMapper.createObjectNode();
            response.put("cmd", command);
            if (seq != null) {
                response.put("seq", seq);
            }
            response.set("data", data);
            String payload = objectMapper.writeValueAsString(response);
            p2pRegistry.deferAfterUnlock(() -> sessionManager.sendToSession(session, payload));
        } catch (Exception e) {
            log.warn("Failed to send WebSocket command {} to session={}", command, session.getId());
        }
    }

    private record P2pMessageMetadata(String transferId) {
    }

}
