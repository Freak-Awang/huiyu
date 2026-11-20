# 群聊文件传输实现与验证

日期：2026-09-24

## 1. 修改前的真实调用链

### 单聊文件

`Chat.vue` 文件选择、原生选择或拖放 → `attachmentDrafts` → `attachmentQueue` → `p2pTransfers.createOffer()` → `P2P_OFFER_CREATE` → `ImWebSocketHandler` 校验单聊成员及桌面能力 → `MessageServiceImpl.sendP2pMessage()` 保存 FILE/FOLDER 消息 → P2P 分享授权记录。

接收时 `p2pTransfers.receiveAttachment()` 通过现有信令建立 WebRTC DataChannel，分块读取/写入由 `electron/p2pNative.ts`、`p2pSources.ts`、`p2pReceive.ts` 处理；接收文件经过哈希校验和提交后完成。`p2pTaskStorage.ts` 保存本机任务。暂停、失败、恢复、停止分享及重连均由原有 P2P Store 和原生任务实现处理。

消息列表直接渲染 `FileMessageCard.vue`，复用 `TransferCenterItem`，操作经 `handleP2pCardAction()` / `handleTransferAction()` 进入 P2P Store。打开和定位走原生 `openP2pResult` / `revealP2pResult`，另存为走 `saveP2pAs`。

当前版本**没有单聊普通文件的服务端 fallback**；旧普通服务端附件已停用。原有服务端文件 API 只允许图片和头像：`/api/files/upload/image`、`/api/files/upload/avatar`、`/api/files/download/{fileId}`。因此本次扩展的是现有存储、元数据、配额和下载服务，而不是恢复单聊 fallback。

### 消息、群聊及数据库

- 前端 `Message`：`messageId`、`conversationId`、`senderId`、`messageType`、JSON 字符串 `content`、`clientMsgId`、`status`、`createdAt` 和已读字段；P2P 内容使用 `transferMode: p2p_lan`、`transferId`、`kind`、`name`、`totalSize`、哈希。
- 数据库 `im_message`：一条消息包含 `conversation_id`、`sender_id`、`message_type`、`content`、`status`、`client_msg_id` 等。会话类型在 `im_conversation.type`，1 为单聊、2 为群聊；没有新增 `receiverId` 或消息表中的群聊类型字段。
- 群文本/图片：`createMessageSender()` → `MESSAGE_SEND` → `MessageServiceImpl.sendMessage()` → 一条 `im_message` + 现有 `im_message_delivery` 投递记录 → `MESSAGE_ACK` → `MESSAGE_RECEIVE` 广播给其他在线成员。
- `chat.ts` 负责按 messageId/clientMsgId 合并、未读、会话预览和排序；`localMessageStore.ts` / `electron/localMessages.ts` 保存消息。历史与离线补拉沿用 `getMessages()`、`getPendingMessages()`。
- 群成员通过 `im_conversation_member` 表示，退群/移除删除成员记录；解散删除群及成员。当前历史规则允许现有成员查看入群前历史。

## 2. 修改方案与实际文件

### 修改的应用文件

| 路径 | 修改原因 |
| --- | --- |
| `app/im-backend/im-server/src/main/java/com/im/server/service/FileMetadataService.java` | 增加有效群及当前成员校验，复用现有文件元数据 |
| `app/im-backend/im-server/src/main/java/com/im/server/service/FileUploadService.java` | 普通群文件复用同一保存、SHA-256、配额及 UUID object key；读取现有大小配置 |
| `app/im-backend/im-server/src/main/java/com/im/server/service/FileDownloadService.java` | 群文件下载要求有效成员和未撤回 FILE 消息关联，不允许上传者或管理员绕过 |
| `app/im-backend/im-server/src/main/java/com/im/server/controller/FileController.java` | 暴露通用附件上传及大小策略；下载复用 Range、attachment 响应和禁止缓存，支持空文件 |
| `app/im-backend/im-server/src/main/java/com/im/server/service/impl/MessageServiceImpl.java` | 接受群 FILE 的服务端存储策略，保存可信元数据，校验重试消息所属会话/类型 |
| `app/im-web/src/api/file.ts` | 复用 HTTP 客户端，增加上传、大小策略、下载进度和取消 |
| `app/im-web/src/api/message.ts` | FILE 摘要支持服务端文件名，保持 P2P 内容兼容 |
| `app/im-web/src/utils/fileTransfer.ts` | 为统一 FILE 内容增加服务端存储策略及解析 |
| `app/im-web/src/views/Chat.vue` | 群文件选择、拖放、上传前卡片、操作、重试、历史恢复及账号清理 |
| `app/im-web/src/components/FileMessageCard.vue` | 同一卡片按存储策略展示已发送、下载进度、失败和本机操作 |
| `app/im-web/src/components/TransferCenter.vue` | 共享卡片类型补充服务端策略字段和另存为操作类型 |
| `app/im-web/src/components/context-menu/useChatContextMenus.ts` | 群文件右键下载、打开、定位、另存为 |
| `app/im-web/src/types/desktop.d.ts` | 通用本机文件能力声明 |
| `app/im-web/electron/main.ts` | 注册本机文件保存/打开能力 |
| `app/im-web/electron/preload.cts` | 白名单 IPC 桥接 |

### 新增文件

- `app/im-web/src/stores/serverFiles.ts`：FILE 的服务端存储策略。上传状态与本机下载状态分开，复用 Chat Store、现有消息发送器和哈希 Worker。
- `app/im-web/electron/downloadedFiles.ts`：按账号/fileId 保存已下载文件和持久记录，校验后原子保存；只允许操作主进程保存的路径，另存为只接受系统对话框选择的路径。
- `app/im-web/src/stores/serverFiles.test.ts`。
- `app/im-web/electron/downloadedFiles.test.ts`。
- `app/im-backend/im-server/src/test/java/com/im/server/service/FileMetadataServiceTest.java`。
- 本报告 `docs/group-file-transfer.md`。

### 扩展的测试文件

- `app/im-web/src/components/FileMessageCard.test.ts`
- `app/im-web/src/stores/chat.test.ts`
- `app/im-web/scripts/scroll-fixture/index.ts`
- `app/im-backend/im-server/src/test/java/com/im/server/controller/FileControllerTest.java`
- `app/im-backend/im-server/src/test/java/com/im/server/service/FileDownloadServiceTest.java`
- `app/im-backend/im-server/src/test/java/com/im/server/service/FileUploadServiceTest.java`
- `app/im-backend/im-server/src/test/java/com/im/server/service/impl/MessageServiceImplTest.java`
- `app/im-backend/im-server/src/test/java/com/im/server/websocket/ImWebSocketHandlerMessageTest.java`

## 3. 数据库、接口及状态

**数据库变化：无。无需 Flyway migration。** 沿用 `im_file`、`im_message`、`im_conversation`、`im_conversation_member` 及已有投递表。一个发送成功的群文件对应一份存储对象和一条消息；投递表继续记录各成员的消息投递/已读，不记录成员下载状态。

新增/扩展 API：

| 接口 | 行为 |
| --- | --- |
| `GET /api/files/policy` | 返回现有 `file.small-file-max-size` 为 `maxUploadSize` |
| `POST /api/files/upload` | multipart `file`、`conversationId`；校验有效群及成员，复用原存储服务 |
| `GET /api/files/download/{fileId}` | 扩展现有认证下载，校验群、成员及已发布 FILE 关联，返回文件流 |

存储类型仍由 `FILE_STORAGE` 控制，未修改 local/MinIO 配置、目录结构或存储路由。群上传大小取现有 `FILE_SMALL_FILE_MAX_SIZE`（当前默认 100 MiB），不增加群专用大小常量；HTTP multipart 的既有 512 MiB 限制未修改。单聊 P2P 的大文件策略未修改。

WebSocket 事件不变，继续使用 `MESSAGE_SEND`、`MESSAGE_ACK`、`MESSAGE_RECEIVE`。群由 `conversationId` 查询，不传具体接收用户。FILE 内容示例：

```json
{
  "transferMode": "server",
  "fileId": "7",
  "name": "report.pdf",
  "fileName": "report.pdf",
  "fileSize": 1234,
  "contentType": "application/octet-stream",
  "sha256": "服务端计算的 SHA-256",
  "url": "/api/files/download/7"
}
```

任意附件强制下载 MIME，不信任上传者声明的图片类型。发送消息时由数据库重建文件名、大小、哈希及 URL，并验证文件上传者和所属群；禁止跨群借用 fileId。

发送过程：先以附件草稿 ID 作为稳定的 clientMsgId 插入本机 FILE 卡片 → 获取大小策略 → 上传 → 将 fileId 等元数据合入现有消息并持久化 → 交由现有消息发送器 → ACK 后显示已发送。上传达到 100% 仍等待消息 ACK，不等任何成员下载。

接收过程：从持久化 JSON 渲染未下载卡片 → 带认证按需下载 → 检查大小与 SHA-256 → 原生层再校验并原子写入 → 打开/定位/另存为。下载状态不写回消息或发送给其他成员。桌面版保留按账号/fileId 的本机记录，下载和文件操作统一通过 Electron 本机接口完成。

上传或消息发送失败可在原卡片重试。已上传的文件重试只发送原 fileId/clientMsgId，服务端仍幂等；WebSocket 超时不生成第二条成功消息。下载失败或取消可以重新下载。进程重启后未完成上传须重新选择原文件；已成功上传的元数据及成功消息不依赖临时 File。

## 4. 历史、权限和兼容行为

- 群 FILE 沿用普通群消息广播、离线投递、分页历史、未读和会话排序；摘要为 `[文件] 文件名`。
- 历史、退出重登、客户端重启时发送卡片直接从消息 SENT 恢复，不显示等待接收或仍在分享。
- 新成员遵循统一历史策略；退出/被移除的成员及解散群不能重新下载。即使是上传者或管理员也必须通过群成员校验。未发布、已撤回、失效文件不能通过附件下载入口读取。
- 已下载到本机的文件属于用户本机副本，退群不会远程删除其本机文件。
- 两个同名文件分别用服务端 UUID object key 和本机 fileId 路径保存，不互相覆盖。
- 单聊 P2P Store、信令、DataChannel、原生任务和接收实现未改写。群文件不会创建 P2P offer 或为成员逐个建连接。
- 本次支持群文件；群文件夹入口提示先压缩成文件发送。没有新增群专用卡片、群文件协议或下载人数统计。

## 5. 执行验证

| 检查 | 结果 |
| --- | --- |
| `npm run build` | TypeScript / Vue 构建通过 |
| `npm run verify` | Vue 构建、Electron TypeScript 编译及全部当时的 502 项测试通过 |
| 最终 `npm test` | 47 个文件、503 项测试通过（含随后增加的群 FILE 未读/摘要/历史测试） |
| `mvn test -q` | 通过 |
| `mvn package -q` | 232 项测试，0 失败、0 错误、0 跳过；JAR 打包成功 |
| `vue-tsc --noEmit -p scripts/scroll-fixture/tsconfig.json` | 通过 |
| `node scripts/test-chat-scroll.mjs` | 27 项实际 Electron 交互检查 + 3 项独立进程冷启动检查通过 |
| `npm run test:file-card-ui` | 7 组实际 Electron 卡片布局、按钮、键盘和状态刷新检查通过 |

新增测试覆盖：群文件 A/B/C 收发与独立下载状态、离线补拉、新成员历史、重新登录/冷启动、上传失败及重试、ACK 丢失重试与重复推送、未读/摘要/排序、无权限下载、移除上传者、解散群、跨群/跨上传者 fileId、同名文件、空文件、大小配置、文件损坏、下载失败、磁盘失败、账号切换后的迟到事件及本机文件丢失。

单聊回归：已有 P2P 发送、接收、分块、暂停/恢复、哈希、失败、任务持久化、重连及大文件边界测试均通过；图片与普通消息测试通过。单聊服务端 fallback 在当前版本不存在，故不存在可执行的 fallback 回归路径。

实际 Electron 使用隔离测试账号、模拟 HTTP/WebSocket 和本地文件夹具；本机文件持久化测试使用临时磁盘目录。未在三台真实设备上连接生产服务测试，也未做物理断网测试。验证没有启动长期运行的开发/后端服务器；Electron 检查完成后已退出。
