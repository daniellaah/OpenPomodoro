"""Admission control for OpenPomodoro build and PR review on this Mac."""
import argparse
import os
import re
import subprocess
import tempfile
import time
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

STORE = Path.home() / "Library/Application Support/OpenPomodoro-Orca"
ZONE = ZoneInfo("America/Los_Angeles")
GRANT_SECONDS = 3600
IDLE_SECONDS = 15 * 60


def night_idle():
    if datetime.now(ZONE).hour >= 7:
        return False
    try:
        result = subprocess.run(
            ["/usr/sbin/ioreg", "-c", "IOHIDSystem", "-r", "-d", "1"],
            capture_output=True, check=True, text=True, timeout=5,
        )
    except (OSError, subprocess.SubprocessError):
        return False
    values = re.findall(r'"HIDIdleTime"\s*=\s*(\d+)', result.stdout)
    return bool(values) and min(map(int, values)) >= IDLE_SECONDS * 10**9


def approved_issues():
    now = time.time()
    result = set()
    for path in STORE.glob("run-now-*.until"):
        name = re.fullmatch(r"run-now-([1-9]\d*)\.until", path.name)
        if name:
            try:
                remaining = float(path.read_text()) - now
            except (OSError, ValueError):
                continue
            if 0 < remaining <= GRANT_SECONDS:
                result.add(int(name[1]))
    return result


def allowed_issues():
    """None means an open night window, a set limits admission to those issues."""
    return None if night_idle() else approved_issues()


def allow_now(issue):
    if issue < 1:
        raise ValueError("Expected a positive issue number")
    with tempfile.NamedTemporaryFile(mode="w", dir=STORE, delete=False) as f:
        f.write(str(time.time() + GRANT_SECONDS))
    os.replace(f.name, STORE / f"run-now-{issue}.until")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["status", "allow-now"])
    parser.add_argument("issue", type=int, nargs="?")
    args = parser.parse_args()
    if args.action == "allow-now":
        if not args.issue or args.issue < 1:
            parser.error("allow-now requires the issue number explicitly authorized by the owner")
        allow_now(args.issue)
    print("night_idle =", night_idle(), "authorized_issues =", sorted(approved_issues()))
