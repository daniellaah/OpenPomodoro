# OpenPomodoro 项目规则

## 本地开发与部署

- 普通交互式开发按当次指令提交或推送。仅要求本地提交时，完成提交即止；已验证的提交原样推送时可复用测试结果。
- 修改插件后运行 `npm run build`，或运行已经包含构建的 `npm test`。需要在 Obsidian 验收时，可明确指定一个专用测试 Vault。独立 agent 工作区默认只构建和测试。
- 开发者可通过 `git config --local openpomodoro.vaultPath "/absolute/path/to/vault"` 保存本地部署目标。维护者明确要求部署时，把目标路径作为单个参数传给 `npm run deploy --`。日用 Vault 只在维护者明确指定时使用。
- 部署成功后，在同一 Vault 执行 `obsidian vault="<目标 Vault 名称或 ID>" plugin:reload id=open-pomodoro` 并检查结果。若 Obsidian 未运行，先打开目标 Vault。若 CLI 无法连接，可在该 Vault 的第三方插件设置中重新启用插件并确认侧栏入口。分别报告部署与重载结果。

<!-- obsidian-plugin-workflow -->
Read and follow [the project group's workflow](docs/agent-workflow.md) before acting on assigned issues.
Repository: `daniellaah/OpenPomodoro`. Plugin: `open-pomodoro`. Use Node 22.
Local verification: `npm test`.
Required PR checks: Unit tests and build.
Upgrade acceptance: Exercise timer, planner and saved history in a disposable desktop vault with graphical layout tests.
Dispatch and recovery: [.orca/README.md](.orca/README.md).
<!-- /obsidian-plugin-workflow -->
