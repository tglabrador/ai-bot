// Slime Village: the room, the slime creator and the chat panel.

const $ = (sel) => document.querySelector(sel);
const rand = (a, b) => a + Math.random() * (b - a);
const pickKey = (obj) => { const k = Object.keys(obj); return k[Math.floor(Math.random() * k.length)]; };

let OPTIONS = null;      // colours, hats, outfits, glasses, personalities (from the server)
let MAX_SLIMES = 12;
let slimes = [];
const chats = {};        // slime id -> [{role, content, pending?, error?}]
const busy = new Set();  // slimes currently answering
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
  setInterval(wander, 1200);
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
      el.innerHTML = `<div class="bubble"></div><div class="body"></div><div class="tag"></div>`;
      el.addEventListener("click", () => selectSlime(s.id));
      floor.appendChild(el);
      els[s.id] = el;
      place(el, rand(10, 85), rand(4, 60), true);
      el._next = Date.now() + rand(800, 4000);
    }
    el.querySelector(".body").innerHTML = draw(s);
    el.querySelector(".tag").textContent = skillIcons(s) + s.name;
    el.title = `${s.name}${s.role ? " · " + s.role : ""}`;
    el.classList.toggle("selected", s.id === selectedId);
    if (seated.has(s.id) && !el._walking) sitAt(s.id, true);
  }
  $("#empty-room").hidden = slimes.length > 0;
  $("#count").textContent = `${slimes.length} / ${MAX_SLIMES} slimes`;
  $("#new-slime").disabled = slimes.length >= MAX_SLIMES;
}

// Things further back (higher up the floor) are drawn smaller and behind.
// Each depth has three layers: chair (0), slime (1), desk (2).
const depthAt = (y) => 1 - y / 100 * 0.75;

function place(el, x, y, instant, layer = 1, dx = 0, dy = 0) {
  if (instant) el.style.transition = "none";
  const d = depthAt(y);
  el.style.left = dx ? `calc(${x}% + ${(dx * d).toFixed(1)}px)` : x + "%";
  el.style.bottom = dy ? `calc(${y}% + ${(dy * d).toFixed(1)}px)` : y + "%";
  el.style.setProperty("--depth", d.toFixed(3));
  el.style.zIndex = String((100 - Math.round(y)) * 3 + layer);
  el._x = x; el._y = y;
  if (instant) requestAnimationFrame(() => (el.style.transition = ""));
}

// ---------------------------------------------------------------- desks

// Up to 12 desks: 3 rows of 4, front row first.
function deskSpot(i) {
  return { x: 14 + (i % 4) * 24, y: [9, 35, 61][Math.floor(i / 4)] ?? 61 };
}
const SEAT_DX = 19, SEAT_DY = 21;   // where the slime sits, relative to its desk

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
  place(d.chair, spot.x, spot.y, true, 0);
  place(d.desk, spot.x, spot.y, true, 2);
  d.desk.querySelector("b").textContent = s.role || "Villager";
  d.desk.querySelector("span").textContent = s.name;
  d.desk.title = `${s.name}'s desk: click to chat`;
  d.desk.setAttribute("aria-label", d.desk.title);
  d.desk.classList.toggle("selected", s.id === selectedId);
  d.desk.classList.toggle("in-use", seated.has(s.id));
  d.desk.classList.toggle("working", busy.has(s.id));
}

// Walk a slime to its desk and sit down.
function sitAt(id, instant) {
  const el = els[id];
  const i = slimes.findIndex((s) => s.id === id);
  if (!el || i < 0) return;
  const spot = deskSpot(i);
  seated.add(id);
  if (instant) {
    el.classList.add("seated");
    place(el, spot.x, spot.y, true, 1, SEAT_DX, SEAT_DY);
    return;
  }
  el._walking = true;
  el.classList.add("moving");
  place(el, spot.x, spot.y, false, 1, SEAT_DX, SEAT_DY);
  setTimeout(() => {
    el._walking = false;
    el.classList.remove("moving");
    if (seated.has(id)) el.classList.add("seated");
  }, 2400);
}

function standUp(id) {
  const el = els[id];
  seated.delete(id);
  if (!el) return;
  el.classList.remove("seated");
  // Step out in front of the desk, then wander as usual.
  place(el, el._x, Math.max(2, el._y - 8));
  el._next = Date.now() + 2500;
}

// Seat whoever should be at work, and let everyone else get up.
function syncSeats() {
  for (const s of slimes) {
    const atWork = s.id === selectedId || busy.has(s.id);
    if (atWork && !seated.has(s.id)) sitAt(s.id);
    else if (!atWork && seated.has(s.id)) standUp(s.id);
  }
  renderRoom();
}

function wander() {
  const now = Date.now();
  for (const [id, el] of Object.entries(els)) {
    if (busy.has(id) || seated.has(id) || now < el._next) continue;
    const x = Math.min(88, Math.max(8, el._x + rand(-22, 22)));
    const y = Math.min(62, Math.max(3, el._y + rand(-12, 12)));
    el.classList.add("moving");
    place(el, x, y);
    setTimeout(() => el.classList.remove("moving"), 2400);
    el._next = now + rand(3500, 9000);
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
  const history = msgs.filter((m) => !m.pending && !m.error)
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
