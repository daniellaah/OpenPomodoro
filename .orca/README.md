# OpenPomodoro 项目工作流

在 GitHub 给 issue 加 `agent-ready` 后，Codex 在独立的 Orca 工作区开发、运行完整测试，并通过 `orca/issue-N` 分支开 PR。Claude Code 独立审查新提交，在 PR 评论中注明被审查的 SHA。维护者查看最新审查与 CI 并合并。移除授权标签会停止下一轮派工；暂时搁置任务可加 `orca-blocked`。

| 角色 | 调度 | 交付 |
| --- | --- | --- |
| Claude Code 收集 | Mac 当地时间每周一 09:00 | 根据公开项目材料提出有证据的候选，创建带 `orca-intake` 的汇总 |
| Codex 整理 | 每 15 分钟检查汇总 | 按来源去重后创建或关联 issue，关闭已处理的汇总 |
| Codex 开发 | 每 2 分钟检查队列 | 根据维护者 daniellaah 的打标记录接单，提交前运行 `npm test`，开 PR 或返工 |
| Claude Code 审查 | 每 2 分钟检查新 SHA | 对照原始 issue、diff、测试和 CI 给出 PASS、REWORK 或 BLOCKED |

每次变更从属于一项 issue。已完成审查的 SHA 会去重，新提交会重审。两轮返工仍需修改时标为 BLOCKED。所有发布步骤由本地控制程序执行，审查模型的输入是 GitHub 资料，模型没有 shell、网络或写入工具。各角色使用本机登录的账号。工作流不会自动合并、发布版本或部署到日用 Vault。

## 在 Orca 查看对话

在左侧打开工单工作区，例如 `issue-31`，点击 **Agent 对话 · issue-31**。Codex 开发、Claude Code 独立审查、返工和宿主机测试共用该工单的时间线。每轮都标出发送者、完整输入、CLI 返回的可见消息与工具活动。Claude 的开发材料仍从独立审查工作区读取。候选收集和 issue 整理的实时标签出现在主工作区。

标签默认跟随最新输出。按 `Ctrl+C` 暂停跟随，用 `g` 回到开头、`/` 搜索、`Shift+F` 恢复跟随。关闭标签不影响任务；下一轮会重新打开。在 Orca 左侧的 **conversations** 文件夹项目中，可随时打开 `issue-31.txt` 等记录全文。会话文本保存在本机用户专属目录，不进入产品仓库。GitHub PR 继续承载测试摘要与审查结论。

## 运行与维护

需要已注册独立检出的本机 Orca、已登录的 Codex、Claude Code 和 GitHub CLI，以及项目所需的 Node、npm 和 Obsidian。Orca 创建并登记与工单关联的隔离工作区；macOS LaunchAgents 调度非交互程序，避免 Orca 终端启动菜单阻塞。Mac 保持登录，运行开发任务时 Orca 应在线。空队列只查询 GitHub。可在 Orca 的项目工作区列表查看任务分支，在 PR 阅读结果。

```sh
python3 workflow.py install /path/to/OpenPomodoro-orca
python3 workflow.py enable /path/to/OpenPomodoro-orca
python3 workflow.py status /path/to/OpenPomodoro-orca
python3 workflow.py pause /path/to/OpenPomodoro-orca
```

程序和分角色日志位于 `~/Library/Application Support/OpenPomodoro-Orca`。更新调度配置时先 pause，再 install 和 enable。每轮检查工作树、GitHub 工单和 PR；上一次中止后可以复用已有分支或 PR。手动启动单次检查可使用 `launchctl kickstart gui/$(id -u)/dev.openpomodoro.orca.build`，将末尾的 build 改为 review 可检查待审 PR。
