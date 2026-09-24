# Presence 部署诊断（2026-09-24）

## 结论

提供的 `im-backend-20260924094321.log` 显示，该后端实例仍运行 Presence 重构前的 WebSocket 连接流程。当前已安装的客户端包含新版协议和 8 秒同步超时处理，但后端升级尚未在这个实例上生效。

因此，客户端等待 `PRESENCE_SNAPSHOT`，旧后端使用 `ONLINE_STATUS`，导致无法完成新版快照同步，最终显示“状态暂不可用”。超时提示修复已生效，真实在线状态验收仍未通过。

## 直接证据

- 日志第 62 行：`2026-09-24T09:32:52.071+08:00`，`ImWebSocketHandler` 输出 `User 2 connected, session=...`。
- 日志第 63 行：`2026-09-24T09:35:48.455+08:00`，同一处理器输出 `User 4 connected, session=...`。
- 上述日志格式存在于提交 `c8bb631` 的旧连接流程；该流程写入用户级 Redis 在线标记并广播 `ONLINE_STATUS`。
- 当前提交 `6d75a4a` 的 `ImWebSocketHandler.afterConnectionEstablished` 已改为调用 `presence.connected(session)`，不再输出上述连接日志。新版 `PresenceService` 输出 `Presence session connected: userId={} sessionId={}`。
- 新版桥接层在认证连接建立后调用 `sendSnapshot`，为携带 `presenceProtocol=2` 的客户端发送 `PRESENCE_SNAPSHOT`。

结论依据是连接代码的日志指纹，而非仅依据“日志中没有 snapshot”：新版快照读取日志目前属于 DEBUG，默认 INFO 日志可能不会输出。后端版本号仍为 `1.0.0`，单看版本号无法区分这两次构建。

## 已核验的本地后端产物

路径：`app/im-backend/im-server/target/im-server-1.0.0.jar`

构建时间：2026-09-23 17:07:16（本机时间）。此前该次 `mvn package` 的 218 项测试通过；本轮未修改后端代码，未重复执行测试。

SHA-256：

```text
08D1978549307C3A9D0804FF2C9BFAA55EF2E915004740BB2C01835E5568BA0C
```

已检查 JAR 包含 `PresenceService`、`PresenceWebSocketBridge`、`PresenceRedisRepository`、`PresenceSnapshot`、`PresenceAudience` 和 `presence.lua`，以及新版连接日志和 `PRESENCE_SNAPSHOT` 协议常量。

## 部署前确认

需先确定当前 1Panel 的 `im-backend` 是挂载 JAR 运行，还是将 JAR 打入镜像。以下命令仅查询镜像、挂载和编排路径，不输出容器环境变量：

```sh
docker inspect im-backend --format 'Image={{.Config.Image}} ImageID={{.Image}} StartedAt={{.State.StartedAt}} Mounts={{json .Mounts}} ComposeWorkingDir={{index .Config.Labels "com.docker.compose.project.working_dir"}} ComposeConfig={{index .Config.Labels "com.docker.compose.project.config_files"}}'
```

- 若挂载 JAR：确认 `/app/app.jar` 对应的宿主机文件，备份并替换为已核验产物，再重新启动后端。
- 若从源码构建镜像：更新当前编排实际使用的源码目录，重新构建后端镜像并重建后端容器。仓库 `app/docker/Dockerfile.backend` 在镜像构建阶段执行 Maven；仅替换本机 `target` 文件或重启原容器不会更新镜像里的代码。
- 沿用实际部署的数据库、Redis、网络及卷配置；本次 Presence 重构无需数据库迁移。

本轮没有执行服务器部署，也没有修改服务器数据。

## 部署后的验证

1. 后端重新建连日志出现 `Presence session connected`。
2. 客户端收到有效 `PRESENCE_SNAPSHOT`，依次记录 `presence snapshot received`、`presence snapshot applied`、`presence sync ready`。
3. `presence snapshot target checked` 中确认当前聊天对象 `inSnapshot=true`，顶部显示服务端给出的在线或离线。
4. WebSocket 重连后重新获取快照，并恢复 `ready`；服务异常时 8 秒超时进入 `error`，不永久停留在同步中。
5. A/B/C 与冯娇的多账号一致性、多设备退出和断网恢复场景仍需在后端升级后完成实际验收。
