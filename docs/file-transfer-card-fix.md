# 文件传输卡片修复记录

日期：2026-09-24

## 1. 问题根因

- `Chat.vue` 直接拼接传输中心的状态文案和完整进度文本；完成态也会输出已传字节/总字节。
- `TransferCenter.vue` 把已完成的发送任务当作可暂停的发送源，明确返回“发送完成 · 仍在分享”和“暂停发送”。聊天页另外提供了不排除 completed 的“取消发送”。
- Pinia `setState()` 原先直接合并更新，没有统一阻止已完成/已取消任务回退；重连时源文件不可用等异步错误也可能改写状态。
- Electron 账本原先只保护接收任务的部分终态，发送任务仍能被迟到的 renderer patch 改回 paused/sending。
- 历史恢复只识别 completed；没有本地任务时，聊天页一律回退为 waiting。

## 2. 涉及文件

应用代码：

- `app/im-web/src/components/FileMessageCard.vue`：新增统一文件/文件夹卡片。
- `app/im-web/src/utils/fileTransfer.ts`：从现有传输状态派生聊天生命周期，统一终态判断、百分比和文件类型。
- `app/im-web/src/views/Chat.vue`：接入统一卡片、操作和历史消息恢复。
- `app/im-web/src/components/TransferCenter.vue`：完成态文案、进度和操作同步收敛。
- `app/im-web/src/stores/p2pTransfers.ts`：终态保护、计时数据清理、历史恢复、新任务身份、监听清理和打开失败反馈。
- `app/im-web/src/api/message.ts`、`src/utils/p2pProtocol.ts`：保留和规范化消息中的传输状态字段。
- `app/im-web/electron/p2pTaskStorage.ts`、`electron/p2pNative.ts`：发送/接收终态保护及持久化归一化。
- `app/im-web/electron/localMessages.ts`：声明缓存中的传输状态字段。

验证代码：`FileMessageCard.test.ts`、`TransferCenter.test.ts`、`p2pTransfers.test.ts`、`message.test.ts`、`p2pTaskStorage.test.ts`、`p2pMenu.test.ts`，以及 `scripts/file-card-fixture/`、`scripts/test-file-card-ui.mjs` 和 package.json 的 `test:file-card-ui` 命令。

## 3. 数据流与修改方案

发送：附件准备/哈希 → `P2P_OFFER_CREATE` → 创建 offer 任务 → 对方请求接收 → WebRTC 分块发送 → 对方逐文件校验 → 对方提交文件 → DataChannel completed 或 WebSocket `P2P_TRANSFER_CANCEL(reason=completed)` → Pinia 完成 → Electron 保存本地账本 → 卡片刷新。

接收：选择保存位置 → main 创建接收任务 → WebRTC 接收分块 → IPC 写入/校验 → `commitP2pReceive` 成功 → Pinia completed → 通知发送方并关闭当前路由。

现有服务端持久化的是分享可用性（ACTIVE/STOPPED/RECALLED），并不把 ACTIVE 当作文件传输完成凭据。`SENT` 只表示聊天消息已发送，也不代表文件已传完。传输完成主要由本机任务账本恢复；兼容历史消息显式携带的 completed/success/finished 状态。

## 4. 状态机变化

继续使用现有 P2P 任务状态作为唯一可写状态。卡片的 `transferStatus` 是其只读投影，没有另外维护会漂移的第二套状态：

| 聊天生命周期 | 现有状态 |
| --- | --- |
| pending | waiting、preparing、connecting、queued、claimed 等准备阶段 |
| transferring | sending、receiving、verifying、committing |
| paused | paused |
| completed | completed，以及历史 success/finished |
| failed | failed、unavailable |
| cancelled | cancelled、stopped、recalled |

同一个任务的 completed/cancelled 属于终态。重新接收会创建新的本地任务；发送方响应新的接收路由时也会创建新的 taskId，保留旧完成记录。已结束路由的重复请求不会创建新任务。

完成时强制 `transferredBytes = totalBytes`，清理速度、ETA、阶段进度、重试计时器、连接期限和排队状态，解除当前 DataChannel/PeerConnection 回调。卡片百分比 clamp 到 0–100；底层现有协议/账本的 progress 继续保持 0–1，避免破坏兼容性。

字节达到总量并不跳过文件哈希和原子提交。在业务完成确认之前显示“正在校验/正在保存”；完成确认之后立即显示已发送/已接收。空文件也必须经过提交确认。

## 5. 卡片 UI

- 同一组件处理收发双方、文件和文件夹；宽 280px（限制 250–300px），12px 圆角，13px 内边距。
- 42×44px 文件类型图标；文件名 14px、500 字重、最多两行；文件大小 12px，单位前保留空格。
- 传输中显示 4px 进度条、百分比、字节数、速度和剩余秒数；提供暂停/取消。
- 暂停显示已暂停、继续/取消，不显示速度与 ETA。
- 完成只显示 ✓ 已发送/✓ 已接收、打开/定位；详情放在右侧并降低视觉权重。
- 失败显示方向对应的失败文案、错误原因、重试/取消；取消后移除进度与传输操作。
- 完成卡片支持点击及键盘打开；操作按钮不会冒泡触发重复打开。未完成卡片点击不会打开文件。
- 打开/定位复用 main 中的 `shell.openPath()` / `shell.showItemInFolder()`，renderer 只传 taskId，不获取系统路径权限。

## 6. 为什么以前完成后仍显示“仍在分享”

该文案不是完成事件没有触发的证明，而是 `TransferCenter.vue` 对 completed+send 的显式文案，同时把 completed 归入 idleSource，继续提供暂停。底层分享仍可供另一次接收使用，但它不再决定当前完成任务的卡片状态或操作。

## 7. 如何避免异步回退

- Pinia 统一写入入口拒绝终态任务的状态、字节、进度、阶段及身份更新，只允许分享可用性、待同步控制、文件路径/错误等必要元数据更新。
- Electron 持久化层对收发双方都保护终态及完成进度，避免下次登录恢复为传输中。
- 完成后清理 runtime 回调和任务级重试数据；迟到事件仍需通过 runtime/route/账号 epoch 检查。
- 普通暂停、继续、取消入口对终态直接返回；只有显式创建新任务才能重新传输。
- 已完成文件被移动/删除时，打开失败反馈为本地文件错误，历史传输仍保持 completed。

## 8. 测试结果

- 前端 `vue-tsc -b`、Electron TypeScript 编译、卡片 Electron 夹具 TypeScript 检查通过。
- `npm test`：44 个测试文件、477 项测试全部通过。
- `npm run test:file-card-ui`：7 组真实 Electron 检查通过，覆盖 9 张状态/方向卡片、两行省略、宽度、按钮事件、键盘和响应式完成刷新；已人工查看浅色/深色截图。
- 现有 `node scripts/test-chat-scroll.mjs`：18 项交互检查和 2 项独立进程重启检查通过，覆盖普通消息、图片和卡片高度变化后的阅读位置、登录与会话恢复。
- `git diff --check`：通过。
- `npm run lint`：已执行，但项目没有 lint 脚本及 ESLint 配置；不能报告 lint 通过。
- 默认 `npm run build:desktop`：渲染端和 main 编译通过，打包受本机 `npm list --long` 返回空输出影响。使用临时构建钩子切换到 electron-builder 内置文件系统依赖遍历，并使用已安装的 Electron 后，Windows NSIS 安装包生成成功。没有修改项目依赖或发布产物。

安装包：`app/im-web/release/ArtTalk-Setup-0.1.2-x64.exe`。

| 验收场景 | 验证方式与结果 |
| --- | --- |
| 1. 新文件发送 | Store 测试：createOffer 进入 waiting，通过 |
| 2. 发送进度 | 实际编码两个数据帧，检查中间 50% 与最终字节数，通过 |
| 3–4. 暂停/继续 | Store、native 接收暂停和 Electron 按钮检查，通过 |
| 5. 取消 | 取消后拒绝迟到事件；重新接收建立新任务，通过 |
| 6–7. 发送/接收成功 | DataChannel/路由完成事件及 native commit 完成路径，通过 |
| 8–9. 发送/接收失败 | 源读取 ENOENT、提交 ENOSPC 和双方向 UI，通过 |
| 10. 断网恢复 | 模拟断线/重连、等待落盘暂停完成后再恢复，通过 |
| 11. P2P 连接变化 | 模拟 peer/channel 变化、完成后错误和连接状态，通过 |
| 12–13. 迟到 progress/sharing | 保存旧回调后在完成态重放、native 迟到 patch、ACTIVE/STOPPED 等事件，通过 |
| 14. 重新进入会话 | 真实 Chat.vue 会话切换、重复历史映射，通过 |
| 15. 退出重登 | native 账本账号切换和真实 Chat.vue 登录恢复，通过 |
| 16. Electron 重启 | 独立 Electron 进程重启夹具、独立账本实例恢复，通过 |
| 17. 历史 completed | completed/success/finished、无本地任务、缓存再次规范化，通过 |
| 18. 已传字节等于总量 | 分块结束后保持校验/提交阶段，收到完成确认后进入 completed，通过 |
| 19. 大文件 | 现有 >4 GiB 偏移、>20 GiB 文件/文件夹清单和百分比边界测试，通过 |
| 20. 文件不存在 | 源读取失败、重连缺失源文件不回退 completed、原生打开已删除文件报错，通过 |

范围说明：网络和对端事件使用测试替身；没有在两台真实设备之间执行大文件传输或物理断网。大文件测试验证边界、清单和偏移，未发送 20 GiB 实体文件。Electron 重启/UI 检查使用隔离测试账号与本地夹具，未登录生产账号。
