"""Select an authorized work item. An empty queue returns exit code 1."""
import argparse
import hashlib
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


def by_maintainer(item):
    return ((item.get("user") or {}).get("login") or "").casefold() == OWNER.casefold()


def issue_key(issue):
    if not by_maintainer(issue) or "pull_request" in issue:
        raise ValueError("Expected an issue opened by the project maintainer")
    content = json.dumps([issue["title"], issue.get("body") or ""], ensure_ascii=False)
    return hashlib.sha256(content.encode("utf-8")).hexdigest()


def authorized(issue):
    number = issue["number"]
    events = pages(f"issues/{number}/events?per_page=100")
    changes = [e for e in events if e["event"] in ("labeled", "unlabeled")
               and e.get("label", {}).get("name") == "agent-ready"]
    if not changes:
        return False
    label = changes[-1]
    if label["event"] != "labeled" or (label.get("actor") or {}).get("login") != OWNER:
        return False

    # GitHub returns issue comments in creation order. Review decisions are new comments.
    expected = "Orca-Issue-Review: " + issue_key(issue) + " PASS"
    for comment in reversed(pages(f"issues/{number}/comments?per_page=100")):
        if not by_maintainer(comment):
            continue
        lines = comment["body"].strip().splitlines()
        if lines and lines[0].startswith("Orca-Issue-Review:"):
            return (lines[0] == expected and any(line.strip() for line in lines[1:])
                    and comment["updated_at"] <= label["created_at"])
    return False


def review_history(pr):
    history = {}
    for c in pages(f"issues/{pr}/comments?per_page=100"):
        if by_maintainer(c):
            found = re.match(r"^Orca-Review: ([0-9a-f]{40}) (PASS|REWORK|BLOCKED)(?:\s|$)", c["body"])
            if found:
                history[found[1]] = found[2]
    return history


def select(role, issues_allowed=None, exclude=()):
    label = "orca-intake" if role == "triage" else "agent-ready"
    issues = pages(f"issues?state=open&creator={OWNER}&labels={label}&sort=created&direction=asc&per_page=100")
    for issue in issues:
        if not by_maintainer(issue) or "pull_request" in issue or any(x["name"] == "orca-blocked" for x in issue["labels"]):
            continue
        number = issue["number"]
        if number in exclude or (issues_allowed is not None and number not in issues_allowed):
            continue
        if role == "triage":
            if issue["user"]["login"] == OWNER:
                return {"issue": number}
            continue
        if not authorized(issue):
            continue
        branch = f"orca/issue-{number}"
        prs = pages(f"pulls?state=all&base=main&head={OWNER}:{branch}&per_page=100")
        pr = next((p for p in prs if by_maintainer(p) and p["state"] == "open" and p["head"]["repo"]
                   and p["head"]["repo"]["full_name"] == REPO), None)
        if not pr:
            if not prs and role == "build":
                return {"issue": number, "branch": branch, "issue_key": issue_key(issue)}
            continue
        history = review_history(pr["number"])
        sha = pr["head"]["sha"]
        result = history.get(sha)
        if (role == "review" and result is None) or (role == "build" and result == "REWORK"):
            return {"issue": number, "branch": branch, "issue_key": issue_key(issue),
                    "pr": pr["number"], "sha": sha,
                    "past_rework": sum(v == "REWORK" for v in history.values())}
    return None


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("role", choices=["build", "review", "triage", "issue-key"])
    parser.add_argument("number", type=int, nargs="?")
    args = parser.parse_args()
    if args.role == "issue-key":
        if not args.number or args.number < 1:
            parser.error("issue-key requires a positive issue number")
        print(issue_key(gh("api", f"repos/{REPO}/issues/{args.number}")))
        raise SystemExit(0)
    item = select(args.role)
    if item is None:
        raise SystemExit(1)
    print(json.dumps(item))
