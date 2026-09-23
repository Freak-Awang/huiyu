package com.im.server.presence;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.im.server.websocket.WebSocketSessionManager;
import com.im.server.websocket.WebSocketTicketService;
import org.junit.jupiter.api.*;
import org.springframework.data.redis.connection.lettuce.LettuceConnectionFactory;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.listener.ChannelTopic;
import org.springframework.data.redis.listener.RedisMessageListenerContainer;
import org.springframework.web.socket.TextMessage;
import org.springframework.web.socket.WebSocketSession;
import redis.embedded.RedisServer;

import java.net.InetAddress;
import java.net.ServerSocket;
import java.time.Duration;
import java.util.*;
import java.util.concurrent.*;
import java.util.function.BooleanSupplier;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

/** Real Redis + real Lua + real Pub/Sub; no application Redis or production keys are used. */
class PresenceRedisIntegrationTest {
    private static RedisServer server;
    private static LettuceConnectionFactory factory;
    private static StringRedisTemplate redis;
    private static final ObjectMapper JSON = new ObjectMapper();
    private PresenceRedisRepository repository;
    private PresenceService service;
    private RedisMessageListenerContainer listener;
    private final BlockingQueue<JsonNode> events = new LinkedBlockingQueue<>();

    @BeforeAll
    static void startIsolatedRedis() throws Exception {
        int port;
        // Binding an ephemeral loopback port ensures an existing listener is never reused/killed.
        try (ServerSocket reservation = new ServerSocket(0, 1, InetAddress.getLoopbackAddress())) {
            port = reservation.getLocalPort();
        }
        server = RedisServer.newRedisServer().port(port).setting("bind 127.0.0.1")
                .setting("appendonly no").setting("save \"\"").setting("maxmemory 32mb").build();
        server.start();
        factory = new LettuceConnectionFactory("127.0.0.1", port);
        factory.afterPropertiesSet();
        redis = new StringRedisTemplate(factory);
        redis.afterPropertiesSet();
    }

    @AfterAll
    static void stopIsolatedRedis() throws Exception {
        try { if (factory != null) factory.destroy(); }
        finally { if (server != null) server.stop(); }
    }

    @BeforeEach
    void setup() {
        try (var connection = factory.getConnection()) { connection.serverCommands().flushDb(); }
        repository = new PresenceRedisRepository(redis, JSON);
        PresenceAudience audience = mock(PresenceAudience.class);
        when(audience.visibleUserIds(anyLong())).thenReturn(Set.of(1L, 2L, 3L, 4L));
        when(audience.getPresenceSubscribers(anyLong())).thenReturn(Set.of(1L, 2L, 3L, 4L));
        service = new PresenceService(repository, audience, 90000);
        listener = new RedisMessageListenerContainer();
        listener.setConnectionFactory(factory);
        listener.addMessageListener((message, pattern) -> {
            try { events.add(JSON.readTree(message.getBody())); }
            catch (Exception e) { throw new AssertionError(e); }
        }, new ChannelTopic(PresenceRedisRepository.CHANNEL));
        listener.afterPropertiesSet();
        listener.start();
    }

    @AfterEach
    void stopListener() throws Exception { listener.destroy(); }

    @Test
    void firstAndLastSessionAreTheOnlyTransitionsAndDuplicatesAreIdempotent() throws Exception {
        connect("a"); connect("a"); connect("b");
        assertThat(service.isOnline(1L)).isTrue();
        assertEvent("ONLINE", 1);
        service.userDisconnected(1L, "a", "logout");
        assertThat(service.isOnline(1L)).isTrue();
        assertThat(version()).isEqualTo(1);
        service.userDisconnected(1L, "b", "logout");
        service.userDisconnected(1L, "b", "duplicate_close");
        assertThat(service.isOnline(1L)).isFalse();
        assertEvent("OFFLINE", 2);
        assertThat(version()).isEqualTo(2);
    }

    @Test
    void simultaneousConnectsAndDisconnectsPublishOnceAcrossRepositoryInstances() throws Exception {
        PresenceRedisRepository secondNode = new PresenceRedisRepository(redis, JSON);
        ExecutorService pool = Executors.newFixedThreadPool(8);
        try {
            List<Callable<Boolean>> connects = new ArrayList<>();
            for (int i = 0; i < 24; i++) {
                String id = "parallel-" + i;
                PresenceRedisRepository node = i % 2 == 0 ? repository : secondNode;
                connects.add(() -> node.touch("connect", 1L, id, "test", "desktop", 90000, Long.MAX_VALUE));
            }
            for (Future<Boolean> result : pool.invokeAll(connects)) assertThat(result.get()).isTrue();
            assertThat(version()).isEqualTo(1);
            List<Callable<Void>> closes = new ArrayList<>();
            for (int i = 0; i < 24; i++) {
                String id = "parallel-" + i;
                closes.add(() -> { repository.disconnect(1L, id); return null; });
            }
            for (Future<Void> result : pool.invokeAll(closes)) result.get();
            assertThat(version()).isEqualTo(2);
            assertEvent("ONLINE", 1); assertEvent("OFFLINE", 2);
        } finally { pool.shutdownNow(); }
    }

    @Test
    void delayedOldCloseCannotRemoveReplacementConnection() {
        connect("old"); connect("new");
        repository.disconnect(1L, "old");
        assertThat(service.getSnapshotForUser(2L).users().get("1")).isEqualTo("ONLINE");
        assertThat(version()).isEqualTo(1);
    }

    @Test
    void lateLoginAndReconnectObserveTheSameAuthoritativeSnapshot() {
        connect("a");
        for (long viewer : List.of(2L, 3L, 4L)) {
            assertThat(service.getSnapshotForUser(viewer).users()).containsEntry("1", "ONLINE").containsEntry("4", "OFFLINE");
        }
        repository.disconnect(1L, "a");
        assertThat(service.getSnapshotForUser(2L).users()).containsEntry("1", "OFFLINE");
    }

    @Test
    void expiredLeaseIsOfflineInSnapshotBeforeScheduledCleanupAndCannotBeResurrected() throws Exception {
        repository.touch("connect", 1L, "crashed", "test", "desktop", 60, Long.MAX_VALUE);
        assertEvent("ONLINE", 1);
        await(() -> !Boolean.TRUE.equals(redis.hasKey(PresenceRedisRepository.PREFIX + "session:crashed")));
        assertThat(service.isOnline(1L)).isFalse();
        assertThat(repository.touch("heartbeat", 1L, "crashed", "test", "desktop", 90000, Long.MAX_VALUE)).isFalse();
        repository.cleanupExpired();
        assertEvent("OFFLINE", 2);
        assertThat(version()).isEqualTo(2);
    }

    @Test
    void indexedCleanupPublishesOfflineWithoutAReaderAndPreservesOtherDevices() throws Exception {
        repository.touch("connect", 1L, "crash", "test", "desktop", 60, Long.MAX_VALUE);
        connect("healthy");
        await(() -> !Boolean.TRUE.equals(redis.hasKey(PresenceRedisRepository.PREFIX + "session:crash")));
        service.cleanupExpired();
        assertThat(version()).isEqualTo(1);
        assertThat(service.isOnline(1L)).isTrue();
        repository.disconnect(1L, "healthy");
        assertThat(redis.opsForZSet().size(PresenceRedisRepository.PREFIX + "expiry")).isZero();
        repository.touch("connect", 2L, "only-crash", "test", "desktop", 60, Long.MAX_VALUE);
        await(() -> !Boolean.TRUE.equals(redis.hasKey(PresenceRedisRepository.PREFIX + "session:only-crash")));
        service.cleanupExpired();
        assertThat(version()).isEqualTo(4);
    }

    @Test
    void heartbeatRefreshesMetadataAndLeaseButNeverPublishesOnlineAgain() {
        connect("a");
        String key = PresenceRedisRepository.PREFIX + "session:a";
        Object connectedAt = redis.opsForHash().get(key, "connectedAt");
        assertThat(service.heartbeat(1L, "a", "installation-1", "desktop", Long.MAX_VALUE)).isTrue();
        assertThat(redis.getExpire(key, TimeUnit.MILLISECONDS)).isBetween(80000L, 90000L);
        assertThat(redis.opsForHash().entries(key)).containsEntry("userId", "1")
                .containsEntry("clientId", "installation-1").containsEntry("connectedAt", connectedAt);
        assertThat(version()).isEqualTo(1);
    }

    @Test
    void tokenExpirationCapsLeaseAndAudienceRestrictsSnapshots() throws Exception {
        repository.touch("connect", 1L, "expiring", "test", "desktop", 90000, System.currentTimeMillis() + 100);
        await(() -> !Boolean.TRUE.equals(redis.hasKey(PresenceRedisRepository.PREFIX + "session:expiring")));
        service.cleanupExpired();
        assertThat(service.isOnline(1L)).isFalse();
        PresenceAudience audience = mock(PresenceAudience.class);
        when(audience.visibleUserIds(2L)).thenReturn(Set.of(2L, 3L));
        PresenceService restricted = new PresenceService(repository, audience, 90000);
        assertThat(restricted.getSnapshotForUser(2L).users()).containsOnlyKeys("2", "3");
    }

    @Test
    void threeViewersAcrossTwoServerNodesGetSnapshotsAndLiveMultiDeviceTransitions() throws Exception {
        WebSocketSessionManager nodeA = new WebSocketSessionManager(), nodeB = new WebSocketSessionManager();
        WebSocketTicketService tickets = mock(WebSocketTicketService.class);
        when(tickets.isValid(any())).thenReturn(true);
        PresenceWebSocketBridge bridgeA = new PresenceWebSocketBridge(service, nodeA, tickets, JSON);
        PresenceWebSocketBridge bridgeB = new PresenceWebSocketBridge(service, nodeB, tickets, JSON);
        listener.addMessageListener(bridgeA, new ChannelTopic(PresenceRedisRepository.CHANNEL));
        listener.addMessageListener(bridgeB, new ChannelTopic(PresenceRedisRepository.CHANNEL));
        WebSocketSession target1 = socket(1L, new CopyOnWriteArrayList<>());
        WebSocketSession target2 = socket(1L, new CopyOnWriteArrayList<>());
        bridgeA.connected(target1);
        List<List<JsonNode>> inboxes = new ArrayList<>();
        List<WebSocketSession> viewers = new ArrayList<>();
        for (long id : List.of(2L, 3L, 4L)) {
            List<JsonNode> inbox = new CopyOnWriteArrayList<>(); inboxes.add(inbox);
            WebSocketSession viewer = socket(id, inbox); viewers.add(viewer); bridgeB.connected(viewer);
            assertThat(inbox.stream().filter(e -> e.path("cmd").asText().equals("PRESENCE_SNAPSHOT"))
                    .findFirst().orElseThrow().path("data").path("users").path("1").asText()).isEqualTo("ONLINE");
        }
        bridgeB.connected(target2);
        bridgeA.disconnected(target1, "logout");
        assertThat(service.isOnline(1L)).isTrue();
        bridgeB.disconnected(viewers.get(0), "network_lost");
        bridgeB.disconnected(target2, "last_logout");
        await(() -> inboxes.get(1).stream().anyMatch(PresenceRedisIntegrationTest::targetOffline)
                && inboxes.get(2).stream().anyMatch(PresenceRedisIntegrationTest::targetOffline));
        List<JsonNode> reconnectInbox = new CopyOnWriteArrayList<>();
        bridgeA.connected(socket(2L, reconnectInbox));
        assertThat(reconnectInbox.stream().filter(e -> e.path("cmd").asText().equals("PRESENCE_SNAPSHOT"))
                .findFirst().orElseThrow().path("data").path("users").path("1").asText()).isEqualTo("OFFLINE");
        listener.removeMessageListener(bridgeA); listener.removeMessageListener(bridgeB);
    }

    private static boolean targetOffline(JsonNode e) {
        return e.path("cmd").asText().equals("PRESENCE_CHANGED") && e.path("data").path("userId").asText().equals("1")
                && e.path("data").path("status").asText().equals("OFFLINE");
    }
    private WebSocketSession socket(Long userId, List<JsonNode> inbox) throws Exception {
        WebSocketSession socket = mock(WebSocketSession.class);
        Map<String, Object> attributes = new ConcurrentHashMap<>();
        attributes.put("userId", userId); attributes.put("presenceProtocol", true);
        attributes.put("authorization", new WebSocketTicketService.Authorization(userId, 0, "hash", Long.MAX_VALUE));
        attributes.put("clientId", "test"); attributes.put("deviceType", "desktop");
        when(socket.getAttributes()).thenReturn(attributes); when(socket.isOpen()).thenReturn(true);
        when(socket.getId()).thenReturn(UUID.randomUUID().toString());
        doAnswer(call -> { inbox.add(JSON.readTree(((TextMessage) call.getArgument(0)).getPayload())); return null; })
                .when(socket).sendMessage(any());
        return socket;
    }
    private void connect(String id) { service.userConnected(1L, id, "test", "desktop", Long.MAX_VALUE); }
    private long version() { return Long.parseLong(Objects.requireNonNull(redis.opsForValue().get(PresenceRedisRepository.PREFIX + "version"))); }
    private void assertEvent(String status, long version) throws Exception {
        JsonNode event = events.poll(3, TimeUnit.SECONDS);
        assertThat(event).isNotNull();
        assertThat(event.path("cmd").asText()).isEqualTo("PRESENCE_CHANGED");
        assertThat(event.path("data").path("status").asText()).isEqualTo(status);
        assertThat(event.path("data").path("version").asLong()).isEqualTo(version);
    }
    private static void await(BooleanSupplier condition) throws Exception {
        long deadline = System.nanoTime() + Duration.ofSeconds(3).toNanos();
        while (!condition.getAsBoolean() && System.nanoTime() < deadline) Thread.sleep(10);
        assertThat(condition.getAsBoolean()).isTrue();
    }
}
