"""Queue admission for the OpenPomodoro native Orca bots. No model calls."""
import argparse
import fcntl
import json
import os
import subprocess
import tempfile
import uuid
from contextlib import contextmanager
from pathlib import Path

from verification import receipt_matches_scope, verify_changes
from selection import OWNER, REPO, approved_base, authorized, gh, issue_key, matching_prs, patch_start_ready, review_history, select
from start_window import STORE, allowed_issues

REVIEW_ORIGIN = f"https://github.com/{REPO}.git"
CONFIG = json.loads(Path(__file__).with_name("verification.json").read_text())


def atomic_write(path, text):
    with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as f:
        f.write(text)
    os.replace(f.name, path)


@contextmanager
def locked(role):
    with (STORE / f"native-{role}.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        yield


def claims(role):
    path = STORE / f"native-{role}.json"
    return json.loads(path.read_text()) if path.exists() else {}


def save(role, values):
    atomic_write(STORE / f"native-{role}.json", json.dumps(values, ensure_ascii=False))


def available(role, reserve=False, number=None):
    permitted = allowed_issues()
    if number is not None:
        permitted = {number} if permitted is None else permitted & {number}
    if permitted == set():
        return None
    with locked(role):
        active = claims(role)
        excluded = {int(n) for n in active}
        item = select(role, permitted, exclude=excluded)
        while item and role == "build" and not patch_start_ready(item):
            excluded.add(item["issue"])
            item = select(role, permitted, exclude=excluded)
        if not item:
            return None
        # GitHub may take time to answer or the user may resume using the Mac.
        permitted = allowed_issues()
        if permitted is not None and item["issue"] not in permitted:
            return None
        if not reserve:
            return item
        receipt = {"token": uuid.uuid4().hex, "item": item}
        active[str(item["issue"])] = receipt
        save(role, active)
        return receipt


def current(role, number, token):
    receipt = claims(role).get(str(number))
    if not receipt or receipt["token"] != token:
        raise ValueError("No matching active claim")
    return {"base_branch": "main", **receipt["item"]}


def verify(role, number, token):
    item = current(role, number, token)
    if select(role, {number}) != item:
        raise ValueError("The authorized scope, label, PR or head changed")
    if role == "review":
        receipt = STORE / f"verified-{item['sha']}.txt"
        matches = receipt_matches_scope(receipt, item, CONFIG, REVIEW_ORIGIN)
        return dict(item, verification="verified" if matches else "missing")
    return item


def tested(number, token, cwd):
    item = verify("build", number, token)

    def git(*args):
        return subprocess.check_output(["git", *args], cwd=cwd, text=True).strip()

    origins = {f"https://github.com/{REPO}", f"git@github.com:{REPO}"}
    if git("remote", "get-url", "origin").removesuffix(".git") not in origins:
        raise ValueError("Wrong repository")
    if git("branch", "--show-current") != item["branch"] or git("status", "--porcelain"):
        raise ValueError("Commit the changes on the issue branch before running full tests")
    sha = git("rev-parse", "HEAD")
    base_ref = "refs/heads/" + item["base_branch"]
    git("fetch", "--no-tags", "origin", f"+{base_ref}:refs/remotes/origin/{item['base_branch']}")
    evidence = verify_changes(cwd, STORE, item, sha, CONFIG)
    verify("build", number, token)
    if git("rev-parse", "HEAD") != sha or git("status", "--porcelain"):
        raise ValueError("The tested tree changed")
    with locked("build"):
        current("build", number, token)
        active = claims("build")
        active[str(number)]["tested_sha"] = sha
        atomic_write(STORE / f"verified-{sha}.txt", evidence)
        save("build", active)


def check_completion(role, item, tested_sha):
    number = item["issue"]
    issue = gh("api", f"repos/{REPO}/issues/{number}")
    if (issue["user"]["login"] != OWNER or issue_key(issue) != item["issue_key"]
            or approved_base(issue.get("body") or "") != item["base_branch"]
            or not authorized(issue) or any(label["name"] == "orca-blocked" for label in issue["labels"])):
        raise ValueError("The approved issue or base has changed")

    expected_sha = item["sha"] if role == "review" else tested_sha
    prs = matching_prs(item["branch"], item["base_branch"])
    pr = next((p for p in prs if (p.get("user") or {}).get("login") == OWNER
               and p["head"]["sha"] == expected_sha
               and ("pr" not in item or p["number"] == item["pr"])
               and (p["state"] == "open" or p.get("merged_at"))), None)
    if not pr:
        raise ValueError("No delivered PR matches the claim, base and tested head")
    sha = pr["head"]["sha"]
    if role == "review":
        result = review_history(pr["number"]).get(sha)
        if result in ("REWORK", "BLOCKED"):
            return
        if result != "PASS":
            raise ValueError("Publish the review for the claimed PR and head first")
    elif sha == item.get("sha"):
        raise ValueError("The rework claim still needs an updated PR head")
    review_item = dict(item, pr=pr["number"], sha=sha)
    if not receipt_matches_scope(STORE / f"verified-{sha}.txt", review_item, CONFIG, REVIEW_ORIGIN):
        raise ValueError("Missing test evidence for this head, base and plan")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="action", required=True)
    for name in ("check", "claim", "verify", "test", "finish", "release"):
        command = commands.add_parser(name)
        command.add_argument("role", choices=("build",) if name == "test" else ("build", "review"))
        if name in ("check", "claim"):
            command.add_argument("--issue", type=int)
        else:
            command.add_argument("number", type=int)
            command.add_argument("token")
        if name == "test":
            command.add_argument("worktree", type=Path)
    args = parser.parse_args()
    if args.action in ("check", "claim"):
        value = available(args.role, reserve=args.action == "claim", number=args.issue)
        if not value:
            raise SystemExit(1)
        print(json.dumps(value, ensure_ascii=False))
    elif args.action == "test":
        tested(args.number, args.token, args.worktree)
    elif args.action == "verify":
        print(json.dumps(verify(args.role, args.number, args.token)))
    else:
        with locked(args.role):
            item = current(args.role, args.number, args.token)
            active = claims(args.role)
            if args.action == "finish":
                check_completion(args.role, item, active[str(args.number)].get("tested_sha"))
            del active[str(args.number)]
            save(args.role, active)


if __name__ == "__main__":
    main()
