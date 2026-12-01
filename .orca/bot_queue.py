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
from selection import REPO, select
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
        item = select(role, permitted, exclude={int(n) for n in active})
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
    return receipt["item"]


def verify(role, number, token):
    item = current(role, number, token)
    if select(role, {number}) != item:
        raise ValueError("The authorized scope, label, PR or head changed")
    if role == "review" and item.get("scoped"):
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
    evidence = verify_changes(cwd, STORE, item, sha, CONFIG)
    verify("build", number, token)
    if git("rev-parse", "HEAD") != sha or git("status", "--porcelain"):
        raise ValueError("The tested tree changed")
    atomic_write(STORE / f"verified-{sha}.txt", evidence)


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
            if args.action == "finish" and select(args.role, {args.number}) == item:
                raise ValueError("The queue still expects a result; complete the handoff first")
            active = claims(args.role)
            del active[str(args.number)]
            save(args.role, active)


if __name__ == "__main__":
    main()
