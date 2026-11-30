"""A local lease for one role in one repository on the Orca host."""
import argparse
import fcntl
import hashlib
import json
import os
import secrets
import tempfile
import time
from pathlib import Path


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=("claim", "available", "release", "refresh"))
    parser.add_argument("repo")
    parser.add_argument("role", choices=("discovery", "triage", "build", "review"))
    parser.add_argument("token", nargs="?")
    args = parser.parse_args()
    root = Path("/private/tmp") if Path("/private/tmp").is_dir() else Path(tempfile.gettempdir())
    folder = root / f"orca-workflow-{os.getuid()}"
    folder.mkdir(mode=0o700, exist_ok=True)
    if folder.is_symlink() or folder.stat().st_uid != os.getuid() or folder.stat().st_mode & 0o077:
        raise SystemExit("Unexpected lease directory permissions")
    key = hashlib.sha256(args.repo.casefold().encode()).hexdigest()[:24]
    with (folder / f"{key}-{args.role}").open("a+") as handle:
        fcntl.flock(handle, fcntl.LOCK_EX)
        handle.seek(0)
        raw = handle.read()
        record = json.loads(raw) if raw else {}
        busy = record.get("until", 0) > time.time()
        if args.command == "available":
            return int(busy)
        if args.command == "claim":
            if busy:
                return 1
            token = secrets.token_hex(16)
        else:
            token = args.token
            if not token or record.get("token") != token or not busy:
                return 1
        handle.seek(0)
        handle.truncate()
        if args.command != "release":
            json.dump({"token": token, "until": time.time() + 7200}, handle)
            print(token)
        handle.flush()
        return 0


if __name__ == "__main__":
    raise SystemExit(main())
