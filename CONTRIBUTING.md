# 参与贡献 Astrlink

感谢关注 Astrlink！欢迎以 Issue / Pull Request 两种方式参与。

## 开发环境

| 依赖 | 说明 |
| --- | --- |
| Node.js ≥ 22 | 前端工具链（作者开发环境为 Node 26） |
| Rust stable + MSVC | Windows 桌面构建（Tauri 2 要求） |
| Visual Studio Build Tools | MSVC 工作负载 |

```bash
npm install          # 安装依赖（.npmrc 已配 legacy-peer-deps，无需额外参数）
npm run tauri dev    # 桌面开发模式
npm run dev          # 纯浏览器开发模式（自动落 MockAdapter，无需 AstrBot 实例）
npm test             # Vitest 单测/集成
npm run build        # 仅前端构建（tsc + vite）
cargo check          # Rust 侧检查（在 src-tauri/ 下执行）
```

> Mock 模式：未检测到 Tauri 运行时或设置 `VITE_MOCK=1` 时，应用使用内存假数据适配器，便于前端与协议逻辑并行开发（见 ARCHITECTURE.md ADR D4）。

## 协作规范

多智能体派工协议、模块所有权与禁区红线见 [ARCHITECTURE.md](ARCHITECTURE.md)：

- **§3 目录所有权与禁区红线**——各模块（types / services / stores / components / pages / src-tauri / tests）均有明确归属与禁区，改错位置会被视为缺陷。改动前请先核对所有权表。
- **§7 多智能体协作（派工协议）**——接口契约变更流程：提出 → 仲裁批准 → 知会相关角色 → 按新契约执行。人类贡献者请遵循同一契约变更原则：**先在 Issue 中讨论接口契约，达成一致后再动手**。

核心约束速记：

1. 契约先行：`src/types` 与 `src/services` 接口是单一事实源，改契约须先讨论。
2. 不引入第二套组件库；UI 组件样式以 `src/components/ui` 为禁区（shadcn 生成件）。
3. SQL 一律参数绑定；OneBot ID 入持久化/调用链路前必须过 `^\d{1,20}$` 校验（详见 [SECURITY.md](SECURITY.md) 安全基线）。
4. 里程碑规划与进度日志由维护者内部文档管理，不随仓库公开；如果你带来了值得记录的架构决策，请在 PR 描述中说明，由维护者回写 ARCHITECTURE.md 的 ADR。

## 提交 Pull Request

1. 从 `main` 拉出特性分支（命名建议 `feat/xxx`、`fix/xxx`）。
2. 保证 `npm test` 全绿、`npm run build` 通过；涉及 Rust 的改动 `cargo check` 无警告。
3. Conventional Commits 风格提交信息（`feat:` / `fix:` / `docs:` / `test:` / `chore:`）。
4. PR 描述说明：改了什么、为什么、如何验证；如涉及 UI 请附截图。
5. 提交前自查 [SECURITY.md](SECURITY.md) 的安全基线条款。

## 报告缺陷

普通缺陷请使用 Issue 模板（Bug Report）。**安全漏洞请勿公开提 Issue**，按 [SECURITY.md](SECURITY.md) 邮件报告。

## 行为准则

保持友善、对事不对人。尊重社区成员与上游生态（AstrBot、OneBot v11、NapCat 等相关项目）的贡献者。
