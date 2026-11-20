# ArtTalk desktop client

Vue 3、TypeScript、Vite 与 Electron 构建的 ArtTalk 桌面客户端。

`dist/` 是 Electron 的渲染层产物，仅由 `BrowserWindow` 通过 `file://` 加载，
不作为独立网页部署。服务端 Nginx 只提供 API、WebSocket 与管理后台入口。

聊天界面启动时必须存在完整的 Electron 桥接；单独在浏览器打开时只显示桌面客户端提示。
文件和文件夹选择、P2P 文件读取、文件下载、头像归档及剪贴板操作统一使用本机接口。
聊天图片仍保存在 Electron 渲染层的 IndexedDB 中，保留离线读取能力。
`npm run dev` 继续用于 Electron 的 Vite 开发页面，管理后台不受此限制。

## Verification

```powershell
npm.cmd run build
npm.cmd run build:electron
npm.cmd test
npm.cmd run verify
npm.cmd run test:desktop-startup
npm.cmd run audit:runtime
```

`test:desktop-startup` 使用上面构建的 `dist` / `dist-electron`，通过隔离的隐藏窗口检查缺失桥接和正常桌面启动，不访问真实账号或服务器。

## Build-tool security

运行时依赖必须保持 `npm audit --omit=dev` 零已知漏洞。完整 `npm audit` 当前会在
`electron-builder` 的打包依赖链中报告 `brace-expansion` 内存耗尽 DoS；该依赖不进入
应用运行时，且上游暂未提供完整自动修复。

- 构建任务只处理仓库内受信任的路径与打包配置，不接受用户提交的 glob 表达式。
- CI/发布构建在隔离、限时和限内存的执行环境中运行。
- 升级 `electron-builder` 后必须重新执行完整审计；上游提供兼容修复后立即移除风险版本。
- 不使用 `npm audit fix --force` 绕过锁文件或引入未经验证的主版本升级。
