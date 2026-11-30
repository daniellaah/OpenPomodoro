import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import bot_queue as q


class BotQueueTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.item = {"issue": 29, "branch": "orca/issue-29", "issue_key": "approved"}
        for target, value in [("STORE", Path(temp.name)), ("allowed_issues", lambda: {29})]:
            change = patch.object(q, target, value)
            change.start()
            self.addCleanup(change.stop)

        def select(role, allowed, exclude=()):
            if 29 not in exclude and (allowed is None or 29 in allowed):
                return self.item.copy()

        change = patch.object(q, "select", side_effect=select)
        self.select = change.start()
        self.addCleanup(change.stop)

    def test_no_window_or_manual_trigger_cannot_admit(self):
        with patch.object(q, "allowed_issues", return_value=set()):
            self.assertIsNone(q.available("build", reserve=True))
        self.select.assert_not_called()
        with patch.object(q, "allowed_issues", side_effect=[{29}, set()]):
            self.assertIsNone(q.available("review", reserve=True))
        self.assertEqual(q.claims("review"), {})

    def test_precheck_is_read_only_claim_is_durable(self):
        self.assertEqual(q.available("build"), self.item)
        self.assertEqual(q.claims("build"), {})
        r = q.available("build", reserve=True)
        self.assertEqual(q.verify("build", 29, r["token"]), self.item)
        self.assertIsNone(q.available("build", reserve=True))
        self.assertIsNone(q.available("build"))

    def test_stale_receipt_and_scope_change(self):
        r = q.available("review", reserve=True)
        with self.assertRaises(ValueError):
            q.verify("review", 29, "invalid")
        self.item["sha"] = "new"
        with self.assertRaises(ValueError):
            q.verify("review", 29, r["token"])

    def test_requested_issue_cannot_start_another_one(self):
        self.assertIsNone(q.available("build", reserve=True, number=30))
        self.assertEqual(q.claims("build"), {})

    def test_completed_build_and_independent_review_on_same_sha(self):
        import sys
        r = q.available("build", reserve=True)
        args = ["bot_queue.py", "finish", "build", "29", r["token"]]
        with patch.object(sys, "argv", args), self.assertRaises(ValueError):
            q.main()
        self.select.side_effect = lambda role, allowed, exclude=(): (
            dict(self.item, pr=42, sha="a"*40) if role == "review" and 29 not in exclude else None)
        with patch.object(sys, "argv", args):
            q.main()
        self.assertIsNone(q.available("build"))
        review = q.available("review", reserve=True)
        self.assertEqual(review["item"]["sha"], "a"*40)
        self.select.side_effect = lambda *args, **kwargs: None
        with patch.object(sys, "argv", ["bot_queue.py", "finish", "review", "29", review["token"]]):
            q.main()
        self.assertEqual(q.claims("review"), {})
