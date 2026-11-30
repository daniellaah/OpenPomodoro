# OpenPomodoro 项目规则

## 从 issue 到 PR

- 产品建议应附可核对的用户场景、来源和验收条件。先搜索开放与已关闭的 issue，同一问题继续使用原 issue。
- 维护者给 issue 添加 `agent-ready`，即授权该任务在独立工作区内实现、测试、提交、推送至任务分支并创建 PR。授权包括按审查意见修正同一任务。需求扩大或验收条件不清时，在原 issue 询问维护者。
- Orca 按标签分派任务。Codex 基于最新 `origin/main` 开发，使用 `orca/issue-<编号>` 远端分支。重试时复用分支与 PR，避免强制推送。在 PR 正文写 `Closes #<编号>`、验收结果与测试命令。
- 开发时运行相关检查。最终版本运行 `npm test`，其中包括单元测试、构建与布局测试。审查后修改代码时重新验证。
- Claude Code 独立核对原 issue、实际 diff、测试及 CI，并在 PR 中注明被审查的提交。需要修改时交回 Codex；两轮返工仍有阻塞时交给维护者。新增提交需重新审查。
- 维护者在 CI 通过后决定是否合并到 `main`。打版本标签、发布和升级日用 Vault 由维护者另行决定。

## 本地开发与部署

- 普通交互式开发按当次指令提交或推送。仅要求本地提交时，完成提交即止；已验证的提交原样推送时可复用测试结果。
- 修改插件后运行 `npm run build`，或运行已经包含构建的 `npm test`。需要在 Obsidian 验收时，可明确指定一个专用测试 Vault。独立 agent 工作区默认只构建和测试。
- 开发者可通过 `git config --local openpomodoro.vaultPath "/absolute/path/to/vault"` 保存本地部署目标。维护者明确要求部署时，把目标路径作为单个参数传给 `npm run deploy --`。日用 Vault 只在维护者明确指定时使用。
- 部署成功后，在同一 Vault 执行 `obsidian vault="<目标 Vault 名称或 ID>" plugin:reload id=open-pomodoro` 并检查结果。若 Obsidian 未运行，先打开目标 Vault。若 CLI 无法连接，可在该 Vault 的第三方插件设置中重新启用插件并确认侧栏入口。分别报告部署与重载结果。
