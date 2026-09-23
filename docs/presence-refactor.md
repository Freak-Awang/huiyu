# 服务端权威 Presence 重构与验证

实现日期：2026-09-23。代码已完成；真实测试环境的 A/B/C/冯娇界面验收等待环境地址、账号获取方式和部署方式，不记为已通过。

## 修改前审查

| 项目 | 原实现与问题 |
| --- | --- |
| WebSocket | `WebSocketConfig` 注册 `/ws/im`，`WebSocketHandshakeInterceptor` 消费 HTTP 签发的短期 ticket；`ImWebSocketHandler` 分发聊天、Typing、P2P、心跳。 |
| 后端 Presence | Handler 内同时写 Redis、判断 JVM 连接、实现 ONLINE_STATUS 查询与广播。 |
| Redis | `online:{userId}=1`、`presence:{userId}=online/busy/away/...`；没有 TTL、连接记录和异常超时清理。 |
| 会话管理 | JVM Map 支持同用户多个 socket，但移除空 Set 与添加新连接有并发窗口，不能作为跨实例在线依据。 |
| 前端 | `userProfiles` 同时保存资料和 Presence；`Chat.vue` 手动状态、空闲定时器可直接写 Presence。 |
| 初始同步 | 建连后逐个查询已有单聊；没有完整通讯录快照。 |
| 广播范围 | 只覆盖共同会话成员，不能覆盖完整企业通讯录。 |
| 账号退出 | 吊销一个 Token 时关闭该用户所有设备连接。 |

这些问题共同导致：有共同会话、收到过增量、打开过资料卡的客户端知道某个用户在线；其他客户端仍使用缺失或过期状态。MySQL `SysUser.status` 实际是账号启用状态，保留其原含义，不作为在线依据。

修改前：局部查询/手动状态/历史事件 → 用户资料 Store 的 Presence 缓存 → 各页面。

修改后：有效 Redis 连接租约 → PresenceService → 认证后的完整 Snapshot + Redis Pub/Sub 驱动的 WebSocket 增量 → 唯一 Presence Store → 所有显示位置。

## 逐文件修改说明

下表路径相对仓库根目录；每行说明目的、修改内容及协作关系。

| 文件 | 修改及协作 |
| --- | --- |
| `app/im-backend/im-server/src/main/resources/presence.lua` | 原子处理连接、心跳、断开、有效期清理和快照；在同一次 Redis 执行内判定总体状态、递增版本并发布事件，消除跨线程/跨实例先查后写竞态。 |
| `app/im-backend/im-server/src/main/java/com/im/server/presence/PresenceRedisRepository.java` | 封装 Lua 调用、Redis key 与结果解析；只由 PresenceService 使用。 |
| `app/im-backend/im-server/src/main/java/com/im/server/presence/PresenceService.java` | 唯一在线状态入口；提供连接/断开/心跳/单人/批量/快照查询和定时到期清理。 |
| `app/im-backend/im-server/src/main/java/com/im/server/presence/PresenceSnapshot.java` | 统一完整快照 DTO，包含 users、timestamp、version。 |
| `app/im-backend/im-server/src/main/java/com/im/server/presence/PresenceAudience.java` | 复用当前企业通讯录的可见范围：有效账号可见有效成员；留下 canViewPresence/getPresenceSubscribers 扩展点。 |
| `app/im-backend/im-server/src/main/java/com/im/server/presence/PresenceWebSocketBridge.java` | 在现有连接上注册 UUID Presence Session、发送快照、续约、断开清理、校验认证、广播 Redis 事件；保留旧协议只读适配。 |
| `app/im-backend/im-server/src/main/java/com/im/server/config/PresenceRedisConfig.java` | 为每个后端节点建立 Redis Pub/Sub 订阅，把同一权威事件送至该节点的 socket。 |
| `app/im-backend/im-server/src/main/java/com/im/server/websocket/ImWebSocketHandler.java` | 删除用户级 Boolean、手动状态与共同会话 Presence 广播；生命周期和现有 PING 委托桥接层；聊天、Typing、P2P 继续使用原通道。 |
| `app/im-backend/im-server/src/main/java/com/im/server/websocket/WebSocketSessionManager.java` | 使用按 userId 的 compute 保证本地连接集合增删原子；本地路由方法改为 hasLocalSessions/getConnectedUserIds，避免误当全局 Presence；新增按登录 Token 关闭连接；发送失败关闭连接以便恢复快照。 |
| `app/im-backend/im-server/src/main/java/com/im/server/websocket/WebSocketHandshakeInterceptor.java` | 保存票据中的认证绑定、协议版本及经过约束的 clientId/deviceType。 |
| `app/im-backend/im-server/src/main/java/com/im/server/websocket/WebSocketTicketService.java` | ticket 绑定 userId、tokenVersion、Token 哈希对应撤销 key 与 expiresAt；消费、心跳和后台检查可拒绝过期/撤销/禁用账号，不保存原始 JWT。 |
| `app/im-backend/im-server/src/main/java/com/im/server/controller/AuthController.java` | ws-ticket 接口继续返回相同响应形状，内部传递当前认证 Token 创建绑定票据。 |
| `app/im-backend/im-server/src/main/java/com/im/server/service/impl/AuthServiceImpl.java` | 主动退出只撤销和关闭该次登录，保留其他独立登录设备。 |
| `app/im-backend/im-common/src/main/java/com/im/common/util/JwtUtil.java` | JWT 加入唯一 jti，避免同账号同秒登录生成相同 Token；提供到期时间供租约上限使用。 |
| `app/im-backend/im-server/src/main/java/com/im/server/service/impl/ConversationServiceImpl.java` | 将本地消息路由判断改名为 hasLocalSessions，业务行为不变。 |
| `app/im-backend/im-server/src/main/java/com/im/server/service/impl/MessageServiceImpl.java` | 将本地消息路由判断改名为 hasLocalSessions，消息和已读回执行为不变。 |
| `app/im-backend/im-server/src/main/java/com/im/server/service/impl/UserServiceImpl.java` | 用户资料广播改用明确的本地连接 ID 查询名称。通讯录 API 不新增在线字段。 |
| `app/im-backend/im-server/src/main/resources/application.yml` | 显式配置 90 秒租约、5 秒有界清理间隔，支持环境变量覆盖。 |
| `app/im-backend/im-server/pom.xml` | 增加仅 test scope 的 embedded-redis，自动化测试使用独立随机端口真实 Redis，不依赖生产 Redis。 |
| `app/im-web/src/stores/presence.ts` | 唯一 Pinia Presence Store；类型校验、UNKNOWN/READY/STALE 生命周期、完整替换、快照前增量缓冲、版本乱序保护和 reset；不持久化在线数据。 |
| `app/im-web/src/utils/presenceSocket.ts` | 把既有 WebSocket 的两个新事件接入 Store；每次连接进入等待快照阶段，断线只标记 stale。 |
| `app/im-web/src/utils/websocket.ts` | 携带 Presence 协议版本与稳定 clientId；继续原 30 秒心跳与退避重连；增加迟到消息、过期 ticket 请求和并发连接尝试隔离。 |
| `app/im-web/src/stores/auth.ts` | 退出和切换账号清空 Presence，保留原自动登录/Token 恢复逻辑。 |
| `app/im-web/src/stores/userProfiles.ts` | 删除 Presence Map 和写入方法，仅维护用户资料，避免第二套状态。 |
| `app/im-web/src/utils/presence.ts` | 将 UI 状态定义收敛为 unknown/online/offline，并提供纯标签函数。 |
| `app/im-web/src/views/Chat.vue` | 通讯录、搜索结果、组织成员、会话列表、聊天头部、自身头像读取唯一 Store；移除手动在线菜单、空闲自动离开及逐会话查询；Token 变化同步关闭旧连接、重置 Store，再建新连接。 |
| `app/im-web/src/components/ProfileDialog.vue` | 用户资料直接读取同一个 Store，删除“自己默认在线”的推测和外部 Presence 副本。 |
| `app/im-backend/im-server/src/test/java/com/im/server/presence/PresenceRedisIntegrationTest.java` | 真实 Lua、TTL、并发、Redis Pub/Sub、多个观察账号与两个后端连接注册表的集成测试。 |
| `app/im-backend/im-server/src/test/java/com/im/server/presence/PresenceWebSocketBridgeTest.java` | 注册顺序、认证失效、租约失效、重复关闭、旧协议只读、Redis 订阅恢复及已关闭连接测试。 |
| `app/im-backend/im-server/src/test/java/com/im/server/service/impl/AuthPresenceLogoutTest.java` | 退出仅影响当前登录、同秒登录 Token 独立的回归测试。 |
| `app/im-backend/im-server/src/test/java/com/im/server/websocket/WebSocketTicketServiceTest.java` | 更新为认证绑定 ticket 测试，覆盖一次性消费、撤销、到期、版本失效和旧格式票据重签。 |
| `app/im-backend/im-server/src/test/java/com/im/server/websocket/WebSocketSessionManagerTest.java` | 保留多连接路由测试，新增按登录关闭的回归测试。 |
| `app/im-backend/im-server/src/test/java/com/im/server/websocket/ImWebSocketHandlerMessageTest.java` | 适配桥接层依赖与本地路由方法名，保留消息回归。 |
| `app/im-backend/im-server/src/test/java/com/im/server/websocket/ImWebSocketHandlerP2pTest.java` | 适配桥接层依赖，保留原 P2P 回归。 |
| `app/im-backend/im-server/src/test/java/com/im/server/websocket/ImWebSocketHandlerTypingTest.java` | 适配桥接层依赖和路由名称，继续验证 Typing 不写消息/Presence。 |
| `app/im-backend/im-server/src/test/java/com/im/server/service/impl/UserServiceImplTest.java` | 适配本地连接查询方法名，保留用户资料广播测试。 |
| `app/im-web/src/stores/presence.test.ts` | 覆盖首连、重连替换、乱序/重复、较晚快照、Redis 版本恢复、账号隔离、多个 Vue 消费者一致性和非法协议数据。 |
| `app/im-web/src/utils/websocket.test.ts` | 覆盖既有 socket 的 Snapshot 重连路径、旧回调隔离、并发 ticket 请求；确认聊天/Typing 不会推导 Presence。 |
| `app/im-web/src/stores/auth.test.ts` | 新增退出和切换账号清理 Presence 的实际 Store 测试，保留自动登录测试。 |
| `app/im-web/src/stores/userProfiles.test.ts` | 验证资料 Store 不再含 Presence；其余资料更新测试保留。 |
| `docs/presence-refactor.md` | 本交付文档：审查、文件说明、协议、数据流、测试和部署边界。 |

## Redis 设计

使用 `im:{presence}:` 前缀；`{presence}` 为公共 hash tag，相关数据位于同一 Redis Cluster slot。当前实现按现有单 Redis 部署验证，未进行真实 Cluster 验收。

| Key / Channel | 类型 / 内容 | TTL / 清理 |
| --- | --- | --- |
| `im:{presence}:session:{sessionId}` | HASH：userId、clientId、deviceType、connectedAt、lastHeartbeatAt | 每次有效 PING 续约至 `min(Redis当前时间+90000, Token expiresAt)`；正常断开立即删除。 |
| `im:{presence}:user:{userId}:sessions` | ZSET：member=sessionId，score=有效期截止毫秒 | score 是权威租约；每次操作先排除到期成员；清空后 Redis 自动删除空 key。 |
| `im:{presence}:expiry` | ZSET：member=userId，score=该用户最近一条租约的到期时间 | 5 秒一次只查询已到期索引，单批最多 256 个用户；不执行 KEYS/SCAN 全量扫描。 |
| `im:{presence}:online` | HASH：当前已发布为 ONLINE 的 userId → ONLINE | 只用于事件去重；读取状态仍重新检查有效 Session。最后租约失效时删除对应 field。 |
| `im:{presence}:version` | 单调递增整数 | 无 TTL；每次总体状态变化递增，Snapshot 返回原子观察版本。 |
| `im:{presence}:changed` | Pub/Sub Channel | Lua 原子发布 PRESENCE_CHANGED；每个节点转发至本地有权限的连接。 |
| `ws-ticket:{ticket}` | 一次性 JSON：userId/tokenVersion/revocationKey/expiresAt | 保留原 30 秒 TTL；GETDEL 消费。原始 JWT 不写入该记录。 |

`online` HASH 不是单 Boolean 权威方案，它是转换去重索引。ONLINE/OFFLINE 始终取决于用户 ZSET 中 score 大于 Redis 当前时间的有效租约数量。Session HASH 提供有 TTL 的连接元信息；没有使用 MySQL 在线字段。

默认心跳继续为 30 秒。断电、崩溃、网络黑洞导致的最后一条租约，在最后有效心跳约 90 秒后失效；正常负载下离线广播再延迟不超过一轮 5 秒清理间隔。大量积压按 256 个到期用户分批消化，因此不承诺固定 95 秒上限。Snapshot/在线查询会即时排除已到期租约，不等待清理任务。

## WebSocket 协议

继续 `/ws/im`，继续 `cmd/seq/data` 风格。新客户端连接携带 `presenceProtocol=2`、clientId、deviceType；连接 UUID 由后端生成，每次重连不同。clientId 只作连接元信息，可以保存在本机，不参与在线判断。

认证、注册连接后，服务端主动发送完整可见目录快照，不另设 HTTP Presence 接口。

```json
{
  "cmd": "PRESENCE_SNAPSHOT",
  "data": {
    "timestamp": 1790140000000,
    "version": 42,
    "users": {
      "10001": "ONLINE",
      "10002": "OFFLINE",
      "10003": "ONLINE"
    }
  }
}
```

只有总体状态发生变化才发布：

```json
{
  "cmd": "PRESENCE_CHANGED",
  "data": {
    "userId": "10001",
    "status": "ONLINE",
    "updatedAt": 1790140000100,
    "version": 43
  }
}
```

```json
{
  "cmd": "PRESENCE_CHANGED",
  "data": {
    "userId": "10001",
    "status": "OFFLINE",
    "updatedAt": 1790140030000,
    "version": 44
  }
}
```

Redis 在 Lua 内按顺序分配版本并发布。不同节点/执行线程转发可能交错，因此前端按每个用户的版本和快照水位拒绝旧事件。快照前的增量按用户缓冲，快照后仅重放更新的版本；快照完整替换目录，不做简单 merge。连接恢复时允许重建版本基线，以应对 Redis 恢复后的计数器回退。

旧客户端没有 `presenceProtocol=2` 时，桥接层把同一权威快照/事件转换为已有 ONLINE_STATUS 形状。旧的手动 status 请求只返回当前权威状态，不能修改在线状态。新客户端只消费两种新事件。升级前签发的旧格式 ticket 需要重新申请，原有自动重连会完成该过程。

## 完整数据流

1. **用户上线**：HTTP 登录获得 Token → 签发并消费一次性 ticket → 校验账号与 Token 绑定 → 创建新的连接 UUID → Lua 写 HASH/租约 ZSET → 有效连接 0→1 才发布 ONLINE → 将连接加入本地路由表 → 发送完整 Snapshot。
2. **用户下线**：正常关闭/异常关闭回调 → 仅注销该连接 UUID → Lua 检查剩余有效租约 → 1→0 才发布 OFFLINE；重复关闭不重复广播。
3. **新账号登录**：旧 socket 关闭且旧回调失效 → reset Presence → 新 Token 建连 → Snapshot 包含此前已在线的联系人 → Store READY → 各组件读取同一份数据，无须对方重新登录。
4. **WebSocket 重连**：断线仅标 stale，保留最后一次服务端观察 → 原指数退避或网络恢复触发重连 → 新 ticket、新 UUID → 完整 Snapshot 替换并校准 → 继续增量；不依赖断线期间事件。
5. **同账号多个客户端**：每条连接各有租约；1→2 不发 ONLINE，2→1 不发 OFFLINE；旧连接迟到关闭只删除旧 UUID，保留新连接。
6. **主动退出**：客户端先正常关闭 socket → reset Store → HTTP 吊销本次登录 Token → 后端关闭绑定该 Token 的连接；其他独立登录 Token 不受影响。同一 Token 共享的多个窗口属于同一次登录。
7. **异常断网/崩溃/服务重启**：最后心跳停止续约 → 租约到期 → 有界索引任务删除失效租约并广播最终 OFFLINE；客户端重新连接时新建 Session，Snapshot 只统计有效租约。
8. **Token 失效**：租约截止时间不超过 Token 到期时间；每次心跳检查撤销、版本与账号状态；后台每 30 秒检查本地连接，异常认证关闭连接并注销租约。
9. **Redis 订阅断开恢复**：Pub/Sub 无重放能力；重新订阅后关闭已有本地 socket，让现有自动重连重新获取 Snapshot 和版本基线；事件处理失败也触发重连，避免静默保留错误状态。

Presence 与 Typing 完全独立。Typing 消息、收发聊天、本地网络状态、窗口焦点、最近活跃时间均不写 Presence。勿扰通知设置仍独立使用。

## 验证结果

自动化验证在 Windows / Java 17 / Node 环境执行。

| 检查 | 已执行结果 |
| --- | --- |
| `mvn -B test` | 首轮 215 项通过；后续新增回归一并在最终 package 阶段执行。 |
| `mvn -B package` | 最终 218 项通过，0 失败、0 错误、0 跳过；Spring Boot JAR 打包成功。 |
| `npx vue-tsc -b` | 通过。 |
| `npm run build` | 通过，Vite 渲染端构建成功。 |
| `npm run build:electron` | 通过，Electron 主进程 TypeScript 构建成功。 |
| `npm test -- --reporter=dot` | 43 个测试文件，427 项通过。 |
| 真实 Redis 集成 | 9 项通过，覆盖首次/重复/多端连接、最后断开、并发、迟到关闭、TTL、续约、Token 到期、范围过滤、两个后端节点和三个观察账号。 |
| 真实 A/B/C/冯娇界面操作 | 尚未执行，等待测试环境地址、账号获取方式和部署方式。自动化的模拟 socket 不冒充真实 Electron 人工验收。 |

Redis 测试库依据 [embedded-redis 项目说明](https://github.com/codemonstur/embedded-redis/blob/embedded-redis-1.4.3/README.md)启动独立本机进程，随机选择未占用端口，仅绑定 loopback，关闭持久化。测试 finally / AfterAll 停止进程。Windows 随库 Redis 为 5.0.14.1；本仓库部署配置为 Redis 7.4.9，真实环境版本验证仍属于部署后验收。

最终检查 `git diff --check` 通过，测试启动的 Redis 已退出，没有遗留验证服务器。构建过程只有 JVM 测试代理共享提示和既有测试的废弃 API 提示，没有编译或打包失败。后端构建日志位于 `app/im-backend/presence-build.log`，前端测试日志位于 `app/im-web/presence-tests.log`，这些本地日志被 Git 忽略。

## 部署与验收注意

- 先升级全部后端实例，再发布新版客户端；不要长期混跑旧的用户级 Boolean 后端与新的 Session Presence 后端。
- 旧的 `online:*` / `presence:*` 数据不再读取或写入；本次没有批量删除 Redis 中历史 key，避免触及现有环境。
- 无数据库迁移。新状态菜单遵循本次二值在线定义，移除了手动 online/busy/away 与空闲状态对 Presence 的控制。
- 本次跨节点扩展的是 Presence；既有聊天/P2P 路由的部署能力未做无关重构。
- 单节点宕机后的遗留连接依靠租约到期收敛；无网络连接的客户端显示的是最后观察值，重连后重新校准，不将“自己的网络断开”推导为“别人全部离线”。
- 真实验收按用户原场景执行：冯娇先上线 → A/B/C 分别稍后登录 → 三端检查通讯录/会话/头部/资料 → 双设备依次退出 → B 断网期间对方状态变化 → B 恢复后 Snapshot 校准。还需同时检查聊天、未读、会话同步、自动登录及 Typing 回归。
