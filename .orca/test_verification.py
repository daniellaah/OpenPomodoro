import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import bot_queue
from verification import select_checks, verify_changes, wait_for_desktop


class VerificationTests(unittest.TestCase):
    profile = {"verify": [["npm", "test"]], "test_groups": {
        "logic": {"paths": ["src/logic.ts"], "commands": [["npm", "run", "unit"]]}}}

    def test_unknown_mixed_and_existing_scopes_use_full(self):
        for paths, scoped, expected in [
                (["docs/change.md"], True, "workflow"), ([".orca/test_queue.py"], True, "workflow"),
                (["README.md"], False, "full"), ([], True, "full"),
                (["src/logic.ts", "docs/note.md"], True, "logic"),
                (["src/logic.ts", "new-file"], True, "full")]:
            with self.subTest(paths=paths):
                self.assertEqual(select_checks(paths, scoped, self.profile)[0], expected)

    def test_repository_profile_commands(self):
        profile = json.loads(Path(__file__).with_name("verification.json").read_text())
        unit = [["npm", "run", "test:unit"], ["npm", "run", "build"]]
        settings = unit + [["node", "--test", "--test-name-pattern=settings", "tests/layout/stability.test.mjs"]]
        workflow = [[sys.executable, "-B", "-m", "unittest", "discover", "-s", ".orca"]]
        full = [["npm", "test"]]
        for paths, expected in [
                (["AGENTS.md"], ("workflow", workflow)),
                ([".orca/selection.py"], ("workflow", workflow)),
                (["src/note-index.ts"], ("unit", unit)),
                (["src/recent-links.ts"], ("unit", unit)),
                (["src/settings.ts"], ("settings", settings)),
                (["src/view.ts"], ("full", full)),
                (["src/settings.ts", "src/view.ts"], ("full", full))]:
            with self.subTest(paths=paths):
                self.assertEqual(select_checks(paths, True, profile), expected)
                self.assertEqual(select_checks(paths, False, profile), ("full", full))

    def test_workflow_checks_the_entire_diff_then_dispatch(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            item = {"issue": 46, "scoped": True, "issue_key": "approved"}
            with patch("verification.subprocess.check_output", side_effect=["base", b"AGENTS.md", "v22"]), \
                 patch("verification.subprocess.run") as run:
                verify_changes(root, root, item, "head", self.profile)
                self.assertEqual([call.args[0] for call in run.call_args_list], [
                    ["git", "diff", "--check", "base", "head"],
                    [sys.executable, "-B", "-m", "unittest", "discover", "-s", ".orca"]])

    def test_desktop_pauses_between_cases_until_correct_grant(self):
        with patch("start_window.allowed_issues", side_effect=[{19}, set(), {40}]), \
             patch("verification.time.sleep") as sleep:
            wait_for_desktop(40)
        self.assertEqual(sleep.call_count, 2)

    def test_receipt_only_reused_for_matching_issue_and_plan(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            item = {"issue": 3, "scoped": True, "issue_key": "approved"}
            receipt = root / "verified-head.txt"
            def output(argv, **kw):
                if argv[0] == "node":
                    return "v22.18.0"
                return b"src/logic.ts\0.orca/selection.py\0" if argv[1] == "diff" else "base"
            with patch("verification.subprocess.check_output", side_effect=output), \
                 patch("verification.subprocess.run") as run:
                receipt.write_text(verify_changes(root, root, item, "head", self.profile))
                self.assertEqual(run.call_count, 3)
                self.assertEqual(json.loads(receipt.read_text())["group"], "logic")
                run.reset_mock()
                self.assertEqual(verify_changes(root, root, item, "head", self.profile),receipt.read_text())
                run.assert_not_called()
                item["issue_key"] = "new approval"
                run.side_effect = subprocess.CalledProcessError(1, "unit")
                with self.assertRaises(subprocess.CalledProcessError):
                    verify_changes(root, root, item, "head", self.profile)
                self.assertNotIn("new approval", receipt.read_text())

    def test_review_validates_the_current_merge_base_and_plan(self):
        with tempfile.TemporaryDirectory() as directory:
            store = Path(directory)
            repo = store / "repo"
            repo.mkdir()

            def git(*args):
                return subprocess.check_output(["git", *args], cwd=repo, text=True).strip()

            git("init", "-q", "-b", "main")
            git("config", "uploadpack.allowFilter", "true")
            git("config", "user.name", "Fixture")
            git("config", "user.email", "fixture@example.invalid")
            git("commit", "-q", "--allow-empty", "-m", "base")
            base = git("rev-parse", "HEAD")
            git("update-ref", "refs/remotes/origin/main", base)
            git("switch", "-q", "-c", "feature")
            git("commit", "-q", "--allow-empty", "-m", "next base")
            next_base = git("rev-parse", "HEAD")
            (repo / "logic.ts").touch()
            git("add", "logic.ts")
            git("commit", "-q", "-m", "change logic")
            head = git("rev-parse", "HEAD")
            git("update-ref", "refs/pull/51/head", head)
            item = {"issue": 46, "pr": 51, "sha": head, "issue_key": "approved", "scoped": True}
            unit = {"verify": [["npm", "test"]], "test_groups": {
                "logic": {"paths": ["logic.ts"], "commands": [["node", "--version"]]}}}
            receipt = store / f"verified-{head}.txt"
            receipt.write_text(verify_changes(repo, store, item, head, unit))

            with patch.object(bot_queue, "STORE", store), \
                 patch.object(bot_queue, "REVIEW_ORIGIN", str(repo)), \
                 patch.object(bot_queue, "current", return_value=item), \
                 patch.object(bot_queue, "select", return_value=item):
                def review(profile):
                    bot_queue.save("review", {"46": {"token": "fixture", "item": item}})
                    with patch.object(bot_queue, "CONFIG", profile):
                        return bot_queue.verify("review", 46, "fixture")["verification"]

                self.assertEqual(review(unit), "verified")
                full = {"verify": [["npm", "test"]]}
                with self.subTest("changed plan alone"):
                    self.assertEqual(review(full), "missing")
                with self.subTest("changed commands in same group"):
                    updated = {"verify": unit["verify"], "test_groups": {
                        "logic": {"paths": ["logic.ts"], "commands": [["npm", "test"]]}}}
                    self.assertEqual(review(updated), "missing")
                git("update-ref", "refs/heads/main", next_base)
                with self.subTest("changed merge base alone"):
                    self.assertEqual(review(unit), "missing")
                with self.subTest("old unit receipt versus full plan on new base"):
                    self.assertEqual(review(full), "missing")
                git("update-ref", "refs/remotes/origin/main", next_base)
                receipt.write_text(verify_changes(repo, store, item, head, unit))
                self.assertEqual(review(unit), "verified")
                git("branch", "release/0.1", base)
                git("update-ref", "refs/remotes/origin/release/0.1", base)
                item["base_branch"] = "release/0.1"
                self.assertEqual(review(unit), "missing")
                receipt.write_text(verify_changes(repo, store, item, head, unit))
                self.assertEqual(json.loads(receipt.read_text())["base"], base)
                self.assertEqual(review(unit), "verified")
                git("update-ref", "refs/pull/51/head", next_base)
                with self.subTest("remote head moved after selection"):
                    self.assertEqual(review(unit), "missing")
