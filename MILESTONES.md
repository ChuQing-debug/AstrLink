# Astrlink 里程碑与验收清单（MILESTONES）

> 按序执行；每里程碑结束输出验收清单勾选结果（+关键截图），**停下等用户验收通过才进下一个**。
> 规格见 [SPEC.md](SPEC.md)，架构见 [ARCHITECTURE.md](ARCHITECTURE.md)，进度与派遣记录见 [PROGRESS.md](PROGRESS.md)。

执行模板（每里程碑通用）：① 主智能体拆解 → ② 先派 core-logic 落契约 → ③ 并行派 frontend-dev（mock）→ ④ 主智能体合并集成 → ⑤ 派 test-qa：构建→单测→端到端（连本地 AstrBot）→截图→验收清单 → ⑥ 缺陷流转清零 → ⑦ 主智能体复核+更新 PROGRESS.md+git 提交 → ⑧ 停下交用户验收。

---

## M0 文档 + 项目骨架（主智能体亲自）

- [x] SPEC / ARCHITECTURE / MILESTONES / PROGRESS 四文档创建且互相一致
- [x] 官方聊天组件 5 件安装到位（message-scroller/message/bubble/attachment/marker）
- [x] React18 与聊天组件共存冲突解决（D9：legacy-peer-deps，运行时排查无 React19 API）
- [ ] Tauri2+React18+TS+Tailwind4+shadcn/ui+Zustand 骨架可构建（vite build 通过）→ ✅ `npm run build` 6.4s 通过
- [ ] cargo check 通过（Windows 工具链就绪）→ ✅ cargo 1.100.0 + MSVC 17.14.45
- [ ] git 仓库初始化，文档+骨架分步提交 → ✅ `b24af68` docs / `023ca8f` skeleton / 收尾 docs 更新
- [ ] 用户确认：四文档结构 + MILESTONES 验收清单 + 关键技术决策（D1-D10）

## M1 连接 + 单实例文本对话（core-logic ∥ frontend-dev → test-qa）

**core-logic**：`src/types` 契约 + `src/services` 接口与双适配器骨架；WS 连接（鉴权头/lifecycle.connect/heartbeat/指数退避重连/echo 在途表）；文本段消息模型与 CQ/数组双格式解析；SQLite 迁移与 sessions/messages 持久化；真实实现档 action（§4.1 清单）+ 可模拟档 + 其余静默兜底；虚拟身份向导数据链路。

**frontend-dev**（基于 mock）：左侧导航框架（消息/动态流/联系人/实例/设置五区）、会话列表页、聊天页（MessageScroller + 输入框 + 发送）、连接状态指示、虚拟身份向导 UI、设置页基础框架。

**test-qa**：协议层单测（段解析/echo 映射/事件序列化/heartbeat 与 lifecycle 发射器）、e2e 连本地 AstrBot 实例、截图。

验收清单：
- [ ] AstrBot 侧可见 Astrlink 上线（lifecycle.connect 元事件到达，self_id 正确）
- [ ] heartbeat 按 15s（可配置）间隔持续上报
- [ ] 用户发文本 → bot 收到并回复 → 回复气泡正常渲染
- [ ] bot 主动发文本 → 气泡正常渲染
- [ ] 断线（杀 AstrBot/断网）后指数退避重连成功，重连后重新 lifecycle.connect
- [ ] 重启应用后历史消息完整（SQLite 持久化）
- [ ] 未实现 action（如某插件调用 `set_group_ban`）→ 插件收到 `{status:"ok",retcode:0,data:{}}`，零报错
- [ ] token 错误时连接被拒且 UI 明确提示原因
- [ ] 协议层单测通过且可离 AstrBot 独立运行
- [ ] 真实档 14 个 action 逐一验证通过
- [ ] 远端地址（非 127.0.0.1）未填 token 时无法保存配置

## M2 图片收发 + 语音播放 + 引用回复 + 表情 + 合并转发渲染（core-logic ∥ frontend-dev → test-qa）

**core-logic**：媒体统一解析层（http/base64/file 三源 + 内容寻址缓存 + 远端 file 代理下载）；record 段接收与解码播放（D8 定案）；reply 段发送 + 收到 reply 时 `get_msg` 回查；合并转发发出（本地存档+forward_id+get_forward_msg）；face 码表情映射数据。

**frontend-dev**：消息段渲染器（文本/表情/图片/语音/引用条/合并转发气泡）、图片预览、语音播放条（播放/暂停/进度）、引用回复输入交互、表情选择器、合并转发气泡与展开。

验收清单：
- [ ] bot 发图片（http/base64/file 三源）均正常显示；重复图片命中缓存
- [ ] 用户发图片 → bot 可收到并处理
- [ ] 语音消息可播放（播放/暂停/进度），silk 与 mp3/其他主流格式各验一条
- [ ] 引用回复：用户引用消息回复 → bot 收到 reply 段；bot 回复带 reply 段 → 引用条渲染原文
- [ ] 合并转发：bot 发内联 node 段 → 直接渲染；用户发合并转发 → get_forward_msg 可回查
- [ ] face 码表情渲染正确（覆盖常用 30 个）
- [ ] 未配置 TTS 时 bot 语音请求回退文本回复（AstrBot 侧验证）
- [ ] 远端实例 file:// 图片经代理下载后正常显示

## M3 群聊（core-logic → frontend-dev → test-qa）

**core-logic**：虚拟成员体系（get_group_member_list/info 数据源与一致性）、成员管理（添加/移出本地列表）、notice 联动（group_increase/decrease/admin/ban）、移出 bot=停转该群消息（等效退群）、群管日志。

**frontend-dev**：群会话 UI（成员侧栏、@提示、群名片显示）、成员管理界面、群设置页。

验收清单：
- [ ] 群聊收发文本正常；群消息显示发送者名片/昵称
- [ ] 成员列表与 get_group_member_list 一致
- [ ] 添加/移出成员即时生效并触发 group_increase/decrease 上报（AstrBot 侧可收到）
- [ ] 移出 bot 后该群消息不再转发给 AstrBot；重新邀请恢复
- [ ] 插件调用群管 action → 静默兜底 + 群管日志记录，零弹窗零通知
- [ ] 用户 UI 禁言/全群禁言入口存在（真实生效链路 M5 接通，UI 可先呈现）
- [ ] 虚拟成员数据重启不丢失

## M4 多实例（core-logic → frontend-dev → test-qa）

**core-logic**：实例管理（CRUD、并发多连接、按实例隔离的会话/联系人/缓存）。
**frontend-dev**：实例管理 UI（本机/远端配置表单、连接测试、实例切换）。

验收清单：
- [ ] 同时连接 2+ 实例（本机+远端各一）并发收发互不串扰
- [ ] 会话/联系人/消息按实例隔离，切换实例视图正确
- [ ] 远端实例无 token 不可保存；有 token 正常连接
- [ ] 单实例禁用/删除后连接正确关闭且数据保留/清除策略符合配置
- [ ] 心跳间隔按实例配置生效
- [ ] 凭据永不出现在日志（抽查日志文件）

## M5 动态流 + 伴随插件 + 真实禁言/解禁（core-logic → frontend-dev → test-qa）

**core-logic**：astrlink-companion Python 插件（动态流上报 + 本地 HTTP 控制端点 token 鉴权：禁言/解禁/状态查询）；禁言真实链路（on_llm_request 短路 LLM 输出）；群管 action 静默兜底 + 日志完善。

**frontend-dev**：动态流页面（时间线/发布/互动）、群管 UI 实接（禁言成员/全群禁言/解禁/到期自动解禁、插件缺席时安装提示）。

验收清单：
- [ ] 伴随插件安装后动态流收到插件上报（发布/互动推送）
- [ ] 手动发布动态 → 时间线正常呈现
- [ ] 用户禁言成员 → bot 对该用户回复停止，但 bot 仍阅读消息（on_llm_request 短路验证）
- [ ] 全群禁言 → bot 群内只读；手动解禁立即生效；duration 到期自动解禁
- [ ] 伴随插件缺席 → 禁言 UI 显示安装提示；成员管理不受影响
- [ ] 控制端点无 token/错误 token 一律拒绝
- [ ] 控制端点不注册 LLM 工具、插件侧零感知（AstrBot 插件列表/工具列表核对）
- [ ] poke/friend_add/friend_recall/group_recall 事件上报齐全
- [ ] 插件/智能体调用群管 action 依旧静默兜底零效果

## M6 打磨（frontend-dev 为主 + test-qa 全量回归）

**frontend-dev**：动画打磨（气泡出现/过渡）、深浅色主题完善、窗口材质（mica/acrylic 降级链）、托盘、系统通知可选接入。
**core-logic**：Tauri updater 自动更新链路。
**test-qa**：全量回归清单（M1-M5 验收项重跑 + 本里程碑项）。

验收清单：
- [ ] 深浅色主题切换即时生效且全页面无破样式
- [ ] Win11 mica / Win10 acrylic 或纯色降级，UI 不依赖系统窗口效果
- [ ] 托盘图标/菜单（显示主窗、退出）可用
- [ ] 动画流畅，消息高频场景无明显卡顿
- [ ] 自动更新检查-下载-安装链路可用
- [ ] M1-M5 回归清单全绿
