"""Video tools for the Editing & Uploading room, run on this computer with ffmpeg.

Videos come from three folders inside the shorts creator project:
- my-videos/        videos and music files you drop in yourself
- remotion/out/     videos Reel rendered
- edits/            what the Video Editor made (served at /edits/<name>)
Upload kits (video + captions + checklist) go to ready-to-post/<name>/.

Each tool handler returns (result text for Claude, status line, files to show in the chat).
"""

import json
import re
import shutil
import subprocess
from pathlib import Path

from skills import SHORTS_DIR

MY_DIR = SHORTS_DIR / "my-videos"
RENDER_DIR = SHORTS_DIR / "remotion" / "out"
EDIT_DIR = SHORTS_DIR / "edits"
KIT_DIR = SHORTS_DIR / "ready-to-post"
VIDEO_EXT = (".mp4", ".mov", ".webm", ".mkv", ".m4v")
AUDIO_EXT = (".mp3", ".wav", ".m4a", ".aac", ".ogg")
SAFE_NAME = r"[A-Za-z0-9_.-]+\.(mp4|png)"

FFMPEG, FFPROBE = shutil.which("ffmpeg"), shutil.which("ffprobe")

# Guidelines, not hard rules: platforms change these. Seconds.
PLATFORMS = {
    "TikTok": {"max_s": 600, "upload": "https://www.tiktok.com/upload"},
    "YouTube Shorts": {"max_s": 180, "upload": "https://studio.youtube.com"},
    "Facebook Reels": {"max_s": 90, "upload": "https://business.facebook.com"},
}


class VideoError(Exception):
    pass


def _need_ffmpeg():
    if not (FFMPEG and FFPROBE):
        raise VideoError("ffmpeg isn't installed on this computer. The user can install it with: "
                         "winget install Gyan.FFmpeg (then restart Slime Village).")


def _media_files(folder, exts):
    return sorted((p for p in folder.glob("*") if p.suffix.lower() in exts), key=lambda p: p.name.lower()) \
        if folder.is_dir() else []


def find_file(name, exts=VIDEO_EXT):
    name = Path(str(name or "")).name
    for folder in (EDIT_DIR, MY_DIR, RENDER_DIR):
        p = folder / name
        if name and p.is_file() and p.suffix.lower() in exts:
            return p
    raise VideoError(f"No file called {name!r}. Use list_videos to see the exact names.")


def probe(path):
    out = subprocess.run([FFPROBE, "-v", "error", "-show_entries",
                          "format=duration,size:stream=codec_type,width,height,r_frame_rate",
                          "-of", "json", str(path)], capture_output=True, text=True, timeout=60)
    info = json.loads(out.stdout or "{}")
    streams = info.get("streams", [])
    video = next((s for s in streams if s.get("codec_type") == "video"), {})
    fps = video.get("r_frame_rate", "0/1").split("/")
    return {
        "seconds": round(float(info.get("format", {}).get("duration", 0) or 0), 2),
        "mb": round(int(info.get("format", {}).get("size", 0) or 0) / 1e6, 1),
        "width": video.get("width", 0), "height": video.get("height", 0),
        "fps": round(int(fps[0]) / max(1, int(fps[1] or 1)), 1) if fps[0].isdigit() else 0,
        "audio": any(s.get("codec_type") == "audio" for s in streams),
    }


def _out_name(new_name, ext):
    base = re.sub(r"[^A-Za-z0-9_-]+", "-", Path(str(new_name or "")).stem).strip("-")[:60] or "edit"
    EDIT_DIR.mkdir(parents=True, exist_ok=True)
    name, n = f"{base}{ext}", 2
    while (EDIT_DIR / name).exists():
        name, n = f"{base}-{n}{ext}", n + 1
    return EDIT_DIR / name


def _ffmpeg(args, timeout=900):
    run = subprocess.run([FFMPEG, "-hide_banner", "-loglevel", "error", "-y", *args],
                         capture_output=True, text=True, timeout=timeout)
    if run.returncode:
        raise VideoError("ffmpeg failed: " + (run.stderr.strip().splitlines() or ["unknown error"])[-1][:300])


ENCODE = ["-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p",
          "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart"]
VERTICAL = {
    "crop": "scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,setsar=1",
    "pad": "scale=1080:1920:force_original_aspect_ratio=decrease,pad=1080:1920:(ow-iw)/2:(oh-ih)/2,setsar=1",
}


def _num(data, key, default, lo, hi):
    try:
        v = float(data.get(key, default) if data.get(key) is not None else default)
    except (TypeError, ValueError):
        v = default
    return min(hi, max(lo, v))


def _video_file(path):
    return {"url": f"/edits/{path.name}", "name": path.name, "video": True}


def _describe(path, info):
    return (f"{path.name}: {info['seconds']}s, {info['width']}x{info['height']}, {info['fps']} fps, "
            f"{info['mb']} MB, {'with' if info['audio'] else 'no'} sound")


# ---------------------------------------------------------------- tool handlers

def run_list_videos(slime, data):
    _need_ffmpeg()
    lines = []
    for label, folder in (("Your videos (my-videos)", MY_DIR), ("Rendered by Reel", RENDER_DIR),
                          ("Edits", EDIT_DIR)):
        vids = _media_files(folder, VIDEO_EXT)
        lines.append(f"{label}:")
        lines += [f"- {_describe(p, probe(p))}" for p in vids] or ["- (none)"]
    music = _media_files(MY_DIR, AUDIO_EXT)
    lines.append("Music in my-videos: " + (", ".join(p.name for p in music) or "(none)"))
    lines.append(f"(The user can drop their own videos and music into {MY_DIR}.)")
    MY_DIR.mkdir(parents=True, exist_ok=True)
    return "\n".join(lines), "Looked through the videos", []


def run_edit_video(slime, data):
    _need_ffmpeg()
    src = find_file(data.get("source"))
    info = probe(src)
    start = _num(data, "start", 0, 0, info["seconds"])
    end = _num(data, "end", info["seconds"], start + 0.5, info["seconds"]) if data.get("end") else info["seconds"]
    if end - start < 0.5:
        raise VideoError("That cut is shorter than half a second.")
    speed = _num(data, "speed", 1, 0.5, 2)
    volume = _num(data, "volume", 1, 0, 2)
    dur = (end - start) / speed
    vf, af = [], []
    if speed != 1:
        vf.append(f"setpts=PTS/{speed}")
        af.append(f"atempo={speed}")
    fit = data.get("vertical")
    if fit in VERTICAL:
        vf.append(VERTICAL[fit])
    if data.get("fade"):
        f = min(0.5, dur / 4)
        vf += [f"fade=t=in:st=0:d={f}", f"fade=t=out:st={dur - f:.2f}:d={f}"]
        af += [f"afade=t=in:st=0:d={f}", f"afade=t=out:st={dur - f:.2f}:d={f}"]
    if volume != 1:
        af.append(f"volume={volume}")
    out = _out_name(data.get("new_name") or src.stem + "-edit", ".mp4")
    args = ["-ss", f"{start}", "-to", f"{end}", "-i", str(src)]
    if vf:
        args += ["-vf", ",".join(vf)]
    if data.get("mute") or not info["audio"]:
        args += ["-an"]
    elif af:
        args += ["-af", ",".join(af)]
    args += ["-crf", "28" if data.get("smaller_file") else "20", *ENCODE, str(out)]
    _ffmpeg(args)
    return f"Made {_describe(out, probe(out))}", f"Edited: {out.name}", [_video_file(out)]


def run_add_music(slime, data):
    _need_ffmpeg()
    src = find_file(data.get("source"))
    music = find_file(data.get("music"), AUDIO_EXT)
    info = probe(src)
    mv = _num(data, "music_volume", 0.25, 0, 1.5)
    out = _out_name(data.get("new_name") or src.stem + "-music", ".mp4")
    fade = f"afade=t=out:st={max(0, info['seconds'] - 1.5):.2f}:d=1.5"
    if info["audio"] and data.get("keep_original_sound", True):
        mix = f"[1:a]volume={mv},{fade}[m];[0:a][m]amix=inputs=2:duration=first:normalize=0[a]"
    else:
        mix = f"[1:a]volume={mv},{fade}[a]"
    _ffmpeg(["-i", str(src), "-stream_loop", "-1", "-i", str(music), "-filter_complex", mix,
             "-map", "0:v", "-map", "[a]", "-t", f"{info['seconds']}", "-c:v", "copy",
             "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", str(out)])
    return f"Made {_describe(out, probe(out))}", f"Added music: {out.name}", [_video_file(out)]


def run_join_videos(slime, data):
    _need_ffmpeg()
    names = data.get("sources") if isinstance(data.get("sources"), list) else []
    if not 2 <= len(names) <= 10:
        raise VideoError("Give 2 to 10 videos to join, in order.")
    srcs = [find_file(n) for n in names]
    infos = [probe(p) for p in srcs]
    fit = VERTICAL.get(data.get("vertical"), VERTICAL["pad"])
    args, parts, extra = [], [], len(srcs)
    for p in srcs:
        args += ["-i", str(p)]
    chains = []
    for i, info in enumerate(infos):
        chains.append(f"[{i}:v]{fit},fps=30,format=yuv420p[v{i}]")
        if info["audio"]:
            chains.append(f"[{i}:a]aresample=48000,aformat=channel_layouts=stereo[a{i}]")
            parts.append(f"[v{i}][a{i}]")
        else:  # silent clip: add silence so the clips line up
            args += ["-f", "lavfi", "-t", f"{info['seconds']}", "-i", "anullsrc=r=48000:cl=stereo"]
            parts.append(f"[v{i}][{extra}:a]")
            extra += 1
    chains.append("".join(parts) + f"concat=n={len(srcs)}:v=1:a=1[v][a]")
    out = _out_name(data.get("new_name") or "joined", ".mp4")
    _ffmpeg([*args, "-filter_complex", ";".join(chains), "-map", "[v]", "-map", "[a]",
             "-crf", "20", *ENCODE, str(out)])
    return f"Made {_describe(out, probe(out))}", f"Joined {len(srcs)} clips: {out.name}", [_video_file(out)]


def run_grab_frame(slime, data):
    _need_ffmpeg()
    src = find_file(data.get("source"))
    at = _num(data, "at_seconds", 0, 0, max(0, probe(src)["seconds"] - 0.05))
    out = _out_name(data.get("new_name") or f"{src.stem}-frame", ".png")
    _ffmpeg(["-ss", f"{at}", "-i", str(src), "-frames:v", "1", str(out)], timeout=120)
    return f"Saved the frame at {at}s as {out.name}.", f"Grabbed a frame: {out.name}", \
        [{"url": f"/edits/{out.name}", "name": out.name, "image": True}]


def platform_report(info):
    lines = []
    vertical = info["height"] > info["width"] and abs(info["width"] / max(1, info["height"]) - 9 / 16) < 0.03
    for name, spec in PLATFORMS.items():
        problems = []
        if info["seconds"] > spec["max_s"]:
            problems.append(f"too long ({info['seconds']}s, keep it under {spec['max_s']}s)")
        if not vertical:
            problems.append(f"not 9:16 vertical ({info['width']}x{info['height']})")
        if min(info["width"], info["height"]) < 720:
            problems.append("low resolution (under 720p)")
        lines.append(f"- {name}: " + ("looks good" if not problems else "; ".join(problems)))
    if not info["audio"]:
        lines.append("- No sound: most short videos do better with sound or music.")
    return lines


def run_check_video(slime, data):
    _need_ffmpeg()
    src = find_file(data.get("source"))
    info = probe(src)
    report = [_describe(src, info), "Against the usual platform guidelines (they can change):",
              *platform_report(info)]
    return "\n".join(report), f"Checked {src.name}", []


def run_make_upload_kit(slime, data):
    _need_ffmpeg()
    src = find_file(data.get("source"))
    info = probe(src)
    slug = re.sub(r"[^a-z0-9]+", "-", str(data.get("title") or src.stem).lower()).strip("-")[:50] or "video"
    folder = KIT_DIR / slug
    folder.mkdir(parents=True, exist_ok=True)
    shutil.copy2(src, folder / ("video" + src.suffix.lower()))
    if data.get("cover"):
        cover = find_file(data["cover"], (".png", ".jpg", ".jpeg"))
        shutil.copy2(cover, folder / ("cover" + cover.suffix.lower()))
    texts = {
        "tiktok.txt": data.get("tiktok_caption"),
        "youtube-shorts.txt": "\n\n".join(x for x in (data.get("youtube_title"), data.get("youtube_description")) if x),
        "facebook-reels.txt": data.get("facebook_caption"),
    }
    for fname, text in texts.items():
        if text:
            (folder / fname).write_text(str(text).strip() + "\n", encoding="utf-8")
    check = platform_report(info)
    when = str(data.get("schedule") or "").strip()
    readme = [f"# {data.get('title') or src.stem}", "", f"Video: {_describe(src, info)}", "",
              "## Platform check", *check, ""]
    if when:
        readme += ["## When to post", when, ""]
    readme += ["## Upload checklist"]
    for name, spec in PLATFORMS.items():
        readme.append(f"- [ ] {name}: open {spec['upload']}, upload video{src.suffix.lower()}, "
                      "paste the caption from its .txt file, add the cover if there is one")
    (folder / "README.md").write_text("\n".join(readme) + "\n", encoding="utf-8")
    made = ", ".join(sorted(p.name for p in folder.iterdir()))
    return (f"Upload kit saved in {folder} ({made}).\nPlatform check:\n" + "\n".join(check)), \
        f"Packed the upload kit: ready-to-post/{slug}", []


def _safe(handler):
    def run(slime, data):
        try:
            return handler(slime, data)
        except VideoError as e:
            return str(e), None, []
        except subprocess.TimeoutExpired:
            return "That took too long and was stopped. Try a shorter clip.", None, []
    return run


HANDLERS = {name: _safe(fn) for name, fn in {
    "list_videos": run_list_videos, "edit_video": run_edit_video, "add_music": run_add_music,
    "join_videos": run_join_videos, "grab_frame": run_grab_frame, "check_video": run_check_video,
    "make_upload_kit": run_make_upload_kit,
}.items()}
RUNNING = {"edit_video": "Editing the video…", "add_music": "Mixing in the music…",
           "join_videos": "Joining the clips…", "make_upload_kit": "Packing the upload kit…"}
