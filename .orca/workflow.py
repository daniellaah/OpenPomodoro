"""Configure project-scoped Orca automations. Preview is entirely offline."""
import argparse
import json
import re
import shlex
import subprocess
from pathlib import Path

HERE = Path(__file__).resolve().parent
PHASES = {
    "discovery": ("claude", "0 9 * * 1"),
    "triage": ("codex", "6-59/15 * * * *"),
    "build": ("codex", "*/5 * * * *"),
    "review": ("claude", "2-59/5 * * * *"),
}
LABELS = {
    "agent-ready": "Maintainer authorizes this issue through a tested PR and independent review",
    "orca-intake": "Product findings awaiting issue triage",
    "orca-blocked": "Needs human attention before Orca continues",
}
GH = "/opt/homebrew/bin/gh"

def run(argv):
    return subprocess.run(argv, text=True, stdout=subprocess.PIPE, check=True).stdout.strip()

def orca(*args):
    payload = json.loads(run(["orca", *args, "--environment", "local", "--json"]))
    if not payload.get("ok"):
        raise SystemExit(str(payload.get("error")))
    return payload["result"]

def make_spec(repo, path, phase):
    provider, schedule = PHASES[phase]
    prompt = (f"你是 OpenPomodoro 的 {phase}。仓库 {repo}，GitHub CLI 使用 {GH} 并明确指定仓库。"
              "维护者已批准 agent-ready 授权此 issue 的提交、推送、开 PR 及必要返工，独立工作区只构建和测试。"
              "保持人工合并，不打标签发布版本。\n" + (HERE / "roles" / (phase + ".md")).read_text())
    lease = shlex.join(["/usr/bin/python3", str(HERE / "queue_state.py")])
    key = shlex.join([repo, phase])
    prompt += (f"\n先执行 {lease} claim {key}，非零退出即停止。保存 token。"
               f"远端写入之前运行 {lease} refresh {key} TOKEN 续租。"
               f"结束时执行 {lease} release {key} TOKEN。")
    precheck = f"{lease} available {key}"
    if phase != "discovery":
        selector = shlex.join(["/usr/bin/python3", str(HERE / "selection.py"), phase])
        prompt += (f"\n认领后必须执行 {selector}，只处理输出的单项任务。无任务时释放租约后结束。"
                   "授权源以 GitHub 可核对的维护者打标事件为准。")
        precheck += " && " + selector
    args = ["--provider", provider, "--repo", "path:" + str(path), "--setup", "skip",
            "--base-branch", "origin/main", "--trigger", schedule, "--timezone", "America/Los_Angeles",
            "--prompt", prompt, "--precheck", precheck]
    return args

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["preview", "install", "enable", "pause"])
    parser.add_argument("repo", help="GitHub owner/repo")
    parser.add_argument("path", type=Path, help="local repository root")
    opts = parser.parse_args()
    repo, path = opts.repo, opts.path.expanduser().resolve()
    if repo != "daniellaah/OpenPomodoro":
        parser.error("Expected daniellaah/OpenPomodoro")
    specs = {f"{repo} · {p}": make_spec(repo, path, p) for p in PHASES}
    if opts.action == "preview":
        print(json.dumps(specs, ensure_ascii=False, indent=2))
        return
    origin = run(["git", "-C", str(path), "remote", "get-url", "origin"])
    match = re.fullmatch(r"(?:https://github\.com/|(?:ssh://)?git@github\.com(?:-work)?[:/])(.+?)(?:\.git)?/?", origin)
    if not match or match[1].casefold() != repo.casefold():
        parser.error("origin does not match the requested GitHub repository")
    records = orca("automations", "list")["automations"]
    known = {}
    for record in records:
        if record["name"] in specs:
            if record["name"] in known:
                parser.error("Duplicate automation: " + record["name"])
            known[record["name"]] = record["id"]
    if opts.action in ("pause", "enable"):
        if opts.action == "enable" and set(known) != set(specs):
            parser.error("Install all four roles before enabling")
        for name, ident in known.items():
            orca("automations", "edit", ident, "--enabled" if opts.action == "enable" else "--disabled")
            print(opts.action, name, flush=True)
        return
    run([GH, "repo", "view", repo, "--json", "nameWithOwner"])
    orca("repo", "show", "--repo", "path:" + str(path))
    # Reuse existing labels without changing their color or description.
    labels = set()
    for page in json.loads(run([GH, "api", "--paginate", "--slurp", f"repos/{repo}/labels?per_page=100"])):
        labels.update(label["name"] for label in page)
    for label, description in LABELS.items():
        if label not in labels:
            run([GH, "label", "create", label, "-R", repo, "--description", description, "--color", "4B68AC"])
    for name, args in specs.items():
        if name in known:
            orca("automations", "edit", known[name], *args, "--disabled")
        else:
            orca("automations", "create", "--name", name, *args, "--disabled")
        print("installed (paused)", name, flush=True)

if __name__ == "__main__":
    main()
