"""Slime Village: a room of AI slimes, each with its own outfit and personality.

Run:  python app.py   then open http://localhost:5000
"""

import json
import threading
import uuid
from pathlib import Path

import anthropic
from dotenv import load_dotenv
from flask import Flask, Response, jsonify, render_template, request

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
     "pattern": "belly", "hat": "none", "outfit": "labcoat", "glasses": "round", "personality": "professor"},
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
    return slime


def load_slimes():
    if not DATA_FILE.exists():
        slimes = [clean_slime(s) for s in DEFAULT_SLIMES]
        save_slimes(slimes)
        return slimes
    # Cleaning on load also fills in fields that older saves don't have yet.
    saved = json.loads(DATA_FILE.read_text(encoding="utf-8"))["slimes"]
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
    )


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
                    "hats": HATS, "outfits": OUTFITS, "glasses": GLASSES, "personalities": personalities},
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
    return jsonify({"ok": True})


@app.post("/api/chat/<slime_id>")
def chat(slime_id):
    with _lock:
        slime = find_slime(load_slimes(), slime_id)
    if not slime:
        return Response("[Error] That slime has left the village.", status=404)

    # The browser keeps each slime's conversation and sends all of it each time.
    history = (request.get_json(force=True) or {}).get("messages", [])
    messages = [
        {"role": m["role"], "content": str(m["content"])}
        for m in history
        if m.get("role") in ("user", "assistant") and m.get("content")
    ]
    if not messages or messages[-1]["role"] != "user":
        return Response("Send a message first.", status=400)

    def generate():
        try:
            with client.beta.messages.stream(
                model=MODEL,
                max_tokens=64000,
                system=system_prompt(slime),
                messages=messages,
                output_config={"effort": "low"},  # chat: fast and cheap
                # If Claude declines for safety reasons, retry on a fallback model.
                betas=["server-side-fallback-2026-07-01"],
                fallbacks="default",
            ) as stream:
                for text in stream.text_stream:
                    yield text
                if stream.get_final_message().stop_reason == "refusal":
                    yield "\n\n(Sorry, I can't help with that one.)"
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


if __name__ == "__main__":
    app.run(debug=True, port=5000)
