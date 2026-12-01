"""Select and record local checks for an independently approved issue."""
import json
import os
import subprocess
import sys
import time
from pathlib import Path


def select_checks(paths, scoped, profile):
    full = ("full", profile["verify"])
    if not scoped or not paths:
        return full
    documentation = {"AGENTS.md", "CLAUDE.md", "README.md", "CONTRIBUTING.md",
                     ".github/pull_request_template.md"}
    remaining = {p for p in paths if p not in documentation
                 and not p.startswith(("docs/", ".orca/", ".github/ISSUE_TEMPLATE/", ".github/workflows/"))}
    if not remaining:
        return "workflow", [[sys.executable, "-B", "-m", "unittest", "discover", "-s", ".orca"]]
    for name, rule in profile.get("test_groups", {}).items():
        if remaining <= set(rule["paths"]):
            return name, rule["commands"]
    return full


def wait_for_desktop(number):
    from start_window import allowed_issues

    announced = False
    while True:
        permitted = allowed_issues()
        if permitted is None or number in permitted:
            return
        if not announced:
            print("桌面测试已暂停，等待本工单的启动窗口。", flush=True)
            announced = True
        time.sleep(15)


def receipt_matches_scope(receipt, item):
    try:
        record = json.loads(receipt.read_text())
    except (FileNotFoundError, ValueError):
        return False
    return (isinstance(record, dict) and record.get("format") == 1
            and record.get("head") == item["sha"] and record.get("issue") == item["issue"]
            and record.get("scope") == item["issue_key"] and bool(record.get("commands")))


def verify_changes(cwd, store, item, sha, profile):
    base = "origin/" + profile.get("base", "main")
    fork = subprocess.check_output(["git", "merge-base", base, sha], cwd=cwd, text=True).strip()
    paths = subprocess.check_output(
        ["git", "diff", "--no-renames", "--name-only", "-z", fork, sha, "--"], cwd=cwd)
    paths = [os.fsdecode(p) for p in paths.split(b"\0") if p]
    group, commands = select_checks(paths, item.get("scoped", False), profile)
    if group == "workflow":
        commands = [["git", "diff", "--check", fork, sha], *commands]
    # Mixed workflow/product changes must exercise the dispatch code as well.
    if group != "workflow" and any(p.startswith(".orca/") for p in paths):
        commands = [[sys.executable, "-B", "-m", "unittest", "discover", "-s", ".orca"], *commands]
    record = {"format": 1, "head": sha, "base": fork, "issue": item["issue"],
              "scope": item["issue_key"], "group": group, "commands": commands,
              "node": subprocess.check_output(["node", "--version"], cwd=cwd, text=True).strip()}
    record["desktop_commands"] = profile.get("desktop_commands", [])
    evidence = json.dumps(record, ensure_ascii=False, sort_keys=True) + "\n"
    receipt = store / f"verified-{sha}.txt"
    if receipt.is_file() and receipt.read_text() == evidence:
        print("复用同一提交和工单范围的验证记录。")
        return evidence
    for command in commands:
        env = os.environ.copy()
        desktop = command in profile.get("desktop_commands", [])
        if desktop:
            wait_for_desktop(item["issue"])
            env.update(ORCA_DESKTOP_GATE=str(Path(__file__).resolve()),
                       ORCA_DESKTOP_ISSUE=str(item["issue"]), ORCA_PYTHON=sys.executable)
        subprocess.run(command, cwd=cwd, env=env, check=True, timeout=None if desktop else 1800)
    return evidence


if __name__ == "__main__":
    wait_for_desktop(int(sys.argv[1]))
