"""Select and record local checks for an independently approved issue."""
import json
import os
import subprocess
import sys
import tempfile
import time
from pathlib import Path


DISPATCH_TESTS = [sys.executable, "-B", "-m", "unittest", "discover", "-s", ".orca"]


def workflow_path(path):
    return (path in {"AGENTS.md", "CLAUDE.md", "README.md", "CONTRIBUTING.md",
                     ".github/pull_request_template.md"}
            or path.startswith(("docs/", ".orca/", ".github/ISSUE_TEMPLATE/", ".github/workflows/")))


def select_checks(paths, scoped, profile):
    full = ("full", profile["verify"])
    if not scoped or not paths:
        return full
    remaining = {path for path in paths if not workflow_path(path)}
    if not remaining:
        return "workflow", [DISPATCH_TESTS]
    for name, rule in profile.get("test_groups", {}).items():
        if remaining <= set(rule["paths"]):
            return name, rule["commands"]
    return full


def wait_for_desktop(number, label="desktop suite"):
    from start_window import allowed_issues

    announced = False
    while True:
        permitted = allowed_issues()
        if permitted is None or number in permitted:
            reason = "night idle" if permitted is None else f"issue {number} grant"
            print(f"{label}: allowed ({reason})", flush=True)
            return
        if not announced:
            print(f"{label}: waiting for night idle or issue {number} grant", flush=True)
            announced = True
        time.sleep(15)


def verification_plan(cwd, item, sha, profile):
    base_branch = item.get("base_branch", "main")
    base = "refs/remotes/origin/" + base_branch
    fork = subprocess.check_output(["git", "merge-base", base, sha], cwd=cwd, text=True).strip()
    paths = subprocess.check_output(
        ["git", "diff", "--no-renames", "--name-only", "-z", fork, sha, "--"], cwd=cwd)
    paths = [os.fsdecode(p) for p in paths.split(b"\0") if p]
    group, commands = select_checks(paths, item.get("scoped", False), profile)
    if any(workflow_path(path) for path in paths):
        if group != "workflow":
            commands = [DISPATCH_TESTS, *commands]
        commands = [["git", "diff", "--check", fork, sha], *commands]
    record = {"format": 2, "base_branch": base_branch, "head": sha, "base": fork, "issue": item["issue"],
              "scope": item["issue_key"], "group": group, "commands": commands,
              "node": subprocess.check_output(["node", "--version"], cwd=cwd, text=True).strip()}
    record["desktop_commands"] = profile.get("desktop_commands", [])
    return record


def verified_plan(receipt, item, profile, origin):
    try:
        record = json.loads(receipt.read_text())
        if not isinstance(record, dict) or record.get("head") != item["sha"]:
            return None
        # Review can run outside the build checkout. Read both remote refs together
        # without touching a working tree or executing the candidate's tests.
        base = item.get("base_branch", "main")
        with tempfile.TemporaryDirectory() as repo:
            subprocess.run(["git", "init", "--bare", "--quiet", repo], check=True)
            subprocess.run(["git", "remote", "add", "origin", origin], cwd=repo, check=True)
            subprocess.run(["git", "fetch", "--quiet", "--no-tags", "--filter=blob:none", "origin",
                            f"refs/heads/{base}:refs/remotes/origin/{base}",
                            f"refs/pull/{item['pr']}/head:refs/heads/review"], cwd=repo, check=True)
            head = subprocess.check_output(["git", "rev-parse", "refs/heads/review"], cwd=repo, text=True).strip()
            if head == item["sha"] and record == verification_plan(repo, item, head, profile):
                return record
            return None
    except (OSError, ValueError, subprocess.CalledProcessError):
        return None


def verify_changes(cwd, store, item, sha, profile):
    record = verification_plan(cwd, item, sha, profile)
    evidence = json.dumps(record, ensure_ascii=False, sort_keys=True) + "\n"
    receipt = store / f"verified-{sha}.txt"
    if receipt.is_file() and receipt.read_text() == evidence:
        print("复用同一提交和工单范围的验证记录。")
        return evidence
    for command in record["commands"]:
        env = os.environ.copy()
        desktop = command in profile.get("desktop_commands", [])
        if desktop:
            wait_for_desktop(item["issue"])
            env.update(ORCA_DESKTOP_GATE=str(Path(__file__).resolve()),
                       ORCA_DESKTOP_ISSUE=str(item["issue"]), ORCA_PYTHON=sys.executable)
        subprocess.run(command, cwd=cwd, env=env, check=True, timeout=None if desktop else 1800)
    return evidence


if __name__ == "__main__":
    wait_for_desktop(int(sys.argv[1]), f"desktop instance {int(sys.argv[2])}")
