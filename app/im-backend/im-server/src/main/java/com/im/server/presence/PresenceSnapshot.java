package com.im.server.presence;

import java.util.Map;

/** Complete visible directory, sampled atomically at a Redis revision. */
public record PresenceSnapshot(Map<String, String> users, long timestamp, long version) { }
