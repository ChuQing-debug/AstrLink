<p align="center">
  <img src="https://testingcf.jsdelivr.net/gh/ChuQing-debug/AstrLink@edeb41926c38976d89114cd6e756f92b7d2713b4/docs/assets/logo-horizontal.png" alt="AstrLink" width="420">
</p>

<p align="center">
  <a href="README_EN.md">English</a> | 简体中文
</p>

<p align="center">
  <a href="https://github.com/ChuQing-debug/AstrLink/releases"><img src="https://img.shields.io/github/v/release/ChuQing-debug/AstrLink?include_prereleases&amp;label=release&amp;color=2563eb" alt="Latest release"></a>
  <img src="https://img.shields.io/badge/Windows-10%20%7C%2011%20x64-0078D4?logo=windows&amp;logoColor=white" alt="Windows 10 | 11 x64">
  <img src="https://img.shields.io/badge/WebView2-runtime-5C2D91?logo=microsoftedge&amp;logoColor=white" alt="WebView2 runtime">
  <img src="https://img.shields.io/badge/AstrBot-4.x-2563eb" alt="AstrBot 4.x">
</p>

**AstrLink** 是一个为聊天机器人平台提供可视化对话界面的 Windows 桌面客户端。它扮演 OneBot v11 协议端（与 NapCat / SnowLuma 同角色），作为 WS 客户端连接平台的反向 WS 服务端——对平台而言，AstrLink 即一个普通的 IM 协议实现端，因此可以继承消息平台为 OneBot 标准设计的大部分插件生态。

<p align="center">
  <img src="https://testingcf.jsdelivr.net/gh/ChuQing-debug/AstrLink@edeb41926c38976d89114cd6e756f92b7d2713b4/docs/screenshots/chat.png" alt="AstrLink 聊天主界面" width="880">
</p>

## 特性

- **OneBot v11 反向 WS 客户端**：握手携带 `X-Self-ID` / `X-Client-Role` 头，与 aiocqhttp 反向 WS 服务端实测兼容
- **可视化聊天界面**：会话列表 + 聊天窗三栏布局、双向消息气泡、消息撤回展示、失败重发（保留 @ 等完整内容），基于 shadcn/ui 官方聊天组件
- **群聊**：群内收发与 @ 成员提及；同群多实例消息扇出并按群号聚合为一条会话，@ 哪个实例的机器人就由哪个实例回复
- **多实例并行**：同时连接多个 AstrBot，会话聚合展示（行内连接状态）；群成员候选显示来源实例徽标；实例唯一性校验（同地址 + 端口不重复）
- **实例个性化**：每实例自定义显示昵称 / 头像，作为内置实例好友的默认资料；聊天列表与联系人列表完全同源显示，自定义后以自定义为准
- **联系人管理**：好友 / 群聊两个页签，未知会话对象自动登记为陌生人；实例内置好友与群、群成员数据本地落库；内置实例好友与已有好友支持自定义 / 更换 / 清除头像；群添加成员与联系人同源，群成员列表显示本人
- **动态流与伴随插件（M5）**：内置本地动态流，支持用户与各 AstrBot 实例发布、编辑、删除、点赞、评论与回复（图片本地落盘）；配套插件 [`astrbot_plugin_astrlink_zone`](astrbot_plugin_astrlink_zone/README.md) 通过实例令牌与心跳接入并提供 8 个 LLM 工具
- **图片、语音与引用回复（M2）**：支持图片收发、渐进加载与灯箱预览、语音播放、引用回复及聊天拖拽收发
- **后台托盘运行**：关闭主窗口后可隐藏到系统托盘继续接收新消息，并支持系统通知提醒
- **虚拟身份**：首次配置自定义昵称 / 账号 ID / 头像，作为 AstrBot 视角的用户身份；之后仅昵称 / 头像可修改，账号 ID 由服务层禁止二次修改；机器人身份由实例内部 id 自动派生，无需配置
- **实例管理**：多实例配置（名称、WS 地址——路径可省略自动补 `/ws`、token、心跳间隔），远端实例强制 token，支持连接拨测
- **设置与个人资料**：三栏设置弹窗（通用 / 数据 / 关于）；顶部头像打开独立个人资料弹窗，仅昵称 / 头像可编辑
- **多语言**：简体中文 / 繁體中文 / English 三语界面，默认跟随系统语言，设置 → 通用 → 语言内切换并持久化；导航、页面、聊天、设置、错误提示、日期与会话预览等全部跟随语言
- **输出模式**：默认 / 流式两档；流式对新到达的接收消息逐条打字机呈现，历史消息与自己发送的消息不重播
- **可靠性**：断线自动指数退避重连、心跳保活、消息本地 SQLite 持久化（重启后历史完整）；发送状态与真实投递一致（失败可重发）、断线时在途请求即时取消、历史消息加载去重；实例 access_token 由系统凭据库托管（Windows Credential Manager），数据库不保存明文
- **界面**：Motion 过渡动画、自绘标题栏（与界面融为一体）、暖白 / 深炭灰柔和主题（模块间以三档底色分层而非分界线，深色不再是纯黑），深浅色跟随系统或手动切换；单实例窗口（重复启动聚焦已有窗口）
- **Mock 模式**：纯浏览器环境自动落内存假数据适配器，无需 AstrBot 即可开发与体验

## 快速开始

### 下载安装

前往 [GitHub Releases](https://github.com/ChuQing-debug/AstrLink/releases) 下载 Windows 安装包（Inno Setup，`AstrLink_<版本号>_x64-setup.exe`），或按下方「从源码运行」说明构建。应用内可在设置页检查更新，支持稳定版 / 测试版渠道。

> 从旧 NSIS/MSI 版本升级时，安装器会尝试静默卸载旧版并保留用户数据。若旧版为全机安装（需要管理员权限），自动卸载可能失败，请先在「应用和功能」中手动卸载旧版，再安装新包。

### 环境要求

| 依赖 | 说明 |
| --- | --- |
| Windows 10 / 11 x64 | 当前仅提供 x64 安装包，最低支持 Windows 10 |
| WebView2 Runtime | 界面渲染所需；Windows 11 与多数 Windows 10 已自带，缺失时安装包内置的离线 bootstrapper 会自动补装 |
| 网络 | 需能访问所接入平台的 WebSocket 服务；公网地址建议使用加密连接（wss://） |
| 权限 | 按用户安装到 `%LOCALAPPDATA%\AstrLink`，通常无需管理员；仅补装 WebView2 运行时时可能触发系统授权提示 |

无需预装 Node.js、Rust 或 Visual Studio 构建工具——它们仅从源码构建时需要。

## 接入平台

理论上，AstrLink 可以接入任何支持 OneBot v11、通过 WebSocket 协议传输的平台。

### 连接 AstrBot

1. 在 AstrBot 平台适配器中启用 **aiocqhttp**（反向 WS 服务端），记下地址（默认 `ws://127.0.0.1:6199/ws`——路径可省略，AstrLink 会自动补 `/ws`）。
2. 启动 AstrLink → 完成首启动向导（虚拟身份）→ **实例** 页新建实例，填入 WS 地址与 access_token（可选为实例设置显示昵称 / 头像）。
3. 点击连接。公网地址建议使用 wss:// 加密连接；使用 ws:// 时应用会提示数据泄露风险，但仍可继续保存并连接。本机与局域网私有地址可用 ws://。非本机地址（含局域网）均需配置 access_token。多个实例可同时连接，会话聚合展示。

## 从源码运行

构建依赖：

| 依赖 | 说明 |
| --- | --- |
| Node.js ≥ 22 | 前端工具链 |
| Rust stable（MSVC） | Tauri 2 桌面构建 |
| Visual Studio Build Tools | MSVC 工作负载 |
| Inno Setup 7 | 可选，仅生成 Windows 安装包时需要（`npm run release:win`，简体中文安装界面） |

```bash
git clone https://github.com/ChuQing-debug/AstrLink.git
cd AstrLink
npm install          # 安装依赖（.npmrc 已配 legacy-peer-deps）

npm run dev          # 仅前端（浏览器 Mock 模式，无需 AstrBot）
npm run tauri dev    # 桌面开发模式
npm test             # Vitest 单测/集成
npm run build        # 仅前端构建（tsc + vite）
npm run release:win  # Windows exe + Inno Setup 安装包（需安装 Inno Setup 7）
```

> 开发/体验提示：不配置任何实例、直接 `npm run dev` 打开浏览器即可进入 Mock 环境（内置双演示实例、假好友、假群与种子消息）。

## 运行机制

```
AstrBot（aiocqhttp 反向 WS 服务端）
        ▲
        │ WebSocket（OneBot v11：上报事件 / 响应 action）
        │
AstrLink 桌面客户端（OneBot v11 协议端）
```

AstrLink 以 OneBot v11 协议实现端身份连接 AstrBot：用户在 AstrLink 发送的消息经 OneBot v11 事件上报给 AstrBot，AstrBot（及其插件生态）的回复与主动消息经 action 通道回到 AstrLink 渲染。

## 文档

| 文档 | 内容 |
| --- | --- |
| [CHANGELOG.md](CHANGELOG.md) | 版本更新日志（英文版 [CHANGELOG_EN.md](CHANGELOG_EN.md)） |
| [ARCHITECTURE.md](ARCHITECTURE.md) | 技术栈、架构决策记录（ADR D1-D13）、目录结构、数据流与数据模型 |
| [astrbot_plugin_astrlink_zone/README.md](astrbot_plugin_astrlink_zone/README.md) | AstrBot 动态流伴随插件的安装、配置、LLM 工具与安全边界 |
| [CONTRIBUTING.md](CONTRIBUTING.md) | 开发环境、协作规范、PR 指南（英文版 [CONTRIBUTING_EN.md](CONTRIBUTING_EN.md)） |
| [SECURITY.md](SECURITY.md) | 安全漏洞报告渠道与安全基线（英文版 [SECURITY_EN.md](SECURITY_EN.md)） |

## 路线图

- [x] **M0** — 文档 + 项目骨架（Tauri 2 + React 18 + TS + Tailwind 4 + shadcn/ui）
- [x] **M1** — 连接 + 单实例文本对话（v0.1.0）
- [x] **M4** — 多实例（提前拉通：聚合会话列表、并行连接、唯一性校验、实例个性化，随 v0.2.0 发布）
- [x] **M3a** — 联系人基座（好友 / 群 / 陌生人分组、虚拟好友、群数据层与协议查询档，随 v0.3.0 发布）
- [x] **M3b** — 群聊开放（群会话门控入列、群内收发、群头像 / 资料编辑、@ 成员提及，随 v0.4.0 发布）；notice 联动与群管周边后续提供
- [x] **M2** — 图片收发 + 语音播放 + 引用回复（随 v0.5.x 发布）
- [x] **M5** — 动态 + 伴随插件（随 v0.5.5-rc 发布）
- [ ] **M6** — 打磨（CSP 收紧、性能、体验）

技术栈：Tauri 2 · React 18 · TypeScript · Tailwind CSS v4 · shadcn/ui（官方聊天组件）· Zustand · SQLite。

## 开发过程声明

本项目在开发过程中使用 AI 辅助式生成，生成内容由人工审阅、测试。

## 致谢与声明

- [AstrBot](https://github.com/AstrBotDevs/AstrBot) — 本项目对接的 LLM 聊天机器人平台
- [OneBot v11](https://github.com/botuniverse/onebot-11) — 机器人协议标准
- [NapCat](https://github.com/NapNeko/NapCatQQ)、[Tauri](https://tauri.app)、[shadcn/ui](https://ui.shadcn.com) 等优秀开源项目

**免责声明**：AstrLink 是面向 AstrBot 等 OneBot v11 聊天机器人平台的非官方第三方客户端，与 AstrBot 及其开发团队、NapCat / SnowLuma 项目均无任何隶属或合作关系。请遵守相关平台的服务条款，因使用本项目产生的任何后果由使用者自行承担。

## 参与

欢迎 Issue 与 PR，见 [CONTRIBUTING.md](CONTRIBUTING.md)。反馈与交流可加入 QQ 群 **1097711732**。安全漏洞请勿公开提交，按 [SECURITY.md](SECURITY.md) 邮件报告。

## 开源协议

本项目基于 [AGPL-3.0](LICENSE) 协议开源。
