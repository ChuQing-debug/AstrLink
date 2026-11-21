# Astrlink

QQ 风格的 AstrBot 桌面对话客户端（Windows）。扮演 OneBot v11 协议端（NapCat 同角色），作为 WS 客户端连接 AstrBot 反向 WS 服务端，使 AstrBot 视 Astrlink 为一台"QQ"，完整继承 QQ 插件生态。

## 文档

| 文档 | 内容 |
|---|---|
| [SPEC.md](SPEC.md) | 产品定位、运行机制、协议兼容铁律、伴随插件与安全规格 |
| [ARCHITECTURE.md](ARCHITECTURE.md) | 技术栈、架构决策记录（ADR D1-D10）、目录所有权、数据流与数据模型 |
| [MILESTONES.md](MILESTONES.md) | M0-M6 里程碑与验收清单 |
| [PROGRESS.md](PROGRESS.md) | 当前状态、环境记录、决策日志、已知问题 |

## 开发

```bash
npm install      # 安装依赖
npm run tauri dev   # 桌面开发模式（需 Rust + MSVC）
npm run build       # 仅前端构建（tsc + vite）
```

技术栈：Tauri 2 + React 18 + TypeScript + Tailwind CSS v4 + shadcn/ui（官方聊天组件）+ Zustand + SQLite。

多智能体协作与文档规则见 [ARCHITECTURE.md](ARCHITECTURE.md) §7 与 [PROGRESS.md](PROGRESS.md)。
