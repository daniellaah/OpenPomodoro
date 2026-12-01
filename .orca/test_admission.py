import subprocess
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import selection
import start_window


class IssueAdmissionTests(unittest.TestCase):
    def setUp(self):
        self.issue = {"user": {"login": selection.OWNER}, "number": 12, "labels": [], "title": "Timer", "body": "Continue after a break"}
        self.event = {"event": "labeled", "created_at": "2026-11-29T02:00:00Z",
                      "label": {"name": "agent-ready"}, "actor": {"login": selection.OWNER}}
        self.events = [self.event]
        self.pass_comment = {
            "body": f"Orca-Issue-Review: {selection.issue_key(self.issue)} PASS\nAccept when…",
            "updated_at": "2026-11-29T01:00:00Z", "user": {"login": selection.OWNER},
        }
        self.comments = [self.pass_comment]

    def pages(self, endpoint):
        if "/events?" in endpoint:
            return self.events
        if "/comments?" in endpoint:
            return self.comments
        if endpoint.startswith("issues?"):
            return [self.issue]
        if endpoint.startswith("pulls?"):
            return []
        self.fail(endpoint)

    def select(self, allowed=None):
        with patch.object(selection, "pages", self.pages):
            return selection.select("build", allowed)

    def test_untrusted_issue_pr_and_comment_cannot_enter_the_queue(self):
        self.issue["user"] = {"login": "external-user"}
        self.assertIsNone(self.select())
        self.issue["user"] = {"login": selection.OWNER}
        pr = {"user": {"login": "external-user"}, "state": "open", "head": {
            "repo": {"full_name": selection.REPO}, "sha": "a" * 40}, "number": 18}
        def pages(endpoint):
            return [pr] if endpoint.startswith("pulls?") else self.pages(endpoint)
        with patch.object(selection, "pages", pages):
            self.assertIsNone(selection.select("review", {12}))
        self.comments[0]["user"] = {"login": "external-user"}
        self.assertIsNone(self.select())

    def test_review_then_label_starts_only_the_approved_issue(self):
        self.assertEqual(self.select({12})["issue_key"], selection.issue_key(self.issue))
        self.assertIsNone(self.select({13}))
        self.comments = []
        self.assertIsNone(self.select())

    def test_revised_scope_or_new_rework_requires_fresh_approval(self):
        self.comments.append(dict(self.pass_comment, body=self.pass_comment["body"].replace("PASS", "REWORK")))
        self.assertIsNone(self.select())
        self.comments.pop()
        self.issue["body"] += " and make a sound"
        self.assertIsNone(self.select())

    def test_rejects_late_or_edited_decision_and_untrusted_author(self):
        self.pass_comment["updated_at"] = "2026-11-29T03:00:00Z"
        self.assertIsNone(self.select())
        self.event["created_at"] = "2026-11-29T04:00:00Z"
        self.assertIsNotNone(self.select())
        self.pass_comment["user"] = {"login": "guest"}
        self.assertIsNone(self.select())

    def test_rejects_unlabel_and_label_from_another_account(self):
        self.events.append(dict(self.event, event="unlabeled"))
        self.assertIsNone(self.select())
        self.events.append(dict(self.event, actor={"login": "guest"}))
        self.assertIsNone(self.select())


class StartWindowTests(unittest.TestCase):
    def test_night_and_idle_boundaries(self):
        with patch.object(start_window, "datetime") as clock, patch.object(subprocess, "run") as run:
            for hour, idle, expected in [(23, 1000, False), (0, 900, True), (6, 899, False),
                                         (6, 900, True), (7, 1000, False)]:
                with self.subTest(hour=hour, idle=idle):
                    clock.now.return_value.hour = hour
                    run.return_value = SimpleNamespace(stdout=f'"HIDIdleTime" = {idle * 10**9}')
                    self.assertEqual(start_window.night_idle(), expected)
            clock.now.return_value.hour = 1
            run.side_effect = OSError("idle state unavailable")
            self.assertFalse(start_window.night_idle())

    def test_grant_is_scoped_and_expires(self):
        with tempfile.TemporaryDirectory() as temp, patch.object(start_window, "STORE", Path(temp)), \
                patch.object(start_window, "night_idle", return_value=False), \
                patch.object(start_window.time, "time", return_value=100) as clock:
            self.assertEqual(start_window.allowed_issues(), set())
            start_window.allow_now(12)
            self.assertEqual(start_window.allowed_issues(), {12})
            clock.return_value += 3600
            self.assertEqual(start_window.allowed_issues(), set())


if __name__ == "__main__":
    unittest.main()
