package com.im.server.websocket;

import com.baomidou.mybatisplus.core.MybatisConfiguration;
import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.baomidou.mybatisplus.core.metadata.TableInfoHelper;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.im.common.entity.ImConversationMember;
import com.im.server.config.P2pTransferProperties;
import com.im.server.mapper.*;
import com.im.server.service.MessageService;
import com.im.server.service.P2pShareService;
import org.apache.ibatis.builder.MapperBuilderAssistant;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.mockito.ArgumentCaptor;
import org.springframework.data.redis.core.StringRedisTemplate;
import com.im.server.presence.PresenceWebSocketBridge;
import org.springframework.web.socket.TextMessage;
import org.springframework.web.socket.WebSocketSession;

import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

class ImWebSocketHandlerTypingTest {
    private final ObjectMapper json = new ObjectMapper();
    private final StringRedisTemplate redis = mock(StringRedisTemplate.class);
    private final MessageService messages = mock(MessageService.class);
    private final MessageMapper messageMapper = mock(MessageMapper.class);
    private final ConversationMapper conversations = mock(ConversationMapper.class);
    private final ConversationMemberMapper members = mock(ConversationMemberMapper.class);
    private final UserMapper users = mock(UserMapper.class);
    private final P2pShareService shares = mock(P2pShareService.class);
    private final WebSocketSessionManager sessions = mock(WebSocketSessionManager.class);
    private final WebSocketSession sender = mock(WebSocketSession.class);
    private ImWebSocketHandler handler;

    @BeforeEach
    void setUp() {
        TableInfoHelper.initTableInfo(new MapperBuilderAssistant(new MybatisConfiguration(), ""), ImConversationMember.class);
        when(sender.getAttributes()).thenReturn(Map.of("userId", 10L));
        handler = new ImWebSocketHandler(mock(PresenceWebSocketBridge.class), messages, conversations, members, messageMapper, users,
                sessions, new P2pTransferRegistry(), new P2pTransferProperties(), json, shares);
    }

    @AfterEach
    void typingNeverTouchesPersistenceOrMessageBusiness() {
        verifyNoInteractions(redis, messages, messageMapper, conversations, users, shares);
        verify(members, never()).insert(any(ImConversationMember.class));
    }

    @ParameterizedTest
    @ValueSource(strings = {"typing.start", "typing.stop"})
    void sendsOnlyStateFromAuthenticatedSenderToOnlineConversationPeers(String command) throws Exception {
        when(members.selectList(any())).thenAnswer(invocation -> {
            LambdaQueryWrapper<ImConversationMember> query = invocation.getArgument(0);
            assertThat(query.getSqlSegment()).contains("conversation_id");
            assertThat(query.getParamNameValuePairs().values()).containsExactly(20L);
            return List.of(member(10L), member(11L), member(12L), member(13L));
        });
        when(sessions.hasLocalSessions(11L)).thenReturn(true);
        when(sessions.hasLocalSessions(12L)).thenReturn(true);
        send(command, "{\"conversationId\":\"20\"}");
        ArgumentCaptor<String> payload = ArgumentCaptor.forClass(String.class);
        verify(sessions).sendToUser(eq(11L), payload.capture());
        JsonNode event = json.readTree(payload.getValue());
        assertThat(event.path("cmd").asText()).isEqualTo(command);
        assertThat(event.size()).isEqualTo(2);
        assertThat(event.path("data").size()).isEqualTo(3);
        assertThat(event.path("data").path("conversationId").asText()).isEqualTo("20");
        assertThat(event.path("data").path("senderId").asText()).isEqualTo("10");
        assertThat(event.path("data").path("timestamp").asLong()).isPositive();
        verify(sessions).sendToUser(12L, payload.getValue());
        verify(sessions, times(2)).sendToUser(anyLong(), anyString());
        verify(sessions, never()).sendToUser(eq(10L), anyString());
        verify(sessions, never()).sendToUser(eq(13L), anyString());
        verify(sessions, never()).sendToSession(any(), anyString());
    }

    @ParameterizedTest
    @ValueSource(strings = {
            "{\"conversationId\":20,\"content\":\"测试消息123\"}",
            "{\"conversationId\":20,\"draft\":\"测试消息123\"}",
            "{\"conversationId\":20,\"length\":7}",
            "{\"conversationId\":20,\"senderId\":11}",
            "{\"conversationId\":20,\"keywords\":[\"测试\"]}",
            "{\"conversationId\":null}", "{\"conversationId\":-1}", "{\"conversationId\":20.5}",
            "{\"conversationId\":true}", "{\"conversationId\":\"9223372036854775808\"}", "{}", "null"
    })
    void rejectsExtraOrInvalidFieldsWithoutForwardingOrPersistence(String data) {
        send("typing.start", data);
        send("typing.stop", data);
        verifyNoInteractions(sessions, members);
    }

    @Test
    void rejectsExtraEnvelopeFields() {
        handler.handleTextMessage(sender, new TextMessage("""
                {"cmd":"typing.start","data":{"conversationId":20},"content":"测试消息123"}
                """));
        verifyNoInteractions(sessions, members);
    }

    @Test
    void strangersCannotPublishToAConversation() {
        when(members.selectList(any())).thenReturn(List.of(member(11L), member(12L)));
        send("typing.start", "{\"conversationId\":20}");
        send("typing.stop", "{\"conversationId\":20}");
        verifyNoInteractions(sessions);
    }

    @Test
    void unauthenticatedSessionsCannotPublish() {
        when(sender.getAttributes()).thenReturn(Map.of());
        send("typing.start", "{\"conversationId\":20}");
        verifyNoInteractions(sessions, members);
    }

    @Test
    void offlineMembersGetNoDeferredTyping() {
        when(members.selectList(any())).thenReturn(List.of(member(10L), member(11L)));
        send("typing.start", "{\"conversationId\":20}");
        verify(sessions, never()).sendToUser(anyLong(), anyString());
        when(sessions.hasLocalSessions(11L)).thenReturn(true);
        verify(sessions, never()).sendToUser(anyLong(), anyString());
    }

    private void send(String command, String data) {
        handler.handleTextMessage(sender, new TextMessage("{\"cmd\":\"" + command + "\",\"seq\":1,\"data\":" + data + "}"));
    }

    private ImConversationMember member(long userId) {
        ImConversationMember member = new ImConversationMember();
        member.setConversationId(20L);
        member.setUserId(userId);
        return member;
    }
}
