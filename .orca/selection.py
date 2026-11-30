"""Select an authorized work item. An empty queue returns exit code 1."""
import argparse
import json
import re
import subprocess

GH = "/opt/homebrew/bin/gh"
REPO = "daniellaah/OpenPomodoro"
OWNER = "daniellaah"


def gh(*args):
    return json.loads(subprocess.check_output([GH, *args], text=True))


def pages(endpoint):
    return [row for page in gh("api", "--paginate", "--slurp", f"repos/{REPO}/{endpoint}") for row in page]


def authorized(issue):
    events = pages(f"issues/{issue}/events?per_page=100")
    changes = [e for e in events if e["event"] in ("labeled", "unlabeled")
               and e.get("label", {}).get("name") == "agent-ready"]
    return bool(changes and changes[-1]["event"] == "labeled"
                and (changes[-1].get("actor") or {}).get("login") == OWNER)


def review_history(pr):
    history = {}
    for c in pages(f"issues/{pr}/comments?per_page=100"):
        if c["user"]["login"] == OWNER:
            found = re.match(r"^Orca-Review: ([0-9a-f]{40}) (PASS|REWORK|BLOCKED)(?:\s|$)", c["body"])
            if found:
                history[found[1]] = found[2]
    return history


def select(role):
    label = "orca-intake" if role == "triage" else "agent-ready"
    issues = pages(f"issues?state=open&labels={label}&sort=created&direction=asc&per_page=100")
    for issue in issues:
        if "pull_request" in issue or any(x["name"] == "orca-blocked" for x in issue["labels"]):
            continue
        number = issue["number"]
        if role == "triage":
            if issue["user"]["login"] == OWNER:
                return {"issue": number}
            continue
        if not authorized(number):
            continue
        branch = f"orca/issue-{number}"
        prs = pages(f"pulls?state=all&base=main&head={OWNER}:{branch}&per_page=100")
        pr = next((p for p in prs if p["state"] == "open" and p["head"]["repo"]
                   and p["head"]["repo"]["full_name"] == REPO), None)
        if not pr:
            if not prs and role == "build":
                return {"issue": number, "branch": branch}
            continue
        history = review_history(pr["number"])
        sha = pr["head"]["sha"]
        result = history.get(sha)
        if (role == "review" and result is None) or (role == "build" and result == "REWORK"):
            return {"issue": number, "branch": branch, "pr": pr["number"], "sha": sha,
                    "past_rework": sum(v == "REWORK" for v in history.values())}
    return None


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("role", choices=["build", "review", "triage"])
    item = select(parser.parse_args().role)
    if item is None:
        raise SystemExit(1)
    print(json.dumps(item))
