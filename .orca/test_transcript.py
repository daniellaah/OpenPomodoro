import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import transcript


class TranscriptTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        archive = patch.object(transcript, "STORE", self.root)
        archive.start()
        self.addCleanup(archive.stop)
        self.journal = transcript.Transcript("issue-31")

    def test_records_visible_output_before_process_exits(self):
        # The child writes its next event only after the first text is in the journal.
        script = """
import json, pathlib, sys, time
sys.stdin.read()
def emit(chunk):
    print(json.dumps({"type":"stream_event","event":{"type":"content_block_delta","index":0,
                     "delta":{"type":"text_delta","text":chunk}}}), flush=True)
emit("FIRST")
for _ in range(100):
    if "FIRST" in pathlib.Path(sys.argv[1]).read_text():
        break
    time.sleep(0.02)
else:
    sys.exit(3)
emit(" SECOND")
print(json.dumps({"type":"result","result":"FIRST SECOND","is_error":False}))
"""
        answer = transcript.agent_turn("Claude Code", [sys.executable, "-c", script, str(self.journal.path)],
                                       "Full prompt", self.root, 5, self.journal)
        self.assertEqual(answer, "FIRST SECOND")
        self.assertIn("Full prompt", self.journal.path.read_text())
        self.assertIn("FIRST SECOND", self.journal.path.read_text())

    def test_codex_tool_and_failure_remain_readable(self):
        event = {"type": "item.completed", "item": {"type": "command_execution", "command": "git status",
                                                    "aggregated_output": "clean\n" * 20000}}
        args = [sys.executable, "-c", "import sys; print(sys.stdin.read()); sys.exit(3)"]
        with self.assertRaises(subprocess.CalledProcessError):
            transcript.agent_turn("Codex", args, json.dumps(event), self.root, 10, self.journal)
        text = self.journal.path.read_text()
        self.assertIn("Codex · item.completed", text)
        self.assertIn("git status", text)
        self.assertGreaterEqual(text.count("clean"), 40000)

    def test_reuses_visible_tab_even_if_shell_changed_its_pane_title(self):
        sample = {"result": {"terminals": [{"tabId": "a", "title": "exec"}],
                             "visualLayouts": [{"root": {"tabs": [{"tabId": "a", "title": self.journal.title}]}}]}}
        with patch.object(subprocess, "check_output", return_value=json.dumps(sample).encode()) as call:
            self.journal.show(self.root)
            self.assertEqual(call.call_count, 1)

    def test_closing_viewer_does_not_remove_history(self):
        self.journal.note("Codex", "Earlier turn")
        with patch.object(subprocess, "check_output", side_effect=[
            b'{"result":{"terminals":[],"visualLayouts":[]}}', b'{"ok":true}'
        ]) as call:
            self.journal.show(self.root)
            self.assertIn("create", call.call_args.args[0])
        self.assertIn("Earlier turn", self.journal.path.read_text())


if __name__ == "__main__":
    unittest.main()
