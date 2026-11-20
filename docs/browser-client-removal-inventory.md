# 聊天浏览器端清理清单

整理日期：2026-11-19。执行日期：2026-11-20。核对基线：`9d32fe2`（修改架构）。

范围已确认：保留管理后台 `app/im-admin`，只清理聊天客户端的浏览器兼容逻辑。第 1–5 节保留删除前的盘点和实施依据，第 6 节记录本次执行结果。代码清理已执行，未修改管理后台、后端业务代码或用户运行数据。

## 1. 当前结构与结论

| 部分 | 当前用途 | 处理结论 |
| --- | --- | --- |
| `app/im-web` | 包名为 `arttalk-desktop`，包含 Vue 渲染层、Electron 主进程和桌面打包配置 | 保留整个工程；只在文件内部清理浏览器分支 |
| `app/im-web/src`、`index.html`、`public`、`vite.config.ts`、TypeScript 配置 | 桌面界面及渲染层构建 | 保留 |
| `app/im-web/electron`、`build`、`build:desktop` | 本机存储、窗口、P2P、更新、证书和安装包 | 保留 |
| `app/im-admin` | 用户、部门、客户端版本管理 | 全部保留 |
| `app/im-backend` | 桌面端和管理端共用的服务 | 保留；不根据 `Web`、`websocket` 命名删除服务 |
| Docker / Nginx | API、WebSocket 和 `/admin` 网关 | 当前有效配置已经没有聊天网页的静态产物挂载 |

`app/im-web/README.md` 已声明渲染层不作为独立网页部署。`electron/main.ts` 的 `createMainWindow` 在生产环境加载 `dist/index.html`，开发环境通过 `VITE_DEV_SERVER_URL` 加载 Vite 页面。`package.json` 的桌面打包配置包含 `dist/**` 和 `dist-electron/**`。

因此，目前没有已确认可以整目录删除的独立聊天 Web 工程，也没有仅为聊天浏览器端安装、可以直接卸载的独立 npm 依赖。清理主体是共享文件中的分支、字段和文案。

已检查的部署入口：

- `app/docker/docker-compose.yml`、`docker-compose.intranet.yml`：只挂载 `../im-admin/dist`，没有 `../im-web/dist`。
- `app/docker/nginx/nginx.conf`、`nginx.dev.conf`：保留 `/admin`、`/api`、`/ws`。
- `.github/workflows/desktop-release.yml`：是桌面发布流水线，必须保留。
- `.github/workflows/verify.yml`：`Install IM web dependencies`、`Build IM web` 只是旧名称，步骤实际验证桌面渲染层和 Electron；可改名，不能删除步骤。

以上是仓库配置核对，不代表已经检查或变更线上服务器。

## 2. 明确的清理项

下表路径除特别注明外均相对于 `app/im-web/`。每项均指局部代码，不能整文件删除。

| 编号 | 文件 / 定位 | 当前浏览器兼容逻辑 | 删除时保留的能力 |
| --- | --- | --- | --- |
| B01 | `src/components/SettingsDialog.vue`：192、201、271、389 行 | “浏览器模式”“浏览器版”文案及对应展示 | 本机存储位置、消息缓存、版本和更新；读取失败显示实际错误或加载状态 |
| B02 | `src/utils/messageMenuActions.ts`：`copyMessageText`、`copyMessageImage`、`openMessageLink` | 无 preload 时调用 `navigator.clipboard`、`ClipboardItem`、`window.open` | `imDesktop.copyText/copyImage/openExternal`；链接校验、图片读取与大小限制 |
| B03 | `src/components/context-menu/useChatContextMenus.ts`：`openInputMenu` 内的 `run`（205 行） | 无 `editCommand` 时回退 `document.execCommand` | Electron 编辑命令和失败反馈；输入框键盘快捷键 |
| B04 | `src/utils/avatarArchive.ts`：`database`、`readAvatar`、`writeAvatar` | 没有本机头像 API 时使用 `arttalk-local-avatars` IndexedDB | `imDesktop.readAvatar/writeAvatar`；账号和服务器隔离、头像版本缓存 |
| B05 | `src/stores/serverFiles.ts`：`restore`、`download`、`localAction` | 没有本机文件 API 时读写 IndexedDB，创建 Blob URL 和 `<a download>` 触发网页下载 | `localFileState/saveDownloadedFile/downloadedFileAction`，大小 / SHA-256 校验、取消、过期处理和账号切换隔离 |
| B06 | `src/stores/serverFiles.ts`、`src/components/TransferCenter.vue`、`FileMessageCard.vue`、`context-menu/useChatContextMenus.ts` | `browserDownload` 字段及“保存到下载目录”、禁用打开/定位等分支 | 已下载文件的打开、定位、另存为；与 B05 同步移除字段及引用 |
| B07 | `src/stores/chat.ts`：`fetchMessages`，`src/views/Chat.vue`：`runChatSearch` | 非桌面端直接读取服务端历史消息、调用 `searchServerMessages` | 桌面端本地历史读取和本地搜索；桌面分支中已有的服务端分页同步必须保留 |
| B08 | `src/utils/websocket.ts`：98 行 | `deviceType=${window.imDesktop ? 'desktop' : 'web'}` | 聊天客户端固定声明 `desktop`；保留票据、clientId、presenceProtocol、重连逻辑 |
| B09 | `src/utils/localAvatars.ts`：`avatarScope`、`versionId` | `getServerOrigin() || window.location.origin` 的同源网页回退 | 使用有效服务器地址隔离头像；未配置地址时应明确处理，不能错误地将 `file://` 当作服务端 |
| B10 | `docs/group-file-transfer.md`：100 行（仓库根目录下），以及相关代码注释 | “浏览器版使用浏览器下载”等双端说明 | 与实际桌面端行为一致的说明；CI 步骤名称改为 desktop / renderer |

B05 清理后，`serverFiles.ts` 中仅用于网页下载的 `LocalTransfer.url`、Blob URL 回收逻辑、`localAttachments` 导入可以随引用一起删除。`localAttachments.ts` 的 `hasLocalAttachment` 当前仅由该回退分支调用，可在复查无引用后删除；该文件本身不能删除，见下文。

B07 清理后，`src/api/message.ts` 的服务端 `searchMessages` 包装函数是后续删除候选：当前生产调用点是 `Chat.vue` 的非桌面分支。删除前复查测试和其他调用；不顺带删除整个消息 API 文件或后端搜索接口。

## 3. 必须先完成收敛，再决定删除的部分

### 3.1 桌面桥接和启动行为

涉及：`src/main.ts`、`src/App.vue`、`src/types/desktop.d.ts`、`src/router/index.ts`、`src/components/DesktopWindowControls.vue`、`src/stores/update.ts`、`conversationDrafts.ts`、`messageLibrary.ts`、`src/utils/localMessageStore.ts`。

当前 `window.imDesktop` 及许多方法是可选类型，部分缺失时会静默返回空结果。建议先统一桌面桥接入口，在应用启动时检查必需能力；缺失时显示可诊断的启动错误，再逐项去掉“作为浏览器继续运行”的分支。

不能机械删除所有 `?.`、`typeof window`、`catch` 和能力检查：部分属于单元测试环境、登录态、功能可用性或 IPC 异常处理。尤其 `fetchPendingMessages` 要求本机消息保存成功后才 ACK；不能让本机 API 缺失被当作保存成功。

### 3.2 文件选择、拖放和 P2P 文件源

涉及：

- `src/views/Chat.vue`：`handleAttachmentDrop` 的 `collectDroppedItems` 回退、`guardP2pPicker`、`onSendFolder`、`addAttachmentFolder`。
- `src/utils/fileDrop.ts`：`collectDroppedItems` 和递归遍历目录的辅助函数。
- `src/stores/attachmentDrafts.ts`：`addFolder`、`folderFiles` / `folderDirectories` 及相关指纹逻辑。
- `src/stores/p2pTransfers.ts`：`createOffer` 中的 `prepareP2pFile/prepareP2pFolder` 分支、`sendSourceFiles` 中直接读取 `File.slice` 的分支。
- `src/utils/p2pProtocol.ts`：基于 `File` 的准备函数，以及它们专用的辅助函数和类型字段。

这些是可收敛到原生文件源的候选，但不是已经独立的浏览器功能：P2P 当前本身要求桌面能力，渲染层 `File` 路径仍可用于桌面草稿和测试。先确保单聊文件和文件夹全部进入 `pickP2pSources/importP2pSources`，再按实际无调用的结果删除旧路径。

保留群聊的普通文件选择、图片选择和粘贴图片。`onSendFile` 仍用于群聊上传；`File`、`Blob`、`DataTransfer` 并非网页专属。`fileDrop.ts` 中的拖拽判断、目录识别、`DragDepthTracker` 仍服务桌面端，不能整文件删除。

### 3.3 表情加载与开发测试

`src/features/emoji/composables/useEmojiCatalog.ts` 在 `file://` 下通过 preload 加载清单，其他情况下使用 `fetch`。后者也用于 Electron 加载 Vite 开发页面。

`scripts/test-emoji-ui.mjs` 在 `--dev` 模式启动 Vite，默认构建本地测试页面；`test-emoji-electron.mjs` 在 Electron 中加载对应页面。文件卡片、滚动、右键菜单测试也使用 `BrowserWindow`。这些不是独立浏览器产品测试，不应按 `ui`、`html`、`BrowserWindow` 名称删除。

表情 `fetch` 分支可保留为开发支持；若统一改走 IPC，必须同时保证开发资源路径和测试夹具可用。生产 `file://` 加载、相对资源路径和 hash 路由继续保留。

### 3.4 后端设备类型兼容

`app/im-backend/im-server/src/main/java/com/im/server/websocket/WebSocketHandshakeInterceptor.java` 目前将未明确声明为 `desktop` 的连接记作 `web`，presence 层继续记录设备类型。

先处理客户端 B08。本次不直接把服务端未知连接都改成 `desktop`，也不顺带删除设备类型协议、历史数据或 Redis 状态。若后续还要禁止旧聊天浏览器客户端连接，需要单独定义服务端准入行为；删除前端兼容代码本身不构成访问控制。

## 4. 明确保留，避免误删

| 文件 / 能力 | 保留原因 |
| --- | --- |
| `src/utils/localAttachments.ts` | `chatImages.ts` 在桌面端也用 `arttalk-chat-attachments` IndexedDB 存储聊天图片，没有对应的原生图片归档替代；图片在服务端过期后仍需读取本机副本 |
| `src/utils/chatImages.ts`、`useImageUrlCache.ts`、`localAvatars.ts` | 图片和头像缓存是桌面业务能力；只清理已定位的网页回退 |
| `localStorage` 的登录、服务器地址、最近会话和表情偏好 | Electron 渲染层仍使用这些存储；不清除用户数据 |
| `src/utils/fileHash.ts`、`src/workers/fileHash.worker.ts` | `serverFiles.ts` 桌面下载仍通过 Worker 校验 SHA-256 |
| WebSocket、WebRTC、`RTCPeerConnection`、`RTCDataChannel` | 桌面聊天和 P2P 传输正在使用 |
| `src/config/runtime.ts`、Vue、Pinia、Axios、Vue Router、Vite | 桌面渲染层和服务端通信依赖 |
| `index.html`、`base: './'`、`createWebHashHistory()`、`dist` 打包配置 | Electron 生产页面的入口与资源解析依赖 |
| `npm run dev`、`build`、`build:renderer`、`VITE_DEV_SERVER_URL` | 桌面开发和构建链仍需要；名称不是判定是否网页专属的依据 |
| Electron 的 `shell.openExternal` 与窗口导航限制 | 桌面端打开外部链接及窗口安全边界 |
| 后端 CORS、WebSocket 配置以及 `/api`、`/ws` 代理 | Electron 渲染层和管理后台仍需访问服务 |
| MinIO、文件存储和数据库迁移 | 桌面文件 / 图片和发布管理仍在使用；没有浏览器专属数据表删除项 |

本轮不建议将 `app/im-web` 改名：发布流水线、E2E 脚本、证书恢复脚本等均引用该路径。目录改名可以另做，不是移除浏览器支持的前提。

## 5. 后续执行顺序与验收

1. 建立统一的桌面启动 / 桥接约束，更新测试 mock；保留实际 IPC 故障处理。
2. 清理 B01–B04、B08–B10，以及 B05–B06 的网页下载链；保留图片 IndexedDB 缓存。
3. 清理 B07 的非桌面历史与搜索分支，保留桌面服务端同步和“落盘后 ACK”的顺序。
4. 单独收敛文件选择 / 拖放 / P2P 文件源，再删除确认无调用的函数与类型。逐项更新相关测试，不整批删除测试覆盖。
5. 同步文档和 CI 显示名称；继续保留管理后台的构建、部署和验证。

执行删除时的验证范围：

- `app/im-web`：`npm.cmd run verify`，覆盖渲染层构建、Electron 编译与单元测试。
- 重点复查 `chat.test.ts`、`websocket.test.ts`、`serverFiles.test.ts`、`FileMessageCard.test.ts`、`localAvatars.test.ts`、`chatImages.test.ts`；P2P 改动涉及 `attachmentDrafts.test.ts`、`fileDrop.test.ts`、`p2pProtocol.test.ts`、`p2pTransfers.test.ts`。
- 涉及 UI / 夹具时运行现有文件卡片、表情、右键菜单和滚动脚本；验证 Vite 开发页面及打包后 `file://` 场景。
- 桌面回归：登录 / 自动登录、历史 / 搜索 / 离线消息、文件下载与重启后打开、图片 / 头像缓存、单聊 P2P、群聊上传、剪贴板、外链、窗口、通知和更新。
- 管理后台保留用户 / 部门 / 版本管理入口；如调整共享 CI 或部署配置，再执行管理端构建和测试以及相关配置校验。
- 如果启动本地验证服务，先检查同端口或同工作区残留进程；结束时停止本轮启动的验证进程。

盘点阶段仅做了静态代码、引用与配置核对。后续删除及验证记录见下文。


## 6. 执行结果（2026-11-20）

- B01–B10 已完成：移除浏览器文案、剪贴板 / 外链回退、头像 IndexedDB 回退、网页文件下载和 browserDownload 字段、非桌面历史 / 搜索分支、WebSocket 的 web 设备标记，以及头像同源网页回退。移除无调用的服务端搜索客户端包装和文件缓存存在性辅助函数。
- 新增统一桌面桥接入口和启动检查。无 preload 的独立网页不挂载聊天或登录界面；不完整桥接显示启动错误。待收消息没有账号、桥接缺失、磁盘写入拒绝或返回失败时不会被视为已持久化。
- 单聊文件 / 文件夹选择和拖放统一走原生文件源；删除网页目录选择、递归目录遍历、File 文件夹草稿及 P2P 的渲染层文件准备 / 分片读取回退。保留群聊 File 上传、图片选择和粘贴、拖放目录识别及深度追踪。
- 保留聊天图片 IndexedDB、登录与偏好的 localStorage、WebRTC、Worker 哈希、桌面构建链、Electron 的 Vite 开发页面、表情开发模式加载、后端协议兼容和全部管理端功能。运行期的 IPC 异常处理和必要能力检查继续保留。
- 未卸载 npm 依赖，未删除 app/im-web 工程，未改名目录，未改动数据库或线上部署。
- 测试同步切换为原生文件源；协议测试保留清单校验、空目录、大文件、路径冲突、溢出和分片覆盖，原生扫描 / 哈希继续由 electron 测试覆盖。新增桌面启动、缺失桥接、磁盘写入失败和网页下载不可回退的回归检查。
- 修正现有 UI 夹具与当前行为的偏差：右键菜单测试等待缩放事件后再打开菜单；滚动测试使用有效的数字文件 ID；表情聊天夹具使用在线状态快照，不再等待旧 ONLINE_STATUS 命令。

验证记录：

- 桌面渲染层构建和 Electron TypeScript 编译通过。
- 桌面单元测试：52 个文件、503 项通过（npm.cmd test -- --maxWorkers=2）。
- 原生启动回归通过：独立页面被阻止，真实 preload 可以打开登录界面，两者都没有在登录前访问服务器。
- 真实 Electron：文件卡片 7 项、右键菜单 33 项、聊天滚动与重启恢复 30 项通过。
- 表情及聊天交互回归：打包后的 file:// 页面和 Vite 开发页面各 97 项通过，覆盖复制、图片粘贴、草稿、提及和输入状态。
- 原生 P2P 离线集成：7/7 场景通过，使用真实 WebRTC 和生产 preload / 文件模块，覆盖空文件 / 空目录、多设备再次接收、发送方重建、手动暂停后重启续传、取消 / 撤回及断线重连续传。
- 管理后台构建通过，3 个测试文件、29 项通过。
- 最终 git diff --check 通过；未发现本工作区遗留的 Node / Electron 验证进程，Vite 的 5173 端口无监听。

上述验证使用隔离测试数据，不等同于生产服务器或跨物理设备的联调。Windows 沙箱最初阻止了临时缓存重命名和安全测试创建目录链接；正常 Windows 权限下的完整单元测试已通过。
