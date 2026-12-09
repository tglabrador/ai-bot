"""The free backup AI: a model running on this computer through Ollama.

Used when Claude isn't available (no key, no credits, busy) or when the user picks
"Free local only". It can use the slimes' own tools (memory, video editing, campaign
search, passing work along) but not Claude's web search, web pages or code running.
"""

import json
import os
import urllib.error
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

