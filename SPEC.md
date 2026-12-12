# AstrLink 产品与协议规格（SPEC）

> 唯一权威产品/协议规格。与任务书冲突时以用户当次指示为准，其余情形本文为最细粒度依据。
> 状态：v1.0（M0 定稿，源自任务书 v0.5）。修订须经主智能体记录于决策日志（维护者内部文档，不随仓库公开）。

## 1. 产品定位

**AstrLink**：Windows 桌面应用，为 AstrBot 提供可视化对话界面的客户端。

- **机制**：扮演 OneBot v11 协议实现端（与 NapCat / SnowLuma 同角色），以 WS **客户端**身份连接 AstrBot aiocqhttp 反向 WS 服务端（默认 `ws://127.0.0.1:6199/ws`，端口/路径可配置），上报消息事件、响应 action 调用——对 AstrBot 而言，AstrLink 即一个普通的 IM 协议实现端。
- **价值**：完整继承 AstrBot 的消息插件生态（无需真实账号、无平台风控），远超 dashboard WebChat 的社交体验。
- **用户**：已部署 AstrBot 的个人用户。

## 2. 运行机制（协议方向与生命周期）

| 项 | 规格 |
|---|---|
| 角色方向 | AstrLink = OneBot v11 实现端（客户端）；AstrBot = OneBot v11 服务端（aiocqhttp 反向 WS） |
| 连接目标 | `ws://<host>:<port>/<path>`，默认 `ws://127.0.0.1:6199/ws`，三项均可配置 |
| 鉴权 | 连接携带 `Authorization: Bearer <access_token>` 与 `X-Self-ID: <self_id>` 请求头 |
| 生命周期 | 连接成功后立即发送 `lifecycle.connect` 元事件（含 `self_id`） |
| 心跳 | 按可配置间隔（默认 15s）发送 `heartbeat` 元事件 |
| 断线恢复 | 监测连接状态，断线后指数退避重连（退避参数可配置，上限封顶） |
| action 通道 | 请求 `{action, params, echo}`；响应按 `echo` 原样对应，支持并发在途 action |
| 事件上报 | 消息事件（message）、元事件（meta_event）、通知事件（notice）按 OneBot v11 JSON 序列化上报 |

## 3. v1.0 功能规格

| 功能 | 规格 |
|---|---|
| 多实例接入 | 同时接入多个 AstrBot 实例（本机/远端），每实例独立连接、独立会话存储、独立虚拟身份（见 §3.1） |
| 私聊 & 群聊 | 完整私聊/群聊会话；群聊含虚拟成员体系与成员管理（M3） |
| 消息类型 | 文本 / 表情（face 码）/ 图片 / 语音（仅接收渲染播放）；合入统一媒体解析层 |
| 引用回复 | UI 选择引用 → `reply` 段发送；收到 `reply` 段 → `get_msg` 回查原文渲染引用条 |
| 输出模式 | 默认（消息到达后直接完整显示）/ 流式（新到达的接收消息逐条打字机呈现），见 §4.8 |
| 动态流 | 自有扩展功能：社交动态时间线，依赖伴随插件上报 + 手动发布（M5，§4.9） |
| 虚拟身份向导 | 首次启动引导配置账号 ID/昵称/头像，作为 `self_id` 与上报身份 |
| 用户独占群管 | 禁言/全群禁言/成员管理等主动权独家归用户（§4.7） |
| 语音边界 | 仅接收渲染播放 `record` 段；语音**生成**依赖 AstrBot 侧 TTS 插件或厂商 TTS API，未配置时 bot 以文本回复 |

### 3.1 多实例与虚拟身份

- 每实例（instance）= 一条反向 WS 连接配置：名称、`ws_url`、`access_token`、心跳间隔、启停状态。
- **非本机实例强制要求 access_token**（保存配置时校验）；**公网地址建议使用 wss:// 加密连接**（使用 ws:// 时实例表单显示非阻塞风险提示，用户确认后可继续；本机与局域网私有段可用 ws://）；本机实例强烈建议并 UI 引导。
- 虚拟身份：账号 ID 仅首次配置可写，之后由双适配器服务层拒绝修改；昵称/头像可随时通过个人资料弹窗修改。`self_id`（账号 ID）来自虚拟身份向导；昵称/头像用于会话展示与 `get_login_info` 响应。

## 4. OneBot 兼容性铁律（违反即缺陷）

### 4.1 action 三档

| 档位 | action 清单 | 行为 |
|---|---|---|
| 真实实现 | `send_private_msg` `send_group_msg` `send_msg` `delete_msg` `get_msg` `get_forward_msg` `get_login_info` `get_friend_list` `get_group_list` `get_group_info` `get_group_member_list` `get_group_member_info` `get_stranger_info` `get_image` | 按语义真实响应，数据来自本地模型/存储 |
| 可模拟 | `get_version_info` `get_status` `can_send_image` `can_send_record` | 返回协议兼容的固定/推导值；`can_send_record` 仅声明覆盖语音+视频，表协议兼容 |
| 静默兜底 | **其余全部 action（含群管类）** | 一律立即返回 `{status:"ok", retcode:0, data:{}}`，绝不让插件收到错误 |

### 4.2 协议基础

见 §2 表格，全部条目均为铁律。补充：

- echo 由 AstrLink 生成（自增/uuid），必须保证并发在途 action 的响应正确对应。
- 重连成功后必须重新发送 `lifecycle.connect`；心跳计时随连接状态重置。
- 上报事件包含 `self_id`、`time`、合规的 `post_type`。
- `heartbeat.status` 与 `get_status` 返回同一状态对象（`online` / `good` / `app_initialized` / `app_enabled` / `plugins_good`）；`interval` 语义为毫秒（AstrBot 4.30.4 会读取该状态判定实现端健康度）。
- `get_msg` 返回完整 OneBot v11 消息对象：`message_type`（`private` / `group`，由消息所属会话判定，不猜类型）、`message_id`、`real_id`（与 `message_id` 同值）、`self_id`（当前连接机器人 ID）、`user_id`（发送者）、`group_id`（仅群聊）、`time`、`sender`、`message`（数组段）、`raw_message`（CQ 码字符串）、`font`（恒 0）。撤回消息仍可回查；会话不存在时返回 `1200`（DATA_NOT_FOUND）。
- 群消息事件的 `sender.role` 取发送者在该群成员表中的角色（`owner` / `admin` / `member`，查不到默认 `member`）；私聊事件不输出 `role`。`get_msg` 的群聊 `sender` 同口径。

### 4.3 消息段解析

- 兼容 **CQ 码字符串**与**数组段**双格式输入，统一转为内部消息模型后渲染；AstrLink 发出时按数组段序列化。
- 未识别段（如 AstrBot 私有 `button` / `inline_keyboard`）一律归一化为 unknown 段兜底，不抛异常；`get_msg` 与事件上报按原始 `type` / `data` 回写 wire。
- **合并转发**：
  - bot 发来的（含内联 `node` 段）：直接内联渲染，不回查。
  - AstrLink 发出的：本地保存节点内容 + 生成 `forward_id` 上报；实现 `get_forward_msg` 供插件/智能体回查。

### 4.4 媒体统一解析层

统一入口处理消息段中的媒体资源：`http(s)://` URL / `base64://` / `file://`（远端实例 file 不可达时经 AstrBot HTTP 接口代理下载），全部落本地缓存（内容寻址），渲染与发送共用。

### 4.5 语音生成归属

语音**生成不归 AstrLink**——归 AstrBot 侧 TTS 插件或厂商 TTS API。AstrLink 仅负责 `record` 段的接收、解码、渲染、播放。未配置 TTS 时 bot 自然回退为文本回复（AstrBot 侧行为，AstrLink 无需特殊处理）。

### 4.6 notice 事件上报子集（缺一即缺陷）

| 事件 | 触发来源 | 备注 |
|---|---|---|
| `poke` | 用户在 UI 点击戳一戳 | |
| `group_increase` | 成员管理-添加成员联动 | 本地虚拟成员变更同步上报 |
| `group_decrease` | 成员管理-移出成员联动 | 同上 |
| `friend_add` | 虚拟身份/联系人体系变更 | |
| `friend_recall` | 消息删除联动 | |
| `group_recall` | 消息删除联动 | 与 `delete_msg` 语义一致 |
| `group_admin` | 群成员角色变更联动 | |
| `group_ban` | 群管操作联动 | 含禁言/解禁（用户 UI 或到期自动解禁） |

### 4.7 群管主动权独家归用户

**总则**：插件/智能体调用群管 action（`set_group_ban` `set_group_whole_ban` `set_group_kick` `set_group_leave` `set_group_card` `set_group_add_request` 等）= 静默兜底（§4.1）+ 被动写入群管日志，**零效果、零弹窗、零通知、零交互**。真实效果仅能由用户在 UI 发起：

| 操作 | 真实机制 |
|---|---|
| a. 禁言成员 | 经伴随插件控制端点，在 `on_llm_request` 阶段短路 bot 对该用户的 LLM 输出（bot 仍阅读消息） |
| b. 全群禁言 | bot 对该群只读（仍阅读消息，不产生任何回复） |
| c. 解除禁言 | UI 随时可用、立即生效；`duration` 到期亦自动解禁 |
| d. 添加/移出成员 | 本地虚拟成员列表更新（纯客户端行为，无需伴随插件） |
| e. 移出 bot 本身 | 停止向 AstrBot 转发该群消息（等效退群）；重新邀请即恢复 |

- 控制端点不注册 LLM 工具、不对插件/智能体暴露，仅接受 AstrLink 带 token 调用。
- 伴随插件缺席时：禁言 UI 显示安装提示；成员管理不受影响。

### 4.8 输出模式

| 模式 | 行为 | 默认 |
|---|---|---|
| 默认 | 消息到达后直接完整显示 | ✅ 默认 |
| 流式 | 新到达的接收消息逐条打字机呈现（不合并分段） | 可选开关（设置页） |

- 逐字呈现只作用于**新到达的接收消息**；历史消息、自己发送的消息、切换会话后重看的消息直接完整显示。
- 每条消息独立气泡，不合并 AstrBot 分段；文本段按字符渐进出现，非文本段（图片/表情/引用等占位）立即显示、不阻塞。
- 打字机以消息到达时刻为动画起点，总时长约 0.8–1.2s（长文本按字符数缩放并封顶）；系统 `prefers-reduced-motion: reduce` 时直接完整显示。
- 渲染动画不得阻塞消息落库；历史消息加载时直接整条显示。
- 通信传输方式固定为 WebSocket（OneBot v11 反向 WS），未纳入 SSE。

### 4.9 动态流（自有扩展）

- 不属 OneBot v11 协议兼容承诺，为 AstrLink 独有功能。
- 数据来源：伴随插件上报（发布/互动推送）+ 用户手动发布。
- 详细交互规格于 M5 派遣前细化报用户确认。

## 5. 伴随插件 astrlink-companion

M5 交付（Python，随 AstrBot 插件机制安装）。**仅两职责**：

1. **动态流上报**：动态发布/互动推送至 AstrLink。
2. **会话控制端点**：本地 HTTP 服务 + token 鉴权，提供禁言/解禁/状态查询（§4.7 a/b/c 的真实机制）。

红线：不注册 LLM 工具；不调用任何群管 action；不与 AstrLink 之外的服务通信。

## 6. 安全与隐私

- 非本机连接**强制** access_token；**公网地址建议 wss://**（使用 ws:// 时 UI 非阻塞提示风险，用户可继续；本机与局域网私有段允许 ws://）；凭据仅存本地（见 ARCHITECTURE D7），**永不写入日志**（日志打印前统一脱敏）。
- 控制端点校验 token；AstrLink 调用控制端点与 AstrBot WS 均带凭证。
- 不做任何真实平台登录，不逆向平台协议。
- 媒体解析仅接受 `http/https/base64/file` 协议来源；下载前校验目标 URL 形态，异常来源（空/畸形/非上述协议）拒绝并按渲染失败占位处理。
- 生产构建启用 CSP 与最小权限 capabilities（文件系统仅 `$APPCONFIG` 目录 mkdir），不向页面暴露调试接口。
- 头像仅接受位图 data URL 或同源静态路径；上传 MIME 白名单（PNG/JPG/WebP/GIF/AVIF），拒绝 SVG。CQ 解析与 WS 帧均设长度/段数/嵌套深度/帧大小上限。

## 7. 非目标（v1.0 明确不做）

- 真实平台账号登录（不逆向平台协议）
- 视频消息
- 非 Windows 平台
- 用户麦克风语音输入
- AstrBot 管理面板功能（配置/插件管理/统计等）

## 8. 术语表

| 术语 | 含义 |
|---|---|
| 实现端 | OneBot v11 协议中提供事件与 action 的一侧（NapCat、AstrLink 同类） |
| 反向 WS | OneBot 实现端作为 WS 客户端连接 OneBot 服务端的连接方式 |
| 段 / segment | OneBot v11 消息的内容单元（text/face/image/record/reply/node/…） |
| CQ 码 | OneBot 消息的字符串编码形式（`[CQ:image,file=…]`） |
| 元事件 | `meta_event`：lifecycle / heartbeat |
| 静默兜底 | 未实现 action 立即返回成功空响应的策略（§4.1） |
| 虚拟身份 | AstrLink 对 AstrBot 声明的账号 ID/昵称/头像 |
| 伴随插件 | astrlink-companion，运行于 AstrBot 侧的 Python 插件（§5） |
| 控制端点 | 伴随插件提供的带鉴权 HTTP 接口（禁言/解禁/状态查询） |
