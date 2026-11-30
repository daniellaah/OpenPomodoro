# OpenPomodoro 的 Orca 工作流

维护者给已有 issue 添加 `agent-ready` 后，Codex 按原 issue 的验收条件开发、测试、推送到 `orca/issue-N` 并开 PR。Claude Code 审查每个新提交，在同一个 PR 中留下带完整提交 SHA 的结论。维护者查看最新审查和 GitHub CI 后合并。

| 角色 | 运行时间（洛杉矶） | 交付 |
| --- | --- | --- |
| Claude Code 收集 | 周一 09:00 | 有新证据时创建带 `orca-intake` 的候选汇总 |
| Codex 整理 | 每小时第 6、21、36、51 分钟 | 去重、补充已有 issue，或建立新的候选 issue |
| Codex 开发 | 每 5 分钟 | 用独立工作区开发、运行 `npm test`、创建或更新同一个 PR |
| Claude Code 审查 | 每小时从第 2 分钟起每 5 分钟 | 在 PR 评论中记录 PASS、REWORK 或 BLOCKED |

队列仅接受仓库维护者 daniellaah 的打标事件。保留 issue 的 `agent-ready` 至审查结束。移除标签会停止下一轮派工；已经在运行的任务应在推送前重查授权。手工暂停某个 issue 时可使用 `orca-blocked`，解决原因后再移除。通过审查后发生新的推送，下一轮会审查新 SHA。GitHub 上普通审查评论附有模型身份，使用本机 gh 登录账号发表。PR 的合并由人操作。

## 维护

调度器在注册了独立 OpenPomodoro 检出的 Mac 上运行，需要 Orca 在线、GitHub CLI 可访问仓库，且 Codex 和 Claude Code 均已登录。在 Orca 的 Automations 面板可以查看四个角色及运行记录。空队列会跳过模型调用。角色使用本机租约防止重入，意外退出的租约在两小时后失效。

脚本适用于本项目的 macOS/Homebrew 环境。从本目录执行，最后的参数是独立 checkout 的实际路径。

```sh
python3 workflow.py preview daniellaah/OpenPomodoro /path/to/OpenPomodoro-orca
python3 workflow.py install daniellaah/OpenPomodoro /path/to/OpenPomodoro-orca
python3 workflow.py enable daniellaah/OpenPomodoro /path/to/OpenPomodoro-orca
python3 workflow.py pause daniellaah/OpenPomodoro /path/to/OpenPomodoro-orca
```

先在 Orca 中注册独立检出。重复 install 会更新同名角色并暂停它们，确认后再 enable。自动化保存安装目录中脚本的绝对路径；移动目录后需从新位置重新安装和启用。审查和开发角色的授权相互独立，工作流不负责向日用 Vault 部署、创建版本标签或合并 PR。
