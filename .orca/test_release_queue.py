"""Exercise PR discovery using the same filters as the GitHub pulls endpoint."""
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from urllib.parse import parse_qs

import bot_queue as queue
import selection


class ReleaseQueueTests(unittest.TestCase):
    def setUp(self):
        self.issue = dict(number=52, user={"login": selection.OWNER}, labels=[],
                          title="Patch", body="Base branch: release/0.1")
        self.prs = []
        self.history = {}

    def pr(self, number, base, author=selection.OWNER, state="open"):
        return dict(number=number, user={"login": author}, state=state,
                    head=dict(ref="orca/issue-52", sha="a"*40, repo={"full_name": selection.REPO}),
                    base=dict(ref=base, repo={"full_name": selection.REPO}))

    def pages(self, endpoint):
        path, query = endpoint.split("?", 1)
        if path == "issues":
            return [self.issue]
        self.assertEqual(path, "pulls")
        params = parse_qs(query)
        self.assertEqual(params["head"], [selection.OWNER + ":orca/issue-52"])
        return [p for p in self.prs if p["base"]["ref"] in params.get("base", [p["base"]["ref"]])]

    def select(self, role):
        with patch.object(selection, "pages", self.pages), patch.object(selection, "authorized", return_value=True), \
             patch.object(selection, "review_history", side_effect=lambda n: self.history.get(n, {})):
            return selection.select(role, {52})

    def test_review_and_rework_follow_only_the_approved_target(self):
        main = self.pr(4, "main")
        release = self.pr(5, "release/0.1")
        for self.prs in ([main, release], [release, main]):
            self.history.clear()
            item = self.select("review")
            self.assertEqual(item["pr"], 5)
            self.assertEqual(item["base_branch"], "release/0.1")
            self.assertIsNone(self.select("build"))
            self.history[5] = {"a"*40: "REWORK"}
            self.assertEqual(self.select("build")["pr"], 5)

    def test_default_base_and_reviewed_field(self):
        self.issue["body"] = "Ordinary issue"
        self.prs = [self.pr(4, "main")]
        self.assertEqual(self.select("review")["base_branch"], "main")
        for declaration in ("Base branch:", "Base branch: feature/other", "Base branch: release/..",
                            "Base branch: main\nBase branch: release/0.1"):
            with self.subTest(declaration=declaration):
                self.issue["body"] = declaration
                self.assertIsNone(self.select("review"))

    def test_query_checks_author_repository_and_closed_base(self):
        self.prs = [self.pr(5, "release/0.1", author="guest")]
        self.assertIsNone(self.select("review"))
        self.assertIsNone(self.select("build"))
        for pr in (self.pr(6, "feature/other"),
                   self.pr(7, "main", state="closed")):
            self.prs = [pr]
            self.assertIsNone(self.select("review"))
            self.assertNotIn("pr", self.select("build"))
        for side in ("base", "head"):
            self.prs = [self.pr(8, "release/0.1")]
            self.prs[0][side]["repo"]["full_name"] = "someone/else"
            self.assertIsNone(self.select("review"))
        self.prs = [self.pr(9, "release/0.1", state="closed")]
        self.assertIsNone(self.select("build"))
        self.issue["user"]["login"] = "guest"
        self.prs = []
        self.assertIsNone(self.select("build"))

    def test_release_claim_to_test_review_and_same_pr_rework(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        root = Path(directory.name)
        tree, remote, store = root/"workspace", root/"remote.git", root/"store"
        tree.mkdir()
        store.mkdir()

        def git(*args):
            return subprocess.check_output(["git", *args], cwd=tree, text=True).strip()

        git("init", "-q", "-b", "main")
        git("config", "user.name", "Fixture")
        git("config", "user.email", "fixture@example.invalid")
        git("commit", "-qm", "patch base", "--allow-empty")
        seed = git("rev-parse", "HEAD")
        git("tag", "-a", "0.1.1", "-m", "patch base")
        git("branch", "release/0.1")
        git("branch", "orca/issue-52")
        git("commit", "-qm", "main feature", "--allow-empty")
        git("clone", "-q", "--bare", ".", str(remote))
        git("--git-dir", str(remote), "config", "uploadpack.allowFilter", "true")
        url = f"https://github.com/{selection.REPO}.git"
        git("remote", "add", "origin", url)
        # Only redirect transport. Origin identity, refs, commits and working tree are real.
        check_output = subprocess.check_output

        def local_transport(argv, **kwargs):
            if argv[:2] == ["git", "ls-remote"]:
                self.assertEqual(argv[2], url)
                argv = [*argv[:2], str(remote), *argv[3:]]
            elif argv[:2] == ["git", "fetch"] and kwargs.get("cwd") == tree:
                argv = [str(remote) if arg == "origin" else arg for arg in argv]
            return check_output(argv, **kwargs)

        patches = [
            patch.object(subprocess, "check_output", side_effect=local_transport),
            patch.object(selection, "pages", self.pages), patch.object(selection, "PATCH_START", seed),
            patch.object(selection, "authorized", return_value=True), patch.object(queue, "authorized", return_value=True),
            patch.object(queue, "STORE", store), patch.object(queue, "allowed_issues", return_value={52}),
            patch.object(queue, "CONFIG", {"verify": [["node", "--version"]]}),
            patch.object(queue, "gh", return_value=self.issue),
            patch.object(queue, "REVIEW_ORIGIN", str(remote)),
        ]
        for module in (selection, queue):
            patches.append(patch.object(module, "review_history", side_effect=lambda n: self.history.get(n, {})))
        for change in patches:
            change.start()
            self.addCleanup(change.stop)

        def finish(role, claim):
            with patch.object(sys, "argv", ["queue", "finish", role, "52", claim["token"]]):
                queue.main()

        def change_ref(ref, sha):
            git("--git-dir", str(remote), "update-ref", ref, sha)

        for name in ("release/0.1", "orca/issue-52"):
            ref = "refs/heads/" + name
            git("--git-dir", str(remote), "update-ref", "-d", ref)
            self.assertIsNone(queue.available("build", reserve=True))
            change_ref(ref, git("rev-parse", "main"))
            self.assertIsNone(queue.available("build", reserve=True))
            change_ref(ref, seed)
        primary = tree
        (store/"delivery-project.json").write_text(json.dumps({"checkout": str(primary)}))
        workspace = store/"worktrees"/"issue-52"
        main_head = git("rev-parse", "main")
        git("branch", "-f", "orca/issue-52", main_head)
        with self.assertRaises(ValueError):
            queue.available("build", reserve=True)
        self.assertFalse(workspace.exists())
        self.assertEqual(queue.claims("build"), {})
        workspace.parent.mkdir(exist_ok=True)
        git("worktree", "add", "-q", str(workspace), "orca/issue-52")
        local_file = workspace/"pending.txt"
        local_file.write_text("local changes")
        with self.assertRaises(ValueError):
            queue.available("build", reserve=True)
        self.assertEqual(git("-C", str(workspace), "rev-parse", "HEAD"), main_head)
        self.assertEqual(local_file.read_text(), "local changes")
        self.assertEqual(queue.claims("build"), {})
        # Even at the exact seed, preserve any uncommitted work.
        git("-C", str(workspace), "reset", "--soft", seed)
        with self.assertRaises(ValueError):
            queue.available("build", reserve=True)
        self.assertEqual(local_file.read_text(), "local changes")
        local_file.unlink()
        git("worktree", "remove", str(workspace))
        git("branch", "-D", "orca/issue-52")

        # The remote refs and initial admission are valid, then the grant expires
        # while Git is preparing the worktree. No reservation may escape.
        eligible = {52}
        prepare = queue.prepare_patch_workspace

        def expire_during_prepare(item):
            prepare(item)
            eligible.clear()

        with patch.object(queue, "allowed_issues", side_effect=lambda: eligible.copy()), \
             patch.object(queue, "prepare_patch_workspace", side_effect=expire_during_prepare):
            self.assertIsNone(queue.available("build", reserve=True))
        self.assertEqual(queue.claims("build"), {})
        self.assertEqual(git("-C", str(workspace), "rev-parse", "HEAD"), seed)
        prepared = workspace.stat()

        def move_base_during_prepare(item):
            prepare(item)
            change_ref("refs/heads/release/0.1", main_head)

        with patch.object(queue, "prepare_patch_workspace", side_effect=move_base_during_prepare):
            self.assertIsNone(queue.available("build", reserve=True))
        self.assertEqual(queue.claims("build"), {})
        change_ref("refs/heads/release/0.1", seed)
        build = queue.available("build", reserve=True)
        self.assertEqual(build["item"]["base_branch"], "release/0.1")
        self.assertEqual(workspace.stat().st_ino, prepared.st_ino)
        tree = workspace
        self.assertEqual(git("branch", "--show-current"), build["item"]["branch"])
        self.assertEqual(git("rev-parse", "HEAD"), seed)
        (tree/"fix.txt").write_text("patch")
        git("add", "fix.txt")
        git("commit", "-qm", "patch")
        sha = git("rev-parse", "HEAD")
        queue.tested(52, build["token"], tree)
        git("push", "-q", str(remote), "HEAD:refs/heads/orca/issue-52")
        change_ref("refs/pull/5/head", sha)
        receipt = store/f"verified-{sha}.txt"
        record = json.loads(receipt.read_text())
        self.assertEqual((record["base_branch"], record["base"], record["head"]), ("release/0.1", seed, sha))
        self.prs = [self.pr(4, "main"), self.pr(5, "release/0.1")]
        self.prs[1]["head"]["sha"] = sha
        finish("build", build)
        review = queue.available("review", reserve=True)
        self.assertEqual(queue.verify("review", 52, review["token"])["verification"], "verified")
        receipt.write_text(json.dumps(dict(record, base_branch="main")))
        self.assertEqual(queue.verify("review", 52, review["token"])["verification"], "missing")
        self.history[5] = {sha: "PASS"}
        with self.assertRaises(ValueError):
            finish("review", review)
        receipt.write_text(json.dumps(record))
        self.history.clear()
        self.prs[1]["base"]["ref"] = "main"
        with self.assertRaises(ValueError):
            queue.verify("review", 52, review["token"])
        with self.assertRaises(ValueError):
            finish("review", review)
        self.prs[1]["base"]["ref"] = "release/0.1"
        self.history[5] = {sha: "REWORK"}
        finish("review", review)
        rework = queue.available("build", reserve=True)
        self.assertEqual((rework["item"]["pr"], rework["item"]["sha"]), (5, sha))

        (tree/"fix.txt").write_text("reworked patch")
        git("commit", "-qam", "rework")
        new_head = git("rev-parse", "HEAD")
        queue.tested(52, rework["token"], tree)
        with self.assertRaises(ValueError):
            finish("build", rework)
        git("push", "-q", str(remote), "HEAD:refs/heads/orca/issue-52")
        change_ref("refs/pull/5/head", new_head)
        self.prs[1]["head"]["sha"] = new_head
        self.prs[1]["number"] = 6
        with self.assertRaises(ValueError):
            finish("build", rework)
        self.prs[1]["number"] = 5
        finish("build", rework)
        review = queue.available("review", reserve=True)
        self.assertEqual(queue.verify("review", 52, review["token"])["verification"], "verified")
        self.history[5][new_head] = "PASS"
        git("switch", "-q", "release/0.1")
        git("merge", "-q", "--no-ff", new_head, "-m", "Merge reviewed patch")
        git("push", "-q", str(remote), "HEAD:refs/heads/release/0.1")
        self.prs[1].update(state="closed", merged_at="2026-12-01T01:00:00Z",
                           merge_commit_sha=git("rev-parse", "HEAD"))
        latest = store/f"verified-{new_head}.txt"
        verified = latest.read_text()
        latest.write_text(json.dumps(dict(json.loads(verified), base=new_head)))
        with self.assertRaises(ValueError):
            finish("review", review)
        latest.write_text(verified)
        self.prs[1]["base"]["ref"] = "main"
        with self.assertRaises(ValueError):
            finish("review", review)
        self.prs[1]["base"]["ref"] = "release/0.1"
        finish("review", review)
        self.assertEqual(queue.claims("review"), {})
