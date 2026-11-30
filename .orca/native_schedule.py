"""Configure local Orca schedules using existing bot group chats."""
import json
import shlex
import subprocess

BOTS = {"build": "开发", "review": "审查"}
GROUP = "OpenPomodoro 项目群"
JOBS = {
    "build": "在本 bot 的这一轮中实现，不启动独立 codex/claude CLI。关联 Orca 跟踪项。用本机已注册项目的独立 Orca 工作区，"
             "复用或建立回执中的任务分支、已有改动和原 PR，从最新 origin/main 开始。按仓库 AGENTS.md 实现及返工。"
             "在任务分支提交候选代码，运行下述 test 命令取得真实宿主机 npm test 凭据。推送前 verify。"
             "新建或更新带 Closes #N 的 PR 并发布测试 SHA 与结果。群里报告 issue、工作区、测试和 PR 链接，请审查排队。",
    "review": "由你在本群会话独立检查已授权 issue、实际 PR diff、精确 head SHA、测试和 CI。读取 verified-<SHA>.txt，"
              "清楚说明待验证项。不要修改产品代码。发布前 verify，再对照远端当前 head。"
              "用新 PR 评论记录 Orca-Review: <完整SHA> PASS、REWORK 或 BLOCKED 并给出证据。已有两次 REWORK "
              "仍需修改时记 BLOCKED。群内向项目经理回报当前 SHA、链接及下一步，返工交由开发队列接手。"
}


def orca(*args):
    output = subprocess.check_output(["orca", *args, "--environment", "local", "--json"], text=True)
    return json.loads(output)["result"]


def schedules():
    return orca("automations", "list")["automations"]


def configure(action, install, clone):
    jobs = schedules()
    for role, bot_name in BOTS.items():
        name = f"OpenPomodoro · {bot_name} bot"
        matches = [j for j in jobs if j["name"] == name]
        if len(matches) > 1:
            raise ValueError("Multiple schedules named " + name)
        job = matches[0] if matches else None
        if action == "status":
            print(name, "enabled" if job and job["enabled"] else "paused/absent")
            continue
        if not job and action == "pause":
            continue
        chat_ids = [c["id"] for c in orca("bot", "chats", "--bot", bot_name)["chats"]
                    if c["title"] == GROUP and not c["closed"]]
        if len(chat_ids) != 1:
            raise ValueError(f"Expected one group chat for {bot_name} in {GROUP}")
        if job and job.get("bot", {}).get("chat", {}).get("sessionId") != chat_ids[0]:
            raise ValueError(name + " already belongs to a different conversation")
        if action == "install":
            queue = "/usr/bin/python3 -B " + shlex.quote(str(install / "bot_queue.py"))
            prompt = (f"你是 OpenPomodoro 的{bot_name} bot。先运行 {queue} claim {role}。退出码 1 表示无可接工单，"
                      "结束即可；其他错误回报项目经理。成功后只处理回执标识的工单和版本。"
                      f"代码仓库 {clone}。群内报告接单及进度。{JOBS[role]} "
                      f"命令均使用 {queue} 为前缀。verify {role} N TOKEN 确认范围和授权；"
                      "开发的 test build N TOKEN 工作区绝对路径 运行完整测试。把回执 token 留在本机。"
                      f"完成交付运行 finish {role} N TOKEN。中断时保留领取记录并说明阻塞；"
                      "可恢复原任务，确认原会话已停后才释放领取记录。合并由项目经理按同 SHA 三项证据执行。")
            command = ["edit", "--id", job["id"]] if job else ["create", "--bot", bot_name, "--disabled"]
            orca("automations", *command, "--name", name, "--trigger", "*/2 * * * *",
                 "--runs-in", "chat:" + chat_ids[0], "--results-to", "chat", "--prompt", prompt,
                 "--precheck", f"{queue} check {role}")
        else:
            if not job:
                raise ValueError("Install first: " + name)
            orca("automations", "edit", "--id", job["id"], "--enabled" if action == "enable" else "--disabled")
        print(name, action)
