// Slime Village: the room, the slime creator and the chat panel.

const $ = (sel) => document.querySelector(sel);
const rand = (a, b) => a + Math.random() * (b - a);
const pickKey = (obj) => { const k = Object.keys(obj); return k[Math.floor(Math.random() * k.length)]; };

let OPTIONS = null;      // colours, hats, outfits, glasses, personalities (from the server)
let slimes = [];
// slime id -> {current: topic id, topics: [{id, title, updated, messages: [{role, content, ...}]}]}
const topics = {};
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
  slimes = data.slimes;
  ROOMS = data.rooms;
  OFFICE = data;
}

// ---- which AI answers: Claude, with the free local AI as backup
async function loadAI(change) {
  const res = await fetch("/api/ai", change ? { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ai: change }) } : {});
  const ai = await res.json();
  $("#ai-mode").value = ai.ai;
  const dot = $("#ai-dot");
  const localOk = ai.local.ready;
  const ok = ai.ai === "local" ? localOk : ai.ai === "claude" ? ai.claude_key : ai.claude_key || localOk;
  const resting = ai.ai === "auto" && ai.claude_resting > 0;
  dot.className = "ai-dot " + (resting ? "rest" : ok ? "ok" : "bad");
  dot.title = [
    resting ? `Claude: resting after a limit (${ai.claude_rest_why}). Back in about ${Math.ceil(ai.claude_resting / 60)} min; the free local AI answers until then.`
      : ai.claude_key ? "Claude: key found" : "Claude: no key in .env",
    localOk ? `Free local AI: ready (${ai.local.model})` : ai.local.running ? `Free local AI: Ollama is running but ${ai.local.model} isn't downloaded` : "Free local AI: Ollama isn't running",
  ].join("\n");
}

async function init() {
  await loadVillage();
  loadAI();
  setInterval(() => loadAI(), 30000);   // keep the dot current (Claude coming back after a limit)
  try { Object.assign(topics, await (await fetch("/api/chats")).json()); } catch { /* no saved chats */ }
  renderDock();
  buildCreatorOptions();
  renderRoom();
  loadInbox();
  requestAnimationFrame(tick);
}

// ---------------------------------------------------------------- office floor plan
// The office is a floor plan of rooms (departments) on both sides of a hallway.
// Each room holds the desks of its slimes; slimes walk around inside their room.
// Positions are in px inside the room; a thing's (x, y) is its bottom-centre.

const WALL_H = 46;        // the room's back wall strip
const CELL_W = 108;       // room for one desk across
const ROW_H = 104;        // one row of desks, with the aisle under it
const DESK_DROP = 84;     // desk bottom, from the top of its row
const LOUNGE_H = 84;      // open floor at the front of the room
const PAD = 14;
const SEAT_DX = 11, SEAT_UP = 30;   // where a slime sits, relative to its desk

const LOUNGE_DECOR = {
  wood: ["🛋️", "🪴"], tile: ["🖨️", "🗄️", "🪴"], carpet: ["🛋️", "📚", "🪴"],
  studio: ["🎥", "💡", "🪴"], green: ["☕", "🪴"], marble: ["🗿", "🪴"],
};
const WALL_DECOR = {
  wood: ["🖼️", "🗄️", "🏆"], tile: ["🖥️", "📊", "🖥️"], carpet: ["📚", "📚", "🕯️"],
  studio: ["🔴 ON AIR", "🎞️"], green: ["🖼️", "🌤️"], marble: ["🖼️", "⏰"],
};

let ROOMS = [];
let OFFICE = { floors: {}, room_icons: [] };
const pick = (list) => list[Math.floor(Math.random() * list.length)];
const roomEls = {};       // room id -> room element
const layouts = {};       // room id -> {w, h, cols, cellW, rows, loungeTop}

function roomOf(s) { return roomEls[s.room] ? s.room : ROOMS[0]?.id; }
const slimesIn = (roomId) => slimes.filter((s) => roomOf(s) === roomId);

function renderRoom() {
  // Rooms: alternate left and right of the hallway.
  for (const id of Object.keys(roomEls)) {
    if (!ROOMS.find((r) => r.id === id)) { roomEls[id].remove(); delete roomEls[id]; }
  }
  ROOMS.forEach((r, i) => {
    let el = roomEls[r.id];
    if (!el) {
      el = document.createElement("div");
      el.innerHTML = `<div class="room-wall"><span class="room-sign"></span><span class="wall-decor"></span>
        <span class="room-tools">
          <button type="button" class="room-tool" data-act="sleep" title="Put everyone in this room to sleep">💤</button>
          <button type="button" class="room-tool" data-act="wake" title="Wake everyone in this room">☀️</button>
          <button type="button" class="room-tool" data-act="edit" title="Edit room">✏️</button>
        </span></div>
        <div class="room-door"></div><div class="lounge-decor"></div>`;
      el.querySelector(".room-tools").addEventListener("click", (e) => {
        const act = e.target.closest("[data-act]")?.dataset.act;
        if (act === "edit") openRoomEditor(r.id);
        else if (act) setRoomAwake(r.id, act === "wake");
      });
      roomEls[r.id] = el;
    }
    el.className = `room-box floor-${r.floor} ${i % 2 ? "side-right" : "side-left"}`;
    el.querySelector(".room-sign").textContent = `${r.icon} ${r.name}`;
    el.querySelector(".wall-decor").textContent = (WALL_DECOR[r.floor] || []).join("  ");
    el.querySelector(".lounge-decor").innerHTML = (LOUNGE_DECOR[r.floor] || []).map((d) => `<span>${d}</span>`).join("");
  });
  for (const [sel, side] of [["#col-left", 0], ["#col-right", 1]]) {
    const want = ROOMS.filter((_, i) => i % 2 === side).map((r) => roomEls[r.id]);
    const col = $(sel);
    if (want.some((el, i) => col.children[i] !== el) || col.children.length !== want.length) col.replaceChildren(...want);
  }

  for (const r of ROOMS) layoutRoom(r);

  // Slimes and desks
  for (const id of Object.keys(els)) {
    if (!bySlimeId(id)) { els[id].remove(); delete els[id]; }
  }
  for (const id of Object.keys(desks)) {
    if (!bySlimeId(id)) { desks[id].desk.remove(); desks[id].chair.remove(); delete desks[id]; seated.delete(id); }
  }
  for (const r of ROOMS) slimesIn(r.id).forEach((s, i) => renderDesk(s, r.id, i));
  for (const s of slimes) renderSlime(s);

  $("#empty-room").hidden = slimes.length > 0;
  const working = slimes.filter((s) => s.awake).length;
  $("#count").textContent = `${slimes.length} slimes · ${working} working`;
}

function layoutRoom(r) {
  const el = roomEls[r.id];
  const n = slimesIn(r.id).length;
  const w = el.clientWidth || 300;
  const cols = Math.max(1, Math.floor((w - PAD * 2) / CELL_W));
  const rows = Math.ceil(n / cols);
  const loungeTop = WALL_H + 8 + rows * ROW_H;
  const h = loungeTop + LOUNGE_H;
  el.style.height = h + "px";
  layouts[r.id] = { w, h, cols, cellW: (w - PAD * 2) / cols, rows, loungeTop };
  el.querySelector(".room-door").style.top = (loungeTop + 18) + "px";
}

function deskSpot(roomId, i) {
  const L = layouts[roomId];
  const col = i % L.cols, row = Math.floor(i / L.cols);
  return { x: PAD + L.cellW * (col + 0.5), y: WALL_H + 8 + row * ROW_H + DESK_DROP };
}

// Put an element's bottom-centre at (x, y) inside its room; lower = in front.
function place(el, x, y, layer = 1, depthY = y) {
  el.style.left = x + "px";
  el.style.top = y + "px";
  el.style.zIndex = String(Math.round(depthY) * 3 + layer);
}

function setPos(el, x, y, depthY = y) {
  el._x = x; el._y = y;
  place(el, x, y, 1, depthY);
}

function renderDesk(s, roomId, i) {
  let d = desks[s.id];
  if (!d) {
    const chair = document.createElement("div");
    chair.className = "chair";
    chair.innerHTML = chairSVG();
    const desk = document.createElement("div");
    desk.className = "desk";
    desk.innerHTML = deskSVG() + `<div class="desk-sign"><b></b><span></span></div>`;
    desk.addEventListener("click", () => selectSlime(s.id));
    desk.tabIndex = 0;
    desk.setAttribute("role", "button");
    desk.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); selectSlime(s.id); } });
    d = desks[s.id] = { desk, chair };
  }
  const room = roomEls[roomId];
  if (d.desk.parentElement !== room) room.append(d.chair, d.desk);
  const spot = deskSpot(roomId, i);
  place(d.chair, spot.x, spot.y, 0);
  place(d.desk, spot.x, spot.y, 2);
  d.spot = spot;
  d.desk.querySelector("b").textContent = s.role || "Villager";
  d.desk.querySelector("span").textContent = s.name;
  d.desk.title = `${s.name}'s desk: click to chat`;
  d.desk.setAttribute("aria-label", d.desk.title);
  d.desk.classList.toggle("selected", s.id === selectedId);
  d.desk.classList.toggle("in-use", seated.has(s.id) && s.awake);
  d.desk.classList.toggle("working", busy.has(s.id) || rendering.has(s.id));
  d.desk.classList.toggle("sleeping", !s.awake);
}

function renderSlime(s) {
  const room = roomEls[roomOf(s)];
  let el = els[s.id];
  if (!el) {
    el = document.createElement("div");
    el.className = "slime";
    el.innerHTML = `<div class="bubble"></div><button type="button" class="chat-icon" title="Chat" aria-label="Chat">💬</button><span class="zzz" aria-hidden="true">z<small>z</small></span><div class="figure"><div class="shadow"></div><div class="body"><div class="flip"></div></div></div><div class="tag"></div>`;
    el.addEventListener("click", () => selectSlime(s.id));
    els[s.id] = el;
    el._mode = "idle";
    el._path = [];
    el._next = performance.now() + rand(500, 4000);
  }
  if (el.parentElement !== room) {          // new, or moved to another room
    room.appendChild(el);
    el._mode = "idle"; el._path = [];
    if (seated.has(s.id)) { seated.delete(s.id); el.classList.remove("seated"); }
    const L = layouts[roomOf(s)];
    setPos(el, rand(PAD + 20, L.w - PAD - 20), rand(L.loungeTop + 34, L.h - 12));
  }
  el.querySelector(".flip").innerHTML = draw(s);
  el.querySelector(".tag").textContent = skillIcons(s) + s.name;
  el.title = `${s.name}${s.role ? " · " + s.role : ""}${s.awake ? "" : " (asleep)"}`;
  el.classList.toggle("selected", s.id === selectedId);
  el.classList.toggle("awake", !!s.awake);
  el.querySelector(".chat-icon").setAttribute("aria-label", `Chat with ${s.name}`);
  if (el._mode === "seated") snapToSeat(s.id);   // desks move when slimes come and go
  if (!el._started) {                             // first draw: sleepers start at their desk
    el._started = true;
    if (!s.awake) { seated.add(s.id); snapToSeat(s.id); el._mode = "seated"; el.classList.add("seated", "asleep"); }
  }
}

function seatOf(id) {
  const spot = desks[id].spot;
  return { x: spot.x + SEAT_DX, y: spot.y - SEAT_UP, depthY: spot.y };
}

function snapToSeat(id) {
  const seat = seatOf(id);
  setPos(els[id], seat.x, seat.y, seat.depthY);
}

// ---------------------------------------------------------------- walking
// Slimes walk at a steady pace, turn to face where they're going, use the gaps
// between desks to change rows, pause, and sometimes visit things or each other.

const WALK_SPEED = 46;     // px per second

// Gaps between desk columns, where a slime can walk between rows.
function gapsOf(roomId) {
  const L = layouts[roomId];
  const gaps = [];
  for (let k = 0; k <= L.cols; k++) gaps.push(Math.min(L.w - PAD - 6, Math.max(PAD + 6, PAD + L.cellW * k)));
  return gaps;
}

function routeTo(el, roomId, x, y, depthY = y) {
  if (Math.abs(el._y - y) < 3) return [{ x, y, depthY }];
  const gaps = gapsOf(roomId);
  const gx = gaps.reduce((a, b) => (Math.abs(b - el._x) + Math.abs(b - x) < Math.abs(a - el._x) + Math.abs(a - x) ? b : a));
  return [{ x: gx, y: el._y }, { x: gx, y }, { x, y, depthY }];
}

function walk(el, roomId, x, y, onArrive, depthY) {
  el._path = routeTo(el, roomId, x, y, depthY);
  el._onArrive = onArrive || null;
  if (el._mode !== "toSeat") el._mode = "walk";
  el.classList.add("walking");
}

// Walk to the desk and sit (and fall asleep there if idle).
function sitAt(id) {
  const el = els[id], s = bySlimeId(id);
  if (!el || !s) return;
  seated.add(id);
  el.classList.remove("seated", "asleep");
  const seat = seatOf(id);
  el._mode = "toSeat";
  el.classList.add("hurry");
  walk(el, roomOf(s), seat.x, seat.y, () => {
    el.classList.remove("hurry", "walking");
    el._mode = "seated";
    el.classList.add("seated");
    el.classList.toggle("asleep", !bySlimeId(id)?.awake);
    setFacing(el, 1);
  }, seat.depthY);
}

function standUp(id) {
  const el = els[id], s = bySlimeId(id);
  seated.delete(id);
  if (!el || !s) return;
  el.classList.remove("seated", "hurry", "asleep");
  el._mode = "idle";
  const L = layouts[roomOf(s)];
  walk(el, roomOf(s), el._x + rand(-30, 30), rand(L.loungeTop + 34, L.h - 12), () => idleFor(el, 1500, 4000));
}

function setFacing(el, dir) { el.classList.toggle("facing-left", dir < 0); }

function idleFor(el, min, max) {
  el._mode = "idle";
  el.classList.remove("walking");
  el._next = performance.now() + rand(min, max);
}

const SMALL_TALK = [["Hey!", "Hi! 😄"], ["Coffee?", "Always ☕"], ["Nice hat!", "Thanks ✨"],
  ["Busy day?", "Very! 💼"], ["Did you see that?", "Wow 👀"], ["High five!", "✋"]];
const LOUNGE_SAY = ["*stretches*", "☕ break", "🌿", "*hums*", "✨"];

function chooseNext(id, el, now) {
  const s = bySlimeId(id);
  const roomId = roomOf(s);
  const L = layouts[roomId];
  const roll = Math.random();
  if (roll < 0.2) {
    const others = slimesIn(roomId).filter((o) => o.id !== id && els[o.id]?._mode === "idle" && !seated.has(o.id));
    if (others.length) {
      const o = pick(others), other = els[o.id];
      other._next = now + 9000;
      const side = el._x < other._x ? -1 : 1;
      walk(el, roomId, Math.min(L.w - PAD - 20, Math.max(PAD + 20, other._x + side * 44)), other._y, () => {
        setFacing(el, -side); setFacing(other, side);
        const [a, b] = pick(SMALL_TALK);
        showBubble(id, a, 2200);
        setTimeout(() => showBubble(o.id, b, 2200), 900);
        idleFor(el, 3500, 6000);
        other._next = performance.now() + rand(3000, 5000);
      });
      return;
    }
  }
  if (roll < 0.3) {
    el.classList.add("jump");
    setTimeout(() => el.classList.remove("jump"), 700);
    idleFor(el, 2000, 5000);
    return;
  }
  if (roll < 0.42) {
    setFacing(el, el.classList.contains("facing-left") ? 1 : -1);
    idleFor(el, 1500, 3500);
    return;
  }
  // Stroll: mostly around the open floor, sometimes along an aisle between desks.
  let y;
  if (L.rows && Math.random() < 0.35) y = deskSpotRowAisle(roomId, Math.floor(Math.random() * L.rows));
  else y = rand(L.loungeTop + 34, L.h - 12);
  walk(el, roomId, rand(PAD + 20, L.w - PAD - 20), y, () => {
    if (Math.random() < 0.25) showBubble(id, pick(LOUNGE_SAY), 1800);
    idleFor(el, 2500, 8000);
  });
}

const deskSpotRowAisle = (roomId, row) => WALL_H + 8 + row * ROW_H + DESK_DROP + 14;

let lastFrame = performance.now();
function tick(now) {
  const dt = Math.min(0.05, (now - lastFrame) / 1000);
  lastFrame = now;
  for (const [id, el] of Object.entries(els)) {
    const mode = el._mode;
    if (mode === "walk" || mode === "toSeat") {
      const target = el._path[0];
      if (!target) continue;
      const step = WALK_SPEED * (mode === "toSeat" ? 3 : 1) * dt;
      const dx = target.x - el._x, dy = target.y - el._y;
      const dist = Math.hypot(dx, dy);
      if (Math.abs(dx) > 0.5) setFacing(el, Math.sign(dx));
      if (dist <= step) {
        el._path.shift();
        setPos(el, target.x, target.y, el._path.length ? target.y : (target.depthY ?? target.y));
        if (!el._path.length) {
          el.classList.remove("walking");
          const done = el._onArrive;
          el._onArrive = null;
          if (el._mode === "walk") el._mode = "idle";
          if (done) done(); else idleFor(el, 2500, 7000);
        }
      } else {
        setPos(el, el._x + dx / dist * step, el._y + dy / dist * step);
      }
    } else if (mode === "idle" && !seated.has(id) && now >= el._next) {
      chooseNext(id, el, now);
    }
  }
  requestAnimationFrame(tick);
}

// Who should be at their desk: the slime you're chatting with, anyone working on
// something, and every idle (sleeping) slime.
function syncSeats() {
  for (const s of slimes) {
    const atDesk = s.id === selectedId || busy.has(s.id) || rendering.has(s.id) || !s.awake;
    const el = els[s.id];
    if (atDesk && !seated.has(s.id)) sitAt(s.id);
    else if (!atDesk && seated.has(s.id)) standUp(s.id);
    else if (atDesk && el?._mode === "seated") el.classList.toggle("asleep", !s.awake);
  }
  renderRoom();
}

// ---------------------------------------------------------------- working / idle

async function setAwake(id, awake) {
  const s = bySlimeId(id);
  if (!s || s.awake === awake) return;
  s.awake = awake;
  syncSeats();
  if (selectedId === id) renderChat();
  showBubble(id, awake ? "I'm up! ☀️" : "Zzz… 💤", 1800);
  await fetch(`/api/slimes/${id}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(s) });
}

async function setRoomAwake(roomId, awake) {
  for (const s of slimesIn(roomId)) {
    if (busy.has(s.id) || rendering.has(s.id)) continue;   // don't nap mid-job
    await setAwake(s.id, awake);
  }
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

// ---------------------------------------------------------------- rooms editor

let roomDraft = null;

function openRoomEditor(roomId) {
  const r = ROOMS.find((x) => x.id === roomId);
  roomDraft = r ? { ...r } : { name: "", icon: "✂️", floor: "marble" };
  $("#room-title").textContent = r ? `Edit ${r.name}` : "New room";
  $("#room-name").value = roomDraft.name;
  $("#room-icons").innerHTML = OFFICE.room_icons.map((ic) => `<button type="button" class="chip" data-key="${ic}">${ic}</button>`).join("");
  $("#room-floors").innerHTML = Object.entries(OFFICE.floors).map(([k, label]) =>
    `<button type="button" class="chip floor-chip floor-${k}" data-key="${k}">${label}</button>`).join("");
  const count = r ? slimesIn(r.id).length : 0;
  $("#room-delete").hidden = !r;
  $("#room-delete").disabled = count > 0 || ROOMS.length <= 1;
  $("#room-delete").title = count ? "Move this room's slimes to another room first" : "";
  $("#room-error").hidden = true;
  syncRoomEditor();
  $("#room-modal").hidden = false;
  $("#room-name").focus();
}

function syncRoomEditor() {
  for (const b of document.querySelectorAll("#room-icons [data-key]")) b.classList.toggle("active", b.dataset.key === roomDraft.icon);
  for (const b of document.querySelectorAll("#room-floors [data-key]")) b.classList.toggle("active", b.dataset.key === roomDraft.floor);
}

async function saveRoom(e) {
  e.preventDefault();
  roomDraft.name = $("#room-name").value.trim() || "New room";
  const res = await fetch(roomDraft.id ? `/api/rooms/${roomDraft.id}` : "/api/rooms", {
    method: roomDraft.id ? "PUT" : "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(roomDraft),
  });
  const room = await res.json();
  if (!res.ok) { $("#room-error").textContent = room.error; $("#room-error").hidden = false; return; }
  const i = ROOMS.findIndex((x) => x.id === room.id);
  if (i >= 0) ROOMS[i] = room; else ROOMS.push(room);
  $("#room-modal").hidden = true;
  buildRoomChips();
  renderRoom();
  roomEls[room.id]?.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

async function deleteRoom() {
  if (!roomDraft?.id || !armed($("#room-delete"), "Click again to delete")) return;
  const res = await fetch(`/api/rooms/${roomDraft.id}`, { method: "DELETE" });
  const data = await res.json();
  if (!res.ok) { $("#room-error").textContent = data.error; $("#room-error").hidden = false; return; }
  ROOMS = ROOMS.filter((x) => x.id !== roomDraft.id);
  $("#room-modal").hidden = true;
  buildRoomChips();
  renderRoom();
}

// ---------------------------------------------------------------- chat

// ---- topics: each slime keeps several conversations
function topicsOf(id) {
  const t = (topics[id] ||= { current: null, topics: [] });
  t.topics ||= [];
  return t;
}

function newTopic(id) {
  const t = topicsOf(id);
  const empty = t.topics.find((x) => !x.messages.length);
  const topic = empty || { id: Date.now().toString(36), title: "New topic", updated: Date.now(), messages: [] };
  if (!empty) t.topics.unshift(topic);
  t.current = topic.id;
  return topic;
}

function curTopic(id) {
  const t = topicsOf(id);
  return t.topics.find((x) => x.id === t.current) || newTopic(id);
}
const curMsgs = (id) => curTopic(id).messages;

function switchTopic(topicId) {
  topicsOf(selectedId).current = topicId;
  renderChat();
  saveChat(selectedId);
  $("#chat-input").focus();
}

function timeAgo(ms) {
  if (!ms) return "";
  const m = Math.round((Date.now() - ms) / 60000);
  if (m < 1) return "now";
  if (m < 60) return m + "m";
  if (m < 1440) return Math.round(m / 60) + "h";
  return Math.round(m / 1440) + "d";
}

function renderTopics(s) {
  const t = topicsOf(s.id);
  const list = $("#topic-list");
  list.innerHTML = "";
  const sorted = [...t.topics].sort((a, b) => (b.updated || 0) - (a.updated || 0));
  for (const topic of sorted) {
    const row = document.createElement("div");
    row.className = "topic" + (topic.id === t.current ? " active" : "");
    row.innerHTML = `<button type="button" class="topic-open"><b></b><small></small></button>
      <span class="topic-tools"><button type="button" data-act="rename" title="Rename">✏️</button><button type="button" data-act="delete" title="Delete">🗑</button></span>`;
    row.querySelector("b").textContent = topic.title;
    const last = [...topic.messages].reverse().find((m) => m.role === "assistant" || m.role === "user");
    row.querySelector("small").textContent = topic.messages.length
      ? `${timeAgo(topic.updated)} · ${(last?.content || "").replace(/\s+/g, " ").slice(0, 40)}` : "No messages yet";
    row.querySelector(".topic-open").addEventListener("click", () => switchTopic(topic.id));
    row.querySelector(".topic-tools").addEventListener("click", (e) => {
      const act = e.target.closest("[data-act]")?.dataset.act;
      if (act === "rename") {
        // type the new name right in the list: Enter saves, Esc cancels
        const input = document.createElement("input");
        input.className = "topic-rename";
        input.value = topic.title;
        input.maxLength = 60;
        row.querySelector(".topic-open").replaceWith(input);
        input.focus(); input.select();
        let done = false;
        const finish = (save) => {
          if (done) return;
          done = true;
          if (save && input.value.trim()) { topic.title = input.value.trim(); saveChat(s.id); }
          renderChat();
        };
        input.addEventListener("keydown", (ev) => {
          if (ev.key === "Enter") { ev.preventDefault(); finish(true); }
          if (ev.key === "Escape") { ev.preventDefault(); ev.stopPropagation(); finish(false); }
        });
        input.addEventListener("blur", () => finish(true));
      } else if (act === "delete" && armed(e.target.closest("[data-act]"), "Delete?")) {
        t.topics = t.topics.filter((x) => x.id !== topic.id);
        if (t.current === topic.id) t.current = null;
        renderChat(); saveChat(s.id);
      }
    });
    list.appendChild(row);
  }
}

// The dock: recent chats as little slime heads at the bottom of the screen.
function renderDock() {
  const dock = $("#chat-dock");
  const recent = slimes.filter((s) => s.id === selectedId || busy.has(s.id) || topicsOf(s.id).topics.some((x) => x.messages.length))
    .sort((a, b) => Math.max(0, ...topicsOf(b.id).topics.map((x) => x.updated || 0)) - Math.max(0, ...topicsOf(a.id).topics.map((x) => x.updated || 0)))
    .slice(0, 6);
  dock.innerHTML = "";
  dock.hidden = !recent.length && !selectedId;
  for (const s of recent) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "dock-head" + (s.id === selectedId ? " active" : "") + (busy.has(s.id) ? " busy" : "") + (s.awake ? "" : " asleep");
    b.title = `Chat with ${s.name}`;
    b.innerHTML = draw(s);
    b.addEventListener("click", () => (s.id === selectedId ? closeChat() : selectSlime(s.id)));
    dock.appendChild(b);
  }
}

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
  $("#chat-panel").hidden = !s;
  $("#chat-panel").classList.toggle("open", !!s);
  renderDock();
  if (!s) return;
  $("#chat-topic").textContent = "💬 " + curTopic(s.id).title;
  renderTopics(s);

  $("#chat-avatar").innerHTML = draw(s);
  $("#chat-name").textContent = s.name;
  const persona = OPTIONS.personalities[s.personality]?.label || "";
  $("#chat-meta").textContent = [s.role || "Villager", persona].join(" · ");
  $("#chat-attach").hidden = !hasSkill(s, "reader");
  $("#render-btn").hidden = !hasSkill(s, "shorts");
  $("#awake-btn").textContent = s.awake ? "☀️ Working" : "💤 Idle";
  $("#awake-btn").classList.toggle("is-idle", !s.awake);
  $("#awake-btn").title = s.awake ? "Working: click to put to sleep (idle)" : "Idle (asleep): click to wake up";
  if (!hasSkill(s, "shorts")) $("#render-panel").hidden = true;
  renderPendingFiles();
  $("#chat-skills").innerHTML = (s.skills || []).map((k) => {
    const sk = OPTIONS.skills[k];
    return sk ? `<span class="skill-pill" title="${sk.blurb}">${sk.icon} ${sk.label}</span>` : "";
  }).join("");

  const log = $("#chat-log");
  log.innerHTML = "";
  const msgs = curMsgs(s.id);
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
    if (!f.url?.startsWith("/files/") && !f.url?.startsWith("/edits/")) continue;
    if (f.video) {
      const box = document.createElement("div");
      box.className = "msg-video";
      box.innerHTML = `<video controls preload="metadata" playsinline></video><a download>⬇ Download</a>`;
      box.querySelector("video").src = f.url;
      box.querySelector("a").href = f.url;
      box.querySelector("a").textContent = "⬇ " + f.name;
      div.appendChild(box);
      continue;
    }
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
  if (m.engine && m.role === "assistant" && !m.pending && !m.error) {
    const e = document.createElement("div");
    e.className = "msg-engine" + (m.engine.startsWith("Free local") ? " local" : "");
    e.textContent = (m.engine.startsWith("Free local") ? "🏠 " : "🧠 ") + m.engine;
    div.appendChild(e);
  }
  if (m.relay?.length > 1) {
    const r = document.createElement("div");
    r.className = "msg-relay";
    r.textContent = "🔗 " + m.relay.join(" → ");
    r.title = "Who worked on this, in order";
    div.appendChild(r);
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

// ---- relay: slimes passing work to each other
const byName = (name) => slimes.find((s) => s.name === name);

function relayEvent(note, reply) {
  if (note.handoff) {
    const { from, to } = note.handoff;
    const giver = byName(from), taker = byName(to);
    if (!taker) return;
    reply.relay ||= [from];
    if (!reply.relay.includes(to)) reply.relay.push(to);
    (reply.helpers ||= []).push(taker.id);
    busy.add(taker.id);
    syncSeats();
    els[taker.id]?.classList.add("thinking");
    if (giver) showBubble(giver.id, `Over to you, ${to}! 📄`, 2200);
    flyPaper(giver?.id, taker.id, "📄", () => showBubble(taker.id, "On it! 📥", 2200));
  } else if (note.returned) {
    const { from, to } = note.returned;
    const helper = byName(from), boss = byName(to);
    if (!helper) return;
    busy.delete(helper.id);
    els[helper.id]?.classList.remove("thinking");
    syncSeats();
    showBubble(helper.id, "Done! ✅", 2000);
    flyPaper(helper.id, boss?.id, "📨");
  }
}

// A little paper flies across the office from one slime to another.
function flyPaper(fromId, toId, icon, done) {
  const a = els[fromId], b = els[toId];
  if (!a || !b) { done?.(); return; }
  const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect();
  const p = document.createElement("div");
  p.className = "flying-paper";
  p.textContent = icon;
  p.style.left = ra.left + ra.width / 2 + "px";
  p.style.top = ra.top + "px";
  document.body.appendChild(p);
  const dx = rb.left - ra.left, dy = rb.top - ra.top;
  p.animate([
    { transform: "translate(-50%, 0) scale(.6)", opacity: 0 },
    { transform: `translate(calc(-50% + ${dx / 2}px), ${dy / 2 - 60}px) scale(1.2) rotate(-12deg)`, opacity: 1, offset: 0.5 },
    { transform: `translate(calc(-50% + ${dx}px), ${dy}px) scale(.8)`, opacity: 0.9 },
  ], { duration: 1100, easing: "ease-in-out" }).onfinish = () => { p.remove(); done?.(); };
}

function bubbleFor(status) {
  if (status.startsWith("Passing to")) return "passing it on… 📄";
  if (status.startsWith("Asking") || status.includes(" · ")) return "delegating… 👑";
  if (status.startsWith("Running") || status.startsWith("Writing")) return "crunching… 🧮";
  if (status.startsWith("Remembered") || status.startsWith("Forgot")) return "noted! 🧠";
  if (status.startsWith("Saved the script")) return "script saved! 🎬";
  if (status.startsWith("Reading")) return "reading… 📖";
  return "searching… 🔍";
}

// Every slime keeps its chat topics on the server (without attached file data).
function saveChat(id) {
  if (!id) return;
  const t = topicsOf(id);
  const body = {
    current: t.current,
    topics: t.topics.map(({ id: tid, title, updated, messages }) => ({
      id: tid, title, updated,
      messages: messages.filter((m) => !m.pending && !m.error)
        .map(({ role, content, sources, files, attached, relay, engine }) => ({ role, content, sources, files, attached, relay, engine })),
    })),
  };
  fetch(`/api/chats/${id}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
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
  const events = (reply.events = []);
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
      if (note.engine) reply.engine = note.engine;
      if (note.handoff || note.returned) events.push(note);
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

  const topic = curTopic(id);
  const msgs = topic.messages;
  if (!msgs.some((m) => m.role === "user") && (topic.title === "New topic" || topic.title === "Chat")) {
    topic.title = text.replace(/\s+/g, " ").slice(0, 40) + (text.length > 40 ? "…" : "");
  }
  topic.updated = Date.now();
  const userMsg = { role: "user", content: text };
  if (files.length) { userMsg.attachments = files; userMsg.attached = files.map((f) => f.name); }
  const reply = { role: "assistant", content: "", pending: true };
  msgs.push(userMsg, reply);
  const history = msgs.filter((m) => !m.pending && !m.error && m.role !== "render")
    .map(({ role, content, attachments }) => (attachments ? { role, content, attachments } : { role, content }));

  if (!s.awake) await setAwake(id, true);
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
    let seenEvents = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      raw += decoder.decode(value, { stream: true });
      parseReply(raw, reply);
      for (; seenEvents < reply.events.length; seenEvents++) relayEvent(reply.events[seenEvents], reply);
      if (reply.status && reply.status !== lastStatus) {
        lastStatus = reply.status;
        showBubble(id, bubbleFor(reply.status));
      }
      if (selectedId === id && curMsgs(id) === msgs) {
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
  for (const hid of reply.helpers || []) { busy.delete(hid); els[hid]?.classList.remove("thinking"); }
  delete reply.helpers; delete reply.events;
  syncSeats();   // gets up if you've moved on to another slime
  topic.updated = Date.now();
  saveChat(id);
  loadAI();
  renderDock();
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
    custom_personality: "", skills: [], awake: true,
    room: ROOMS.find((r) => r.id === bySlimeId(selectedId)?.room)?.id || ROOMS[0]?.id,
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
  buildRoomChips();
  $("#f-room").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-key]");
    if (!btn) return;
    draft.room = btn.dataset.key;
    syncCreator(false);
  });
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

function buildRoomChips() {
  $("#f-room").innerHTML = ROOMS.map((r) => `<button type="button" class="chip" data-key="${r.id}">${r.icon} ${r.name}</button>`).join("");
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
  for (const b of document.querySelectorAll("#f-room [data-key]")) b.classList.toggle("active", b.dataset.key === draft.room);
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

// Ask "are you sure?" on the button itself: the first click arms it, a second click within
// 4 seconds goes ahead. (Works everywhere, unlike confirm() pop-ups.)
function armed(btn, question) {
  if (btn.dataset.armed === "1") { btn.dataset.armed = ""; btn.textContent = btn.dataset.label; return true; }
  btn.dataset.label = btn.textContent;
  btn.dataset.armed = "1";
  btn.textContent = question;
  clearTimeout(btn._disarm);
  btn._disarm = setTimeout(() => { btn.dataset.armed = ""; btn.textContent = btn.dataset.label; }, 4000);
  return false;
}

async function deleteSlime() {
  const s = bySlimeId(editingId);
  if (!s || !armed($("#delete-slime"), `Yes, say goodbye to ${s.name}`)) return;
  await fetch(`/api/slimes/${s.id}`, { method: "DELETE" });
  slimes = slimes.filter((x) => x.id !== s.id);
  delete topics[s.id];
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
  curMsgs(id).push({ role: "render", video, status: "done", file });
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
  curMsgs(id).push(msg);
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
$("#ai-mode").addEventListener("change", (e) => loadAI(e.target.value));
$("#new-topic").addEventListener("click", () => { if (selectedId) { newTopic(selectedId); renderChat(); $("#chat-input").focus(); } });
$("#topics-btn").addEventListener("click", () => $("#chat-panel").classList.toggle("hide-topics"));
$("#awake-btn").addEventListener("click", () => { const s = bySlimeId(selectedId); if (s) setAwake(s.id, !s.awake); });
$("#new-room").addEventListener("click", () => openRoomEditor(null));
$("#room-form").addEventListener("submit", saveRoom);
$("#room-cancel").addEventListener("click", () => { $("#room-modal").hidden = true; });
$("#room-delete").addEventListener("click", deleteRoom);
$("#room-modal").addEventListener("click", (e) => { if (e.target.id === "room-modal") $("#room-modal").hidden = true; });
for (const [sel, key] of [["#room-icons", "icon"], ["#room-floors", "floor"]]) {
  $(sel).addEventListener("click", (e) => {
    const btn = e.target.closest("[data-key]");
    if (btn) { roomDraft[key] = btn.dataset.key; syncRoomEditor(); }
  });
}
let resizeT;
window.addEventListener("resize", () => {
  clearTimeout(resizeT);
  resizeT = setTimeout(() => {
    renderRoom();
    for (const s of slimes) {          // keep walkers inside their (possibly narrower) room
      const el = els[s.id], L = layouts[roomOf(s)];
      if (el && el._mode !== "seated" && el._mode !== "toSeat") {
        el._path = []; el._mode = "idle";
        setPos(el, Math.min(L.w - PAD - 20, Math.max(PAD + 20, el._x)), Math.min(L.h - 12, Math.max(L.loungeTop + 34, el._y)));
      }
    }
  }, 200);
});
$("#render-close").addEventListener("click", () => { $("#render-panel").hidden = true; });
$("#randomize").addEventListener("click", () => {
  const keep = { name: draft.name, role: draft.role };
  draft = { ...draft, ...randomSlime(), skills: draft.skills, room: draft.room, awake: draft.awake, ...(editingId ? keep : {}) };
  syncCreator();
});
$("#cancel").addEventListener("click", closeCreator);
$("#delete-slime").addEventListener("click", deleteSlime);
$("#creator-form").addEventListener("submit", saveSlime);
$("#creator").addEventListener("click", (e) => { if (e.target.id === "creator") closeCreator(); });
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if (!$("#room-modal").hidden) $("#room-modal").hidden = true;
  else if (!$("#creator").hidden) closeCreator();
  else if (!$("#inbox").hidden) $("#inbox").hidden = true;
  else if (selectedId) closeChat();
});

$("#chat-form").addEventListener("submit", sendMessage);
$("#chat-input").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); $("#chat-form").requestSubmit(); }
});

init();
