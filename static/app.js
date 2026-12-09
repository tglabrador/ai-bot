// Slime Village: the room, the slime creator and the chat panel.

const $ = (sel) => document.querySelector(sel);
const rand = (a, b) => a + Math.random() * (b - a);
const pickKey = (obj) => { const k = Object.keys(obj); return k[Math.floor(Math.random() * k.length)]; };

let OPTIONS = null;      // colours, hats, outfits, glasses, personalities (from the server)
let MAX_SLIMES = 12;
let slimes = [];
const chats = {};        // slime id -> [{role, content, pending?, error?}]
const busy = new Set();  // slimes currently answering
const rendering = new Set();  // slimes currently rendering a video
const els = {};          // slime id -> element in the room
const desks = {};        // slime id -> {desk, chair} elements
// Slimes sitting at their desks: the one you're chatting with, and any still answering.
const seated = new Set();
localStorage.removeItem("seated");  // seats used to be remembered; not any more
let selectedId = null;

const draw = (s) => slimeSVG(s, OPTIONS.colors);
const bySlimeId = (id) => slimes.find((s) => s.id === id);

async function loadVillage() {
  const data = await (await fetch("/api/village")).json();
  OPTIONS = data.options;
  MAX_SLIMES = data.max_slimes;
  slimes = data.slimes;
}

async function init() {
  await loadVillage();
  try { Object.assign(chats, await (await fetch("/api/chats")).json()); } catch { /* no saved chats */ }
  buildCreatorOptions();
  renderRoom();
  loadInbox();
  requestAnimationFrame(tick);
}

// ---------------------------------------------------------------- room

function renderRoom() {
  const floor = $("#floor");
  for (const id of Object.keys(els)) {
    if (!bySlimeId(id)) { els[id].remove(); delete els[id]; }
  }
  for (const id of Object.keys(desks)) {
    if (!bySlimeId(id)) { desks[id].desk.remove(); desks[id].chair.remove(); delete desks[id]; seated.delete(id); }
  }
  slimes.forEach((s, i) => renderDesk(s, i));
  for (const s of slimes) {
    let el = els[s.id];
    if (!el) {
      el = document.createElement("div");
      el.className = "slime";
      el.innerHTML = `<div class="bubble"></div><div class="figure"><div class="shadow"></div><div class="body"><div class="flip"></div></div></div><div class="tag"></div>`;
      el.addEventListener("click", () => selectSlime(s.id));
      floor.appendChild(el);
      els[s.id] = el;
      el._mode = "idle";
      el._path = [];
      const lane = pick(LANES);
      setPos(el, rand(8, 92), lane + rand(-2, 2));
      el._next = performance.now() + rand(500, 4000);
    }
    el.querySelector(".flip").innerHTML = draw(s);
    el.querySelector(".tag").textContent = skillIcons(s) + s.name;
    el.title = `${s.name}${s.role ? " · " + s.role : ""}`;
    el.classList.toggle("selected", s.id === selectedId);
    if (el._mode === "seated") snapToSeat(s.id);   // desks can move when slimes come and go
  }
  $("#empty-room").hidden = slimes.length > 0;
  $("#count").textContent = `${slimes.length} / ${MAX_SLIMES} slimes`;
  $("#new-slime").disabled = slimes.length >= MAX_SLIMES;
}

// Things further back (higher up the floor) are drawn smaller and behind.
// Each depth has three layers: chair (0), slime (1), desk (2).
const depthAt = (y) => 1 - y / 100 * 0.75;
const pick = (list) => list[Math.floor(Math.random() * list.length)];

function place(el, x, y, layer = 1, depthY = y) {
  const d = depthAt(depthY);
  el.style.left = x + "%";
  el.style.bottom = y + "%";
  el.style.setProperty("--depth", d.toFixed(3));
  el.style.zIndex = String((100 - Math.round(depthY)) * 3 + layer);
}

function setPos(el, x, y, depthY = y) {
  el._x = x; el._y = y; el._depthY = depthY;
  place(el, x, y, 1, depthY);
}

// ---------------------------------------------------------------- desks

// Up to 12 desks: 3 rows of 4, front row first.
function deskSpot(i) {
  return { x: 14 + (i % 4) * 24, y: [9, 35, 61][Math.floor(i / 4)] ?? 61 };
}
const SEAT_DX = 19, SEAT_DY = 21;   // where a slime sits, in px from its desk's anchor

function renderDesk(s, i) {
  let d = desks[s.id];
  if (!d) {
    const chair = document.createElement("div");
    chair.className = "chair";
    chair.innerHTML = chairSVG();
    const desk = document.createElement("div");
    desk.className = "desk";
    desk.innerHTML = deskSVG() + `<div class="desk-sign"><b></b><span></span></div>`;
    for (const part of [chair, desk]) {
      part.addEventListener("click", () => selectSlime(s.id));
      $("#floor").appendChild(part);
    }
    desk.tabIndex = 0;
    desk.setAttribute("role", "button");
    desk.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); selectSlime(s.id); } });
    d = desks[s.id] = { desk, chair };
  }
  const spot = deskSpot(i);
  place(d.chair, spot.x, spot.y, 0);
  place(d.desk, spot.x, spot.y, 2);
  d.desk.querySelector("b").textContent = s.role || "Villager";
  d.desk.querySelector("span").textContent = s.name;
  d.desk.title = `${s.name}'s desk: click to chat`;
  d.desk.setAttribute("aria-label", d.desk.title);
  d.desk.classList.toggle("selected", s.id === selectedId);
  d.desk.classList.toggle("in-use", seated.has(s.id));
  d.desk.classList.toggle("working", busy.has(s.id) || rendering.has(s.id));
}

// The seat, as a floor position (the px offset turned into % of the floor).
function seatOf(id) {
  const spot = deskSpot(slimes.findIndex((s) => s.id === id));
  const floor = $("#floor");
  const d = depthAt(spot.y);
  return {
    x: spot.x + SEAT_DX * d / floor.clientWidth * 100,
    y: spot.y + SEAT_DY * d / floor.clientHeight * 100,
    depthY: spot.y,
  };
}

function snapToSeat(id) {
  const el = els[id];
  const seat = seatOf(id);
  setPos(el, seat.x, seat.y, seat.depthY);
}

// ---------------------------------------------------------------- walking
// Slimes walk at a steady pace along the aisles between desk rows, face the
// way they're going, pause, and now and then visit something or someone.

const LANES = [2, 22, 48, 72];          // aisle heights (% up the floor)
const WALK_SPEED = 70;                  // px per second at the front of the room
const nearestLane = (y) => LANES.reduce((a, b) => (Math.abs(b - y) < Math.abs(a - y) ? b : a));

// An L-shaped route: into the nearest aisle, along it, then up or down to the goal.
function routeTo(el, x, y, depthY = y) {
  const lane = nearestLane(el._y);
  const path = [];
  if (Math.abs(el._y - lane) > 1.5 && Math.abs(el._y - y) > 1.5) path.push({ x: el._x, y: lane });
  if (Math.abs(el._x - x) > 1) path.push({ x, y: path.length ? lane : el._y });
  path.push({ x, y, depthY });
  return path;
}

function walk(el, x, y, onArrive, depthY) {
  el._path = routeTo(el, x, y, depthY);
  el._onArrive = onArrive || null;
  if (el._mode !== "toSeat") el._mode = "walk";
  el.classList.add("walking");
}

// Walk a slime to its desk and sit down.
function sitAt(id) {
  const el = els[id];
  if (!el) return;
  seated.add(id);
  el.classList.remove("seated");
  const seat = seatOf(id);
  el._mode = "toSeat";
  el.classList.add("hurry");
  walk(el, seat.x, seat.y, () => {
    el.classList.remove("hurry");
    el._mode = "seated";
    el.classList.add("seated");
    setFacing(el, 1);
  }, seat.depthY);
}

function standUp(id) {
  const el = els[id];
  seated.delete(id);
  if (!el) return;
  el.classList.remove("seated", "hurry");
  el._mode = "idle";
  // Step out into the aisle in front of the desk.
  const spot = deskSpot(slimes.findIndex((s) => s.id === id));
  setPos(el, el._x, spot.y + 1);
  walk(el, el._x + rand(-6, 6), nearestLane(spot.y - 8), () => idleFor(el, 1500, 4000));
}

function setFacing(el, dir) {
  el.classList.toggle("facing-left", dir < 0);
}

function idleFor(el, min, max) {
  el._mode = "idle";
  el.classList.remove("walking");
  el._next = performance.now() + rand(min, max);
}

// Somewhere to go when there's nothing to do.
const SPOTS = [
  { x: 5, y: 66, say: ["💧 *sip*", "Hydration break!", "💧"] },        // water cooler
  { x: 94, y: 68, say: ["🌿 hello plant", "*waters plant*", "🌱"] },     // plant
  { x: 16, y: 74, say: ["☀️ nice view", "*looks outside*", "☁️"] },      // under the windows
  { x: 38, y: 74, say: ["What a day ☀️", "🏙️"] },
];
const SMALL_TALK = [["Hey!", "Hi! 😄"], ["Coffee?", "Always ☕"], ["Nice hat!", "Thanks ✨"],
  ["Busy day?", "Very! 💼"], ["Did you see that?", "Wow 👀"], ["High five!", "✋"]];

function chooseNext(id, el, now) {
  const roll = Math.random();
  if (roll < 0.18) {
    // Go say hi to another slime that's free.
    const others = Object.entries(els).filter(([oid, o]) => oid !== id && o._mode === "idle" && !seated.has(oid));
    if (others.length) {
      const [oid, other] = pick(others);
      other._next = now + 9000;                 // wait for me
      const side = el._x < other._x ? -1 : 1;
      walk(el, Math.min(95, Math.max(5, other._x + side * 7)), other._y, () => {
        setFacing(el, -side);
        setFacing(other, side);
        const [a, b] = pick(SMALL_TALK);
        showBubble(id, a, 2200);
        setTimeout(() => showBubble(oid, b, 2200), 900);
        idleFor(el, 3500, 6000);
        other._next = performance.now() + rand(3000, 5000);
      });
      return;
    }
  }
  if (roll < 0.38) {
    const spot = pick(SPOTS);
    walk(el, spot.x + rand(-2, 2), spot.y, () => {
      showBubble(id, pick(spot.say), 2000);
      idleFor(el, 2500, 6000);
    });
    return;
  }
  if (roll < 0.45) {
    // A happy little hop on the spot.
    el.classList.add("jump");
    setTimeout(() => el.classList.remove("jump"), 700);
    idleFor(el, 2000, 5000);
    return;
  }
  if (roll < 0.55) {
    setFacing(el, el.classList.contains("facing-left") ? 1 : -1);   // look around
    idleFor(el, 1500, 3500);
    return;
  }
  // Stroll somewhere along an aisle.
  const lane = Math.random() < 0.6 ? nearestLane(el._y) : pick(LANES);
  walk(el, rand(6, 94), lane + rand(-1.5, 1.5), () => idleFor(el, 2500, 8000));
}

let lastFrame = performance.now();
function tick(now) {
  const dt = Math.min(0.05, (now - lastFrame) / 1000);
  lastFrame = now;
  const floor = $("#floor");
  const W = floor.clientWidth, H = floor.clientHeight;
  for (const [id, el] of Object.entries(els)) {
    if (el._mode === "walk" || el._mode === "toSeat") {
      const target = el._path[0];
      if (!target) continue;
      const hurry = el._mode === "toSeat" ? 3.5 : 1;          // called to the desk: hurry!
      const step = WALK_SPEED * hurry * depthAt(el._y) * dt;  // further back = smaller steps
      const dxPx = (target.x - el._x) / 100 * W;
      const dyPx = (target.y - el._y) / 100 * H;
      const dist = Math.hypot(dxPx, dyPx);
      if (Math.abs(dxPx) > 0.5) setFacing(el, Math.sign(dxPx));
      if (dist <= step) {
        el._path.shift();
        setPos(el, target.x, target.y, el._path.length ? target.y : (target.depthY ?? target.y));
        if (!el._path.length) {
          el.classList.remove("walking");
          const done = el._onArrive;
          el._onArrive = null;
          if (el._mode === "walk") el._mode = "idle";
          if (done) done();
          else idleFor(el, 2500, 7000);
        }
      } else {
        setPos(el, el._x + dxPx / dist * step / W * 100, el._y + dyPx / dist * step / H * 100);
      }
    } else if (el._mode === "idle" && !busy.has(id) && !seated.has(id) && now >= el._next) {
      chooseNext(id, el, now);
    }
  }
  requestAnimationFrame(tick);
}

// Seat whoever should be at work, and let everyone else get up.
function syncSeats() {
  for (const s of slimes) {
    const atWork = s.id === selectedId || busy.has(s.id) || rendering.has(s.id);
    if (atWork && !seated.has(s.id)) sitAt(s.id);
    else if (!atWork && seated.has(s.id)) standUp(s.id);
  }
  renderRoom();
}

function showBubble(id, text, ms) {
  const el = els[id];
  if (!el) return;
  const b = el.querySelector(".bubble");
  clearTimeout(b._t);
  b.textContent = text;
  b.classList.add("show");
  if (ms) b._t = setTimeout(() => b.classList.remove("show"), ms);
}

// ---------------------------------------------------------------- chat

function selectSlime(id) {
  if (!$("#creator").hidden) return;
  selectedId = id;
  syncSeats();
  renderChat();
  const s = bySlimeId(id);
  if (s && !busy.has(id)) showBubble(id, "Hi! 👋", 1500);
  $("#chat-input").focus();
}

function closeChat() {
  selectedId = null;
  syncSeats();
  renderChat();
}

function renderChat() {
  const s = bySlimeId(selectedId);
  $("#chat-none").hidden = !!s;
  $("#chat-main").hidden = !s;
  if (!s) return;

  $("#chat-avatar").innerHTML = draw(s);
  $("#chat-name").textContent = s.name;
  const persona = OPTIONS.personalities[s.personality]?.label || "";
  $("#chat-meta").textContent = [s.role || "Villager", persona].join(" · ");
  $("#chat-attach").hidden = !hasSkill(s, "reader");
  $("#render-btn").hidden = !hasSkill(s, "shorts");
  if (!hasSkill(s, "shorts")) $("#render-panel").hidden = true;
  renderPendingFiles();
  $("#chat-skills").innerHTML = (s.skills || []).map((k) => {
    const sk = OPTIONS.skills[k];
    return sk ? `<span class="skill-pill" title="${sk.blurb}">${sk.icon} ${sk.label}</span>` : "";
  }).join("");

  const log = $("#chat-log");
  log.innerHTML = "";
  const msgs = chats[s.id] || [];
  if (!msgs.length) {
    const canSearch = hasSkill(s, "researcher");
    addMsg({ role: "hint", content: canSearch
      ? `Say hi to ${s.name}! Ask them to look anything up on the web.`
      : `Say hi to ${s.name}!` });
  }
  for (const m of msgs) addMsg(m);
  $("#chat-send").disabled = busy.has(s.id);
}

const hasSkill = (s, k) => (s?.skills || []).includes(k) && !!OPTIONS.skills[k];
const skillIcons = (s) => (s.skills || []).filter((k) => OPTIONS.skills[k]).map((k) => OPTIONS.skills[k]?.icon || "").join("") + ((s.skills || []).length ? " " : "");

// One chat message: the text, plus (for research) what it's doing and the pages it used.
function msgElement(m) {
  if (m.role === "render") return renderMsgElement(m);
  const div = document.createElement("div");
  div.className = "msg " + (m.error ? "assistant error" : m.role);
  const text = document.createElement("div");
  text.textContent = m.pending && !m.content ? "…" : m.content;
  div.appendChild(text);
  if (m.attached?.length) {
    const at = document.createElement("div");
    at.className = "msg-attached";
    at.textContent = m.attached.map((n) => "📎 " + n).join("  ");
    div.appendChild(at);
  }
  for (const f of m.files || []) {
    if (!f.url?.startsWith("/files/")) continue;
    const a = document.createElement("a");
    a.href = f.url; a.target = "_blank"; a.rel = "noopener"; a.className = "msg-file";
    if (f.image) { const img = document.createElement("img"); img.src = f.url; img.alt = f.name; a.appendChild(img); }
    else a.textContent = "📄 " + f.name;
    div.appendChild(a);
  }
  if (m.pending && m.status) {
    const st = document.createElement("div");
    st.className = "msg-status";
    st.textContent = "🔍 " + m.status;
    div.appendChild(st);
  }
  if (m.sources?.length) {
    const box = document.createElement("div");
    box.className = "msg-sources";
    box.append("Sources:");
    for (const src of m.sources) {
      if (!/^https?:\/\//.test(src.url)) continue;
      const a = document.createElement("a");
      a.href = src.url; a.target = "_blank"; a.rel = "noopener noreferrer";
      a.textContent = src.title || new URL(src.url).hostname;
      a.title = src.url;
      box.appendChild(a);
    }
    div.appendChild(box);
  }
  return div;
}

function addMsg(m) {
  const log = $("#chat-log");
  const div = msgElement(m);
  div._msg = m;
  log.appendChild(div);
  log.scrollTop = log.scrollHeight;
  return div;
}

function bubbleFor(status) {
  if (status.startsWith("Asking") || status.includes(" · ")) return "delegating… 👑";
  if (status.startsWith("Running") || status.startsWith("Writing")) return "crunching… 🧮";
  if (status.startsWith("Remembered") || status.startsWith("Forgot")) return "noted! 🧠";
  if (status.startsWith("Saved the script")) return "script saved! 🎬";
  if (status.startsWith("Reading")) return "reading… 📖";
  return "searching… 🔍";
}

// Slimes with Memory keep their chat on the server (without attached file data).
function saveChat(id) {
  const messages = (chats[id] || []).filter((m) => !m.pending && !m.error)
    .map(({ role, content, sources, files, attached }) => ({ role, content, sources, files, attached }));
  fetch(`/api/chats/${id}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ messages }) });
}

// ---- attaching files (File Reader skill)
let pendingFiles = [];
const MAX_FILE_MB = 8;

function renderPendingFiles() {
  const box = $("#chat-files");
  box.innerHTML = "";
  box.hidden = !pendingFiles.length;
  pendingFiles.forEach((f, i) => {
    const chip = document.createElement("button");
    chip.type = "button"; chip.className = "file-chip"; chip.title = "Remove";
    chip.textContent = "📎 " + f.name + "  ✕";
    chip.addEventListener("click", () => { pendingFiles.splice(i, 1); renderPendingFiles(); });
    box.appendChild(chip);
  });
}

async function attachFiles(list) {
  for (const file of list) {
    if (pendingFiles.length >= 5) break;
    if (file.size > MAX_FILE_MB * 1024 * 1024) { alert(`${file.name} is over ${MAX_FILE_MB} MB.`); continue; }
    const data = await new Promise((ok, fail) => {
      const r = new FileReader();
      r.onload = () => ok(String(r.result).split(",")[1] || "");
      r.onerror = fail;
      r.readAsDataURL(file);
    });
    pendingFiles.push({ name: file.name, type: file.type || "text/plain", data });
  }
  renderPendingFiles();
}

// The server mixes small JSON notes into the reply between \x1e and \x1f.
function parseReply(raw, reply) {
  let text = "";
  let i = 0;
  while (i < raw.length) {
    const start = raw.indexOf("\x1e", i);
    if (start < 0) { text += raw.slice(i); break; }
    text += raw.slice(i, start);
    const end = raw.indexOf("\x1f", start);
    if (end < 0) break;                       // note still arriving
    try {
      const note = JSON.parse(raw.slice(start + 1, end));
      if (note.status) reply.status = note.status;
      if (note.sources) reply.sources = note.sources;
      if (note.files) reply.files = note.files;
    } catch { /* ignore a bad note */ }
    i = end + 1;
  }
  reply.content = text;
}

async function sendMessage(e) {
  e.preventDefault();
  const id = selectedId;
  const s = bySlimeId(id);
  const input = $("#chat-input");
  const files = hasSkill(s, "reader") ? pendingFiles.splice(0) : [];
  const text = input.value.trim() || (files.length ? "Please read this." : "");
  if (!s || !text || busy.has(id)) { pendingFiles.unshift(...files); return; }
  input.value = "";

  const msgs = (chats[id] ||= []);
  const userMsg = { role: "user", content: text };
  if (files.length) { userMsg.attachments = files; userMsg.attached = files.map((f) => f.name); }
  const reply = { role: "assistant", content: "", pending: true };
  msgs.push(userMsg, reply);
  const history = msgs.filter((m) => !m.pending && !m.error && m.role !== "render")
    .map(({ role, content, attachments }) => (attachments ? { role, content, attachments } : { role, content }));

  busy.add(id);
  syncSeats();
  els[id]?.classList.add("thinking");
  showBubble(id, "thinking…");
  renderChat();

  try {
    const res = await fetch(`/api/chat/${id}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages: history }),
    });
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let raw = "";
    let lastStatus = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      raw += decoder.decode(value, { stream: true });
      parseReply(raw, reply);
      if (reply.status && reply.status !== lastStatus) {
        lastStatus = reply.status;
        showBubble(id, bubbleFor(reply.status));
      }
      if (selectedId === id) {
        const last = $("#chat-log").lastElementChild;
        if (last) { last.replaceWith(msgElement(reply)); $("#chat-log").scrollTop = 1e9; }
      }
    }
  } catch {
    reply.content = "[Error] Lost connection to the village server.";
  }

  reply.pending = false;
  if (!reply.content || reply.content.startsWith("[Error]")) {
    reply.error = userMsg.error = true;   // keep it on screen, but out of the history
    reply.content ||= "[Error] No answer came back.";
    showBubble(id, "uh oh…", 2500);
  } else {
    const snippet = reply.content.replace(/\s+/g, " ").trim();
    showBubble(id, snippet.length > 60 ? snippet.slice(0, 60) + "…" : snippet, 4000);
  }
  busy.delete(id);
  els[id]?.classList.remove("thinking");
  syncSeats();   // gets up if you've moved on to another slime
  if (hasSkill(s, "memory")) saveChat(id);
  if (selectedId === id) { renderChat(); $("#chat-input").focus(); }
}

// ---------------------------------------------------------------- creator

const NAMES = ["Mochi", "Gloop", "Blib", "Squish", "Jelly", "Puddle", "Wobble", "Goober", "Bloop", "Dewdrop", "Pudding", "Sprout"];
let draft = null;
let editingId = null;

// Creator field -> its list in OPTIONS.
const LOOK_FIELDS = { ears: "ears", wings: "wings", pattern: "patterns", hat: "hats", outfit: "outfits", glasses: "glasses" };
const ALL_FIELDS = ["color", ...Object.keys(LOOK_FIELDS), "personality"];
const sometimes = (field, chance) => (Math.random() < chance ? pickKey(OPTIONS[LOOK_FIELDS[field]]) : "none");

function randomSlime() {
  return {
    name: NAMES[Math.floor(Math.random() * NAMES.length)], role: "",
    color: pickKey(OPTIONS.colors),
    ears: pickKey(OPTIONS.ears), wings: sometimes("wings", 0.4), pattern: sometimes("pattern", 0.5),
    hat: sometimes("hat", 0.5), outfit: sometimes("outfit", 0.5), glasses: sometimes("glasses", 0.35),
    personality: pickKey(Object.fromEntries(Object.entries(OPTIONS.personalities).filter(([k]) => k !== "custom"))),
    custom_personality: "", skills: [],
  };
}

function buildCreatorOptions() {
  $("#f-color").innerHTML = Object.entries(OPTIONS.colors).map(([k, hex]) =>
    `<button type="button" class="swatch" data-key="${k}" title="${k}" aria-label="${k}" style="background:${hex}"></button>`).join("");
  for (const [field, list] of Object.entries(LOOK_FIELDS)) {
    const opts = OPTIONS[list];
    $(`#f-${field}`).innerHTML = Object.entries(opts).map(([k, label]) =>
      `<button type="button" class="chip" data-key="${k}">${label}</button>`).join("");
  }
  buildSkillCards();
  $("#f-skills").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-key]");
    if (!btn) return;
    const k = btn.dataset.key;
    const have = draft.skills || [];
    draft.skills = have.includes(k) ? have.filter((x) => x !== k) : [...have, k];
    syncCreator(false);
  });
  $("#f-personality").innerHTML = Object.entries(OPTIONS.personalities).map(([k, p]) =>
    `<button type="button" class="card" data-key="${k}"><b>${p.label}</b><span>${p.blurb}</span></button>`).join("");

  for (const field of ALL_FIELDS) {
    $(`#f-${field}`).addEventListener("click", (e) => {
      const btn = e.target.closest("[data-key]");
      if (!btn) return;
      draft[field] = btn.dataset.key;
      syncCreator();
      if (field === "personality" && draft.personality === "custom") $("#f-custom").focus();
    });
  }
  $("#f-name").addEventListener("input", (e) => { draft.name = e.target.value; syncCreator(false); });
  $("#f-role").addEventListener("input", (e) => { draft.role = e.target.value; });
  $("#f-custom").addEventListener("input", (e) => { draft.custom_personality = e.target.value; });
}

function buildSkillCards() {
  $("#f-skills").innerHTML = Object.entries(OPTIONS.skills).map(([k, sk]) =>
    `<button type="button" class="card" data-key="${k}" aria-pressed="false"><b>${sk.icon} ${sk.label}</b><span>${sk.blurb}</span></button>`).join("");
}

function openCreator(id) {
  editingId = id || null;
  draft = id ? { ...bySlimeId(id), skills: [...(bySlimeId(id).skills || [])] } : randomSlime();
  $("#creator-title").textContent = id ? `Edit ${draft.name}` : "New slime";
  $("#save").textContent = id ? "Save changes" : "Make slime";
  $("#delete-slime").hidden = !id;
  $("#form-error").hidden = true;
  $("#creator").hidden = false;
  syncCreator();
  $("#f-name").focus();
}

function syncCreator(syncInputs = true) {
  if (syncInputs) {
    $("#f-name").value = draft.name;
    $("#f-role").value = draft.role;
    $("#f-custom").value = draft.custom_personality || "";
  }
  $("#preview").innerHTML = draw(draft);
  $("#preview-name").textContent = draft.name || "…";
  for (const field of ALL_FIELDS) {
    for (const b of document.querySelectorAll(`#f-${field} [data-key]`)) {
      b.classList.toggle("active", b.dataset.key === draft[field]);
    }
  }
  for (const b of document.querySelectorAll("#f-skills [data-key]")) {
    const on = (draft.skills || []).includes(b.dataset.key);
    b.classList.toggle("active", on);
    b.setAttribute("aria-pressed", String(on));
  }
  $("#f-custom").hidden = draft.personality !== "custom";
}

function closeCreator() { $("#creator").hidden = true; draft = null; }

async function saveSlime(e) {
  e.preventDefault();
  if (draft.personality === "custom" && !draft.custom_personality.trim()) {
    $("#form-error").textContent = "Describe the custom personality, or pick one of the others.";
    $("#form-error").hidden = false;
    return;
  }
  const res = await fetch(editingId ? `/api/slimes/${editingId}` : "/api/slimes", {
    method: editingId ? "PUT" : "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(draft),
  });
  const data = await res.json();
  if (!res.ok) { $("#form-error").textContent = data.error || "Couldn't save."; $("#form-error").hidden = false; return; }

  if (editingId) slimes = slimes.map((s) => (s.id === editingId ? data : s));
  else slimes.push(data);
  closeCreator();
  renderRoom();
  if (editingId) renderChat();
  selectSlime(data.id);
  showBubble(data.id, editingId ? "Looking good!" : "Hello, world! ✨", 2500);
}

async function deleteSlime() {
  const s = bySlimeId(editingId);
  if (!s || !confirm(`Say goodbye to ${s.name}? Their chat will be lost.`)) return;
  await fetch(`/api/slimes/${s.id}`, { method: "DELETE" });
  slimes = slimes.filter((x) => x.id !== s.id);
  delete chats[s.id];
  if (selectedId === s.id) selectedId = null;
  closeCreator();
  renderRoom();
  renderChat();
}

// ---------------------------------------------------------------- Reel's Render button

function renderMsgElement(m) {
  const div = document.createElement("div");
  div.className = "msg render" + (m.status === "error" ? " error" : "");
  const title = document.createElement("b");
  title.textContent = `🎬 ${m.video}${m.voice ? " (with voice)" : ""}`;
  div.appendChild(title);
  if (m.status === "running") {
    const step = document.createElement("div");
    step.className = "render-step";
    step.textContent = `${m.step || "Starting…"} ${Math.round(m.progress || 0)}%`;
    const bar = document.createElement("div");
    bar.className = "render-bar";
    bar.innerHTML = "<span></span>";
    bar.firstChild.style.width = `${m.progress || 0}%`;
    div.append(step, bar);
  } else if (m.status === "done" && /^[\w-]+\.mp4$/.test(m.file || "")) {
    const video = document.createElement("video");
    video.controls = true; video.preload = "metadata"; video.src = `/videos/${m.file}`;
    const link = document.createElement("a");
    link.href = `/videos/${m.file}`; link.download = m.file; link.textContent = "⬇ Download " + m.file;
    div.append(video, link);
  } else if (m.status === "error") {
    const err = document.createElement("pre");
    err.textContent = m.error || "Something went wrong.";
    div.appendChild(err);
  }
  return div;
}

async function openRenderPanel() {
  const panel = $("#render-panel");
  panel.hidden = !panel.hidden;
  if (panel.hidden) return;
  $("#render-note").hidden = true;
  $("#render-list").innerHTML = `<p class="rp-note">Loading videos…</p>`;
  const res = await fetch("/api/render/videos");
  const data = await res.json();
  if (!res.ok) { $("#render-list").innerHTML = ""; return renderNote(data.error); }
  const voice = $("#render-voice");
  voice.disabled = !data.voice_key;
  if (!data.voice_key) { voice.checked = false; renderNote("To add voices, put your ElevenLabs key after ELEVENLABS_API_KEY= in the shorts creator's .env file."); }
  const list = $("#render-list");
  list.innerHTML = "";
  for (const v of data.videos) {
    const row = document.createElement("div");
    row.className = "rp-row";
    const name = document.createElement("span");
    name.className = "rp-name";
    name.textContent = `${v.id} · ${Math.round(v.seconds || 0)}s`;
    row.appendChild(name);
    if (v.rendered) {
      const watch = document.createElement("button");
      watch.type = "button"; watch.className = "btn btn-ghost"; watch.textContent = "Watch";
      watch.addEventListener("click", () => showRendered(v.id, v.rendered));
      row.appendChild(watch);
    }
    const go = document.createElement("button");
    go.type = "button"; go.className = "btn btn-primary"; go.textContent = v.rendered ? "Render again" : "Render";
    go.addEventListener("click", () => startRender(v.id, voice.checked && v.can_voice));
    row.appendChild(go);
    list.appendChild(row);
  }
  $("#render-briefs").innerHTML = "";
  if (data.briefs.length) {
    const p = document.createElement("p");
    p.className = "rp-note";
    p.textContent = "Scripts Reel saved that aren't built yet: " + data.briefs.join(", ")
      + ". Open the shorts creator folder in Claude Code and say \"make the short from <folder>/script.md\"; it then appears above.";
    $("#render-briefs").appendChild(p);
  }
}

function renderNote(text) {
  $("#render-note").textContent = text;
  $("#render-note").hidden = false;
}

function showRendered(video, file) {
  const id = selectedId;
  (chats[id] ||= []).push({ role: "render", video, status: "done", file });
  $("#render-panel").hidden = true;
  renderChat();
}

async function startRender(video, voice) {
  const id = selectedId;
  const res = await fetch("/api/render", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ video, voice }),
  });
  const job = await res.json();
  if (!res.ok) return renderNote(job.error);
  $("#render-panel").hidden = true;
  const msg = { role: "render", video, voice, status: "running", progress: 0, step: job.step };
  (chats[id] ||= []).push(msg);
  rendering.add(id);
  syncSeats();
  showBubble(id, "Rolling camera! 🎬", 2500);
  renderChat();
  while (msg.status === "running") {
    await new Promise((r) => setTimeout(r, 1000));
    try { Object.assign(msg, await (await fetch(`/api/render/${job.id}`)).json()); } catch { /* try again */ }
    if (selectedId === id) {
      const el = [...$("#chat-log").children].find((c) => c._msg === msg);
      if (el) { const fresh = msgElement(msg); fresh._msg = msg; el.replaceWith(fresh); }
    }
  }
  rendering.delete(id);
  syncSeats();
  showBubble(id, msg.status === "done" ? "It's a wrap! 🍿" : "uh oh… 🎞️", 3000);
  if (selectedId === id) renderChat();
}

// ---------------------------------------------------------------- suggestions inbox

let suggestions = [];

async function loadInbox() {
  try { suggestions = await (await fetch("/api/suggestions")).json(); } catch { suggestions = []; }
  renderInbox();
}

function renderInbox() {
  const fresh = suggestions.filter((x) => !x.vote).length;
  const liked = suggestions.filter((x) => x.vote === "liked").length;
  $("#inbox-badge").hidden = !(fresh + liked);
  $("#inbox-badge").textContent = fresh + liked;
  $("#inbox-add").hidden = !liked;
  $("#inbox-add").textContent = `Add ${liked} liked skill${liked === 1 ? "" : "s"}`;
  const list = $("#inbox-list");
  list.innerHTML = "";
  for (const sg of suggestions) {
    const card = document.createElement("div");
    card.className = "idea" + (sg.vote ? " " + sg.vote : "");
    card.innerHTML = `<div class="idea-title"><span class="idea-icon"></span><b></b><em></em></div><p class="idea-pitch"></p><p class="idea-needs"></p><div class="idea-actions"></div>`;
    card.querySelector(".idea-icon").textContent = sg.icon;
    card.querySelector("b").textContent = sg.title;
    card.querySelector("em").textContent =
      { liked: "liked 💚", dismissed: "not now", added: "added ✓" }[sg.vote] || "new";
    card.querySelector(".idea-pitch").textContent = sg.pitch;
    card.querySelector(".idea-needs").textContent = "Needs: " + sg.needs;
    const actions = card.querySelector(".idea-actions");
    const button = (label, cls, vote) => {
      const b = document.createElement("button");
      b.type = "button"; b.className = "btn " + cls; b.textContent = label;
      b.addEventListener("click", () => voteSuggestion(sg, vote));
      actions.appendChild(b);
    };
    if (sg.vote === "added") actions.remove();
    else if (sg.vote) button("Undo", "btn-ghost", null);
    else { button("I like it", "btn-primary", "liked"); button("Not now", "btn-ghost", "dismissed"); }
    list.appendChild(card);
  }
}

async function voteSuggestion(sg, vote) {
  sg.vote = vote;
  renderInbox();
  await fetch(`/api/suggestions/${sg.id}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ vote }),
  });
}

async function addLiked() {
  const btn = $("#inbox-add");
  btn.disabled = true;
  const res = await (await fetch("/api/suggestions/add-liked", { method: "POST" })).json();
  await loadVillage();
  buildSkillCards();
  renderRoom();
  renderChat();
  await loadInbox();
  btn.disabled = false;
  for (const name of res.newcomers) {
    const s = slimes.find((x) => x.name === name);
    if (s) showBubble(s.id, "Hi! I'm new here ✨", 3500);
  }
  const names = res.added.map((sid) => suggestions.find((x) => x.id === sid)?.title || sid);
  $("#inbox-note").hidden = false;
  $("#inbox-note").textContent = (names.length ? `Added: ${names.join(", ")}.` : "Nothing new to add.")
    + (res.newcomers.length ? ` New in the village: ${res.newcomers.join(", ")}!` : "")
    + (res.no_room.length ? ` No room for ${res.no_room.join(", ")}: the village is full, so delete a slime first.` : "")
    + (res.waiting.length ? ` Still being built: ${res.waiting.length}. Ask Claude to build them.` : "");
}

$("#inbox-add").addEventListener("click", addLiked);
$("#chat-attach").addEventListener("click", () => $("#chat-file-input").click());
$("#chat-file-input").addEventListener("change", (e) => { attachFiles([...e.target.files]); e.target.value = ""; });
$("#chat-log").addEventListener("dragover", (e) => { if (hasSkill(bySlimeId(selectedId), "reader")) e.preventDefault(); });
$("#chat-log").addEventListener("drop", (e) => {
  if (!hasSkill(bySlimeId(selectedId), "reader")) return;
  e.preventDefault();
  attachFiles([...e.dataTransfer.files]);
});

$("#inbox-btn").addEventListener("click", () => { $("#inbox").hidden = !$("#inbox").hidden; });
$("#inbox-close").addEventListener("click", () => { $("#inbox").hidden = true; });

// ---------------------------------------------------------------- wiring

$("#new-slime").addEventListener("click", () => openCreator());
$("#edit-slime").addEventListener("click", () => openCreator(selectedId));
$("#close-chat").addEventListener("click", closeChat);
$("#render-btn").addEventListener("click", openRenderPanel);
$("#render-close").addEventListener("click", () => { $("#render-panel").hidden = true; });
$("#randomize").addEventListener("click", () => {
  const keep = { name: draft.name, role: draft.role };
  draft = { ...draft, ...randomSlime(), skills: draft.skills, ...(editingId ? keep : {}) };
  syncCreator();
});
$("#cancel").addEventListener("click", closeCreator);
$("#delete-slime").addEventListener("click", deleteSlime);
$("#creator-form").addEventListener("submit", saveSlime);
$("#creator").addEventListener("click", (e) => { if (e.target.id === "creator") closeCreator(); });
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if (!$("#creator").hidden) closeCreator();
  else if (!$("#inbox").hidden) $("#inbox").hidden = true;
  else if (selectedId) closeChat();
});

$("#chat-form").addEventListener("submit", sendMessage);
$("#chat-input").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); $("#chat-form").requestSubmit(); }
});

init();
