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
let selectedId = null;

const draw = (s) => slimeSVG(s, OPTIONS.colors);
const bySlimeId = (id) => slimes.find((s) => s.id === id);

async function init() {
  const res = await fetch("/api/village");
  const data = await res.json();
  OPTIONS = data.options;
  MAX_SLIMES = data.max_slimes;
  slimes = data.slimes;
  buildCreatorOptions();
  renderRoom();
  setInterval(wander, 1200);
}

// ---------------------------------------------------------------- room

function renderRoom() {
  const floor = $("#floor");
  for (const id of Object.keys(els)) {
    if (!bySlimeId(id)) { els[id].remove(); delete els[id]; }
  }
  for (const s of slimes) {
    let el = els[s.id];
    if (!el) {
      el = document.createElement("div");
      el.className = "slime";
      el.innerHTML = `<div class="bubble"></div><div class="body"></div><div class="tag"></div>`;
      el.addEventListener("click", () => selectSlime(s.id));
      floor.appendChild(el);
      els[s.id] = el;
      place(el, rand(10, 85), rand(4, 42), true);
      el._next = Date.now() + rand(800, 4000);
    }
    el.querySelector(".body").innerHTML = draw(s);
    el.querySelector(".tag").textContent = s.name;
    el.title = `${s.name}${s.role ? " · " + s.role : ""}`;
    el.classList.toggle("selected", s.id === selectedId);
  }
  $("#empty-room").hidden = slimes.length > 0;
  $("#count").textContent = `${slimes.length} / ${MAX_SLIMES} slimes`;
  $("#new-slime").disabled = slimes.length >= MAX_SLIMES;
}

// Slimes further back (higher up the floor) are drawn smaller and behind.
function place(el, x, y, instant) {
  if (instant) el.style.transition = "none";
  el.style.left = x + "%";
  el.style.bottom = y + "%";
  el.style.setProperty("--depth", (1 - y / 100 * 0.75).toFixed(3));
  el.style.zIndex = String(100 - Math.round(y));
  el._x = x; el._y = y;
  if (instant) requestAnimationFrame(() => (el.style.transition = ""));
}

function wander() {
  const now = Date.now();
  for (const [id, el] of Object.entries(els)) {
    if (busy.has(id) || now < el._next) continue;
    const x = Math.min(88, Math.max(8, el._x + rand(-22, 22)));
    const y = Math.min(44, Math.max(3, el._y + rand(-12, 12)));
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
  selectedId = id;
  renderRoom();
  renderChat();
  const s = bySlimeId(id);
  if (s && !busy.has(id)) showBubble(id, "Hi! 👋", 1500);
  $("#chat-input").focus();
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

  const log = $("#chat-log");
  log.innerHTML = "";
  const msgs = chats[s.id] || [];
  if (!msgs.length) addMsg("hint", `Say hi to ${s.name}!`);
  for (const m of msgs) addMsg(m.error ? "assistant error" : m.role, m.pending && !m.content ? "…" : m.content);
  $("#chat-send").disabled = busy.has(s.id);
}

function addMsg(cls, text) {
  const div = document.createElement("div");
  div.className = "msg " + cls;
  div.textContent = text;
  const log = $("#chat-log");
  log.appendChild(div);
  log.scrollTop = log.scrollHeight;
  return div;
}

async function sendMessage(e) {
  e.preventDefault();
  const id = selectedId;
  const s = bySlimeId(id);
  const input = $("#chat-input");
  const text = input.value.trim();
  if (!s || !text || busy.has(id)) return;
  input.value = "";

  const msgs = (chats[id] ||= []);
  const userMsg = { role: "user", content: text };
  const reply = { role: "assistant", content: "", pending: true };
  msgs.push(userMsg, reply);
  const history = msgs.filter((m) => !m.pending && !m.error).map(({ role, content }) => ({ role, content }));

  busy.add(id);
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
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      reply.content += decoder.decode(value, { stream: true });
      if (selectedId === id) {
        const last = $("#chat-log").lastElementChild;
        if (last) { last.textContent = reply.content; $("#chat-log").scrollTop = 1e9; }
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
    custom_personality: "",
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

function openCreator(id) {
  editingId = id || null;
  draft = id ? { ...bySlimeId(id) } : randomSlime();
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

// ---------------------------------------------------------------- wiring

$("#new-slime").addEventListener("click", () => openCreator());
$("#edit-slime").addEventListener("click", () => openCreator(selectedId));
$("#randomize").addEventListener("click", () => {
  const keep = { name: draft.name, role: draft.role };
  draft = { ...draft, ...randomSlime(), ...(editingId ? keep : {}) };
  syncCreator();
});
$("#cancel").addEventListener("click", closeCreator);
$("#delete-slime").addEventListener("click", deleteSlime);
$("#creator-form").addEventListener("submit", saveSlime);
$("#creator").addEventListener("click", (e) => { if (e.target.id === "creator") closeCreator(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("#creator").hidden) closeCreator(); });

$("#chat-form").addEventListener("submit", sendMessage);
$("#chat-input").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); $("#chat-form").requestSubmit(); }
});

init();
