"""Local, followable Orca transcripts. All model and repository text is display data."""
import json
import os
import re
import selectors
import shlex
import signal
import subprocess
import sys
import tempfile
import time
from datetime import datetime
from pathlib import Path

STORE = Path.home() / "Library/Application Support/OpenPomodoro-Orca/conversations"
ORCA = "/opt/homebrew/bin/orca"
CONTROL = re.compile(r"[\x00-\x08\x0b-\x1f\x7f-\x9f]")


class Transcript:
    def __init__(self, key):
        if not re.fullmatch(r"[A-Za-z0-9-]+", key):
            raise ValueError("Invalid conversation name")
        STORE.mkdir(mode=0o700, parents=True, exist_ok=True)
        self.path = STORE / (key + ".txt")
        self.path.touch(mode=0o600)
        self.title = "Agent 对话 · " + key

    def write(self, text):
        with self.path.open("a") as output:
            output.write(CONTROL.sub("", text))

    def note(self, speaker, text):
        self.write(f"\n[{datetime.now().astimezone().isoformat(timespec='seconds')}] {speaker}\n{text}\n")

    def show_issue(self, clone, number):
        try:
            listing = subprocess.check_output([ORCA, "worktree", "list", "--repo", "path:" + str(clone),
                                               "--environment", "local", "--json"], timeout=15)
            for w in json.loads(listing)["result"]["worktrees"]:
                if w.get("branch", "").removeprefix("refs/heads/") == f"orca/issue-{number}":
                    self.show(Path(w["path"]))
                    return
        except (OSError, subprocess.SubprocessError, KeyError, ValueError) as error:
            print(f"Orca issue workspace: {error}", file=sys.stderr)
        self.show(clone)

    def show(self, workspace):
        scope = ["--worktree", "path:" + str(workspace), "--environment", "local", "--json"]
        try:
            listed = subprocess.check_output([ORCA, "terminal", "list", *scope, "--include-visual-layouts"], timeout=15)
            result = json.loads(listed)["result"]
            live_tabs = {t.get("tabId") for t in result["terminals"] if not t.get("orphaned")}
            def contains_view(node):
                if isinstance(node, list):
                    return any(contains_view(x) for x in node)
                if isinstance(node, dict):
                    if node.get("title") == self.title and node.get("tabId") in live_tabs:
                        return True
                    return any(contains_view(x) for x in node.values())
                return False
            if contains_view(result.get("visualLayouts", [])):
                return
            command = "exec /usr/bin/env LESSSECURE=1 /usr/bin/less +F -- " + shlex.quote(str(self.path))
            receipt = subprocess.check_output([ORCA, "terminal", "create", *scope, "--title",
                                               self.title, "--command", command], timeout=30)
            if not json.loads(receipt).get("ok"):
                raise RuntimeError("Orca did not open the viewer")
        except (OSError, subprocess.SubprocessError, KeyError, ValueError, RuntimeError) as error:
            print(f"Orca transcript viewer: {error}", file=sys.stderr)
            self.note("执行器", "暂未打开 Orca 标签。记录已保存在 " + str(self.path))


def stream_lines(args, cwd, stdin, timeout, on_line, stderr=None):
    """Read complete lines without imposing a model-event size limit."""
    with subprocess.Popen(args, cwd=cwd, stdin=stdin, stdout=subprocess.PIPE, stderr=stderr,
                          start_new_session=True) as proc:
        try:
            deadline = time.monotonic() + timeout
            pending = bytearray()
            with selectors.DefaultSelector() as selector:
                selector.register(proc.stdout, selectors.EVENT_READ)
                while True:
                    remaining = deadline - time.monotonic()
                    if remaining <= 0 or not selector.select(remaining):
                        raise subprocess.TimeoutExpired(args, timeout)
                    chunk = os.read(proc.stdout.fileno(), 65536)
                    if not chunk:
                        break
                    lines = chunk.split(b"\n")
                    pending.extend(lines[0])
                    if len(lines) > 1:
                        on_line(pending.decode(errors="replace"))
                        for line in lines[1:-1]:
                            on_line(line.decode(errors="replace"))
                        pending = bytearray(lines[-1])
            if pending:
                on_line(pending.decode(errors="replace"))
            code = proc.wait(timeout=max(0, deadline - time.monotonic()))
            if code:
                raise subprocess.CalledProcessError(code, args)
        finally:
            if proc.poll() is None:
                try:
                    os.killpg(proc.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass


def agent_turn(provider, args, prompt, cwd, timeout, journal):
    journal.note("执行器 → " + provider, prompt)
    streamed = {}
    final = None

    def receive(line):
        nonlocal final
        if not line.strip():
            return
        event = json.loads(line)
        kind = event.get("type")
        if provider == "Codex":
            if kind == "thread.started":
                journal.note(provider, "会话 " + event["thread_id"])
            elif kind.startswith("item."):
                item = event["item"]
                if item["type"] == "agent_message":
                    if item.get("text"):
                        journal.note(provider, item["text"])
                elif item["type"] not in ("reasoning", "redacted_reasoning"):
                    journal.note(provider + " · " + kind, json.dumps(item, ensure_ascii=False, indent=2))
            elif kind in ("turn.failed", "error"):
                journal.note(provider, json.dumps(event, ensure_ascii=False))
            return
        if kind == "system" and event.get("subtype") == "init":
            journal.note(provider, "会话 " + event["session_id"])
        elif kind == "stream_event":
            detail = event["event"]
            if detail["type"] == "message_start":
                streamed.clear()
            delta = detail.get("delta", {})
            if delta.get("type") == "text_delta":
                index = detail["index"]
                if index not in streamed:
                    journal.note(provider, "")
                    streamed[index] = []
                streamed[index].append(delta["text"])
                journal.write(delta["text"])
        elif kind == "assistant":
            for index, block in enumerate(event["message"]["content"]):
                if block["type"] == "text" and "".join(streamed.get(index, [])) != block["text"]:
                    journal.note(provider, block["text"])
                elif block["type"] in ("tool_use", "tool_result"):
                    journal.note(provider, json.dumps(block, ensure_ascii=False))
        elif kind == "result":
            final = event.get("result")
            journal.note(provider + " · 最终答复", final or event.get("subtype", ""))
            if event.get("is_error"):
                raise RuntimeError("Claude Code reported an error")

    with tempfile.TemporaryFile() as source:
        source.write(prompt.encode())
        source.seek(0)
        stream_lines(args, cwd, source, timeout, receive)
    return final
