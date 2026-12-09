"""Reel's Render button: renders videos in the shorts creator project.

Uses the shorts creator's own tools (see its make-short skill):
  1. (optional) tools/gen_voice.py --emit-ts   ElevenLabs voice + word-timed captions
  2. remotion/scripts/render-all.mjs <id>      the video  -> remotion/out/<id>.mp4
  3. (optional) tools/gen_voice.py --mux       voice onto the video -> <id>-voiced.mp4

New videos are still designed in Claude Code (open the shorts creator folder and use
/make-short); once a video exists there, it shows up here to render.
"""

import json
import os
import re
import subprocess
import sys
import threading
import time
import uuid
from pathlib import Path

from skills import SHORTS_DIR

REMOTION = SHORTS_DIR / "remotion"
OUT_DIR = REMOTION / "out"
_jobs = {}
_jobs_lock = threading.Lock()


def available():
    return (REMOTION / "node_modules").is_dir()


def has_voice_key():
    env = SHORTS_DIR / ".env"
    if not env.exists():
        return False
    return bool(re.search(r"^ELEVENLABS_API_KEY=[ \t]*[^\s#]", env.read_text(encoding="utf-8"), re.M))


def _beats_for(video_id):
    """The beats.json whose script belongs to this video (it names the composition id)."""
    for folder in ("shorts", "ai-shorts", "vox-shorts"):
        for beats in (SHORTS_DIR / folder).glob("*/beats.json"):
            for f in (beats, beats.parent / "sfx-plan.json"):
                if f.exists() and video_id in f.read_text(encoding="utf-8", errors="ignore"):
                    return beats
    return None


def _shot_dir(video_id):
    hit = next((REMOTION / "src" / "shots").glob(f"*/{video_id}.tsx"), None)
    return hit.parent if hit else None


def list_videos():
    # Refresh the list so videos made in Claude Code since last time show up.
    subprocess.run(["node", "scripts/gen-registry.mjs"], cwd=REMOTION, capture_output=True, timeout=120)
    manifest = json.loads((REMOTION / "src" / "shots.manifest.json").read_text(encoding="utf-8"))
    videos = []
    for shot in manifest:
        vid = shot["id"]
        beats = _beats_for(vid)
        done = [n for n in (f"{vid}-voiced.mp4", f"{vid}.mp4") if (OUT_DIR / n).exists()]
        videos.append({
            "id": vid,
            "seconds": shot.get("durationInSeconds"),
            "can_voice": bool(beats and _shot_dir(vid) and (_shot_dir(vid) / "vo.gen.ts").exists()),
            "rendered": done[0] if done else None,
        })
    briefs = sorted(str(p.parent.relative_to(SHORTS_DIR)).replace("\\", "/")
                    for p in (SHORTS_DIR / "slime-briefs").glob("*/script.md"))
    return {"videos": videos, "voice_key": has_voice_key(), "briefs": briefs}


def _run(job, cmd, cwd, label, base, span):
    """Run one step, turning '<id>: 42%' lines into overall progress."""
    job["step"] = label
    env = {**os.environ, "PYTHONIOENCODING": "utf-8"}
    proc = subprocess.Popen(cmd, cwd=cwd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, env=env)
    tail, buf = [], b""
    while True:
        ch = proc.stdout.read(1)
        if not ch:
            break
        if ch in (b"\r", b"\n"):
            line = buf.decode("utf-8", errors="replace").strip()
            buf = b""
            if not line:
                continue
            tail = (tail + [line])[-8:]
            m = re.search(r":\s*(\d{1,3})%", line)
            if m:
                job["progress"] = base + span * int(m.group(1)) / 100
        else:
            buf += ch
    proc.wait()
    if proc.returncode != 0:
        raise RuntimeError(f"{label} failed:\n" + "\n".join(tail))
    job["progress"] = base + span


def _work(job, video_id, voice):
    try:
        beats, shot = _beats_for(video_id), _shot_dir(video_id)
        py = sys.executable
        if voice:
            _run(job, [py, "tools/gen_voice.py", "--beats", str(beats), "--emit-ts", str(shot / "vo.gen.ts")],
                 SHORTS_DIR, "Recording the voice…", 0, 15)
        _run(job, ["node", "scripts/gen-registry.mjs"], REMOTION, "Getting ready…", job["progress"], 2)
        _run(job, ["node", "scripts/render-all.mjs", video_id, "--scale=1"], REMOTION,
             "Rendering the video…", job["progress"], 95 - job["progress"])
        name = f"{video_id}.mp4"
        if voice:
            _run(job, [py, "tools/gen_voice.py", "--beats", str(beats), "--mux", str(OUT_DIR / name)],
                 SHORTS_DIR, "Adding the voice…", job["progress"], 100 - job["progress"])
            name = f"{video_id}-voiced.mp4"
        job.update(status="done", progress=100, step="Done!", file=name)
    except Exception as e:  # report any failure to the page
        job.update(status="error", step="Failed", error=str(e)[-1500:])
    finally:
        job["finished"] = time.time()


def start(video_id, voice):
    ids = {v["id"] for v in json.loads((REMOTION / "src" / "shots.manifest.json").read_text(encoding="utf-8"))}
    if video_id not in ids:
        return None, "No such video."
    if voice and not has_voice_key():
        return None, "Add ELEVENLABS_API_KEY to the shorts creator's .env to record voices."
    if voice and not (_beats_for(video_id) and _shot_dir(video_id)):
        return None, "This video has no voice script to record."
    with _jobs_lock:
        if any(j["status"] == "running" for j in _jobs.values()):
            return None, "Reel is already rendering a video. Wait for it to finish."
        jid = uuid.uuid4().hex[:8]
        job = _jobs[jid] = {"id": jid, "video": video_id, "voice": voice, "status": "running",
                            "progress": 0, "step": "Starting…", "started": time.time()}
    threading.Thread(target=_work, args=(job, video_id, voice), daemon=True).start()
    return job, None


def get(jid):
    return _jobs.get(jid)
