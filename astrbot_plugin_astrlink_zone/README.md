# AstrLink 动态流插件（astrbot_plugin_astrlink_zone）

AstrLink 动态流数据桥 AstrBot 插件：以 AstrBot 实例身份访问 AstrLink 本地动态流服务，通过 LLM 工具完成动态流读取、发布、编辑、删除、点赞/取消赞、评论/回复与删除评论。

- 不做旧 Qzone 插件的群聊命令、Dashboard 页面；
- 不访问 QQ 空间/腾讯域名，不获取 Cookie，不调用 OneBot action；
- 不注册聊天命令、不注册 Web API、无前端资源；
- 不在磁盘缓存任何凭据，配置由 AstrBot 管理。

## 目录结构

```text
astrbot_plugin_astrlink_zone/
├── main.py                 # Star 插件类：生命周期 + 8 个 @filter.llm_tool 工具
├── metadata.yaml           # AstrBot 插件元数据
├── _conf_schema.json       # 插件配置项声明
├── requirements.txt        # 仅声明 aiohttp（AstrBot 已内置）
├── logo.png                # 插件图标（复用 AstrLink LOGO，256×256）
├── core/
│   ├── config.py           # 配置解析与校验
│   ├── client.py           # AstrLink 本地 HTTP 客户端 + 图片下载
│   ├── format.py           # 动态/评论摘要格式化
│   └── bridge.py           # 工具参数校验与业务调用
└── tests/                  # pytest 单元/集成测试（mock AstrLink 服务）
```

## 安装

将整个 `astrbot_plugin_astrlink_zone/` 目录复制到 AstrBot 的 `data/plugins/` 下（目录名与 `metadata.yaml` 的 `name` 一致，为合法 Python 包名），重启/重载 AstrBot 后在插件列表启用 **AstrLink 动态流**。

> 独立插件仓库：`https://github.com/ChuQing-debug/astrbot_plugin_astrlinkzone`（仓库根目录即含 `metadata.yaml`，用于 AstrBot 插件市场安装）。

依赖仅 `aiohttp>=3.11`（AstrBot `>=4.27.4` 已内置），一般无需额外安装。

> 插件市场说明：按 AstrBot 插件市场规范（schema_version 1 / 2026-11-25），通过仓库地址安装时 `metadata.yaml` 必须位于仓库根目录；本目录为插件源码副本，独立发布仓库见上方 `astrbot_plugin_astrlinkzone`（`metadata.yaml` 的 `repo` 已指向该仓库）。

## 配置

在 AstrLink **设置 → 动态流** 中获取本地服务地址、实例 ID 与实例令牌，然后填入 AstrBot 插件配置：

| 配置项 | 类型 | 默认值 | 说明 |
|---|---|---|---|
| `astrlink_base_url` | string | `http://127.0.0.1:18765` | AstrLink 本地服务基址，仅支持 `http://` 或 `https://` |
| `instance_id` | string | 空（必填） | 实例 ID，用于展示/校验；实际身份以令牌为准 |
| `instance_token` | string（密码型） | 空（必填） | 实例令牌，仅用于 `Authorization: Bearer`，不会写入日志或错误信息 |
| `heartbeat_interval_sec` | int | `60` | 心跳间隔（秒），最小 10 |
| `request_timeout_sec` | int | `15` | 请求超时（秒），范围 3~60 |

### 与 AstrLink 本地服务的连接

- 默认连接本机 `http://127.0.0.1:18765`。
- 若 AstrBot 运行在远端主机/容器中，需先通过 **SSH 隧道、端口转发或反向代理** 把 AstrLink 本地服务暴露到 AstrBot 可访问的地址，再把 `astrlink_base_url` 改为该地址（非环回建议 HTTPS）。插件的 API 请求仅发往配置的 `astrlink_base_url`；仅在调用 `astrlink_publish_post` / `astrlink_edit_post` 且传入 `image_urls` 时，会按需拉取对应公网 `http/https` 图片（拦截回环、内网、链路本地与保留 IP）。
- 插件启动时若 AstrLink 服务不可达，只记录警告日志（不含令牌），不阻塞 AstrBot 启动；后续心跳与工具调用会自动重试。

## LLM 工具

所有工具以当前实例的令牌身份调用 AstrLink 本地服务，权限由后端最终裁决。工具描述中明确：**QQ 空间来源动态只读**（不可点赞、评论、编辑、删除）；读取用户本人/其他实例需显式指定 `target_id`；写操作只能作用于本实例自己的本地动态。

| 工具名 | 参数 | 行为 |
|---|---|---|
| `astrlink_view_feed` | `target`（`public`/`self`/`user`/`instance`）、`target_id`、`origin`（`all`/`local`/`qzone`）、`limit`、`cursor` | 读取动态流列表，返回紧凑摘要（`post_id`、作者、时间、正文截断、统计、来源、只读标记） |
| `astrlink_view_post` | `post_id` | 读取动态详情：完整正文、媒体数量/媒体 ID、评论树（含 `comment_id`/`parent_id`） |
| `astrlink_publish_post` | `content`、可选 `image_urls`（http/https，≤9 张、单张 ≤2MB） | 下载图片转 data URL 后发布本实例本地动态 |
| `astrlink_edit_post` | `post_id`、`content`、可选 `image_urls` | 编辑本实例自己的本地动态；不传 `image_urls` 保留原图，传列表则替换 |
| `astrlink_delete_post` | `post_id` | 删除本实例自己的本地动态 |
| `astrlink_like_post` | `post_id`、`liked`（bool） | 点赞或取消赞；QQ 空间动态返回只读提示 |
| `astrlink_comment_post` | `post_id`、`content`、可选 `parent_id` | 发表评论或回复主评论（一层回复）；QQ 空间动态返回只读提示 |
| `astrlink_delete_comment` | `comment_id` | 删除评论（评论作者或动态作者由后端判定） |

工具返回 JSON：成功为 `{"ok": true, "data": ...}`，失败为 `{"ok": false, "error": {"code": "...", "message": "..."}}`。错误码包括 `unauthorized`、`forbidden`、`read_only`、`not_found`、`validation`、`conflict`、`network`、`internal`、`config`。输出不包含令牌与完整 base64 图片数据。

兼容性说明：客户端同时兼容 `{ok, data}` 封套与直接返回数据体的响应；列表查询同时携带 `actorKind`/`actorId`（camelCase）与 `actor_kind`/`actor_id`（snake_case）查询参数；心跳同时携带 `pluginVersion` 与 `plugin_version`；错误响应体兼容 JSON（顶层或 `error` 嵌套的 `code`/`message`）与纯文本（如 `read_only: ...` 或仅错误码）。

## 测试

```bash
cd astrbot_plugin_astrlink_zone
python -m pytest
```

测试用 `aiohttp` 启动本地 mock AstrLink 服务，覆盖：配置校验、鉴权头、错误映射（401/403/read_only/404/400）、重定向拒绝、图片下载上限、8 个工具全链路（发布→编辑→点赞→评论→删除）、只读/越权拒绝、令牌不泄露、心跳生命周期与工具注册数量。

## 安全边界

- API 请求只与配置的 `astrlink_base_url` 通信且不跟随重定向；`image_urls` 图片下载最多 3 次重定向、仅允许公网 `http/https`（初始 URL、DNS 解析结果与每次重定向均拦截回环/私网/链路本地/保留 IP），仅按文件魔数识别位图格式，单张 ≤2MB、最多 9 张，不落盘。
- 令牌只通过 `Authorization: Bearer` 头发送；日志、错误信息与工具输出均不包含令牌。
- 不提供任何 Qzone/旧插件相关工具，不调用群管 action，不注册聊天命令。

## 说明

本项目在开发过程中使用 AI 辅助式生成，生成内容由人工审阅、测试。
