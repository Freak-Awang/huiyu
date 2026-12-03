# 灵绘 IM 管理后台

Vue 3、TypeScript、Vite 与 Element Plus 构建的管理后台，包含概览、用户管理、组织架构与客户端版本管理。

视觉与交互遵循《灵绘 IM 管理后台 UI 规范 V1.0》。统一主题变量位于 `src/style.css`，页面标题、列表加载状态和用户详情分别复用 `PageHeader`、`ListState`、`UserDetails`。

默认使用浅色主题、232px 导航、64px 顶栏、24px 页面边距和 8px 卡片圆角。小于 1280px 时自动收起导航。新增及编辑使用抽屉，删除、禁用和版本下架需要确认。

## 数据范围

概览使用现有接口展示用户总数、正常账号数、部门数、已追踪设备、版本分布、累计安装失败次数及最近创建的版本。连接状态表示本次接口请求结果，不代表服务器整体健康状况。

用户列表支持后端已有的姓名 / 账号搜索与状态筛选，默认每页 20 条。组织架构通过 `/api/users/list?deptId=...` 获取部门直属成员的完整列表后本地搜索和分页。部门树接口需要返回 `status`，本次同时补齐了该字段的服务端映射。

群聊管理、通用文件管理、系统设置、日志审计、活跃趋势及消息量统计尚无对应的管理端接口，本次未添加虚构数据或不可用菜单。后续模块应沿用统一主题与页面组件。

## Verification

```powershell
npm.cmd run build
npm.cmd test
```

生产构建输出到 `dist/`，由服务端 Nginx 挂载到 `/admin/`。

## 1Panel 的 8443 入口

当前 1Panel OpenResty 将服务器 `app/im-admin/dist` 挂载到容器 `/www`，
8443 站点配置位于持久挂载的 `conf/default/arttalk-8443.conf`。
如果 API 可用但 `/admin/` 返回 OpenResty 404，在服务器 root 终端运行：

```bash
bash app/docker/scripts/repair-1panel-admin.sh
```

脚本也可以单独上传后运行；会从仓库或脚本旁读取客户端根证书。
它检查 `/www/index.html` 和构建资源，备份原配置，补齐 `/admin` 重定向、
后台首页和 `/admin/assets/`，通过 `nginx -t` 后平滑重载，并校验首页及其引用资源的内容。
失败会恢复原配置，备份路径会打印在终端。证书、API 与 WebSocket 规则保持原样。

后台使用 hash 路由；只开放首页和 assets，其他 `/admin/` 子路径返回 404。
服务器的 `dist` 下还放有 1Panel 的 `conf.d`、`stream.d`，因此不能将整个 `/www`
直接作为公开目录，也不要在此运行会清空 `dist` 的构建命令。应在独立目录构建，
再部署 `index.html` 和 `assets/`。

`restore-1panel-gateway.sh` 在 API 恢复后也会调用上述检查，避免仅凭登录接口预检就报告整个入口恢复。
