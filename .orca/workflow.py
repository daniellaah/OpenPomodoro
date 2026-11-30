"""Install and manage the OpenPomodoro workflows on the current Mac."""
import argparse
import os
import plistlib
import shutil
import subprocess
from pathlib import Path

from selection import REPO, GH
from transcript import STORE

SOURCE = Path(__file__).resolve().parent
INSTALL = Path.home() / "Library/Application Support/OpenPomodoro-Orca"
AGENTS = Path.home() / "Library/LaunchAgents"
DOMAIN = f"gui/{os.getuid()}"
PREFIX = "dev.openpomodoro.orca."
ROLES = ["discovery", "triage", "build", "review"]
FILES = ["start_window.py", "driver.py", "transcript.py", "selection.py", "workflow.py", "README.md"]


def sh(*cmd, check=True, quiet=False):
    return subprocess.run(cmd, check=check, text=True, capture_output=quiet)


def loaded(label):
    return sh("launchctl", "print", f"{DOMAIN}/{label}", check=False, quiet=True).returncode == 0


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["install", "enable", "pause", "status"])
    parser.add_argument("clone", type=Path)
    args = parser.parse_args()
    clone = args.clone.resolve()
    if args.action == "install":
        origin = sh("git", "-C", str(clone), "remote", "get-url", "origin", quiet=True).stdout.strip()
        if origin.removesuffix(".git") not in (f"https://github.com/{REPO}", f"git@github.com:{REPO}"):
            parser.error("The checkout must point to " + REPO)
        sh("orca", "repo", "show", "--repo", "path:" + str(clone), "--environment", "local", "--json", quiet=True)
        for label, detail in {"agent-ready": "Maintainer authorizes this issue through review",
                              "orca-intake": "Product findings awaiting triage",
                              "orca-blocked": "Needs maintainer attention"}.items():
            existing = sh(GH, "api", f"repos/{REPO}/labels/{label}", check=False, quiet=True)
            if existing.returncode:
                sh(GH, "label", "create", label, "-R", REPO, "--description", detail)
        INSTALL.mkdir(mode=0o700, parents=True, exist_ok=True)
        STORE.mkdir(mode=0o700, parents=True, exist_ok=True)
        archive = sh("orca", "repo", "show", "--repo", "path:" + str(STORE), "--environment", "local",
                     "--json", check=False, quiet=True)
        if archive.returncode:
            sh("orca", "repo", "add", "--kind", "folder", "--path", str(STORE), "--environment", "local",
               "--json", quiet=True)
        AGENTS.mkdir(parents=True, exist_ok=True)
        for name in FILES:
            dest = INSTALL / name
            if (SOURCE / name).resolve() != dest.resolve():
                staged = dest.with_suffix(dest.suffix + ".new")
                shutil.copyfile(SOURCE / name, staged)
                staged.replace(dest)
    for role in ROLES:
        label = PREFIX + role
        plist = AGENTS / (label + ".plist")
        if args.action == "install":
            config = {"Label": label, "ProgramArguments": ["/usr/bin/python3", "-B", str(INSTALL / "driver.py"),
                                                           role, str(clone)],
                      "WorkingDirectory": str(clone), "ProcessType": "Interactive" if role == "build" else "Background", "Umask": 0o077,
                      "StandardOutPath": str(INSTALL / (role + ".log")),
                      "StandardErrorPath": str(INSTALL / (role + ".error.log")),
                      "EnvironmentVariables": {"PATH": "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin",
                                               "GIT_TERMINAL_PROMPT": "0"}}
            if role == "discovery":
                config["StartCalendarInterval"] = {"Weekday": 1, "Hour": 9, "Minute": 0}
            else:
                config["StartInterval"] = 900 if role == "triage" else 120
            staged = plist.with_suffix(".new")
            staged.write_bytes(plistlib.dumps(config))
            staged.replace(plist)
        elif args.action == "enable" and not loaded(label):
            sh("launchctl", "bootstrap", DOMAIN, str(plist))
        elif args.action == "pause" and loaded(label):
            sh("launchctl", "bootout", DOMAIN + "/" + label)
        print(role, "enabled" if loaded(label) else "paused")


if __name__ == "__main__":
    main()
