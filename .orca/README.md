# OpenPomodoro 项目工作流

#34 已完成开发与 PR 审查的原生派工迁移。原生计划、手动派工和返工均须领取对应工单。[共享协作流程](../docs/agent-workflow.md)规定四个角色的职责；本项目的完整或分级验收见下文和 [AGENTS.md](../AGENTS.md)。

每次合并后由项目经理在原群交开发按[合并后的交付](../docs/agent-workflow.md#合并后的交付)运行主机已安装的交付命令，并跟到同步及适用的部署、重载结果回群。仅改 CI 工作流、文档或协作规则时，到主工作区同步为止。

在 Orca 的 **OpenPomodoro 项目群** 里向项目经理提交想法。产品经理完善需求，开发建单，审查审核 issue，项目经理核准并添加 `agent-ready` 后，群里的开发 bot 在独立的 Orca 工作区开发、运行已审核范围的测试，并通过 `orca/issue-N` 分支开 PR。群里的审查 bot 独立审查新提交，在 PR 评论中注明被审查的 SHA。项目经理核对最新提交的审查、测试和 CI 后合并项目群接手的 PR。移除授权标签会停止下一轮派工；暂时搁置任务可加 `orca-blocked`。

| 角色 | 调度 | 交付 |
| --- | --- | --- |
| Claude Code 收集 | Mac 当地时间每周一 09:00 | 根据公开项目材料提出有证据的候选，创建带 `orca-intake` 的汇总 |
| Codex 整理 | 每 15 分钟检查汇总 | 按来源去重后创建或关联 issue，关闭已处理的汇总 |
| Codex 开发 | 每 2 分钟检查队列 | 根据维护者 daniellaah 的打标记录接单，提交候选后通过队列验证，开 PR 或返工 |
| Claude Code 审查 | 每 2 分钟检查新 SHA | 对照原始 issue、diff、测试和 CI 给出 PASS、REWORK 或 BLOCKED |

每次变更从属于一项 issue。已完成审查的 SHA 会去重，新提交会重审。两轮返工仍需修改时标为 BLOCKED。开发 bot 自己提交代码、运行测试并开 PR，审查 bot 读取实际 diff 并发表结论。两者都在群里交接。各角色使用本机登录的账号。本机检查只负责时间、授权、领取和测试凭据。项目经理负责合并，发布和部署到日用 Vault 另行决定。

开发与 PR 审查仅限洛杉矶时间 00:00–07:00 且系统输入空闲至少 15 分钟，或维护者针对某个 issue 明确说「现在跑」。项目经理在确认是维护者本人的指令后，运行 `python3 start_window.py allow-now ISSUE编号`。单工单许可在 60 分钟后到期，仅控制新启动。用 `python3 start_window.py status` 查看当前状态。

新工单可在独立审核前写入单独一行 `Verification: scoped`，并明确本次验收场景。执行器按整个 PR 的实际改动选择本机检查。仅改协作文件时检查完整差异并运行派工回归；纯逻辑或局部界面只在仓库明确列出对应检查时分组运行。未知改动、发布候选和要求完整验证的工单走全套。已有工单沿用已审核的验收，发布候选或明确要求全套时不要添加此行。独立审查核对实际 diff、已执行命令和当前提交的验证记录，仍需覆盖工单单独列出的场景。只有提交、工单范围、测试计划及基线一致才能复用凭据。受 Orca 调度的桌面套件在每次通过 `puppeteer.launch` 启动新 Obsidian 测试实例前复查空闲或本单许可，并按实例记录获准和启动的顺序。已开始的用例可以继续，包括同一进程内的弹窗。

## 工单审核与入队

1. 开发把范围及验收条件写进 issue 标题与正文。审查读取该版本并运行 `python3 selection.py issue-key N`（在已安装的执行器目录运行）。输出是标题和正文的 SHA-256 摘要；如内容变更，请重新审核。
2. 审查用维护者账号发布新评论，首行写 `Orca-Issue-Review: <摘要> PASS` 或 `Orca-Issue-Review: <摘要> REWORK`，后续行写审核理由和具体验收项。在群里将评论链接交给项目经理。
3. 项目经理核对当前标题、正文和评论后，用维护者账号加 `agent-ready`。执行器要求最新有效审核评论对应当前内容且为 PASS，其时间不得晚于最近一次打标。返工或需求变化时撤下标签，完成复审后重新添加。旧的待办 issue 若只有标签，需要补齐审核后再打标。
4. 本组的项目经理负责追踪到合并。PR 模板列出独立审查、本机测试、GitHub CI 三项证据；在 PR 正文或后续评论关联记录。三项均须对应当前 head，合并时使用 `gh pr merge … --match-head-commit <已核验的完整 SHA>`，然后复查状态并报告。

An issue may declare its target on a standalone line, e.g. `Base branch: release/0.1`. The default is `main`. The approved issue revision binds that exact branch through the build, host test receipt, review, rework and completion. A changed declaration requires another issue review. Before the first #52 claim, seed both remote branches `release/0.1` and `orca/issue-52` at the exact 0.1.1 tag. The first #52 reservation prepares the registered issue worktree at that seed. Resolve a mismatched local branch or worktree separately. A resumed claim continues in its existing worktree. A PASS review records the verified plan before publication so completion can match the original receipt if the PR merges first. After a build, push the tested commit and open or update the maintainer PR into the approved base before finishing the claim.

## 在 Orca 查看对话

在 **Bots → OpenPomodoro 项目群** 查看开发、审查的接单、工具活动、结果及项目经理的交接。开发 bot 在自己的群聊回合操作独立工作区，审查 bot 在自己的回合核对 PR，两项计划均使用角色会话的模型。切换前的任务（例如 #31）仍可在 conversations 项目的旧时间线回看。

两项 Orca 计划每两分钟检查一次，空队列和窗口外的检查会跳过模型调用。手动 Run now 也必须通过 bot 的领单检查。每个角色对同一 issue 只能有一个活动领取记录。中断时在群里恢复原会话，按令牌运行 `bot_queue.py verify ROLE N TOKEN`；确认原任务已停止后，项目经理可用 `bot_queue.py release ROLE N TOKEN` 让它重新排队。领取记录位于本机安装目录的 `native-build.json` 或 `native-review.json`。完成后 bot 调用 `finish`，同一提交不会再次审查。开发在提交后的干净工作区执行 `bot_queue.py test build N TOKEN WORKTREE`，验证通过才产生对应 SHA 的凭据。

## 运行与维护

本机需要已登录的 Orca、Codex、Claude Code、GitHub CLI、Node、npm 和 Obsidian。先将「开发」和「审查」加入「OpenPomodoro 项目群」。Orca 需运行且 Mac 醒着。安装器绑定每位成员自己的群会话，迁移前检查旧执行器已经退出。候选收集和整理仍由原来的两个 LaunchAgent 处理。以下命令在仓库的 `.orca` 目录运行。

```sh
python3 workflow.py install /path/to/OpenPomodoro-orca
python3 workflow.py enable /path/to/OpenPomodoro-orca
python3 workflow.py status /path/to/OpenPomodoro-orca
python3 workflow.py pause /path/to/OpenPomodoro-orca
```

安装目录为 `~/Library/Application Support/OpenPomodoro-Orca`。Orca 的 Automations 页面显示两项原生计划及检查结果。重新安装后运行 enable，status 会分别显示两项后台收集任务与两个 bot 计划的状态。

审查执行 verify review 时还会返回 verification。只有 verified 可记录 PASS；missing 应报告缺少当前工单和提交的凭据。

## Reproduce the shared workflow import

From the project root, point `TEMPLATE` to a clean checkout of [obsidian-plugin-workflow](https://github.com/daniellaah/obsidian-plugin-workflow) at the revision below. The tracked profile selects the existing runtime. The upstream initializer writes the managed-file hashes. The final command records the source revision alongside those hashes.

```sh
(
  set -eu
  revision=f9da64ffa86d5ab8a8e718690890958c45fc5e24
  test "$(git -C "$TEMPLATE" rev-parse HEAD)" = "$revision"
  test -z "$(git -C "$TEMPLATE" status --porcelain)"
  python3 -B "$TEMPLATE/bootstrap.py" apply . --profile .orca/project.json
  lock=.orca/template-lock.json
  tmp=$(mktemp)
  jq --arg revision "$revision" '. + {source_revision: $revision}' "$lock" > "$tmp"
  cat "$tmp" > "$lock"
  rm "$tmp"
)
```

To check repeatability in a disposable checkout, stage all files after each complete run with `git add -A` and compare the two `git write-tree` results. This comparison includes newly created files.
