# AstrLink 架构（ARCHITECTURE）

> 技术实现权威文档：技术栈锁定清单、架构决策记录（ADR）、模块边界、数据流、数据模型。

## 1. 技术栈（锁定清单，变更须征得用户同意）

| 层 | 选型 |
|---|---|
| 桌面壳 | Tauri 2（Windows；tauri-plugin-single-instance 单实例） |
| 前端 | React 18 + TypeScript + Vite 8 |
| 样式 | Tailwind CSS v4 + shadcn/ui（官方聊天组件：message-scroller / message / bubble / attachment / marker，不引入第二套组件库） |
| 状态 | Zustand |
| 存储 | SQLite（tauri-plugin-sql，sqlite feature） |
| 协议连接 | tauri-plugin-websocket（支持自定义请求头） |
| HTTP | tauri-plugin-http（媒体下载、控制端点调用；capabilities 默认关闭，接入时按最小域名白名单恢复） |
| 文件 | tauri-plugin-fs（媒体缓存落盘） |

## 2. 架构决策记录（ADR）

### D1 业务逻辑宿主：TypeScript 服务层 + Tauri 官方插件，Rust 保持薄壳
OneBot 协议客户端、消息模型、持久化、媒体解析等业务逻辑全部落在 TS 服务层，Rust 侧只注册官方插件、不放业务代码。
**理由**：契约先行（`src/types` + `src/services` 接口）+ Mock 并行开发模式要求契约稳定且单一语言；Rust 重写协议栈会引入跨语言契约变更成本。**备选被否**：tokio-tungstenite 全 Rust 协议栈（跨语言契约churn大）。

### D2 WS 用 tauri-plugin-websocket（而非浏览器原生 WebSocket）
铁律要求连接携带 `Authorization: Bearer` 与 `X-Self-ID` 请求头，浏览器原生 WS **无法设置请求头**；tauri-plugin-websocket 支持 headers。access_token 亦按 OneBot 惯例可拼 query 参数作为兼容后备（不作主方案）。

### D3 持久化用 tauri-plugin-sql（SQLite）
单库 + `instance_id` 字段隔离多实例数据，备份简单；Rust 侧零自定义代码。**备选被否**：rusqlite 自写迁移（churn）；tauri-plugin-stronghold（凭据加密存储，v1.0 过重——威胁模型为单用户本机桌面，SQLite 明文可接受，token 在 UI 永不明文回显）。

0.5.7 起支持**数据根目录自定义**（设置 → 数据）：指针文件 `data-root.json` 恒存默认 App 配置目录（Rust `datadir.rs` 读写，前端不接触文件系统）；有指针时 db.ts 以 `sqlite:<绝对路径>` 打开（plugin-sql `path_mapper` 的 `PathBuf::push` 对绝对路径整体替换，2.6.0 源码验证）。迁移语义 = 复制不移动 + 自动重启；指针目录不可用时启动回退默认目录并告警。

### D4 契约先行 + 双适配器
`src/services` 定义服务接口，实现分两套：`MockAdapter`（内存假数据，便于前端与协议层并行开发）与 `TauriAdapter`（真实实现）。切换：构建期环境变量 `VITE_MOCK=1` 或运行时探测 Tauri IPC 可用性。

### D5 消息列表虚拟化：MessageScroller 优先
shadcn 官方 message-scroller 自带锚定/跟随/历史加载，优先使用；实测性能不足时切换 TanStack Virtual（**二选一不叠加**），切换须附实测数据并回写本文档。

### D6 窗口材质为可选增强，UI 不依赖
Win11 = mica，Win10 降级 acrylic 或纯色；主题基线以纯色系统（CSS 变量）为准（shadcn 设计语言），材质只叠加在窗口层。M6 实施。

### D7 凭据存储
access_token 等凭据存 SQLite instances 表；UI 永不明文回显；掩码/留空回写沿用库中原值；日志与 WS 错误文本统一脱敏处理。升级到 OS keychain 列为 v1.x 可选项，不阻塞 v1.0。

### D8 语音解码
record 段常见 silk 编码，WebAudio 不能直接播放。M2 定案：**TS 侧解码**——依赖 `silk-wasm@3.7.1`（`decode(input, sampleRate)` → pcm_s16le），由 `src/lib/silk-decode.ts` 包装（采样率候选依次尝试，取首个 duration > 0 的成功结果；pcm 包 44 字节 WAV 头转 base64 供 `<audio>` 播放；失败显示「语音无法播放」占位）。不挪回 Rust；生成侧不归 AstrLink。

### D9 React 18 与官方聊天组件共存
官方聊天组件的 `@shadcn/react` 运行包 peer 元数据声明 `react >=19`，但其组件源码（复制进 `src/components/ui/` 的 5 件）**未引用该包、未使用任何 React 19 专属 API**（useOptimistic / useActionState / useFormStatus / `import {use}` 静态排查零匹配）。故保留 React 18（任务书钉定），以项目 `.npmrc` `legacy-peer-deps=true` 解决安装冲突。升级 React 19 的触发条件：官方聊天组件未来版本实际引入 19 专属运行时 API——届时作为技术栈变更提案交用户批准。

### D10 媒体 URL 安全校验
媒体解析仅接受 `http/https/base64/file` 来源；下载前校验 URL 形态，畸形/非白名单协议直接渲染失败占位。产品自身机制（连接本机/用户配置的 AstrBot、控制端点）不受浏览器 SSRF 模型约束——AstrLink 是桌面客户端，用户配置的 localhost 是合法目标。

**D10 补充（M2 远端 `file://` 契约）**：远端实例的 `file://` 资源由代理地址 `http(s)://<实例 ws 主机:端口>/api/file/<accessToken>` 取回（`ws://` → `http://`，`wss://` → `https://`，path 段令牌经 URI 编码）；回环本机实例（`isLocalWsHost`）直接读本地绝对路径。令牌绝不出现在日志/错误文本/`media_cache.source` 列（错误统一脱敏，source 存脱敏形态 `file://<host>:<port>/api/file/******`）；远端实例未配置访问令牌时直接失败占位，不发起请求。

### D11 应用内更新：Rust 侧网络与校验 + Inno Setup
Windows 安装器改用 Inno Setup（单一 per-user 包），不使用 `tauri-plugin-updater`（其安装步骤只支持 NSIS/MSI）。更新链路的 GitHub API 请求、流式下载、SHA-256 校验与安装器拉起全部在 Rust（`src-tauri/src/updater.rs`），前端只拿版本元数据、进度与错误：
- CSP 不放开 GitHub 直连，前端不接触下载 URL / 安装路径；
- 资产地址仅允许 `github.com`，文件名白名单，GitHub 资产 `sha256` digest 缺失即失败关闭，安装前二次校验；
- 启动静默检查 6 小时节流，避免未认证 GitHub API 限流（60 次/小时）。

### D12 设置弹窗、个人资料与单实例
设置不再作为主导航页签，改为三栏弹窗（通用 / 数据 / 关于）；顶部头像打开独立个人资料弹窗，仅昵称 / 头像可编辑，账号 ID 在首次配置后由双适配器服务层拒绝更换。桌面端引入 `tauri-plugin-single-instance`，重复启动只聚焦已有主窗口，避免多窗口叠加。

### D13 媒体 I/O 薄壳（D1 例外 ADR）
媒体字节下载/读取/缓存与 base64 编解码作为 D1 的例外放在 Rust 薄壳 `src-tauri/src/media.rs`，仅提供三个命令面：`media_resolve`（三源分流：base64 手写解码、http(s) reqwest 流式下载实时封顶且重定向 ≤ 5 跳仍为 http/https、file 仅在显式 `allow_file_path` 时读本地绝对路径；前 32 字节魔数嗅探位图/音频白名单；SHA-256 内容寻址缓存到 `<app_cache_dir>/astrlink-media/<hash>.<ext>`，先写 `.tmp` 后原子改名）、`media_read_base64`（canonicalize 后必须以缓存目录为前缀，否则拒绝）与 `media_clear_cache`（删空缓存目录）。**CSP/capabilities 不因此放开 http/fs 权限**（媒体经 Tauri IPC，前端 CSP 仅新增 `media-src 'self' data: blob:`）；单帧 WS 上限提升到 16 MiB（收发同限）；缓存不进用户数据根；错误文案中文且不携带 URL/令牌。

## 3. 目录结构与模块边界

```
AstrLink/
├── ARCHITECTURE.md / LICENSE / SECURITY.md / CONTRIBUTING.md
├── src/
│   ├── types/            契约：OneBot 类型、消息模型、领域类型
│   ├── services/         服务接口 + adapters/{mock,tauri}/
│   ├── stores/           Zustand 业务状态（frontend 只消费）
│   ├── components/
│   │   ├── ui/           shadcn 生成件 + 官方聊天组件（样式禁区）
│   │   └── chat|dynamic|...  业务组件
│   ├── pages/            页面与路由
│   ├── lib/              工具（cn 等；跨域小工具须经评审）
│   ├── App.tsx / main.tsx / index.css
├── src-tauri/            Rust 薄壳：插件注册、M1 起按需 command
├── companion-plugin/     astrlink-companion Python 插件（M5）
├── tests/                vitest 单测/集成 + e2e 夹具（不改实现）
└── .npmrc / package.json / vite.config.ts / tsconfig*.json
```

**禁区红线**（违反即缺陷）：
- UI 层（`src/components`、`src/pages`、`src/lib`）不修改 `src/types`、`src/services`、`src/stores`、`src-tauri` 与伴随插件，不修改协议层/数据层/业务规则。
- 协议与数据层（`src/types`、`src/services`、`src/stores`、`src-tauri`、`companion-plugin`）不修改 UI 组件样式与页面代码。
- `tests/` 只放测试与夹具，不承载产品实现。

## 4. 运行时数据流

```
收：plugin-websocket 帧 → EventParser（event/echo 分流）
      → MessageNormalizer（CQ码|数组段 → 统一消息模型）
      → Zustand store + SQLite 落库 → UI 增量渲染
发：composer → 段构造（数组段序列化）→ ConnectionService.callAction(send_private_msg|send_group_msg)
      → echo 映射在途表 → 响应 → message_id 回填 + 消息状态更新
媒体：段.url → MediaService.resolve（http/base64/file 三源 + 内容寻址缓存）→ 本地路径渲染
输出：默认直接完整显示；流式仅对新到达的接收消息逐条打字机呈现（不合并气泡）
```

## 5. 数据模型（SQLite；M1 落定 DDL，当前 schema 版本 **V9**，仅前进不回退）

| 表 | 关键列 | 说明 |
|---|---|---|
| instances | id, name, ws_url, access_token, heartbeat_interval, enabled, display_name(V3), avatar_path(V3), bot_self_id(V7，已停用) | 多实例配置；非本机强制 token、公网 ws 仅提示；display_name/avatar_path 为内置实例好友的默认资料；bot_self_id 列保留但 2026-12-03 起不再配置/显示，机器人身份恒由实例内部 id 派生（deriveBotSelfId） |
| virtual_identity | qq_number, nickname, avatar_path | 全局虚拟身份（向导产出） |
| sessions | id, instance_id, type(private/group), peer_id, title, unread, last_msg_* | 会话列表 |
| messages | id, instance_id, session_id, direction, sender_*, time, content_json, status(pending/sent/failed), reply_to, recalled(V2) | 消息主体，session+time 索引 |
| forwards | id, instance_id, nodes_json | AstrLink 发出的合并转发存档（get_forward_msg 回查） |
| contacts | instance_id, remote_id, kind(friend/group/stranger), name, remark, avatar_file, origin(V5), dirty(V5) | 联系人/群；V8 起每实例恒有一条内置好友行（origin='instance'，默认资料跟随实例 display_name/avatar_path，用户自定义昵称/头像后 dirty=1 停跟随）；V9 起该行 `remote_id` = 该实例机器人派生 ID（`deriveBotSelfId(instanceId)`，与 wire self_id / 群成员合成条目同源，多实例互不同号；恒不为 persona 保留值 '10000'）；V10（2026-12-14 多 bot 群聊）群行新增 `origin='mirror'` 镜像群——跨实例机器人入群时为其归属实例自动建立同号群，用于群消息扇出与 `send_group_msg` 校验，不在联系人页当真实群展示；listFriends 不再头部合成 |
| group_members | instance_id, group_id, user_id, nickname, card, role, avatar_file; PK(instance_id,group_id,user_id)（V4/M3a） | 群成员（决策 #21：独立表，不动 contacts 主键）；idx_group_members_user 支撑跨群按 user_id 查询；listGroupMembers 合成用户本人（虚拟身份，不落库、置顶），memberCount 含本人、nonSelfMemberCount 排除本人 |
| dynamic_posts | id, instance_id, author_*, content, media_json, source(manual/plugin), stats_json | 动态流（M5） |
| admin_log | id, instance_id, group_id, action, target, source, created_at | 群管日志（M3/M5） |
| media_cache | hash, path, size, mime, source, fetched_at | 内容寻址媒体缓存（§4.4） |
| app_settings | key, value | 历史键位保留；当前主题 / 输出模式等 UI 偏好由 localStorage 持久化（重置应用同步清理） |

## 5.1 M0 落定的具体决策补充

- **消息模型**：`content` 存储为段数组 JSON（`segments: Segment[]`），渲染与发送共用同一模型；CQ 码字符串在解析层先行归一化。
- **用户/群主键**：以实例内 OneBot ID（user_id/group_id/message_id）为业务主键，AstrLink 本地自增 id 仅作表主键与外键；message_id 用 `int64 → string` 处理（JS Number 精度）。
- **message_id 映射**：本地自增 message_id 与远端 message_id 双向映射表（`message_id_map`，M1 落定）——上报给插件生态的 message_id 必须是 AstrLink 声明的 ID 空间（虚拟身份体系）。

## 5.1 遗留待定项（见 §9）

## 6. 服务接口层（src/services）

| 接口 | 职责 | Mock | Tauri 实现 |
|---|---|---| Services 实现于 M1 |
| IConnectionService | 连接管理、callAction、onEvent/onAction | 假连接+假回复 | plugin-websocket + echo 在途表 |
| ISessionService | 会话列表、消息分页加载、已读 | 内存假数据 | plugin-sql |
| IMediaService | 段媒体统一解析（三源+缓存） | base64 嗅探 | Rust `media.rs`（D13）+ 内容寻址缓存 |
| IInstanceService | 实例 CRUD/连接测试 | 假配置 | plugin-sql |
| IContactService | 好友/群/群成员拉取与缓存 | 假数据 | plugin-sql |
| IUpdateService | 检查/下载/校验/安装应用更新 | 模拟检查与进度 | Rust reqwest + Inno Setup |
| IGroupAdminService（M5） | 禁言/解禁（经控制端点）、状态查询 | UI 安装提示 | plugin-http |
| IDynamicService（M5） | 动态流时间线 | 假数据 | plugin-http |

## 7. 接口契约变更流程

接口契约变更按以下顺序执行：提出变更 → 评审批准 → 知会受影响模块的维护者 → 按新契约实现。涉及公共契约的变更应先在 Issue 中讨论，达成一致后再动手。

## 8. 测试与质量

- **协议层单测**（可离 AstrBot 独立运行）：段解析/echo 映射/事件序列化/heartbeat 与 lifecycle 发射器。
- **端到端**：本地部署 AstrBot 测试实例，功能经真实收发链路自测后交付。
- AstrBot 大版本发布后执行回归清单。
- 工具链：Vitest（单测/集成）+ tauri-driver（GUI 黑盒，按需）+ 截图验收。

## 9. 风险与待定项

| 项 | 处理 |
|---|---|
| silk 语音解码方案 | ✅ 2026-12-20 定案（D8）：TS 侧 silk-wasm 解码 → WAV |
| MessageScroller 性能 | M1 实测，不足切 TanStack Virtual（D5） |
| plugin-http 远程 URL scope | M2/M5 接入媒体/控制端点时按最小域名白名单恢复（当前已从 capabilities 移除） |
| CSP 收紧 | ✅ 2026-12-12 已启用生产 CSP（script-src 'self'、Tauri IPC 与位图 data URL）；新增外部资源须最小放行并回归 |
| AstrBot 大版本回归 | AstrBot 大版本发布后跑回归清单 |
