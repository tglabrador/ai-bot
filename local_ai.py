"""The free backup AI: a model running on this computer through Ollama.

Used when Claude isn't available (no key, no credits, busy) or when the user picks
"Free local only". It can use the slimes' own tools (memory, video editing, campaign
search, passing work along) but not Claude's web search, web pages or code running.
"""

import json
import os
import shutil
import subprocess
import time
import urllib.error
import urllib.parse
import urllib.request

OLLAMA_URL = os.environ.get("OLLAMA_URL", "http://127.0.0.1:11434").rstrip("/")
# Llama 3.2 3B: small enough to sit entirely on a 4 GB graphics card (fast), answers directly
# (no long "thinking" text) and can use tools. Set LOCAL_MODEL in .env to try another.
LOCAL_MODEL = os.environ.get("LOCAL_MODEL", "llama3.2:3b")
MAX_REPLY_TOKENS = 500   # keeps backup answers short; stops runaway, looping replies


class LocalError(Exception):
    pass


def status():
    """{"running": bool, "ready": bool (model downloaded), "model": str}."""
    try:
        with urllib.request.urlopen(OLLAMA_URL + "/api/tags", timeout=1.5) as r:
            names = [m.get("name", "") for m in json.load(r).get("models", [])]
    except (urllib.error.URLError, TimeoutError, OSError, ValueError):
        return {"running": False, "ready": False, "model": LOCAL_MODEL}
    want = LOCAL_MODEL if ":" in LOCAL_MODEL else LOCAL_MODEL + ":latest"
    return {"running": True, "ready": want in names, "model": LOCAL_MODEL}


_last_start = 0.0


def _ollama_exe():
    found = shutil.which("ollama")
    if found:
        return found
    guess = os.path.join(os.environ.get("LOCALAPPDATA", ""), "Programs", "Ollama", "ollama.exe")
    return guess if os.path.exists(guess) else None


def ensure_running(wait=15):
    """Start Ollama in the background if it's installed here but not running.

    Only for an Ollama on this computer (OLLAMA_URL on localhost). Tries at most once every
    30 seconds, then waits up to `wait` seconds for it to answer. Returns status()."""
    global _last_start
    st = status()
    if st["running"]:
        return st
    host = urllib.parse.urlparse(OLLAMA_URL).hostname
    exe = _ollama_exe()
    if host not in ("127.0.0.1", "localhost", "::1") or not exe or time.time() - _last_start < 30:
        return st
    _last_start = time.time()
    flags = 0
    if os.name == "nt":
        flags = subprocess.CREATE_NO_WINDOW | subprocess.DETACHED_PROCESS | subprocess.CREATE_NEW_PROCESS_GROUP
    try:
        subprocess.Popen([exe, "serve"], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                         stderr=subprocess.DEVNULL, creationflags=flags, close_fds=True)
    except OSError:
        return st
    end = time.time() + wait
    while time.time() < end:
        time.sleep(0.5)
        st = status()
        if st["running"]:
            break
    return st


def ollama_tool(t):
    return {"type": "function", "function": {
        "name": t["name"], "description": t.get("description", ""),
        "parameters": t.get("input_schema") or {"type": "object", "properties": {}}}}


def chat_stream(system, messages, tools):
    """Stream one reply. Yields text pieces; returns (full text, tool calls)."""
    body = {
        "model": LOCAL_MODEL, "stream": True, "think": False, "keep_alive": "15m",
        "messages": [{"role": "system", "content": system}, *messages],
        "options": {"num_ctx": 4096, "num_predict": MAX_REPLY_TOKENS, "temperature": 0.6,
                    "repeat_penalty": 1.15},
    }
    if tools:
        body["tools"] = tools
    req = urllib.request.Request(OLLAMA_URL + "/api/chat", data=json.dumps(body).encode(),
                                 headers={"Content-Type": "application/json"})
    text, calls = [], []
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            for line in r:
                if not line.strip():
                    continue
                chunk = json.loads(line)
                if chunk.get("error"):
                    raise LocalError(chunk["error"])
                msg = chunk.get("message") or {}
                if msg.get("content"):
                    text.append(msg["content"])
                    yield msg["content"]
                calls += msg.get("tool_calls") or []
                if chunk.get("done"):
                    break
    except urllib.error.HTTPError as e:
        raise LocalError(f"the local AI answered {e.code}: {e.read()[:200].decode('utf-8', 'replace')}")
    except (urllib.error.URLError, TimeoutError, OSError) as e:
        raise LocalError(f"couldn't reach the local AI ({e}). Is Ollama running?")
    return "".join(text), calls

