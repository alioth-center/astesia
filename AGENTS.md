# AGENTS.md

## 设计与开发规范

在进行方案设计和编码的时候，先按照下面的问题问自己，是否都进行了足够的思考：

1. 是否存在过度实现与过度设计？是否对现实场景中基本无法遇到的场景（仅在测试用例中可能存在的场景）进行过度防御？
2. 实现代码的LOC ROI是否足够？是否存在显然的更优最小实现方案？过大的LOC会严重降低人类Review的准确率与后续的可维护性
3. 代码的可读性是否足够？人类Review的时候是否有足够的人机功效（阅读的流畅性是否保证，跳转查看另一个函数会严重降低人类的上下文连贯性，和compact了一次没有区别，命名是否直观等）？

## Git Commit & PR 规范

1. 格式：遵循 Conventional Commits，`<type>(<scope>): <subject>`。
   - Commit subject 使用英文祈使句（不加句号）。
   - PR 标题使用中文（保留 `<type>(<scope>): <中文摘要>` 格式）。
2. 禁止多余 commit message：仅保留单行 subject、一个空行和单个 `Co-Authored-By` trailer，禁止携带多余的正文或补充说明。
3. `Co-Authored-By` trailer：
   - 必须附带且仅允许一个 `Co-Authored-By` trailer，禁止添加多个。
   - 必须使用实际模型名称与对应厂商 noreply 邮箱，格式：`Co-Authored-By: <模型名称> <厂商 noreply 邮箱>`（例如 Google 模型使用 `noreply@google.com`。
   - 禁止使用 `Antigravity`、`Orchestrator` 等泛称代替模型名称。
4. 不确定时主动询问：若不清楚 commit author（`Name <email>`）、准确的模型名称或对应厂商邮箱，必须先主动询问用户，禁止擅自猜测或沿用环境默认身份。
5. Rebase 优先：同步最新 `main` 或解决分支冲突时使用 `rebase`（而非 `merge`）。

示例：

```text
feat(hotkeys): support left/right single modifiers and double-tap

Co-Authored-By: <模型名称> <厂商 noreply 邮箱>
```

