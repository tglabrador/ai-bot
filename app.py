"""Slime Village: a room of AI slimes, each with its own outfit and personality.

Run:  python app.py   then open http://localhost:5000
"""

import base64
import json
import os
import re
import threading
import time
import uuid
from types import SimpleNamespace
from pathlib import Path

import anthropic
from dotenv import load_dotenv
from flask import Flask, Response, abort, jsonify, render_template, request, send_from_directory

import campaigns
import local_ai
import video_tools
from skills import HANDLERS as SKILL_HANDLERS, MAX_CHAIN, NEXT_STEP, PASS_TOOL, SKILLS, load_memories, memory_file

# Tools that run outside the village lock and can show files: (result, status, files).
SLOW_HANDLERS = {**video_tools.HANDLERS, **campaigns.HANDLERS}
RUNNING = {**video_tools.RUNNING, **campaigns.RUNNING}
HANDLERS = {**SKILL_HANDLERS, **SLOW_HANDLERS}

load_dotenv()  # reads ANTHROPIC_API_KEY from .env if present

app = Flask(__name__)
app.json.sort_keys = False  # keep options in the order written below
client = anthropic.Anthropic()
ENV_FILE = Path(__file__).parent / ".env"
_env_seen = ENV_FILE.stat().st_mtime if ENV_FILE.exists() else None


def refresh_client():
    """Pick up a key added to (or changed in) .env without restarting the app."""
    global client, _env_seen
    seen = ENV_FILE.stat().st_mtime if ENV_FILE.exists() else None
    if seen != _env_seen:
        _env_seen = seen
        load_dotenv(ENV_FILE, override=True)
        client = anthropic.Anthropic()

# Each slime uses the cheapest Claude model its skills allow (see "tier" in skills.py).
MODELS = {"haiku": ("claude-haiku-5-5", "Claude Haiku 5.5"),
          "sonnet": ("claude-sonnet-5-5", "Claude Sonnet 5.5"),
          "opus": ("claude-opus-5-5", "Claude Opus 5.5")}
TIER_ORDER = ["haiku", "sonnet", "opus"]
MAX_HISTORY = 40   # messages sent per chat; older ones in a long topic are left out
SETTINGS_FILE = Path(__file__).parent / "data" / "settings.json"
AI_MODES = ("auto", "claude", "local")   # auto = Claude, with the free local AI as backup
ENGINE = threading.local()               # which AI this request is using: "claude" or "local"


def model_for(skills):
    tier = max((SKILLS[k].get("tier", "sonnet") for k in skills), key=TIER_ORDER.index, default="haiku")
    if tier == "haiku" and any(SKILLS[k].get("tools") for k in skills):
        tier = "sonnet"   # Claude's web search and code running need Sonnet or Opus
    return MODELS[tier]


# After Claude hits a limit, skip straight to the backup for a while instead of waiting
# on Claude to fail again for every message.
CLAUDE_REST = {"until": 0.0, "why": ""}


def rest_claude(seconds, why):
    CLAUDE_REST["until"] = time.time() + seconds
    CLAUDE_REST["why"] = why


def claude_resting():
    """Seconds left of Claude's rest (0 = try Claude)."""
    return max(0, int(CLAUDE_REST["until"] - time.time()))


def retry_after(e, default):
    try:
        return max(5, min(3600, int(float(e.response.headers.get("retry-after", default)))))
    except (AttributeError, TypeError, ValueError):
        return default


def load_settings():
    data = json.loads(SETTINGS_FILE.read_text(encoding="utf-8")) if SETTINGS_FILE.exists() else {}
    return {"ai": data.get("ai") if data.get("ai") in AI_MODES else "auto"}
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


# Rooms are departments: slimes that work together share a room.
FLOORS = {"wood": "Wood", "tile": "Grey tiles", "carpet": "Blue carpet", "studio": "Studio",
          "green": "Green carpet", "marble": "Marble"}
ROOM_ICONS = ["👑", "🎬", "📚", "💻", "✂️", "📤", "🎨", "📈", "✍️", "🧪", "💼", "🎧", "📦", "☕"]
ROOM_PRESETS = {
    "boss": {"name": "Boss Office", "icon": "👑", "floor": "wood"},
    "editing": {"name": "Editing & Uploading", "icon": "✂️", "floor": "marble"},
    "campaigns": {"name": "Campaign Desk", "icon": "💼", "floor": "green"},
    "studio": {"name": "Video Studio", "icon": "🎬", "floor": "studio"},
    "research": {"name": "Research Library", "icon": "📚", "floor": "carpet"},
    "tech": {"name": "Tech Room", "icon": "💻", "floor": "tile"},
}
# Which preset room each skill belongs in, so related slimes end up together.
SKILL_ROOM = {"chief": "boss", "writer": "studio", "shorts": "studio", "trends": "studio",
              "captions": "studio", "covers": "studio", "researcher": "research", "reader": "research",
              "memory": "research", "coder": "tech",
              "editor": "editing", "uploader": "editing", "campaigns": "campaigns"}
ROLE_ROOM = [("code", "tech"), ("research", "research"), ("read", "research"), ("memory", "research"),
             ("video", "studio"), ("edit", "studio"), ("caption", "studio"), ("trend", "studio"),
             ("cover", "studio"), ("writ", "studio"), ("chief", "boss"), ("boss", "boss"), ("help", "boss")]


# ---------------------------------------------------------------------------
# Saving the village (a JSON file in data/: slimes and rooms)
# ---------------------------------------------------------------------------

def read_file():
    return json.loads(DATA_FILE.read_text(encoding="utf-8")) if DATA_FILE.exists() else {}


def write_file(slimes, rooms):
    DATA_FILE.parent.mkdir(exist_ok=True)
    DATA_FILE.write_text(json.dumps({"slimes": slimes, "rooms": rooms}, indent=2), encoding="utf-8")


def clean_room(raw, room_id=None):
    return {
        "id": room_id or uuid.uuid4().hex[:6],
        "name": (str(raw.get("name") or "").strip() or "New room")[:30],
        "icon": raw.get("icon") if raw.get("icon") in ROOM_ICONS else "💼",
        "floor": raw.get("floor") if raw.get("floor") in FLOORS else "wood",
    }


def load_rooms():
    raw = read_file()
    if "rooms" not in raw:  # first time: the four starter departments
        return [clean_room(v, k) for k, v in ROOM_PRESETS.items()]
    rooms = [clean_room(r, r.get("id")) for r in raw["rooms"] if isinstance(r, dict)]
    return rooms or [clean_room(ROOM_PRESETS["boss"], "boss")]


def save_rooms(rooms):
    write_file(load_slimes(), rooms)


def preset_room(rooms, preset_id):
    """The room for a preset department: by id, or a room the user made with the same name."""
    name = ROOM_PRESETS[preset_id]["name"].lower()
    return next((r["id"] for r in rooms if r["id"] == preset_id), None) or \
        next((r["id"] for r in rooms if r["name"].lower() == name), None)


def ensure_room(rooms, preset_id):
    """Return a room id for a preset department, creating the room if it's missing."""
    found = preset_room(rooms, preset_id)
    if found:
        return found
    rooms.append(clean_room(ROOM_PRESETS[preset_id], preset_id))
    return preset_id


def default_room(raw, rooms):
    ids = {r["id"] for r in rooms}
    for k in raw.get("skills") or []:
        found = SKILL_ROOM.get(k) and preset_room(rooms, SKILL_ROOM[k])
        if found:
            return found
    role = str(raw.get("role") or "").lower()
    for word, room in ROLE_ROOM:
        if word in role and room in ids:
            return room
    return rooms[0]["id"]


def clean_slime(raw, slime_id=None, rooms=None):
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
    rooms = rooms or load_rooms()
    room = raw.get("room")
    slime["room"] = room if any(r["id"] == room for r in rooms) else default_room(slime, rooms)
    slime["awake"] = raw.get("awake") is not False   # idle slimes sleep at their desk
    return slime


def load_slimes():
    raw = read_file()
    rooms = load_rooms()
    if "slimes" not in raw:
        slimes = [clean_slime(s, rooms=rooms) for s in DEFAULT_SLIMES]
        write_file(slimes, rooms)
        return slimes
    # Cleaning on load also fills in fields that older saves don't have yet.
    saved = raw["slimes"]
    for s in saved:
        if "skills" not in s and "research" in str(s.get("role", "")).lower():
            s["skills"] = ["researcher"]
    slimes = [clean_slime(s, s.get("id"), rooms) for s in saved]
    if "rooms" not in raw:  # older save: write the starter rooms and everyone's room once
        write_file(slimes, rooms)
    return slimes


def save_slimes(slimes):
    write_file(slimes, load_rooms())


def find_slime(slimes, slime_id):
    return next((s for s in slimes if s["id"] == slime_id), None)


def teammates(slime, everyone=None):
    """Slimes connected to this one: same room, or next in its line of work. Asleep ones included."""
    everyone = everyone if everyone is not None else load_slimes()
    mine = active_skills(slime)
    nxt = {k for s in mine for k in NEXT_STEP.get(s, [])}
    team = []
    for s in everyone:
        if s["id"] == slime["id"]:
            continue
        theirs = set(active_skills(s))
        is_next = bool(theirs & nxt)
        if is_next or s["room"] == slime["room"]:
            team.append((s, is_next))
    return team


def teamwork_prompt(slime, chain_names):
    team = teammates(slime)
    awake = [(s, n) for s, n in team if s["awake"] and s["name"] not in chain_names]
    if not awake:
        return ""
    lines = "\n".join(f"- {s['name']}: {s['role'] or 'villager'}"
                      + (f" ({', '.join(SKILLS[k]['label'] for k in active_skills(s))})" if active_skills(s) else "")
                      + (" <- usually gets your work next" if n else "") for s, n in awake)
    asleep = [s["name"] for s, _ in team if not s["awake"]]
    before = f" This job was passed along by: {' -> '.join(chain_names[:-1])}." if len(chain_names) > 1 else ""
    return (
        "\n\nTeamwork: you work with connected slimes, and good work gets passed along like a relay."
        f"{before} Your teammates who are awake:\n{lines}\n"
        + (f"Asleep (can't take work): {', '.join(asleep)}.\n" if asleep else "")
        + "Do your own part first. If the user's goal needs more than your part (for example research "
        "that should become a post or a video, a script that needs captions or a cover, a video that "
        "needs editing or an upload kit), pass your finished work to the right teammate with "
        "pass_to_slime, giving them everything they need and the end goal; they may pass it further. "
        "When it comes back, give the user the final result and say briefly who did what. For a "
        "simple question your part answers fully, just answer, and offer to pass it on."
    )


def system_prompt(slime, chain_names=None, relay=True):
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
        + (teamwork_prompt(slime, chain_names or [slime["name"]]) if relay else
           "\n\nThe Chief gave you this task and is coordinating the team: do only your own part.")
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
        everyone = [s for s in load_slimes() if s["id"] != slime["id"]]
        others = [s for s in everyone if s["awake"]]
        roster = "\n".join(
            f"- {s['name']}: {s['role'] or 'villager'}"
            + (f" (skills: {', '.join(SKILLS[k]['label'] for k in active_skills(s))})" if active_skills(s) else "")
            for s in others) or "- (nobody else is awake right now)"
        asleep = [s["name"] for s in everyone if not s["awake"]]
        if asleep:
            roster += ("\nAsleep (idle, so you can't ask them; the user can wake them with the Working "
                       "button): " + ", ".join(asleep))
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
        slimes, rooms = load_slimes(), load_rooms()
    personalities = {k: {"label": v["label"], "blurb": v["blurb"]} for k, v in PERSONALITIES.items()}
    return jsonify({
        "slimes": slimes,
        "rooms": rooms,
        "floors": FLOORS,
        "room_icons": ROOM_ICONS,
        "options": {"colors": COLORS, "ears": EARS, "wings": WINGS, "patterns": PATTERNS,
                    "hats": HATS, "outfits": OUTFITS, "glasses": GLASSES, "personalities": personalities,
                    "skills": {k: {"label": SKILLS[k]["label"], "icon": SKILLS[k]["icon"],
                                   "blurb": SKILLS[k]["blurb"]} for k in added_skills()}},
    })


@app.post("/api/slimes")
def create_slime():
    with _lock:
        slimes = load_slimes()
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


@app.post("/api/rooms")
def create_room():
    with _lock:
        rooms = load_rooms()
        room = clean_room(request.get_json(force=True) or {})
        rooms.append(room)
        save_rooms(rooms)
    return jsonify(room)


@app.put("/api/rooms/<room_id>")
def update_room(room_id):
    with _lock:
        rooms = load_rooms()
        i = next((i for i, r in enumerate(rooms) if r["id"] == room_id), None)
        if i is None:
            return jsonify({"error": "No such room."}), 404
        rooms[i] = clean_room(request.get_json(force=True) or {}, room_id)
        save_rooms(rooms)
    return jsonify(rooms[i])


@app.delete("/api/rooms/<room_id>")
def delete_room(room_id):
    with _lock:
        rooms = load_rooms()
        if any(s["room"] == room_id for s in load_slimes()):
            return jsonify({"error": "Move this room's slimes to another room first."}), 400
        if len(rooms) <= 1:
            return jsonify({"error": "The office needs at least one room."}), 400
        save_rooms([r for r in rooms if r["id"] != room_id])
    return jsonify({"ok": True})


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
    messages = messages[-MAX_HISTORY:]
    while messages and messages[0]["role"] != "user":
        messages.pop(0)

    refresh_client()

    mode = load_settings()["ai"]

    def run(engine, sources, files, sent):
        ENGINE.name = engine
        label = (f"Free local AI ({local_ai.LOCAL_MODEL})" if engine == "local"
                 else model_for(active_skills(slime))[1])
        yield control({"engine": label})
        for kind, value in run_slime(slime, messages, sources, files):
            if kind == "text":
                sent.append(value)
                yield value
            else:
                yield control(value if kind == "event" else {"status": value})

    def generate():
        sources, files, sent = {}, [], []
        claude_problem = None
        resting = claude_resting() if mode == "auto" else 0
        if resting:
            claude_problem = CLAUDE_REST["why"]
        elif mode != "local":
            try:
                yield from run("claude", sources, files, sent)
            except (anthropic.AuthenticationError, TypeError):
                # TypeError = no key set at all; AuthenticationError = key is wrong.
                claude_problem = ("No Claude key yet. Paste your key after ANTHROPIC_API_KEY= in the .env file "
                                  "in the Slime Village folder, save it, and send your message again.")
            except anthropic.RateLimitError as e:
                claude_problem = "Claude hit its usage limit for now."
                rest_claude(retry_after(e, 60), claude_problem)
            except anthropic.APIStatusError as e:
                if "credit" in str(e.message).lower():
                    claude_problem = "Claude's account is out of credits."
                    rest_claude(600, claude_problem)   # check again in 10 minutes, in case credits were added
                elif e.status_code in (500, 502, 503, 504, 529):
                    claude_problem = "Claude is overloaded right now."
                    rest_claude(retry_after(e, 60), claude_problem)
                else:
                    claude_problem = f"The Claude API returned {e.status_code}: {e.message}"
            except anthropic.APIConnectionError:
                claude_problem = "Could not reach Claude. Check your internet connection."
                rest_claude(30, claude_problem)
        if mode == "local" or (claude_problem and mode == "auto" and not sent):
            local = local_ai.ensure_running()   # starts Ollama if it's installed but off
            if local["ready"]:
                if claude_problem:
                    why = claude_problem.split(".")[0]
                    yield control({"status": f"{why}, so the free local AI is answering"[:120]})
                try:
                    yield from run("local", sources, files, sent)
                    claude_problem = None
                except local_ai.LocalError as e:
                    claude_problem = f"The free local AI had a problem: {e}"
            else:
                hint = ("The free local AI couldn't be started. Open Ollama from the Start menu and make sure "
                        f"the {local_ai.LOCAL_MODEL} model is downloaded.")
                claude_problem = f"{claude_problem} {hint}" if claude_problem else hint
        if claude_problem:
            yield "\n\n[Error] " + claude_problem if sent else "[Error] " + claude_problem
            return
        if sources:
            yield control({"sources": [{"url": u, "title": t} for u, t in list(sources.items())[:8]]})
        if files:
            yield control({"files": files})

    return Response(generate(), mimetype="text/plain; charset=utf-8")


@app.get("/api/ai")
def ai_status():
    refresh_client()
    return jsonify({**load_settings(), "local": local_ai.status(),
                    "claude_key": bool(os.environ.get("ANTHROPIC_API_KEY", "").strip()),
                    "claude_resting": claude_resting(), "claude_rest_why": CLAUDE_REST["why"]})


@app.put("/api/ai")
def set_ai():
    mode = (request.get_json(force=True) or {}).get("ai")
    if mode not in AI_MODES:
        return jsonify({"error": "Unknown mode."}), 400
    SETTINGS_FILE.parent.mkdir(exist_ok=True)
    SETTINGS_FILE.write_text(json.dumps({"ai": mode}, indent=2), encoding="utf-8")
    return ai_status()


def run_slime(slime, messages, sources, files, chain=None, relay=True):
    """One slime's turn: stream text, run its tools, repeat until it's done.

    Yields ("text", str), ("status", str) and ("event", dict) for hand-offs. Web sources
    and made files are added to `sources` and `files`. `chain` is who passed this job
    along so far (names, this slime last); `relay` says whether it may pass work on.
    """
    chain = chain or [slime["name"]]
    top = len(chain) == 1 and relay
    skills = [k for k in active_skills(slime) if top or k != "chief"]
    server_tools = [t for k in skills for t in SKILLS[k].get("tools", [])]
    client_tools = [t for k in skills for t in SKILLS[k].get("client_tools", [])]
    can_pass = relay and "chief" not in skills and len(chain) < MAX_CHAIN and any(
        s["awake"] and s["name"] not in chain for s, _ in teammates(slime))
    if can_pass:
        client_tools.append(PASS_TOOL)
    effort = "medium" if any(SKILLS[k].get("effort") == "medium" for k in skills) else "low"
    system = system_prompt(slime, chain, relay or top)
    if getattr(ENGINE, "name", "claude") == "local":
        return (yield from run_local(slime, messages, sources, files, chain, system, client_tools))
    model = model_for(skills)[0]
    # Haiku has no server-side refusal fallback; the others retry on a fallback model if Claude declines.
    fallback = {} if model == MODELS["haiku"][0] else {"betas": ["server-side-fallback-2026-07-01"],
                                                        "fallbacks": "default"}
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
            model=model,
            max_tokens=64000,
            # Prompt caching: the slime's instructions, then the chat so far, are reused at a
            # fraction of the price on the next message (and the next tool round).
            system=[{"type": "text", "text": system, "cache_control": {"type": "ephemeral"}}],
            cache_control={"type": "ephemeral"},
            messages=convo,
            output_config={"effort": effort},
            **fallback,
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
            result = yield from run_client_tool(slime, block, sources, files, chain)
            results.append({"type": "tool_result", "tool_use_id": block.id, "content": result[:20000]})
        convo.append({"role": "user", "content": results})

    yield "text", "\n\n(I had to stop there, that job took too many steps.)"


LOCAL_NOTE = (
    "\n\nRight now you are running on the free backup AI on the user's own computer, not on Claude. "
    "In this mode you can't search the web, open web pages, run code or read attached files, even if "
    "your skills above mention it: if the user needs that, say so in one line and suggest trying again "
    "when Claude is available. Use your other tools normally. Answer directly: no planning or thinking out "
    "loud, no repeating yourself. Keep it to a few sentences unless the user asks for more."
)


def plain_text(content):
    if isinstance(content, str):
        return content
    parts = [b.get("text", "") for b in content if isinstance(b, dict) and b.get("type") == "text"]
    if any(isinstance(b, dict) and b.get("type") in ("image", "document") for b in content):
        parts.insert(0, "[The user attached a file, which the backup AI can't read.]")
    return "\n".join(parts)


def run_local(slime, messages, sources, files, chain, system, client_tools):
    """The same turn as run_slime, on the free local AI (Ollama) with the slime's own tools."""
    tools = [local_ai.ollama_tool(t) for t in client_tools]
    convo = [{"role": m["role"], "content": plain_text(m["content"])} for m in messages]
    wrote = False
    for _ in range(8):  # safety cap on tool rounds
        stream = local_ai.chat_stream(system + LOCAL_NOTE, convo, tools)
        first = True
        try:
            while True:
                piece = next(stream)
                if first and wrote:
                    yield "text", "\n\n"
                first, wrote = False, True
                yield "text", piece
        except StopIteration as done:
            text, calls = done.value
        if not calls:
            return
        convo.append({"role": "assistant", "content": text, "tool_calls": calls})
        for i, call in enumerate(calls):
            fn = call.get("function") or {}
            args = fn.get("arguments") or {}
            if isinstance(args, str):
                try:
                    args = json.loads(args)
                except json.JSONDecodeError:
                    args = {}
            block = SimpleNamespace(name=fn.get("name", ""), input=args if isinstance(args, dict) else {},
                                    id=f"local{i}")
            result = yield from run_client_tool(slime, block, sources, files, chain)
            convo.append({"role": "tool", "content": str(result)[:8000], "tool_name": block.name})
    yield "text", "\n\n(I had to stop there, that job took too many steps.)"



    """Let another slime do a task; its progress and hand-offs show live. Returns its answer."""
    yield "event", {"handoff": {"from": slime["name"], "to": helper["name"]}}
    answer = []
    for kind, value in run_slime(helper, [{"role": "user", "content": task}], sources, files,
                                 chain + [helper["name"]], relay):
        if kind == "text":
            answer.append(value)
        elif kind == "event":
            yield kind, value
        else:
            yield "status", (value if " · " in value else f"{helper['name']} · {value}")[:120]
    yield "event", {"returned": {"from": helper["name"], "to": slime["name"]}}
    return "".join(answer).strip() or f"{helper['name']} had no answer."


def run_client_tool(slime, block, sources, files, chain=None):
    """Run one of this app's own tools. A generator, so a helper slime's progress shows live."""
    data = block.input if isinstance(block.input, dict) else {}
    chain = chain or [slime["name"]]
    if block.name in ("ask_slime", "pass_to_slime"):
        name = str(data.get("slime_name", "")).strip()
        if block.name == "ask_slime":
            task = str(data.get("task", "")).strip()
        else:
            work, step = str(data.get("work", "")).strip(), str(data.get("next_step", "")).strip()
            task = (f"{slime['name']} ({slime['role'] or 'villager'}) passed you this work.\n\n"
                    f"What to do: {step}\n\nThe work:\n{work}") if work else ""
        with _lock:
            everyone = load_slimes()
            helper = next((s for s in everyone
                           if s["name"].lower() == name.lower() and s["id"] != slime["id"]), None)
            team = {s["id"] for s, _ in teammates(slime, everyone)}
        if not helper or not task:
            return f"No villager called {name!r}. Use an exact name from the list."
        if block.name == "pass_to_slime" and helper["id"] not in team:
            return f"{helper['name']} isn't one of your teammates. Pass it to someone on your list."
        if helper["name"] in chain:
            return f"{helper['name']} already worked on this job. Pass it to someone new, or finish it yourself."
        if not helper["awake"]:
            return (f"{helper['name']} is asleep (idle). Do it without them, or tell the user they can "
                    f"wake {helper['name']} with the Working button.")
        verb = "Asking" if block.name == "ask_slime" else "Passing to"
        yield "status", f"{verb} {helper['name']}: {task if verb == 'Asking' else step}"[:120]
        return (yield from run_helper(slime, helper, task, sources, files, chain,
                                      relay=block.name == "pass_to_slime"))
    handler = HANDLERS.get(block.name)
    if not handler:
        return f"Unknown tool {block.name}."
    if block.name in RUNNING:
        yield "status", RUNNING[block.name]
    if block.name in SLOW_HANDLERS:   # slow work (ffmpeg, websites): don't hold the village lock
        result, status, made = handler(slime, data)
        files.extend(made)
    else:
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
        slimes, rooms = load_slimes(), load_rooms()
        newcomers = []
        for key, sk in SKILLS.items():
            if sk["suggestion"] not in added or not sk.get("slime"):
                continue
            room = ensure_room(rooms, SKILL_ROOM[key]) if key in SKILL_ROOM else rooms[0]["id"]
            slime = clean_slime({**sk["slime"], "skills": [key], "room": room}, rooms=rooms)
            slimes.append(slime)
            newcomers.append(slime["name"])
        write_file(slimes, rooms)
        for sid in added:
            votes[sid] = "added"
        VOTES_FILE.parent.mkdir(exist_ok=True)
        VOTES_FILE.write_text(json.dumps(votes, indent=2), encoding="utf-8")
    waiting = [sid for sid, v in votes.items() if v == "liked"]  # liked, but not built yet
    return jsonify({"added": added, "newcomers": newcomers, "no_room": [], "waiting": waiting})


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


@app.get("/edits/<name>")
def edited_file(name):
    if not re.fullmatch(video_tools.SAFE_NAME, name):
        abort(404)
    return send_from_directory(video_tools.EDIT_DIR, name)


@app.get("/videos/<name>")
def rendered_video(name):
    if not re.fullmatch(r"[A-Za-z0-9_-]+\.mp4", name):
        abort(404)
    return send_from_directory(render.OUT_DIR, name)


# ---------------------------------------------------------------------------
# Saved chats: every slime keeps its chats as topics (one conversation each)
# ---------------------------------------------------------------------------

CHATS_DIR = Path(__file__).parent / "data" / "chats"


def chat_file(slime_id):
    return CHATS_DIR / f"{re.sub(r'[^a-z0-9]', '', slime_id)}.json"


def read_topics(slime_id):
    f = chat_file(slime_id)
    if not f.exists():
        return None
    data = json.loads(f.read_text(encoding="utf-8"))
    if isinstance(data, list):  # older saves: one plain list of messages
        data = {"current": "t1", "topics": [{"id": "t1", "title": "Chat", "updated": 0, "messages": data}]}
    return data


def clean_messages(msgs):
    return [{"role": m["role"], "content": str(m.get("content", ""))[:50000],
             **({"sources": m["sources"][:8]} if isinstance(m.get("sources"), list) else {}),
             **({"files": m["files"][:10]} if isinstance(m.get("files"), list) else {}),
             **({"relay": [str(n)[:30] for n in m["relay"][:12]]} if isinstance(m.get("relay"), list) else {}),
             **({"engine": str(m["engine"])[:60]} if m.get("engine") else {}),
             **({"attached": [str(n)[:100] for n in m["attached"][:5]]} if isinstance(m.get("attached"), list) else {})}
            for m in msgs[-200:] if isinstance(m, dict) and m.get("role") in ("user", "assistant")]


@app.get("/api/chats")
def saved_chats():
    with _lock:
        slimes = load_slimes()
    out = {}
    for s in slimes:
        data = read_topics(s["id"])
        if data:
            out[s["id"]] = data
    return jsonify(out)


@app.put("/api/chats/<slime_id>")
def save_chat(slime_id):
    with _lock:
        slime = find_slime(load_slimes(), slime_id)
        if not slime:
            abort(404)
        body = request.get_json(force=True) or {}
        topics = []
        for t in (body.get("topics") or [])[:60]:
            if not isinstance(t, dict):
                continue
            msgs = clean_messages(t.get("messages") or [])
            if not msgs:
                continue  # empty topics aren't worth keeping
            topics.append({"id": re.sub(r"[^A-Za-z0-9]", "", str(t.get("id", "")))[:20] or uuid.uuid4().hex[:8],
                           "title": (str(t.get("title") or "").strip() or "Chat")[:60],
                           "updated": int(t.get("updated") or 0) if str(t.get("updated") or 0).isdigit() else 0,
                           "messages": msgs})
        CHATS_DIR.mkdir(parents=True, exist_ok=True)
        current = str(body.get("current") or "")
        chat_file(slime_id).write_text(json.dumps({"current": current, "topics": topics}, indent=2),
                                       encoding="utf-8")
    return jsonify({"ok": True})


if __name__ == "__main__":
    if os.environ.get("WERKZEUG_RUN_MAIN") == "true":   # the reloader's worker, so it runs once
        threading.Thread(target=local_ai.ensure_running, daemon=True).start()
    app.run(debug=True, port=5000)
