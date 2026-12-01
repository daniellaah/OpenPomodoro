"""Select an authorized work item. An empty queue returns exit code 1."""
import argparse
import hashlib
import json
import re
import subprocess
from urllib.parse import urlencode

GH = "/opt/homebrew/bin/gh"
REPO = "daniellaah/OpenPomodoro"
OWNER = "daniellaah"
PATCH_START = "e5005bb8d78e631e80ae3e7dc7669910b4635037"


def gh(*args):
    return json.loads(subprocess.check_output([GH, *args], text=True))


def pages(endpoint):
    return [row for page in gh("api", "--paginate", "--slurp", f"repos/{REPO}/{endpoint}") for row in page]


def issue_key(issue):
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
        if comment["user"]["login"] != OWNER:
            continue
        lines = comment["body"].strip().splitlines()
        if lines and lines[0].startswith("Orca-Issue-Review:"):
            return (lines[0] == expected and any(line.strip() for line in lines[1:])
                    and comment["updated_at"] <= label["created_at"])
    return False


def review_history(pr):
    history = {}
    for c in pages(f"issues/{pr}/comments?per_page=100"):
        if c["user"]["login"] == OWNER:
            found = re.match(r"^Orca-Review: ([0-9a-f]{40}) (PASS|REWORK|BLOCKED)(?:\s|$)", c["body"])
            if found:
                history[found[1]] = found[2]
    return history


def approved_base(body):
    fields = {line.partition(":")[2].strip() for line in body.splitlines()
              if line.startswith("Base branch:")}
    if not fields:
        return "main"
    if len(fields) != 1:
        return None
    base = fields.pop()
    if base == "main":
        return base
    if base.startswith("release/") and subprocess.run(
            ["git", "check-ref-format", "refs/heads/" + base]).returncode == 0:
        return base
    return None


def matching_prs(branch, base):
    params = urlencode(dict(state="all", head=f"{OWNER}:{branch}", per_page=100))
    return [pr for pr in pages("pulls?" + params)
            if pr["head"]["ref"] == branch and pr["base"]["ref"] == base
            and (pr["head"]["repo"] or {}).get("full_name") == REPO
            and (pr["base"]["repo"] or {}).get("full_name") == REPO]


def patch_start_ready(item):
    if item["issue"] != 52 or "pr" in item:
        return True
    base = "refs/heads/release/0.1"
    head = "refs/heads/" + item["branch"]
    tag = "refs/tags/0.1.1"
    if item["base_branch"] != "release/0.1":
        return False
    output = subprocess.check_output(["git", "ls-remote", f"https://github.com/{REPO}.git",
                                      base, head, tag, tag + "^{}"], text=True)
    refs = {}
    for line in output.splitlines():
        sha, ref = line.split()
        refs[ref] = sha
    return refs.get(base) == refs.get(head) == refs.get(tag + "^{}", refs.get(tag)) == PATCH_START


def select(role, issues_allowed=None, exclude=()):
    label = "orca-intake" if role == "triage" else "agent-ready"
    issues = pages(f"issues?state=open&creator={OWNER}&labels={label}&sort=created&direction=asc&per_page=100")
    for issue in issues:
        if issue["user"]["login"] != OWNER or "pull_request" in issue:
            continue
        if any(x["name"] == "orca-blocked" for x in issue["labels"]):
            continue
        number = issue["number"]
        if number in exclude or (issues_allowed is not None and number not in issues_allowed):
            continue
        if role == "triage":
            return {"issue": number}
        if not authorized(issue):
            continue
        base = approved_base(issue.get("body") or "")
        if base is None:
            continue
        options = {"base_branch": base}
        if "Verification: scoped" in (issue.get("body") or "").splitlines():
            options["scoped"] = True
        branch = f"orca/issue-{number}"
        prs = matching_prs(branch, base)
        pr = next((p for p in prs if p["state"] == "open" and (p.get("user") or {}).get("login") == OWNER), None)
        if not pr:
            if not prs and role == "build":
                return {"issue": number, "branch": branch, "issue_key": issue_key(issue), **options}
            continue
        history = review_history(pr["number"])
        sha = pr["head"]["sha"]
        result = history.get(sha)
        if (role == "review" and result is None) or (role == "build" and result == "REWORK"):
            return {"issue": number, "branch": branch, "issue_key": issue_key(issue), **options,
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
