# OpenPomodoro 项目规则

## 日常开发与发布

- 开发者可在当前克隆中用 `git config --local openpomodoro.vaultPath "/absolute/path/to/vault"` 指定本机部署目标。
- 每次完成修改后运行 `npm run build`。构建成功后，若 `git config --local --get openpomodoro.vaultPath` 返回已配置的路径，就将该路径作为单个参数传给 `npm run deploy --`，直接部署。未配置目标时跳过部署, 并询问用户部署 Vault 目标.
- 每次部署成功后，由执行部署的助手在同一个 Vault 中重载 OpenPomodoro。优先执行 `obsidian vault="<目标 Vault 名称或 ID>" plugin:reload id=open-pomodoro` 并检查返回消息。若 Obsidian 未运行，先打开目标 Vault。若 CLI 无法连接，就在该 Vault 的「设置 → 第三方插件」中关闭再启用 OpenPomodoro，并确认它重新出现在设置侧栏。若两种方式均失败，分别说明部署结果和重载失败原因。
- 日常修改保留在工作区。部署时不运行测试（包括单项测试），不自动提交或推送。
- 只有用户明确要求本次「提交」（commit）或「推送」（push）时，才对本次要提交或推送的全部改动统一运行 `npm test`。测试通过后再执行用户要求的操作。
- 只要求提交时，完成本地提交即止。随后若用户要求推送，且待推送版本与已通过测试的版本一致，直接推送；若代码有改动，先重新运行完整测试。
- 提交或推送的指令仅适用于当次。
