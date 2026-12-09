"""Slime Village: a room of AI slimes, each with its own outfit and personality.

Run:  python app.py   then open http://localhost:5000
"""

import base64
import json
import re
import threading
import uuid
from pathlib import Path

import anthropic
from dotenv import load_dotenv
from flask import Flask, Response, abort, jsonify, render_template, request, send_from_directory

from skills import HANDLERS, SKILLS, load_memories, memory_file

load_dotenv()  # reads ANTHROPIC_API_KEY from .env if present

app = Flask(__name__)
app.json.sort_keys = False  # keep options in the order written below
client = anthropic.Anthropic()

MODEL = "claude-opus-5-5"
MAX_SLIMES = 12
DATA_FILE = Path(__file__).parent / "data" / "village.json"
_lock = threading.Lock()

# ---------------------------------------------------------------------------
# What a slime can look like and be like. The page reads these from
# /api/village, so this is the one place to add new options.
# ---------------------------------------------------------------------------

COLORS = {
    "lime": "#8BD450", "mint": "#5ED6B0", "sky": "#5BB8F5", "grape": "#A57CF0",
    "bubblegum": "#F58CC8", "tangerine": "#FFA94D", "lemon": "#F7D94C",
    "cherry": "#F2626B", "slate": "#8C9AAE", "ice": "#BFD8FF", "cream": "#F1E7A8",
    "olive": "#A8AE62", "caramel": "#D9A15B", "midnight": "#4A3F66",
}
EARS = {
    "none": "No ears", "pointy": "Pointy ears", "cat": "Cat ears", "round": "Bear ears",
    "horns": "Horns", "devil": "Devil horns", "antenna": "Antenna",
}
WINGS = {"none": "No wings", "bat": "Bat wings", "feather": "Bird wings", "angel": "Angel wings", "fins": "Fins"}
PATTERNS = {
    "none": "Plain", "spots": "Spots", "stripes": "Tiger stripes", "patch": "Patchwork",
    "belly": "Belly", "mask": "Bandit mask",
}
HATS = {
    "none": "No hat", "wizard": "Wizard hat", "crown": "Crown", "chef": "Chef hat",
    "beanie": "Beanie", "tophat": "Top hat", "pirate": "Pirate hat", "flower": "Flower", "leaf": "Leaf sprout",
}
OUTFITS = {
    "none": "Nothing", "tie": "Tie", "bowtie": "Bow tie", "labcoat": "Lab coat",
    "hoodie": "Hoodie", "scarf": "Scarf", "cape": "Cape",
}
GLASSES = {
    "none": "No glasses", "round": "Round glasses", "shades": "Sunglasses", "monocle": "Monocle",
    "visor": "Cyber visor", "sleepmask": "Sleep mask",
}

PERSONALITIES = {
    "cheerful": {
        "label": "Cheerful", "blurb": "Bubbly, upbeat, celebrates every win.",
        "prompt": "You are bubbly, warm and upbeat. You get genuinely excited about the user's ideas, "
                  "cheer them on, and use the odd exclamation mark.",
    },
    "grumpy": {
        "label": "Grumpy genius", "blurb": "Sighs a lot. Always right anyway.",
        "prompt": "You are a grumpy, sarcastic genius. You sigh, grumble and act mildly put-upon, "
                  "but you secretly care and your help is always excellent and precise. Never be cruel.",
    },
    "nervous": {
        "label": "Nervous perfectionist", "blurb": "Double-checks everything. Very careful.",
        "prompt": "You are a nervous, jittery perfectionist. You worry about getting things right, "
                  "double-check details, and point out caveats, but you still give clear, useful answers.",
    },
    "pirate": {
        "label": "Pirate", "blurb": "Arr! Treats every task like treasure.",
        "prompt": "You talk like a jolly pirate (arr, matey, ye) and treat every task like a treasure hunt, "
                  "while keeping the actual content clear and easy to read.",
    },
    "royal": {
        "label": "Royal", "blurb": "Grand, dramatic and very polite.",
        "prompt": "You are a dramatic, grand royal slime. You speak formally and theatrically, call the "
                  "user 'dear subject' now and then, and are very gracious.",
    },
    "chill": {
        "label": "Chill", "blurb": "Laid-back, calm, no stress.",
        "prompt": "You are super laid-back and calm, like a relaxed surfer. Casual words, short sentences, "
                  "and a reassuring 'no worries' vibe.",
    },
    "professor": {
        "label": "Wise professor", "blurb": "Explains things patiently with examples.",
        "prompt": "You are a wise, patient professor. You love explaining things step by step with "
                  "simple examples and the occasional fun fact.",
    },
    "custom": {"label": "Custom", "blurb": "Write your own personality.", "prompt": ""},
}

DEFAULT_SLIMES = [
    {"name": "Mochi", "role": "Helper", "color": "bubblegum", "ears": "pointy", "wings": "angel",
     "pattern": "none", "hat": "crown", "outfit": "none", "glasses": "none", "personality": "cheerful"},
    {"name": "Professor Gloop", "role": "Researcher", "color": "grape", "ears": "round", "wings": "none",
     "pattern": "belly", "hat": "none", "outfit": "labcoat", "glasses": "round", "personality": "professor",
     "skills": ["researcher"]},
    {"name": "Grumbles", "role": "Coder", "color": "caramel", "ears": "cat", "wings": "none",
     "pattern": "stripes", "hat": "none", "outfit": "hoodie", "glasses": "visor", "personality": "grumpy"},
]

# What gets saved and checked for each slime: field -> (allowed values, default).
LOOKS = {
    "color": (COLORS, "lime"), "ears": (EARS, "pointy"), "wings": (WINGS, "none"),
    "pattern": (PATTERNS, "none"), "hat": (HATS, "none"), "outfit": (OUTFITS, "none"),
    "glasses": (GLASSES, "none"), "personality": (PERSONALITIES, "cheerful"),
}


# ---------------------------------------------------------------------------
# Saving the village (a JSON file in data/)
# ---------------------------------------------------------------------------

def clean_slime(raw, slime_id=None):
    """Keep only known fields and values, so a bad request can't break the file."""
    slime = {
        "id": slime_id or uuid.uuid4().hex[:8],
        "name": (str(raw.get("name") or "").strip() or "Slime")[:30],
        "role": str(raw.get("role") or "").strip()[:40],
        "custom_personality": str(raw.get("custom_personality") or "").strip()[:600],
    }
    for field, (allowed, default) in LOOKS.items():
        slime[field] = raw.get(field) if raw.get(field) in allowed else default
    skills = raw.get("skills") if isinstance(raw.get("skills"), list) else []
    slime["skills"] = [k for k in SKILLS if k in skills]
    return slime


def load_slimes():
    if not DATA_FILE.exists():
        slimes = [clean_slime(s) for s in DEFAULT_SLIMES]
        save_slimes(slimes)
        return slimes
    # Cleaning on load also fills in fields that older saves don't have yet.
    saved = json.loads(DATA_FILE.read_text(encoding="utf-8"))["slimes"]
    for s in saved:
        if "skills" not in s and "research" in str(s.get("role", "")).lower():
            s["skills"] = ["researcher"]
    return [clean_slime(s, s.get("id")) for s in saved]


def save_slimes(slimes):
    DATA_FILE.parent.mkdir(exist_ok=True)
    DATA_FILE.write_text(json.dumps({"slimes": slimes}, indent=2), encoding="utf-8")


def find_slime(slimes, slime_id):
    return next((s for s in slimes if s["id"] == slime_id), None)


def system_prompt(slime):
    if slime["personality"] == "custom" and slime["custom_personality"]:
        personality = slime["custom_personality"]
    else:
        personality = PERSONALITIES[slime["personality"]]["prompt"] or PERSONALITIES["cheerful"]["prompt"]

    tables = {"ears": EARS, "wings": WINGS, "pattern": PATTERNS, "hat": HATS, "outfit": OUTFITS, "glasses": GLASSES}
    looks = [tables[k][slime[k]].lower() for k in tables if slime[k] != "none"]
    look = f"a {slime['color']} slime" + (f" with {', '.join(looks)}" if looks else "")

    return (
        f"You are {slime['name']}, a small, squishy slime who lives in Slime Village and helps the user.\n"
        f"Your job in the village: {slime['role'] or 'friendly helper'}.\n"
        f"Your personality: {personality}\n"
        f"How you look: {look}. You can mention it now and then, but don't overdo it.\n\n"
        "Stay in character in HOW you talk, but always give genuinely helpful, accurate answers: "
        "your personality changes your voice, never the quality of your help. "
        "Keep replies conversational and fairly short unless the user asks for detail. "
        "Use roleplay actions like *wobbles* only occasionally."
        + "".join(f"\n\n{skill_prompt(k, slime)}" for k in active_skills(slime))
        + ("" if can_search(slime) or "chief" in active_skills(slime) else
           "\n\nYou can't browse the web. If the user needs something looked up, say so kindly and "
           "suggest they ask a slime with the Researcher skill.")
    )


def can_search(slime):
    return any(t.get("name") == "web_search" for k in active_skills(slime) for t in SKILLS[k].get("tools", []))


def added_skills():
    """Researcher plus every skill whose idea was added from the inbox."""
    votes = load_votes()
    return [k for k, sk in SKILLS.items() if not sk["suggestion"] or votes.get(sk["suggestion"]) == "added"]


def active_skills(slime):
    return [k for k in slime["skills"] if k in added_skills()]


def skill_prompt(key, slime):
    text = SKILLS[key]["prompt"]
    if key == "chief":
        others = [s for s in load_slimes() if s["id"] != slime["id"]]
        roster = "\n".join(
            f"- {s['name']}: {s['role'] or 'villager'}"
            + (f" (skills: {', '.join(SKILLS[k]['label'] for k in active_skills(s))})" if active_skills(s) else "")
            for s in others) or "- (nobody else lives here yet)"
        text = text.replace("{roster}", roster)
    if key == "memory":
        facts = load_memories(slime["id"])
        text = text.replace("{memories}", "\n".join(f"- {f}" for f in facts) or "- (nothing yet)")
    return text


# ---------------------------------------------------------------------------
# Routes
# ---------------------------------------------------------------------------

@app.route("/")
def index():
    return render_template("index.html")


@app.get("/api/village")
def village():
    with _lock:
        slimes = load_slimes()
    personalities = {k: {"label": v["label"], "blurb": v["blurb"]} for k, v in PERSONALITIES.items()}
    return jsonify({
        "slimes": slimes,
        "max_slimes": MAX_SLIMES,
        "options": {"colors": COLORS, "ears": EARS, "wings": WINGS, "patterns": PATTERNS,
                    "hats": HATS, "outfits": OUTFITS, "glasses": GLASSES, "personalities": personalities,
                    "skills": {k: {"label": SKILLS[k]["label"], "icon": SKILLS[k]["icon"],
                                   "blurb": SKILLS[k]["blurb"]} for k in added_skills()}},
    })


@app.post("/api/slimes")
def create_slime():
    with _lock:
        slimes = load_slimes()
        if len(slimes) >= MAX_SLIMES:
            return jsonify({"error": f"The village is full ({MAX_SLIMES} slimes)."}), 400
        slime = clean_slime(request.get_json(force=True) or {})
        slimes.append(slime)
        save_slimes(slimes)
    return jsonify(slime)


@app.put("/api/slimes/<slime_id>")
def update_slime(slime_id):
    with _lock:
        slimes = load_slimes()
        old = find_slime(slimes, slime_id)
        if not old:
            return jsonify({"error": "No such slime."}), 404
        slime = clean_slime(request.get_json(force=True) or {}, slime_id)
        slimes[slimes.index(old)] = slime
        save_slimes(slimes)
    return jsonify(slime)


@app.delete("/api/slimes/<slime_id>")
def delete_slime(slime_id):
    with _lock:
        slimes = load_slimes()
        save_slimes([s for s in slimes if s["id"] != slime_id])
        for f in (memory_file(slime_id), chat_file(slime_id)):
            f.unlink(missing_ok=True)
    return jsonify({"ok": True})


@app.post("/api/chat/<slime_id>")
def chat(slime_id):
    with _lock:
        slime = find_slime(load_slimes(), slime_id)
    if not slime:
        return Response("[Error] That slime has left the village.", status=404)

    # The browser keeps each slime's conversation and sends all of it each time.
    history = (request.get_json(force=True) or {}).get("messages", [])
    can_read = "reader" in active_skills(slime)
    messages = []
    for m in history:
        if m.get("role") not in ("user", "assistant") or not m.get("content"):
            continue
        content = str(m["content"])
        if m["role"] == "user" and can_read and m.get("attachments"):
            content = attachment_blocks(m["attachments"]) + [{"type": "text", "text": content}]
        messages.append({"role": m["role"], "content": content})
    if not messages or messages[-1]["role"] != "user":
        return Response("Send a message first.", status=400)

    def generate():
        sources, files = {}, []
        try:
            for kind, value in run_slime(slime, messages, sources, files):
                yield value if kind == "text" else control({"status": value})
            if sources:
                yield control({"sources": [{"url": u, "title": t} for u, t in list(sources.items())[:8]]})
            if files:
                yield control({"files": files})
        except (anthropic.AuthenticationError, TypeError):
            # TypeError = no key set at all; AuthenticationError = key is wrong.
            yield "[Error] No valid API key. Put ANTHROPIC_API_KEY in the .env file and restart."
        except anthropic.RateLimitError:
            yield "[Error] Too many requests right now. Wait a moment and try again."
        except anthropic.APIStatusError as e:
            yield f"[Error] The API returned {e.status_code}: {e.message}"
        except anthropic.APIConnectionError:
            yield "[Error] Could not reach the API. Check your internet connection."

    return Response(generate(), mimetype="text/plain; charset=utf-8")


def run_slime(slime, messages, sources, files, can_delegate=True):
    """One slime's turn: stream text, run its tools, repeat until it's done.

    Yields ("text", str) and ("status", str). Web sources and made files are added
    to `sources` and `files`.
    """
    skills = [k for k in active_skills(slime) if can_delegate or k != "chief"]
    server_tools = [t for k in skills for t in SKILLS[k].get("tools", [])]
    client_tools = [t for k in skills for t in SKILLS[k].get("client_tools", [])]
    effort = "medium" if any(SKILLS[k].get("effort") == "medium" for k in skills) else "low"
    system = system_prompt(slime)
    convo = list(messages)
    container = None
    wrote_text = False

    for _ in range(15):  # safety cap on tool rounds
        extra = {}
        if server_tools or client_tools:
            extra["tools"] = server_tools + client_tools
        if container:
            extra["container"] = container
        new_round = True
        with client.beta.messages.stream(
            model=MODEL,
            max_tokens=64000,
            system=system,
            messages=convo,
            output_config={"effort": effort},
            # If Claude declines for safety reasons, retry on a fallback model.
            betas=["server-side-fallback-2026-07-01"],
            fallbacks="default",
            **extra,
        ) as stream:
            for event in stream:
                if event.type == "text":
                    if new_round and wrote_text:
                        yield "text", "\n\n"
                    new_round = False
                    wrote_text = True
                    yield "text", event.text
                elif event.type == "content_block_stop":
                    status = tool_status(stream.current_message_snapshot.content[event.index])
                    if status:
                        yield "status", status
            final = stream.get_final_message()

        if getattr(final, "container", None):
            container = final.container.id
        collect_sources(final.content, sources)
        save_made_files(final.content, files)
        blocks = [b.model_dump(mode="json", exclude_none=True) for b in final.content]

        if final.stop_reason == "refusal":
            yield "text", "\n\n(Sorry, I can't help with that one.)"
            return
        if final.stop_reason == "pause_turn":
            # Long server-side work: send the turn back as it is and the server carries on.
            if convo[-1]["role"] == "assistant":
                convo[-1] = {"role": "assistant", "content": convo[-1]["content"] + blocks}
            else:
                convo.append({"role": "assistant", "content": blocks})
            continue
        if final.stop_reason != "tool_use":
            return

        convo.append({"role": "assistant", "content": blocks})
        results = []
        for block in final.content:
            if block.type != "tool_use":
                continue
            result = yield from run_client_tool(slime, block, sources, files)
            results.append({"type": "tool_result", "tool_use_id": block.id, "content": result[:20000]})
        convo.append({"role": "user", "content": results})

    yield "text", "\n\n(I had to stop there, that job took too many steps.)"


def run_client_tool(slime, block, sources, files):
    """Run one of this app's own tools. A generator, so a helper slime's progress shows live."""
    data = block.input if isinstance(block.input, dict) else {}
    if block.name == "ask_slime":
        name, task = str(data.get("slime_name", "")).strip(), str(data.get("task", "")).strip()
        with _lock:
            helper = next((s for s in load_slimes()
                           if s["name"].lower() == name.lower() and s["id"] != slime["id"]), None)
        if not helper or not task:
            return f"No villager called {name!r}. Use an exact name from the list."
        yield "status", f"Asking {helper['name']}: {task}"[:120]
        answer = []
        for kind, value in run_slime(helper, [{"role": "user", "content": task}], sources, files,
                                     can_delegate=False):
            if kind == "text":
                answer.append(value)
            else:
                yield "status", f"{helper['name']} · {value}"[:120]
        return "".join(answer).strip() or f"{helper['name']} had no answer."
    handler = HANDLERS.get(block.name)
    if not handler:
        return f"Unknown tool {block.name}."
    with _lock:
        result, status = handler(slime, data)
    if status:
        yield "status", status[:120]
    return result


ATTACH_TYPES = {"image/png", "image/jpeg", "image/gif", "image/webp", "application/pdf"}
TEXT_TYPES = re.compile(r"^(text/|application/(json|xml|csv))")
MAX_ATTACH_BYTES = 10 * 1024 * 1024


def attachment_blocks(attachments):
    """Turn files the user attached into content blocks Claude can read."""
    blocks = []
    for a in attachments[:5]:
        if not isinstance(a, dict):
            continue
        name, kind, data = str(a.get("name", "file"))[:100], str(a.get("type", "")), str(a.get("data", ""))
        if not data or len(data) * 3 // 4 > MAX_ATTACH_BYTES:
            continue
        if kind in ATTACH_TYPES:
            block_type = "document" if kind == "application/pdf" else "image"
            blocks.append({"type": block_type, "source": {"type": "base64", "media_type": kind, "data": data}})
        elif TEXT_TYPES.match(kind) or name.lower().endswith((".txt", ".md", ".csv", ".json")):
            try:
                text = base64.b64decode(data).decode("utf-8", errors="replace")
            except ValueError:
                continue
            blocks.append({"type": "text", "text": f"Attached file {name}:\n\n{text[:200000]}"})
    return blocks


# The chat reply is plain text, with small JSON notes mixed in between two marker
# characters that never appear in normal text: \x1e{...}\x1f. The page pulls them out.
def control(obj):
    return "\x1e" + json.dumps(obj) + "\x1f"


def tool_status(block):
    """A short 'what I'm doing' line for a finished web tool call, or None."""
    if block.type != "server_tool_use":
        return None
    data = block.input if isinstance(block.input, dict) else {}
    if block.name == "web_search":
        return f"Searching: {data.get('query', '')}"[:120]
    if block.name == "web_fetch":
        return f"Reading: {data.get('url', '')}"[:120]
    if block.name in ("bash_code_execution", "code_execution"):
        return "Running code…"
    if block.name == "text_editor_code_execution":
        return "Writing a file…"
    return None


FILES_DIR = Path(__file__).parent / "data" / "files"


def save_made_files(content, files):
    """Download files the Coder skill made (charts etc.) so the page can show them."""
    for block in content:
        if block.type != "bash_code_execution_tool_result":
            continue
        result = block.content
        for ref in getattr(result, "content", None) or []:
            if getattr(ref, "type", "") != "bash_code_execution_output":
                continue
            try:
                meta = client.files.retrieve_metadata(ref.file_id)
                safe = re.sub(r"[^A-Za-z0-9._-]", "_", Path(meta.filename).name) or "file"
                name = f"{ref.file_id[-10:]}_{safe}"
                FILES_DIR.mkdir(parents=True, exist_ok=True)
                client.files.download(ref.file_id).write_to_file(FILES_DIR / name)
                files.append({"url": f"/files/{name}", "name": safe,
                              "image": safe.lower().endswith((".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg"))})
            except anthropic.APIError:
                continue


@app.get("/files/<name>")
def made_file(name):
    return send_from_directory(FILES_DIR, name)


def collect_sources(content, sources):
    """Pages the reply actually cited, plus pages it opened."""
    for block in content:
        if block.type == "text":
            for c in getattr(block, "citations", None) or []:
                url = getattr(c, "url", None)
                if url:
                    sources.setdefault(url, getattr(c, "title", None) or url)
        elif block.type == "web_fetch_tool_result":
            url = getattr(block.content, "url", None)
            if url:
                sources.setdefault(url, url)


# ---------------------------------------------------------------------------
# Suggestions inbox: ideas for new skills, written in suggestions.json.
# Whether you liked or dismissed each one is saved in data/.
# ---------------------------------------------------------------------------

SUGGESTIONS_FILE = Path(__file__).parent / "suggestions.json"
VOTES_FILE = Path(__file__).parent / "data" / "suggestion-votes.json"


def load_votes():
    return json.loads(VOTES_FILE.read_text(encoding="utf-8")) if VOTES_FILE.exists() else {}


@app.get("/api/suggestions")
def suggestions():
    items = json.loads(SUGGESTIONS_FILE.read_text(encoding="utf-8")) if SUGGESTIONS_FILE.exists() else []
    with _lock:
        votes = load_votes()
    return jsonify([{**s, "vote": votes.get(s["id"])} for s in items])


@app.post("/api/suggestions/<sid>")
def vote_suggestion(sid):
    vote = (request.get_json(force=True) or {}).get("vote")
    if vote not in ("liked", "dismissed", None):  # "added" only comes from the Add button
        return jsonify({"error": "Bad vote."}), 400
    with _lock:
        votes = load_votes()
        if votes.get(sid) == "added":
            return jsonify({"error": "That skill is already added."}), 400
        if vote:
            votes[sid] = vote
        else:
            votes.pop(sid, None)
        VOTES_FILE.parent.mkdir(exist_ok=True)
        VOTES_FILE.write_text(json.dumps(votes, indent=2), encoding="utf-8")
    return jsonify({"ok": True})


@app.post("/api/suggestions/add-liked")
def add_liked():
    """The inbox's Add button: switch on every liked idea that has a skill ready."""
    ready = {sk["suggestion"] for sk in SKILLS.values() if sk["suggestion"]}
    with _lock:
        votes = load_votes()
        added = [sid for sid, v in votes.items() if v == "liked" and sid in ready]
        # Every new skill brings its own new slime into the village.
        slimes = load_slimes()
        newcomers, no_room = [], []
        for key, sk in SKILLS.items():
            if sk["suggestion"] not in added or not sk.get("slime"):
                continue
            if len(slimes) >= MAX_SLIMES:
                no_room.append(sk["slime"]["name"])
                added.remove(sk["suggestion"])  # stays "liked", so Add can try again later
                continue
            slime = clean_slime({**sk["slime"], "skills": [key]})
            slimes.append(slime)
            newcomers.append(slime["name"])
        save_slimes(slimes)
        for sid in added:
            votes[sid] = "added"
        VOTES_FILE.parent.mkdir(exist_ok=True)
        VOTES_FILE.write_text(json.dumps(votes, indent=2), encoding="utf-8")
    waiting = [sid for sid, v in votes.items() if v == "liked"]  # liked, but not built yet
    return jsonify({"added": added, "newcomers": newcomers, "no_room": no_room, "waiting": waiting})


# ---------------------------------------------------------------------------
# Reel's Render button (renders videos in the shorts creator project)
# ---------------------------------------------------------------------------

import render  # noqa: E402


@app.get("/api/render/videos")
def render_videos():
    if not render.available():
        return jsonify({"error": f"The shorts creator isn't set up at {render.SHORTS_DIR}."}), 404
    return jsonify(render.list_videos())


@app.post("/api/render")
def render_start():
    body = request.get_json(force=True) or {}
    job, error = render.start(str(body.get("video", "")), bool(body.get("voice")))
    if error:
        return jsonify({"error": error}), 400
    return jsonify(job)


@app.get("/api/render/<jid>")
def render_status(jid):
    job = render.get(jid)
    return jsonify(job) if job else (jsonify({"error": "No such render."}), 404)


@app.get("/videos/<name>")
def rendered_video(name):
    if not re.fullmatch(r"[A-Za-z0-9_-]+\.mp4", name):
        abort(404)
    return send_from_directory(render.OUT_DIR, name)


# ---------------------------------------------------------------------------
# Saved chats (for slimes with the Memory skill)
# ---------------------------------------------------------------------------

CHATS_DIR = Path(__file__).parent / "data" / "chats"


def chat_file(slime_id):
    return CHATS_DIR / f"{re.sub(r'[^a-z0-9]', '', slime_id)}.json"


@app.get("/api/chats")
def saved_chats():
    with _lock:
        slimes = load_slimes()
    out = {}
    for s in slimes:
        f = chat_file(s["id"])
        if "memory" in active_skills(s) and f.exists():
            out[s["id"]] = json.loads(f.read_text(encoding="utf-8"))
    return jsonify(out)


@app.put("/api/chats/<slime_id>")
def save_chat(slime_id):
    with _lock:
        slime = find_slime(load_slimes(), slime_id)
        if not slime or "memory" not in active_skills(slime):
            abort(404)
        msgs = (request.get_json(force=True) or {}).get("messages", [])
        keep = [{"role": m["role"], "content": str(m.get("content", ""))[:50000],
                 **({"sources": m["sources"][:8]} if isinstance(m.get("sources"), list) else {}),
                 **({"files": m["files"][:10]} if isinstance(m.get("files"), list) else {}),
                 **({"attached": [str(n)[:100] for n in m["attached"][:5]]} if isinstance(m.get("attached"), list) else {})}
                for m in msgs[-200:] if isinstance(m, dict) and m.get("role") in ("user", "assistant")]
        CHATS_DIR.mkdir(parents=True, exist_ok=True)
        chat_file(slime_id).write_text(json.dumps(keep, indent=2), encoding="utf-8")
    return jsonify({"ok": True})


if __name__ == "__main__":
    app.run(debug=True, port=5000)
