<!-- 提交前请阅读 CONTRIBUTING.md -->

## 变更内容

<!-- 改了什么，为什么改。涉及接口契约（src/types / src/services）变更的，请链接对应讨论的 Issue -->

## 变更类型

- [ ] 功能（feat）
- [ ] 缺陷修复（fix）
- [ ] 文档（docs）
- [ ] 测试（test）
- [ ] 构建/工具链（chore）

## 自查清单

- [ ] `npm test` 全绿
- [ ] `npm run build` 通过（涉及 Rust 的改动：`cargo check` 无警告）
- [ ] 未触碰 [ARCHITECTURE.md](../blob/main/ARCHITECTURE.md) §3 禁区（types/services/stores 等所有权约束）
- [ ] 遵守 [SECURITY.md](../blob/main/SECURITY.md) 安全基线（SQL 参数绑定、ID 校验、token 不落日志/UI 明文）
- [ ] 涉及 UI 变更已附截图

## 验证方式

<!-- 如何验证本次改动：单测、真机步骤、截图等 -->
