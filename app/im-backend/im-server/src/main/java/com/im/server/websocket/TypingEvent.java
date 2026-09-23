package com.im.server.websocket;

/** Transient socket event; deliberately unrelated to the persisted message model. */
public record TypingEvent(String conversationId, String senderId, long timestamp) {
}
