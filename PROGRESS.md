# Astrlink 进度与决策日志（PROGRESS）

> 每次会话恢复先读本文档确认状态。规格见 [SPEC.md](SPEC.md) / 架构见 [ARCHITECTURE.md](ARCHITECTURE.md) / 里程碑见 [MILESTONES.md](MILESTONES.md)。

## 1. 状态总览

| 项 | 状态 |
|---|---|
| 当前里程碑 | **M0 文档 + 项目骨架**（进行中，待用户验收） |
| 下一步 | 用户确认文档结构与关键技术决策后进入 M1 |
| AstrBot 测试实例 | 未部署（M1 开始时部署，版本号届时记录） |
| 里程碑门禁 | M0 → M1 等待用户验收放行 |

## 2. 环境（M0 装机记录）

| 项 | 版本/状态 |
|---|---|
| OS | Windows 10 19045 (Win10，非 Win11 → 窗口材质按 D6 降级链) |
| Node / npm | v26.13.1 / 11.20.0 |
| Rust | cargo/rustc 1.100.0，stable-x86_64-pc-windows-msvc（rustup minimal profile，M0 安装） |
| VS Build Tools 2022 | 17.14.45，M0 安装（VC 工具集 + Windows SDK） |
| 工具目录 | `.mimosa/` `.zcode/` 已 gitignore |

## 3. M0 派遣与执行记录

| 项 | 记录 |
|---|---|
| 执行方 | 主智能体亲自执行（M0 无派遣） |
| 已完成 | 四文档定稿；Tauri2 模板落地并改名为 Astrlink；React 19→18 钉版本；Tailwind v4 + shadcn init；官方聊天组件 5 件安装；Zustand/Tauri 插件（websocket/sql/http/fs）注册 + capabilities 权限；README 重写 |
| 验证 | `npm run build`（tsc+vite）✅ 通过；`cargo check` ✅ 通过（含全部插件编译，MSVC 工具链首装即用） |

## 4. 决策日志（主智能体技术决策记录在案）

| # | 决策 | 理由/备注 |
|---|---|---|
| 1 | React 19→18 钉版本（react/react-dom 18.3.x + @types 18.x） | 任务书技术栈锁定 React18 |
| 2 | 项目标识 `com.astrlink.desktop`，包名 astrlink | 模板改名 |
| 3 | TS `baseUrl` 移除（TS6 弃用），仅保留 `paths` | TS 6.0.3 编译要求 |
| 4 | `.npmrc` `legacy-peer-deps=true` | @shadcn/react peer 元数据要求 react>=19，与 React18 冲突；实证其源码无 React19 API（见 ARCH D9） |
| 5 | Tauri 插件注册（websocket/sql/http/fs）+ capabilities 默认权限 | D2/D3 基建先行 |
| 6 | WS 连接鉴权用 plugin-websocket 自定义请求头 | 浏览器 WS 无法设置请求头（ARCH D2） |
| 7 | 媒体/控制端点 URL 白名单 scope 留待 M1 配置 | capabilities 需按真实域名/端口清单配置 |
| 8 | CSP 暂为 null（模板默认），M6 前收紧 | 避免过早优化阻塞开发 |
| 9 | Rust 仅薄壳注册插件，业务全在 TS 服务层 | ARCH D1 |
| 10 | SQLite 单库 + instance_id 隔离；message_id 用 string 处理 int64 粳度 | ARCH §5.1 |
| 11 | 聊天组件安装后附带 `@shadcn/react` 包未引用，暂保留 | 供未来 headless 变体使用 |

## 5. 派遣日志

| 里程碑 | 派遣 | 状态 |
|---|---|---|
| M0 | 主智能体亲自（文档+骨架） | 完成待验收 |

## 6. 已知问题

| # | 问题 | 处理计划 |
|---|---|---|
| 1 | `@shadcn/react` peer 元数据 react>=19 与 React18 决策冲突的长期隐患 | 监控官方聊天组件版本更新；若未来版本真用 19 API，升级提案交用户 |
| 2 | plugin-http scope 未配置，媒体下载/控制端点调用 M1 前不可用 | M1 core-logic 配置 capabilities |
| 3 | CSP null | M6 前收紧 |

## 7. 待部署清单（M1 开工项）

- 本地 AstrBot 测试实例部署（版本号回填本文档 §8）
- capabilities 增加 http URL scope（媒体/控制端点）
- virtual_identity 向导数据链路（见 MILESTONES M1 core-logic 项）

## 8. 已验证版本

| AstrBot 版本 | 验证里程碑 | 日期 | 备注 |
|---|---|---|---|
| （待部署） | — | — | M1 端到端自测后回填 |

## 9. 会话恢复检查单

1. 读本文档 §1 确认当前里程碑与门禁状态
2. 读 MILESTONES.md 当前里程碑验收清单
3. 读 SPEC/ARCHITECTURE 相关章节（改到的模块）
4. 核对 git log 最近提交，确认无未完成派遣
