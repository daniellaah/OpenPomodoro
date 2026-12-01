import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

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
