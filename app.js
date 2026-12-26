// Browser client: shows what the server sends and sends the own controls.
// No game rules here; names, colours and the matrix come from the welcome.
"use strict";

const W = 320, H = 160, SCALE = 3, GRAVITY = 39.24;
const MIN_ANGLE = 5, MAX_ANGLE = 175, MIN_POWER = 15, MAX_POWER = 90;
const PLAYING = -2;
const $ = (id) => document.getElementById(id);

let socket, rules, myId, room, snap, snapAt = 0;
// The seat this tab holds, kept across a reload, and since when it is being looked for again.
let seat = JSON.parse(sessionStorage.getItem("seat") || "null");
let lostAt = 0;
const RETRY_FOR = 55000;
let chosenHead = Number(localStorage.getItem("head") || 0);
let lastEvent = null;
let aim = { angle: 60, power: 50 };
let driving = 0;
// The next throw is the special weapon of the selected party.
let armed = false;
const effects = [];
const flinch = [];
let shake = { until: 0, amp: 0 };
// The party picked in the chooser, before it is confirmed.
let wanted = null;
const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
const headImages = [];
const terrain = new Uint8Array(W * H);
const terrainCanvas = document.createElement("canvas");
terrainCanvas.width = W;
terrainCanvas.height = H;
const terrainContext = terrainCanvas.getContext("2d");
const terrainPixels = terrainContext.createImageData(W, H);
let palette = [];
const canvas = $("canvas");
const g = canvas.getContext("2d");

function rgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [n >> 16, (n >> 8) & 255, n & 255];
}

function send(message) {
  if (socket && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
}

// Several play at this device: the seat that has the turn is "me".
function shared() {
  return !!room && room.host === myId && room.players.some((p) => p.local);
}

function myIndex() {
  if (!room) return -1;
  const own = room.players.findIndex((p) => p.id === myId);
  if (own >= 0 && snap && snap.turn_based && shared() && room.players[snap.active] && room.players[snap.active].local) return snap.active;
  return own;
}

function show(id) {
  for (const section of ["menu", "lobby", "game", "quiz"]) $(section).hidden = section !== id;
  $("pause-button").hidden = id !== "game";
  if (id !== "game") for (const layer of ["pause", "handover", "adbreak", "fact-note", "poll-gain"]) $(layer).hidden = true;
  if (id === "menu") renderMenu();
  placeMusic();
  placeUpdate();
}

// ---------- saved game, ads ----------

function savedGame() {
  try { return JSON.parse(localStorage.getItem("save") || "null"); } catch { return null; }
}

function keepSave(data) {
  try {
    if (data) localStorage.setItem("save", JSON.stringify(data));
    else localStorage.removeItem("save");
  } catch { /* no room: then there is no saved game */ }
}

// Only a game of one's own can be saved; the server answers with `save`.
function requestSave() {
  // A blitz election is over in 90 seconds: nothing to keep.
  if (room && room.solo && snap && snap.result === PLAYING && !blitz()) send({ type: "save" });
}

function adLine() {
  const ads = (rules && rules.texts && rules.texts.ads) || [];
  return ads.length ? ads[Math.floor(Math.random() * ads.length)] : "";
}

function showAd(id) {
  const box = $(id);
  const text = adLine();
  box.textContent = "";
  box.hidden = !text;
  if (!text) return;
  const tag = document.createElement("small");
  tag.textContent = "Anzeige (Satire)";
  box.append(tag, text);
}

function renderMenu() {
  $("resume").hidden = !savedGame();
  if (rules) { showAd("ad-menu"); renderCampaign(); renderTerrain(); renderOrden(); renderDaily(); renderStats(); }
}

// ---------- campaign and medals ----------
// Both live in this browser only: how far the campaign got, which medals.

function campaignWon() {
  return Math.max(0, Number(localStorage.getItem("campaign") || 0));
}

// The lands in which a campaign election was won, by key.
function landsWon() {
  try { return JSON.parse(localStorage.getItem("lands") || "[]"); } catch { return []; }
}

// ---------- landscapes won ----------
// A state election won in a land with its own landscape opens that landscape
// for solo games outside the campaign; the dunes are always open.

/** Keys of the landscapes opened by lands won, in the order of the rules. */
function landscapesOpen() {
  const won = landsWon();
  const lands = (rules.campaign || []).flatMap((stage) => stage.lands || []);
  return (rules.landscapes || []).filter((l) => l.key !== "duenen" && lands.some((land) => land.landscape === l.key && won.includes(land.key))).map((l) => l.key);
}

/** The landscape chosen for solo games, if it is open: an index into the rules' landscapes. */
function terrainWanted() {
  const key = localStorage.getItem("gelaende");
  if (!key || !landscapesOpen().includes(key)) return null;
  const index = (rules.landscapes || []).findIndex((l) => l.key === key);
  return index >= 0 ? index : null;
}

function renderTerrain() {
  const select = $("terrain");
  const shapes = (rules.landscapes || []).filter((l) => l.key !== "duenen");
  select.parentElement.hidden = !shapes.length;
  const open = landscapesOpen();
  const lands = (rules.campaign || []).flatMap((stage) => stage.lands || []);
  const dunes = document.createElement("option");
  dunes.value = "";
  dunes.textContent = "Dünen";
  select.replaceChildren(dunes, ...shapes.map((l) => {
    const option = document.createElement("option");
    option.value = l.key;
    const where = lands.filter((land) => land.landscape === l.key).map((land) => land.name);
    const or = where.length > 1 ? `${where.slice(0, -1).join(", ")} oder ${where[where.length - 1]}` : where[0] || "";
    option.disabled = !open.includes(l.key);
    option.textContent = option.disabled ? `🔒 ${l.name} (Landtagswahl in ${or} gewinnen)` : l.name;
    return option;
  }));
  const wanted = terrainWanted();
  select.value = wanted == null ? "" : rules.landscapes[wanted].key;
}

$("terrain").onchange = () => {
  try { localStorage.setItem("gelaende", $("terrain").value); } catch { /* full */ }
};

/** The stage of the running campaign election and its land, if any. */
function campaignStage() {
  const stage = room && room.campaign > 0 ? (rules.campaign || [])[room.campaign - 1] : null;
  const land = stage && room.land != null ? (stage.lands || [])[room.land] : null;
  // A land's landscape shapes the ground, except under the Sonntagsfrage's bars.
  const shaped = land && land.landscape && !(twistRule() || {}).poll;
  const landscape = shaped ? (rules.landscapes || []).find((l) => l.key === land.landscape) || null : null;
  return { stage, land, landscape, name: stage ? `${stage.name}${land ? ` ${land.name}` : ""}${landscape ? ` · ${landscape.name}` : ""}` : "" };
}

/**
 * Joins election `number` of the campaign. Where it has lands: in `landIndex`
 * if given, as picked on the map, otherwise in one drawn from those not won yet.
 */
function playElection(number, landIndex) {
  const lands = ((rules.campaign || [])[number - 1] || {}).lands || [];
  if (Number.isInteger(landIndex) && landIndex >= 0 && landIndex < lands.length) {
    playSolo({ campaign: number, land: landIndex });
    return;
  }
  const won = landsWon();
  const open = lands.map((land, index) => (won.includes(land.key) ? -1 : index)).filter((index) => index >= 0);
  const pool = open.length ? open : lands.map((_, index) => index);
  const extra = pool.length ? { land: pool[Math.floor(Math.random() * pool.length)] } : {};
  playSolo({ campaign: number, ...extra });
}

function renderCampaign() {
  const stages = rules.campaign || [];
  $("campaign-open").hidden = !stages.length;
  const won = campaignWon();
  $("campaign-open").textContent = `🗳️ Wahlkampf (${Math.min(won, stages.length)}/${stages.length})`;
  const list = $("campaign-stages");
  list.textContent = "";
  stages.forEach((stage, index) => {
    const item = document.createElement("li");
    const button = document.createElement("button");
    const done = index < won;
    const open = index <= won;
    if (done) item.className = "done";
    button.disabled = !open;
    const mark = document.createElement("b");
    mark.textContent = `${done ? "✓" : open ? "▶" : "🔒"} ${index + 1}. ${stage.name}`;
    const note = document.createElement("small");
    const lands = stage.lands || [];
    const ruled = lands.filter((land) => land.twist).length;
    const shaped = new Set(lands.map((land) => land.landscape).filter(Boolean)).size;
    const landsNote = lands.length ? `, in einem von ${lands.length} Ländern${ruled ? `, ${ruled} mit eigener Regel` : ""}${shaped ? `, ${shaped} Landschaften` : ""} (gewonnen: ${lands.filter((land) => landsWon().includes(land.key)).length})` : "";
    note.textContent = `${stage.opponents} ${stage.opponents === 1 ? "Gegner" : "Gegner"}, ${(rules.bots[stage.level] || {}).name || ""}${stage.twists ? ", mit Sonderregel" : ""}${landsNote}`;
    button.append(mark, note);
    button.onclick = () => playElection(index + 1);
    item.append(button);
    if (open && lands.length) item.append(renderLandMap(lands, index + 1));
    list.append(item);
  });
}

// ---------- the map of the lands ----------
// A tile map, not the borders: each land a button at its `tile` [column, row];
// a land without one goes in a row below. Tapping one plays its election.

function renderLandMap(lands, number) {
  const won = landsWon();
  const box = document.createElement("div");
  box.className = "landmap";
  const grid = document.createElement("div");
  grid.className = "landmap-grid";
  grid.setAttribute("role", "group");
  grid.setAttribute("aria-label", "Land für die Landtagswahl wählen");
  const loose = document.createElement("div");
  loose.className = "landmap-loose";
  lands.forEach((land, index) => {
    const button = document.createElement("button");
    const done = won.includes(land.key);
    button.className = `landmap-tile${done ? " won" : ""}`;
    const rule = land.twist ? ((rules.twists || []).find((t) => t.key === land.twist) || {}).name || land.twist : "";
    const shape = land.landscape ? ((rules.landscapes || []).find((l) => l.key === land.landscape) || {}).name || land.landscape : "";
    const label = [land.name, done ? "gewonnen" : "offen", rule && `Regel ${rule}`, shape && `Landschaft ${shape}`].filter(Boolean).join(", ");
    button.title = label;
    button.setAttribute("aria-label", label);
    const short = document.createElement("b");
    short.textContent = `${done ? "✓ " : ""}${land.key.toUpperCase()}`;
    const marks = document.createElement("small");
    marks.textContent = `${land.twist ? "⚖️" : ""}${land.landscape ? "⛰️" : ""}`;
    button.append(short, marks);
    button.onclick = () => playElection(number, index);
    const tile = Array.isArray(land.tile) && land.tile.length === 2 ? land.tile : null;
    if (tile) {
      button.style.gridColumn = String(tile[0] + 1);
      button.style.gridRow = String(tile[1] + 1);
      grid.append(button);
    } else {
      loose.append(button);
    }
  });
  const note = document.createElement("small");
  note.className = "landmap-note";
  note.textContent = `Deutschlandreise: ${lands.filter((land) => won.includes(land.key)).length} von ${lands.length} · ⚖️ eigene Regel · ⛰️ eigene Landschaft`;
  box.append(grid);
  if (loose.childElementCount) box.append(loose);
  box.append(note);
  return box;
}

$("campaign-open").onclick = () => {
  const box = $("campaign");
  box.hidden = !box.hidden;
  $("campaign-open").setAttribute("aria-expanded", String(!box.hidden));
};

// ---------- daily election and statistics ----------
// Both live in this browser only. The daily election hangs on the date of
// this device: the host makes the same game of it for everyone.

function dateNumber(day) {
  return day.getFullYear() * 10000 + (day.getMonth() + 1) * 100 + day.getDate();
}
function dateLabel(number) {
  return `${number % 100}.${Math.floor(number / 100) % 100}.`;
}
function today() {
  return dateNumber(new Date());
}
function readStore(key) {
  try { return JSON.parse(localStorage.getItem(key) || "{}") || {}; } catch { return {}; }
}
function writeStore(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* full: not kept */ }
}

// Days played one after the other, up to `number` (or the day before it,
// while that day is not played yet).
function dailyStreak(log, number) {
  const day = new Date(Math.floor(number / 10000), Math.floor(number / 100) % 100 - 1, number % 100);
  if (!log[number]) day.setDate(day.getDate() - 1);
  let streak = 0;
  while (log[dateNumber(day)]) { streak++; day.setDate(day.getDate() - 1); }
  return streak;
}
function bestStreak(log) {
  return Object.keys(log).reduce((best, key) => Math.max(best, dailyStreak(log, Number(key))), 0);
}

function dailyEntryText(entry) {
  const head = rules.heads.find((h) => h.key === entry.head);
  return `als ${head ? head.name : "?"} ${entry.share} %, ${entry.won ? "regiert" : "abgewählt"}`;
}

function renderDaily() {
  const number = today();
  const log = readStore("daily");
  const entry = log[number];
  const streak = dailyStreak(log, number);
  $("daily").textContent = `📅 Tageswahl ${dateLabel(number)}${entry ? " ✓" : ""}`;
  $("daily-note").textContent = entry
    ? `Heute gewertet: ${dailyEntryText(entry)}. ${streak} ${streak === 1 ? "Tag" : "Tage"} in Folge. Morgen gibt es eine neue.`
    : `Tageswahl: jeden Tag eine Partie, für alle gleich. Wer du bist und welche Sonderregel gilt, entscheidet das Datum.${streak ? ` Serie: ${streak} ${streak === 1 ? "Tag" : "Tage"}.` : ""}`;
}
$("daily").onclick = () => playSolo({ daily: today() });

// The first finished daily election of its day counts; returns what to say.
function recordDaily() {
  const me = myIndex();
  if (!room || !room.daily || shared() || me < 0 || !snap.heads[me]) return null;
  const head = snap.heads[me];
  const log = readStore("daily");
  const total = snap.shares.reduce((sum, n) => sum + n, 0);
  const first = !log[room.daily];
  if (first) {
    log[room.daily] = { share: percent(snap.shares[head.home + 1] || 0, total), won: snap.result === me, head: headKey(me) };
    // Only the last 60 days are kept.
    const keys = Object.keys(log).map(Number).sort((a, b) => b - a);
    for (const key of keys.slice(60)) delete log[key];
    writeStore("daily", log);
  }
  return { first, entry: log[room.daily], streak: dailyStreak(log, room.daily), date: room.daily };
}

function dailyShareText(result) {
  const { entry, streak, date } = result;
  const head = rules.heads.find((h) => h.key === entry.head);
  const name = head ? head.name.split(" ").slice(-1)[0] : "?";
  const site = /^https?:$/.test(location.protocol) && !/localhost|127\.0\.0\.1/.test(location.host)
    ? `\n${location.origin}${location.pathname}` : "";
  return `Sandkasten der Macht · Tageswahl ${dateLabel(date)}: Als ${name} ${entry.share} %, ${entry.won ? "regiert" : "abgewählt"}. 🗳️ ${streak} ${streak === 1 ? "Tag" : "Tage in Folge"}${site}`;
}

let lastDaily = null;
async function shareDaily() {
  if (!lastDaily) return;
  const text = dailyShareText(lastDaily);
  try {
    if (navigator.share) { await navigator.share({ text }); return; }
  } catch (error) {
    if (error.name === "AbortError") return;
  }
  try {
    await navigator.clipboard.writeText(text);
    notice("Kopiert – in den Chat einfügen.");
  } catch {
    prompt("Zum Kopieren:", text);
  }
}
$("over-daily-share").onclick = shareDaily;

// Counted at the end of a game against bots or others, not at a shared device.
function recordStats() {
  const me = myIndex();
  if (shared() || me < 0 || !snap.heads[me]) return;
  const stats = readStore("stats");
  const head = snap.heads[me];
  const won = snap.result === me;
  const total = snap.shares.reduce((sum, n) => sum + n, 0);
  const share = (snap.shares[head.home + 1] || 0) * 100 / Math.max(1, total);
  stats.games = (stats.games || 0) + 1;
  stats.wins = (stats.wins || 0) + (won ? 1 : 0);
  stats.best = Math.max(stats.best || 0, Math.round(share * 10) / 10);
  if (won && blitz()) stats.blitz = (stats.blitz || 0) + 1;
  if (room && room.coalition && (won || allied(snap.result, me))) stats.coalition = (stats.coalition || 0) + 1;
  if (won) {
    stats.heads = stats.heads || {};
    stats.heads[headKey(me)] = (stats.heads[headKey(me)] || 0) + 1;
  }
  writeStore("stats", stats);
}

function renderStats() {
  const stats = readStore("stats");
  const log = readStore("daily");
  const games = stats.games || 0;
  const wins = stats.wins || 0;
  const heads = Object.entries(stats.heads || {})
    .sort((a, b) => b[1] - a[1])
    .map(([key, n]) => `${(rules.heads.find((h) => h.key === key) || { name: key }).name} ${n}`);
  const stages = (rules.campaign || []).length;
  const rows = [
    ["Partien", games ? `${games}, davon ${wins} gewonnen (${percent(wins, games)} %)` : "noch keine"],
    ["Bester Sandanteil", games ? `${(stats.best || 0).toLocaleString("de-DE", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} %` : "–"],
    ["Blitzwahlen gewonnen", String(stats.blitz || 0)],
    ["Koalitionen gewonnen", String(stats.coalition || 0)],
    ["Wahlkampf", `${Math.min(campaignWon(), stages)} von ${stages} Wahlen`],
    ["Tageswahl", `${Object.keys(log).length} gespielt, Serie ${dailyStreak(log, today())}, beste ${bestStreak(log)}`],
    ["Siege je Kopf", heads.length ? heads.join(", ") : "–"],
  ];
  const list = $("stats-list");
  list.textContent = "";
  for (const [title, value] of rows) {
    const term = document.createElement("dt");
    term.textContent = title;
    const text = document.createElement("dd");
    text.textContent = value;
    list.append(term, text);
  }
}
$("stats-reset").onclick = () => {
  if (!confirm("Statistik und Tageswahl-Serie löschen? Orden und Wahlkampf bleiben.")) return;
  localStorage.removeItem("stats");
  localStorage.removeItem("daily");
  renderStats();
  renderDaily();
};

function medals() {
  try { return JSON.parse(localStorage.getItem("orden") || "[]"); } catch { return []; }
}

function renderOrden() {
  const all = (rules.texts || {}).orden || {};
  const have = medals();
  // The welcome sorts the keys; this is the order from easy to hard.
  const order = ["erste", "partei", "blitz", "aussitzen", "koalition", "huerde", "hochburg", "wahlkreise", "balken", "grenzen", "wiedergewaehlt", "europa", "foederalist", "kartograf"];
  const keys = Object.keys(all).sort((a, b) => (order.indexOf(a) + 99) % 99 - (order.indexOf(b) + 99) % 99);
  $("orden-title").textContent = `Orden (${keys.filter((key) => have.includes(key)).length}/${keys.length})`;
  const list = $("orden-list");
  list.textContent = "";
  for (const key of keys) {
    const item = document.createElement("li");
    const got = have.includes(key);
    if (!got) item.className = "missing";
    const name = document.createElement("b");
    name.textContent = got ? `🎖️ ${all[key].name}` : "Noch nicht verliehen";
    const how = document.createElement("small");
    how.textContent = all[key].how;
    item.append(name, how);
    list.append(item);
  }
}

// Whether the own party stood on the smallest bar of the Sonntagsfrage
// (the poll this round started from), smaller than at least one other.
function smallestBar(head) {
  const twist = twistRule();
  const poll = twist && twist.poll && (snap.poll || twist.poll);
  if (!poll) return false;
  const value = (home) => poll.values[(rules.parties[home] || {}).key] ?? 0;
  const own = value(head.home);
  const others = snap.heads.filter((other) => other.home !== head.home).map((other) => value(other.home));
  return others.length > 0 && others.every((v) => v >= own) && others.some((v) => v > own);
}

// Landscapes the last finished game opened, by name.
let unlocked = [];

// The medals this finished game earns, for the own head; new ones are kept.
function award() {
  unlocked = [];
  const all = (rules.texts || {}).orden || {};
  const me = myIndex();
  if (shared() || me < 0 || !snap.heads[me]) return [];
  const head = snap.heads[me];
  const won = snap.result === me;
  const twist = twistRule();
  const total = snap.shares.reduce((sum, n) => sum + n, 0);
  const share = (snap.shares[head.home + 1] || 0) / Math.max(1, total);
  // A won state election counts for its land.
  const { stage, land } = campaignStage();
  const openBefore = landscapesOpen();
  if (won && land && !landsWon().includes(land.key)) {
    try { localStorage.setItem("lands", JSON.stringify([...landsWon(), land.key])); } catch { /* full */ }
  }
  unlocked = landscapesOpen().filter((key) => !openBefore.includes(key)).map((key) => rules.landscapes.find((l) => l.key === key).name);
  const earned = {
    foederalist: !!(stage && (stage.lands || []).length) && stage.lands.every((l) => landsWon().includes(l.key)),
    kartograf: (rules.landscapes || []).filter((l) => l.key !== "duenen").length > 0 &&
      landscapesOpen().length === (rules.landscapes || []).filter((l) => l.key !== "duenen").length,
    erste: won,
    partei: won && headKey(me) === "sonneborn",
    aussitzen: won && (head.ducks ?? 0) < (rules.turn.ducks || 0),
    blitz: won && blitz(),
    europa: won && room.campaign > 0 && room.campaign === (rules.campaign || []).length,
    huerde: !!(twist && twist.midterm) && snap.by_vote && share >= (rules.turn.min_share || 0) && share < 0.1,
    hochburg: won && !!(twist && twist.core) && (head.core || 0) >= twist.core.max,
    koalition: !!(room && room.coalition) && (won || allied(snap.result, me)) &&
      snap.heads.some((other, index) => allied(index, me) && (snap.shares[other.home + 1] || 0) / Math.max(1, total) < 0.1),
    wahlkreise: won && !!(twist && twist.districts) && snap.by_vote && snap.shares.slice(1).some((cells) => cells > (snap.shares[head.home + 1] || 0)),
    balken: won && smallestBar(head),
    grenzen: won && !!(twist && twist.redraw) && redraws.length >= 3 && redraws.every((party) => party === head.home),
    wiedergewaehlt: won && !!(twist && twist.poll) && !!snap.poll && pollWon === room.code,
  };
  // A round with the Sonntagsfrage, won: the next one in this room stands on it and may re-elect.
  if (twist && twist.poll) pollWon = won ? room.code : null;
  const have = medals();
  const fresh = Object.keys(earned).filter((key) => earned[key] && all[key] && !have.includes(key));
  if (fresh.length) {
    try { localStorage.setItem("orden", JSON.stringify([...have, ...fresh])); } catch { /* full: no medal */ }
  }
  return fresh.map((key) => all[key].name);
}
setInterval(() => { if (rules && !$("menu").hidden) showAd("ad-menu"); }, 9000);

// ---------- connection ----------

function connect() {
  const scheme = location.protocol === "https:" ? "wss" : "ws";
  // The page for GitHub Pages brings the game along (local.js).
  socket = window.SANDKASTEN_LOCAL ? new LocalSocket(window.SANDKASTEN_LOCAL) :
    new WebSocket(`${scheme}://${location.host}/ws`);
  socket.binaryType = "arraybuffer";
  socket.onmessage = (event) => {
    if (typeof event.data !== "string") return readTerrain(new Uint8Array(event.data));
    const message = JSON.parse(event.data);
    if (message.type === "welcome") onWelcome(message);
    else if (message.type === "room") onRoom(message);
    else if (message.type === "state") onState(message);
    else if (message.type === "save") keepSave(message.data);
    else if (message.type === "seat") keepSeat(message.token ? { code: message.code, token: message.token } : null);
    else if (message.type === "error") {
      // A refused rejoin: the seat is gone, back to the menu.
      if (lostAt || !room) { keepSeat(null); lostAt = 0; $("lost").hidden = true; room = snap = null; lastEvent = null; show("menu"); }
      $("error").textContent = message.message;
      // A saved game the server refuses is of no use any more.
      if (resuming) { keepSave(null); renderMenu(); }
    }
    if (message.type !== "save") resuming = false;
  };
  socket.onclose = () => {
    if (seat && (!lostAt || Date.now() - lostAt < RETRY_FOR)) {
      lostAt = lostAt || Date.now();
      $("lost").hidden = false;
      setTimeout(connect, 2000);
      return;
    }
    keepSeat(null);
    lostAt = 0;
    $("lost").hidden = true;
    $("error").textContent = "Verbindung zum Server verloren. Seite neu laden.";
    room = snap = null;
    show("menu");
  };
}

function keepSeat(value) {
  seat = value;
  // Without a server the room ends with the tab; a saved game goes on instead.
  if (seat && !window.SANDKASTEN_LOCAL) sessionStorage.setItem("seat", JSON.stringify(seat));
  else sessionStorage.removeItem("seat");
}

let resuming = false;
// The seat this device was last handed to, and the last quick game's setup.
let handSeat = null;
let lastSolo = null;

function leaveRoom() {
  send({ type: "leave" });
  handSeat = null;
  keepSeat(null);
  room = snap = null;
  // The next game counts its events from 0 again.
  lastEvent = null;
  overShown = false;
  $("over").hidden = true;
  $("chooser").hidden = true;
  show("menu");
}

function onWelcome(message) {
  rules = message.rules;
  myId = message.id;
  palette = [[0, 0, 0], rgb(rules.neutral_color), rgb(rules.rock_color), ...rules.parties.map((p) => rgb(p.color))];
  // Rock of a party colour (a stronghold): cell 128 + party, 30 % darker.
  rules.parties.forEach((p, i) => { palette[128 + i] = rgb(p.color).map((v) => Math.round(v * 0.7)); });
  buildHeads();
  buildParties();
  buildPoll();
  buildRingHelp();
  buildMusic();
  renderMenu();
  for (const id of ["bot-level", "quick-level"]) {
    const levels = $(id);
    levels.textContent = "";
    (rules.bots || []).forEach((level, index) => {
      const option = document.createElement("option");
      option.value = index;
      option.textContent = level.name || level.key;
      levels.append(option);
    });
  }
  $("bot-level").value = Math.floor($("bot-level").options.length / 2);
  const easy = Number(localStorage.getItem("level") || 0);
  $("quick-level").value = easy < $("quick-level").options.length ? easy : 0;
  $("quick-level").parentElement.hidden = !$("quick-level").options.length;
  const legal = $("legal");
  legal.textContent = "";
  for (const [label, link] of [["Impressum", rules.legal.imprint], ["Datenschutz", rules.legal.privacy]]) {
    // A web page, a page of this server, or a page next to this one.
    if (!/^(https?:\/\/|\/(?!\/)|[\w-]+\.html$)/.test(link || "")) continue;
    const anchor = document.createElement("a");
    anchor.href = link;
    anchor.textContent = label;
    anchor.rel = "noopener";
    legal.append(" · ", anchor);
  }
  // Which build this is, so testers can say what they played.
  const build = window.SANDKASTEN_LOCAL && window.SANDKASTEN_LOCAL.build;
  $("version").textContent = rules.version ? ` · Fassung ${rules.version}${build ? ` (${build})` : ""}` : "";
  // Back from a reload or a lost connection: ask for the old seat.
  if (seat) {
    lostAt = lostAt || Date.now();
    send({ type: "rejoin", room: seat.code, token: seat.token });
  }
}

function onRoom(message) {
  // A new round in the same room starts from a clean slate.
  if (room && room.round !== message.round) { snap = null; lastEvent = null; overShown = false; }
  room = message;
  lostAt = 0;
  $("lost").hidden = true;
  const speed = $("speed");
  speed.hidden = !room.solo || !room.turns || !room.players.some((p) => p.bot);
  speed.setAttribute("aria-pressed", room.fast);
  speed.textContent = room.fast ? "▶▶ Vorspulen an" : "▶▶ Vorspulen";
  if (room.solo && room.started && room.fast !== (localStorage.getItem("fast") === "1")) {
    send({ type: "speed", fast: !room.fast });
  }
  if (!room.started) {
    snap = null;
    lastEvent = null;
    $("over").hidden = true;
    renderLobby();
    show("lobby");
  } else {
    show("game");
    // A game that waits (after loading it, or coming back) shows why.
    if (room.solo && room.paused && $("handover").hidden && $("telex").hidden) openPause();
  }
}

// ---------- pause, handing the device on ----------

function openPause() {
  if (!room || $("game").hidden || !$("pause").hidden) return;
  const own = room.solo;
  if (own) {
    send({ type: "pause", on: true });
    requestSave();
  }
  // A game just loaded has no state yet, but it does run.
  const playing = !snap || snap.result === PLAYING;
  $("pause-note").textContent = !own
    ? "Online läuft die Partie weiter, die anderen warten nicht."
    : playing ? "Die Partie steht und ist gespeichert. Du kannst die App auch schließen und später weiterspielen."
    : "Die Partie ist zu Ende.";
  $("pause-new").hidden = !own || !lastSolo;
  $("pause-menu").textContent = own && playing && !blitz() ? "Speichern und zum Menü" : "Zum Menü";
  $("pause-sound").textContent = muted ? "Ton aus" : "Ton an";
  renderMusic();
  $("pause").hidden = false;
  placeMusic();
}

function closePause() {
  if ($("pause").hidden) return;
  $("pause").hidden = true;
  placeMusic();
  // Still waits when the next player has yet to take the device.
  handOver();
  if (room && room.solo && $("handover").hidden && $("telex").hidden) send({ type: "pause", on: false });
}

function handOver() {
  if (!shared() || !snap || snap.result !== PLAYING || snap.phase !== "aim") return;
  const next = room.players[snap.active];
  if (!next || next.bot || snap.active === handSeat || !$("handover").hidden || !$("pause").hidden) return;
  const humans = room.players.filter((p) => !p.bot).length;
  if (humans < 2) { handSeat = snap.active; return; }
  send({ type: "pause", on: true });
  $("handover-name").textContent = `${next.name} ist dran`;
  $("handover-head").src = `heads/${rules.heads[next.head].key}.svg`;
  $("handover").hidden = false;
}

function onState(message) {
  const before = snap;
  snap = message;
  snapAt = performance.now();
  if (before && before.round === snap.round && lastEvent !== null) shieldLoss(before);
  if (lastEvent === null) {
    lastEvent = Math.max(0, ...snap.events.map((e) => e.id));
    armed = false;
    throwNow = throwBest = null;
    roundSteps = [];
    redraws = [];
    const twist = twistRule();
    if (blitz() && snap.result === PLAYING && snap.tick < snap.start_tick) {
      effects.push({ kind: "banner", title: "Wahlsonntag", text: `Die Wahllokale schließen gleich.${twist && twist.key !== "normal" ? ` Sonderregel: ${twist.name}.` : ""}`, start: performance.now(), life: 3200 });
    }
    const { stage, land, landscape, name: stageName } = campaignStage();
    const me = myIndex();
    if (room && room.daily && snap.result === PLAYING && snap.turn_no === 0 && me >= 0) {
      const head = rules.heads[room.players[me].head];
      effects.push({ kind: "banner", title: `Tageswahl ${dateLabel(room.daily)}`, text: `Heute bist du ${head ? head.name : "?"}.`, stripe: "#1b1b1b", start: performance.now(), life: 4200 });
    }
    const ground = !stage && room && room.landscape != null && !(twist || {}).poll ? (rules.landscapes || [])[room.landscape] : null;
    if (ground && snap.result === PLAYING && snap.turn_no === 0 && !blitz()) {
      effects.push({ kind: "banner", title: `Gelände: ${ground.name}`, text: ground.text || "", stripe: "#1b1b1b", start: performance.now(), life: 3600 });
    }
    if (stage && snap.result === PLAYING && snap.turn_no === 0) {
      const landRule = land && land.twist && (rules.twists || []).find((t) => t.key === land.twist);
      const landText = `${(land && land.text) || stage.text || ""}${landRule ? ` Hier gilt: ${landRule.name}.` : ""}${landscape && landscape.text ? ` ${landscape.text}` : ""}`;
      effects.push({ kind: "banner", title: `${room.campaign}. Wahl: ${stageName}`, text: landText, stripe: "#1b1b1b", start: performance.now(), life: 4200 });
    }
    if (me >= 0 && snap.result === PLAYING && (snap.turn_no === 0 || snap.tick < snap.start_tick) && snap.heads[me]) {
      const where = `Du stehst ${whereStands(me)}.`;
      const tell = () => ($("telex").hidden ? notice(where) : setTimeout(tell, 600));
      setTimeout(tell, 900);
      // Later, so the telex of the special rule below is already open.
      setTimeout(() => coach(), 900);
    }
    if (blitz()) {
      // The blitz banner says it all.
    } else if (twist && twist.key !== "normal" && snap.result === PLAYING && snap.turn_no === 0) {
      if (papers()) showTelex(twist);
      else effects.push({ kind: "banner", title: `Sonderregel: ${twist.name}`, text: twist.text || "", start: performance.now(), life: 6000 });
    }
  }
  for (const event of snap.events) {
    if (event.id <= lastEvent) continue;
    lastEvent = event.id;
    playEvent(event);
  }
  recordFrame();
  renderHud();
  renderParties();
  renderPoll();
  renderDistricts();
  renderCoalition();
  renderOver();
  handOver();
}

// Where a head stands among the others, in words.
function whereStands(index) {
  const heads = snap.heads.filter((h) => h.hp > 0 || h === snap.heads[index]);
  const place = heads.filter((h) => h.x < snap.heads[index].x).length;
  const count = heads.length;
  if (place === 0) return "ganz links";
  if (place === count - 1) return "ganz rechts";
  return place < count / 2 ? "links der Mitte" : "rechts der Mitte";
}

// The first game ever explains three things, one after the other.
// The guided first game: each step waits until the player has done it.
let guideWanted = false;
let guideStep = -1;
let guideShown = 0;
function guideSteps() {
  return (rules.texts || {}).tutorial || [];
}
/** Never played and never guided: the first game is the guided one. */
function firstVisit() {
  return localStorage.getItem("coached") !== "1" && !(readStore("stats").games > 0);
}
function coach() {
  if (!guideWanted) return;
  guideWanted = false;
  // After the note on where one stands, never on top of it.
  setTimeout(() => showGuide(0), 3700);
}
function showGuide(step) {
  const steps = guideSteps();
  // After the telex, never on top of it.
  if (step === 0 && !$("telex").hidden) { setTimeout(() => showGuide(0), 600); return; }
  if (step >= steps.length) {
    guideStep = -1;
    localStorage.setItem("coached", "1");
    $("coach").hidden = true;
    return;
  }
  const { title, text, until } = steps[step];
  guideStep = step;
  guideShown = performance.now();
  $("coach-title").textContent = `${step + 1}/${steps.length} · ${title}`;
  $("coach-text").textContent = text;
  $("coach-next").hidden = until !== "next";
  $("coach-next").textContent = step === steps.length - 1 ? "Los geht’s" : "Weiter";
  $("coach-next").onclick = () => showGuide(step + 1);
  $("coach-skip").hidden = step === steps.length - 1;
  $("coach-skip").onclick = () => showGuide(steps.length);
  $("coach").hidden = false;
}
/** The player did `what` ("aim", "fire", "drive"): on to the next step if it waited for that. */
function guideDone(what) {
  const step = guideStep;
  const wanted = guideSteps()[step];
  if (!wanted || wanted.until !== what || performance.now() - guideShown < 800) return;
  guideStep = -2;
  setTimeout(() => showGuide(step + 1), what === "fire" ? 1600 : 500);
}

function readTerrain(packet) {
  if (packet[0] === 0) {
    if (packet.length !== terrain.length + 1) return;
    terrain.set(packet.subarray(1));
  } else {
    // Type 1 is the whole grid, type 2 only the rows from packet[1] up to packet[2].
    const rows = packet[0] === 2;
    let at = rows ? packet[1] * W : 0;
    const end = rows ? packet[2] * W : terrain.length;
    for (let i = rows ? 3 : 1; i + 1 < packet.length && at < end; i += 2) {
      terrain.fill(packet[i + 1], at, Math.min(end, at + packet[i]));
      at += packet[i];
    }
    if (at !== end) return;
  }
  paintTerrain();
}

// Patterns for telling the parties apart without colour: one per party.
const PATTERNS = [
  (x, y) => x % 4 === 0 && y % 4 === 0,
  (x, y) => y % 4 === 0,
  (x, y) => x % 4 === 0,
  (x, y) => (x + y) % 5 === 0,
  (x, y) => (x - y + 1000) % 5 === 0,
  (x, y) => x % 5 === 0 || y % 5 === 0,
  (x, y) => (x + 2 * y) % 7 === 0,
  (x, y) => (x % 6 < 2) && (y % 6 < 2),
];
function patterns() { return localStorage.getItem("patterns") === "1"; }

function paintTerrain() {
  paintCells(terrain, terrainContext, terrainPixels);
}

/** Paints `cells` (W × H) into `context` through the image `pixels`. */
function paintCells(cells, context, pixels) {
  const data = pixels.data;
  const marked = patterns();
  for (let i = 0; i < cells.length; i++) {
    const cell = cells[i];
    const colour = palette[cell] || palette[1];
    // A little grain, so flat colours read as sand.
    let shade = cell === 0 ? 0 : ((i * 7 + ((i / W) | 0) * 13) % 5) * 5 - 10;
    if (marked && cell >= 3) {
      const party = cell >= 128 ? cell - 128 : cell - 3;
      const pattern = PATTERNS[party % PATTERNS.length];
      // Darker lines on light sand, lighter ones on dark sand.
      if (pattern(i % W, (i / W) | 0)) shade += colour[0] + colour[1] + colour[2] < 240 ? 90 : -70;
    }
    data[i * 4] = colour[0] + shade;
    data[i * 4 + 1] = colour[1] + shade;
    data[i * 4 + 2] = colour[2] + shade;
    data[i * 4 + 3] = cell === 0 ? 0 : 255;
  }
  context.putImageData(pixels, 0, 0);
}

// ---------- the throw of the game ----------
// Every throw of a turn game is recorded on this device: its flight, the sand
// before and after. The best (grains won plus damage) can be watched again in
// slow motion on the result screen.
const REPLAY_SLOW = 4;
let throwNow = null;
let throwBest = null;
let replayFrame = 0;
// The round in time lapse: the sand after every throw, at most 60 pictures
// (past that every second one is dropped, so the whole round still fits).
const LAPSE_MAX = 60;
const LAPSE_STEP = 300;
let roundSteps = [];
// Who moved a border this round (Wahlrechtsreform), and the room whose
// first round with the Sonntagsfrage the own head won: both for medals.
let redraws = [];
let pollWon = null;

function recordThrow(event) {
  closeThrow();
  if (!snap.turn_based) return;
  throwNow = {
    player: event.player, party: event.party, turn: snap.turn_no + 1,
    before: terrain.slice(), shares: snap.shares.slice(), frames: [], damage: 0, start: performance.now(),
  };
}

function recordFrame() {
  if (throwNow && snap.shots.length) {
    throwNow.frames.push({ at: performance.now() - throwNow.start, shots: snap.shots.map((s) => [s[0], s[1], s[2]]) });
  }
}

function closeThrow() {
  const done = throwNow;
  throwNow = null;
  if (!done || !done.frames.length) return;
  done.after = terrain.slice();
  done.grains = Math.max(0, (snap.shares[done.party + 1] || 0) - (done.shares[done.party + 1] || 0));
  done.score = done.grains + done.damage;
  if (!throwBest || done.score > throwBest.score) throwBest = done;
  if (roundSteps.length >= LAPSE_MAX) roundSteps = roundSteps.filter((_, i) => i % 2 === 1);
  roundSteps.push({ turn: done.turn, cells: done.after, shares: snap.shares.slice() });
}

/** Plays the round again as a time lapse: one picture per throw, the share bar on top. */
function playTimelapse() {
  const steps = roundSteps;
  if (steps.length < 3) return;
  $("replay").hidden = false;
  const canvas = $("replay-canvas");
  canvas.setAttribute("aria-label", "Die Partie im Zeitraffer");
  const g = canvas.getContext("2d");
  const pixels = g.createImageData(W, H);
  const last = steps[steps.length - 1].turn;
  const started = performance.now();
  cancelAnimationFrame(replayFrame);
  let shown = -1;
  const step = (now) => {
    const index = Math.min(steps.length - 1, Math.floor((now - started) / LAPSE_STEP));
    if (index !== shown) {
      shown = index;
      const { turn, cells, shares } = steps[index];
      paintCells(cells, g, pixels);
      // Shares of all sand, non-voters included, as in the result list.
      const total = shares.reduce((a, b) => a + b, 0);
      let x = 0;
      let lead = -1;
      shares.slice(1).forEach((count, party) => {
        if (!total || !count) return;
        const width = (W * count) / total;
        g.fillStyle = (rules.parties[party] || {}).color || "#fff";
        g.fillRect(x, 0, width, 4);
        x += width;
        if (lead < 0 || count > shares[lead + 1]) lead = party;
      });
      const leader = lead >= 0 && total
        ? ` · vorn: ${rules.parties[lead].name} ${Math.round((shares[lead + 1] * 100) / total)} %` : "";
      $("replay-caption").textContent = `Zeitraffer, Zug ${turn} von ${last}${leader}.`;
    }
    if (index < steps.length - 1) replayFrame = requestAnimationFrame(step);
  };
  replayFrame = requestAnimationFrame(step);
}

function playReplay() {
  const best = throwBest;
  if (!best) return;
  $("replay").hidden = false;
  const canvas = $("replay-canvas");
  const g = canvas.getContext("2d");
  const pixels = g.createImageData(W, H);
  const grains = best.grains.toLocaleString("de-DE");
  $("replay-caption").textContent = `${playerName(best.player)}, Zug ${best.turn}: ${grains} Körner umgefärbt` +
    `${best.damage > 0 ? `, ${best.damage.toLocaleString("de-DE")} Schaden` : ""}.`;
  const end = best.frames[best.frames.length - 1].at * REPLAY_SLOW;
  const started = performance.now();
  const colour = (party) => (rules.parties[party] || {}).color || "#fff";
  cancelAnimationFrame(replayFrame);
  const step = (now) => {
    const time = now - started;
    if (time > end + 250) {
      // Where it all landed.
      paintCells(best.after, g, pixels);
      return;
    }
    paintCells(best.before, g, pixels);
    let last = null;
    for (const frame of best.frames) {
      if (frame.at * REPLAY_SLOW > time) break;
      last = frame;
      for (const [x, y, party] of frame.shots) {
        g.fillStyle = colour(party);
        g.globalAlpha = 0.5;
        g.fillRect(x - 0.5, y - 0.5, 1, 1);
      }
    }
    g.globalAlpha = 1;
    for (const [x, y, party] of (last || { shots: [] }).shots) {
      g.fillStyle = "#1b1b1b";
      g.fillRect(x - 2, y - 2, 4, 4);
      g.fillStyle = colour(party);
      g.fillRect(x - 1.5, y - 1.5, 3, 3);
    }
    replayFrame = requestAnimationFrame(step);
  };
  replayFrame = requestAnimationFrame(step);
}

// ---------- menu and lobby ----------

function buildHeads() {
  const box = $("heads");
  box.textContent = "";
  for (const [head, index] of parteiFirst(rules.heads, (h) => h.party)) {
    // Three faces per head: normal, hit, out.
    headImages[index] = ["", "_hit", "_out"].map((suffix) => {
      const image = new Image();
      image.src = head.file.replace(".svg", `${suffix}.svg`);
      return image;
    });
    const own = rules.parties.find((p) => p.key === head.party);
    const button = document.createElement("button");
    const picture = document.createElement("img");
    picture.src = head.file;
    picture.alt = "";
    button.append(picture, head.name);
    if (own) {
      const perk = document.createElement("small");
      perk.textContent = `${own.name} +${Math.round(head.bonus * 100)} %`;
      perk.style.color = luminance(own.color) > 0.75 ? "#1b1b1b" : own.color;
      button.append(perk);
      button.title = `Startet mit ${own.name}; ${own.weapon} trifft ${Math.round(head.bonus * 100)} % härter.`;
    }
    button.onclick = () => {
      chosenHead = index;
      localStorage.setItem("head", index);
      markHead();
      headSpeaks(button, head, index);
    };
    button.dataset.index = index;
    box.append(button);
  }
  if (chosenHead >= rules.heads.length) chosenHead = 0;
  markHead();
  const parade = $("parade");
  parade.textContent = "";
  for (const head of rules.heads) {
    const picture = document.createElement("img");
    picture.src = head.file;
    picture.alt = "";
    parade.append(picture);
  }
  const stops = rules.parties.map((p, i) => `${p.color} ${i * 100 / rules.parties.length}% ${(i + 1) * 100 / rules.parties.length}%`);
  document.querySelector(".dune").style.background = `linear-gradient(90deg, ${stops.join(", ")})`;
}

// A tapped head says a line and plays its few notes.
let tapCount = 0;
function headSpeaks(button, head, index) {
  const lines = ((rules.texts || {}).tap || {})[head.key] || [];
  for (const old of document.querySelectorAll(".says")) old.remove();
  if (lines.length) {
    const bubble = document.createElement("span");
    bubble.className = "says";
    bubble.textContent = sehrGut(lines[tapCount++ % lines.length]);
    button.append(bubble);
    setTimeout(() => bubble.remove(), 2600);
  }
  wake();
  // Five notes of one scale; every head starts on another and takes other steps.
  const scale = [262, 294, 330, 392, 440, 523, 587, 659];
  [0, 2 + (index % 3), 1 + (index % 2), 4 - (index % 3)].forEach((step, beat) => {
    const note = scale[(index + step) % scale.length];
    tone(index % 2 ? "triangle" : "square", note, note, 0.13, 0.07, beat * 0.11);
  });
}

function markHead() {
  [...$("heads").children].forEach((button) => button.setAttribute("aria-pressed", Number(button.dataset.index) === chosenHead));
}

function join(extra) {
  $("error").textContent = "";
  const name = $("name").value.trim();
  localStorage.setItem("name", name);
  send({ type: "join", name, head: chosenHead, ...extra });
}

function renderLobby() {
  $("room-code").textContent = room.code;
  $("room-mode").textContent =
    (room.turns ? "Züge: einer nach dem anderen." : "Echtzeit: alle schießen gleichzeitig.") +
    (room.public ? " Offener Raum, Schnelles Spiel füllt ihn auf." : " Privater Raum, Beitritt nur mit dem Code.");
  const list = $("players");
  list.textContent = "";
  for (const player of room.players) {
    const item = document.createElement("li");
    if (player.bot) item.className = "bot";
    const picture = document.createElement("img");
    picture.src = rules.heads[player.head].file;
    picture.alt = "";
    const text = document.createElement("div");
    const name = document.createElement("b");
    name.textContent = player.name + (player.id === myId ? " (du)" : "");
    const role = document.createElement("small");
    const level = player.bot && (rules.bots || [])[player.level];
    role.textContent = rules.heads[player.head].name + (player.id === room.host ? " · eröffnet" : "") +
      (level ? ` · zielt ${level.name || level.key}` : "");
    text.append(name, role);
    item.append(picture, text);
    list.append(item);
  }
  const host = room.host === myId;
  $("start").hidden = !host;
  $("start").disabled = room.players.length < 2;
  $("bot").hidden = !host;
  $("bot").disabled = room.players.length >= 4;
  $("bot-level").hidden = !host || !$("bot-level").options.length;
  $("bot-level").disabled = room.players.length >= 4;
  $("unbot").hidden = !host || !room.players.some((p) => p.bot);
  const any = (rules.twists || []).length > 0;
  $("twists-row").hidden = !any;
  $("twists").checked = room.twists !== false;
  $("twists").disabled = !host;
  const watching = myIndex() < 0;
  $("lobby-hint").textContent = watching ? "Du schaust zu. In der nächsten Runde bekommst du einen freien Platz."
    : host
    ? room.players.length < 2 ? "Es fehlt noch jemand. Warte auf Mitspieler oder hol dir einen Bot dazu." : `${room.players.length} von 4 sind da.`
    : "Die Person, die den Raum eröffnet hat, startet die Partie.";
}

// ---------- game: HUD and party bar ----------

// Whom a party beats and who beats it: the factors above and below 1.
function relations(party) {
  const row = rules.matrix[party.key] || {};
  const others = rules.parties.filter((other) => other.key !== party.key);
  return {
    strong: others.filter((other) => row[other.key] > 1),
    weak: others.filter((other) => row[other.key] < 1),
  };
}

function names(list) {
  return list.map((party) => party.name).join(", ");
}

// Die PARTEI comes first in every list; the indices stay those of the rules.
function parteiFirst(list, key) {
  return list.map((item, index) => [item, index])
    .sort(([a], [b]) => (key(b) === "partei") - (key(a) === "partei"));
}

function buildParties() {
  const bar = $("parties");
  bar.textContent = "";
  for (const [party, index] of parteiFirst(rules.parties, (p) => p.key)) {
    const button = document.createElement("button");
    const swatch = document.createElement("span");
    swatch.className = "swatch";
    swatch.style.background = party.color;
    const name = document.createElement("span");
    name.textContent = party.name;
    const weapon = document.createElement("small");
    weapon.textContent = party.weapon;
    button.append(swatch, name, weapon);
    button.onclick = () => { wanted = index; renderChooser(); };
    button.dataset.index = index;
    bar.append(button);
  }
}

// The circle in words, for the menu.
function buildRingHelp() {
  for (const box of document.querySelectorAll(".ring-help")) fillRingHelp(box);
}

function fillRingHelp(box) {
  box.textContent = "";
  const lead = document.createElement("p");
  lead.textContent = "Schere, Stein, Papier mit Parteien. Schlägt deine Partei eine andere, trifft dein Wurf auf deren Sand " +
    "1,5-fach, und deine Farbe wirbt ihre Wähler ab. Gegen eine Partei, die deine schlägt, trifft er nur 0,75-fach. " +
    "Auf eigenem Sand wirkt er halb.";
  box.append(lead);
  for (const [party] of parteiFirst(rules.parties, (p) => p.key)) {
    const { strong } = relations(party);
    const line = document.createElement("p");
    line.className = "beats";
    const chip = (entry) => {
      const mark = document.createElement("span");
      mark.className = "chip";
      const dot = document.createElement("i");
      dot.style.background = entry.color;
      mark.append(dot, entry.name);
      return mark;
    };
    line.append(chip(party), strong.length ? " schlägt " : " steht außerhalb: überdeckt jede Farbe, trifft überall einfach.");
    strong.forEach((other) => line.append(chip(other), " "));
    box.append(line);
  }
}

function renderChooser() {
  const me = snap && snap.heads[myIndex()];
  if (!me) return;
  const left = me.switches;
  $("chooser-note").textContent = left < 0 ? "Deine Farbe wächst nach dem Wechsel wieder vom Kopf aus." :
    `Noch ${left} Wechsel in dieser Partie. Deine Farbe wächst danach wieder vom Kopf aus.`;
  [...$("parties").children].forEach((button) => {
    const index = Number(button.dataset.index);
    button.setAttribute("aria-pressed", index === (wanted ?? me.party));
    button.disabled = me.ammo[index] === 0;
  });
  const party = rules.parties[wanted ?? me.party];
  const { strong, weak } = relations(party);
  const info = $("chooser-info");
  info.textContent = "";
  const title = document.createElement("b");
  title.textContent = `${party.name}: ${party.weapon}. `;
  info.append(title, party.hint, document.createElement("br"),
    strong.length ? `Schlägt ${names(strong)} (×1,5, wirbt Wähler ab). ` : "Überdeckt jede Farbe. ",
    weak.length ? `Verliert gegen ${names(weak)} (×0,75).` : "");
  if (party.special) info.append(document.createElement("br"), `★ ${party.special.weapon}: ${party.special.hint}`);
  $("chooser-ok").disabled = wanted === null || wanted === me.party || !maySwitch(me);
}

// Whether the own head may change its party now.
function maySwitch(me) {
  if (!me || me.hp <= 0 || snap.result !== PLAYING) return false;
  if (me.switches < 0) return true;
  const turn = snap.turn_based ? snap.active === myIndex() && snap.phase === "aim" : true;
  return me.switches > 0 && turn;
}

function openChooser() {
  if (!snap || !maySwitch(snap.heads[myIndex()])) return;
  wanted = null;
  renderChooser();
  $("chooser").hidden = false;
}

function renderParties() {
  const me = snap.heads[myIndex()];
  if (!me) return;
  const party = rules.parties[me.party];
  renderSpecial(me, party);
  const mine = mayFire();
  $("fire").disabled = !mine;
  const foresee = $("foresee");
  foresee.disabled = me.foresee || !mine;
  foresee.setAttribute("aria-pressed", !!me.foresee);
  foresee.textContent = me.foresee ? "◎ Prognose läuft" : `◎ Prognose (${me.foresight})`;
  foresee.title = "Zeigt die ganze Flugbahn bis zu deinem nächsten Wurf (Taste P).";
  const duck = $("duck");
  duck.hidden = !snap.turn_based || !(me.ducks > 0 || me.ducked);
  duck.disabled = me.ducked || !mine || !(me.ducks > 0);
  duck.textContent = me.ducked ? "🙈 Sitzt aus" : `🙈 Aussitzen (${me.ducks})`;
  duck.title = "Kopf in den Sand statt werfen: Bis zu deinem nächsten Zug bleibt dein Sand um dich herum, du nimmst halben Schaden, deine Farbe wächst einmal nicht (Taste K).";
  const change = $("switch");
  change.disabled = !maySwitch(me);
  change.textContent = me.switches < 0 ? "⇄ Partei" : `⇄ Partei (${me.switches})`;
  change.title = "Partei wechseln: nur im eigenen Zug, und nur so oft, wie die Zahl sagt.";
  if (!$("chooser").hidden) {
    if (maySwitch(me)) renderChooser(); else $("chooser").hidden = true;
  }
  const fuel = $("fuel");
  fuel.hidden = !(me.fuel >= 0);
  const tank = (rules.drive || {}).per_turn || 1;
  fuel.firstChild.style.width = `${Math.max(0, Math.min(1, me.fuel / tank)) * 100}%`;
  // Only greyed, never disabled: a disabled button swallows the release of
  // a finger that still holds it.
  const dry = me.fuel === 0 || me.hp <= 0 || (snap.turn_based && !mine);
  $("left").classList.toggle("dry", dry);
  $("right").classList.toggle("dry", dry);

  const box = $("matrix");
  box.textContent = "";
  const chip = (entry, kind) => {
    const mark = document.createElement("span");
    mark.className = `chip ${kind}`;
    const dot = document.createElement("i");
    dot.style.background = entry.color;
    mark.append(dot, entry.name);
    return mark;
  };
  const { strong, weak } = relations(party);
  box.append(chip(party, ""));
  if (strong.length) {
    box.append("schlägt");
    strong.forEach((other) => box.append(chip(other, "strong")));
    box.append("×1,5 · verliert gegen");
    weak.forEach((other) => box.append(chip(other, "weak")));
    box.append("×0,75");
  } else box.append("überdeckt jede Farbe und trifft überall ×1");
}

// The turn after which the next news card comes, or 0 when none will.
function nextCard() {
  const twist = twistRule();
  if (!twist || !twist.cards || !snap.turn_based || !snap.turn_limit) return 0;
  const every = 2 * snap.heads.length;
  const next = (Math.floor(snap.turn_no / every) + 1) * every;
  return next < snap.turn_limit ? next : 0;
}

function twistRule() {
  return snap && snap.twist != null ? (rules.twists || [])[snap.twist] : null;
}

// Whether the own head may throw the special weapon of its party now.
function specialReady(me, party) {
  return !!(me && me.hp > 0 && party.special && me.special > 0);
}

function renderSpecial(me, party) {
  const button = $("special");
  const ready = specialReady(me, party);
  if (!ready) armed = false;
  button.hidden = !party.special;
  button.disabled = !ready;
  button.setAttribute("aria-pressed", armed);
  const twist = twistRule();
  button.textContent = party.special ? `★ ${party.special.weapon} (${Math.max(0, me.special || 0)})` : "";
  if (ready && armed) button.textContent += " ✓";
  button.title = !party.special ? "" :
    twist && twist.no_special ? `${twist.name}: keine Sonderwaffen in dieser Partie.` :
    `Sonderwaffe (Taste S): ${party.special.hint}`;
}

function toggleSpecial() {
  if (!snap) return;
  const me = snap.heads[myIndex()];
  if (!me) return;
  armed = !armed && specialReady(me, rules.parties[me.party]);
  renderParties();
}

// The weapon the next throw uses: the party's normal or its special one.
function weaponOf(me) {
  const party = rules.parties[me.party];
  return armed && party.special ? party.special : party;
}

function windText() {
  const wind = snap.wind || 0;
  if (Math.abs(wind) < 0.05) return "Windstill";
  return `Wind ${wind > 0 ? "→" : "←"} ${Math.abs(wind).toLocaleString("de-DE", { maximumFractionDigits: 1 })}`;
}

function playerName(index) {
  return room && room.players[index] ? room.players[index].name : "?";
}

function renderHud() {
  const hud = $("hud");
  hud.textContent = "";
  const left = document.createElement("span");
  const right = document.createElement("span");
  const me = myIndex();
  if (snap.result !== PLAYING) {
    left.textContent = "Partie beendet";
  } else if (me < 0) {
    left.textContent = snap.turn_based ? `Du schaust zu · ${playerName(snap.active)} ist dran` : "Du schaust zu";
  } else if (snap.heads[me] && snap.heads[me].hp <= 0) {
    left.textContent = "Du bist raus und schaust zu";
  } else if (blitz()) {
    left.textContent = snap.tick < snap.start_tick ? "Wahlsonntag …" : "Blitzwahl: Feuer frei";
  } else if (!snap.turn_based) {
    left.textContent = "Echtzeit: Feuer frei";
  } else if (snap.phase === "resolve") {
    left.textContent = "Der Sand legt sich …";
  } else if (snap.active === me) {
    left.className = "mine";
    left.textContent = shared() ? `${playerName(me)} ist dran!` : "Du bist dran!";
  } else {
    left.textContent = `${playerName(snap.active)} zielt …`;
  }
  right.id = "clock";
  const middle = document.createElement("span");
  middle.className = "middle";
  // Narrow screens show the short form of each part.
  const part = (long, short = long) => {
    if (middle.childNodes.length) middle.append(" · ");
    const wide = document.createElement("span");
    wide.className = "long";
    wide.textContent = long;
    const narrow = document.createElement("span");
    narrow.className = "short";
    narrow.textContent = short;
    middle.append(wide, narrow);
  };
  if (snap.turn_limit > 0 && snap.result === PLAYING) {
    const left = snap.turn_limit - snap.turn_no;
    if (left === 1) part("Letzter Zug, dann wird ausgezählt", "Letzter Zug");
    else part(`Auszählung in ${left} Zügen`, `${left} Züge`);
  }
  if (blitz() && snap.result === PLAYING) part("Wahllokale schließen in", "Schluss in");
  if (snap.result === PLAYING) {
    part(windText());
    const twist = twistRule();
    if (twist && twist.key !== "normal") {
      part(twist.name);
      middle.title = twist.text || "";
    }
    const talk = snap.talk != null && (rules.cards || [])[snap.talk];
    if (talk) part(`${talk.name} läuft`);
    else {
      const next = nextCard();
      if (next) part(`Nächste Meldung nach Zug ${next}`, `Meldung: Zug ${next}`);
    }
  }
  hud.append(left, middle, right);
  renderClock();
}

// ---------- the poll: who owns how much sand ----------

function buildPoll() {
  const poll = $("poll");
  poll.textContent = "";
  const colours = [{ name: "Nichtwähler", color: rules.neutral_color }, ...rules.parties];
  for (const colour of colours) {
    const part = document.createElement("span");
    part.style.background = colour.color;
    part.style.color = luminance(colour.color) > 0.55 ? "#1b1b1b" : "#fff";
    poll.append(part);
  }
}

function luminance(hex) {
  const [r, g, b] = rgb(hex);
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
}

// Special rule `seats`: `total` seats by Sainte-Laguë, as the sim counts
// them; `last` is the party that got the last seat.
function sainteLague(votes, total) {
  const seats = votes.map(() => 0);
  let last = -1;
  for (let n = 0; n < total; n++) {
    let best = -1;
    votes.forEach((v, p) => {
      if (v <= 0) return;
      if (best < 0 || v * (2 * seats[best] + 1) > votes[best] * (2 * seats[p] + 1)) best = p;
    });
    if (best < 0) break;
    seats[best]++;
    last = best;
  }
  return { seats, last };
}

// The seats of the special rule, or 0 when it does not hand out seats.
function seatTotal() {
  const twist = twistRule();
  return twist && twist.seats ? twist.seats : 0;
}

function percent(cells, total) {
  return (cells * 100 / Math.max(1, total)).toLocaleString("de-DE", { maximumFractionDigits: 1, minimumFractionDigits: 1 });
}

// ---------- coalition ----------
// Seats 0 and 2 against 1 and 3; partners count their sand together.

function allied(a, b) {
  return !!(room && room.coalition) && a !== b && a >= 0 && b >= 0 && a % 2 === b % 2;
}

function coalitionName(side, joiner = " + ") {
  return snap.heads
    .map((head, index) => ({ head, index }))
    .filter(({ index }) => index % 2 === side)
    .map(({ head }) => rules.parties[head.home].name)
    .join(joiner);
}

function coalitionCells(side) {
  const parties = new Set(snap.heads.filter((_, index) => index % 2 === side).map((head) => head.home));
  return [...parties].reduce((sum, party) => sum + (snap.shares[party + 1] || 0), 0);
}

function renderCoalition() {
  const box = $("coalition-score");
  box.hidden = !(room && room.coalition && snap.heads.length >= 4);
  if (box.hidden) return;
  const total = snap.shares.reduce((sum, n) => sum + n, 0);
  const me = myIndex();
  const mine = me >= 0 && !shared() ? me % 2 : 0;
  box.textContent = `🤝 ${coalitionName(mine)} ${percent(coalitionCells(mine), total)} % : ${percent(coalitionCells(1 - mine), total)} % ${coalitionName(1 - mine)}`;
}

const labelPen = document.createElement("canvas").getContext("2d");
// A turned phone changes the room for the labels, not the state.
window.addEventListener("resize", () => { if (snap && snap.shares) renderPoll(); });

function renderPoll() {
  const total = snap.shares.reduce((sum, n) => sum + n, 0);
  // Before the midterm count: who would lose the sand now.
  const twist = twistRule();
  const midterm = twist && twist.midterm && snap.turn_based && snap.turn_no < Math.floor(snap.turn_limit / 2);
  const hurdle = rules.turn.min_share || 0;
  const bar = $("poll");
  const barWidth = bar.clientWidth;
  labelPen.font = getComputedStyle(bar).font;
  [...bar.children].forEach((part, index) => {
    const cells = snap.shares[index] || 0;
    const name = index === 0 ? "Nichtwähler" : rules.parties[index - 1].name;
    const low = midterm && index > 0 && cells > 0 && cells / total < hurdle;
    part.style.flex = `${cells} 1 0`;
    const seat = index > 0 && snap.seats && snap.seats.length ? snap.seats[index - 1] : null;
    // The longest label that fits the part, down to the bare number.
    const value = seat !== null ? `${seat} Sitze` : `${percent(cells, total)} %`;
    const space = (barWidth * cells) / total - 8;
    const labels = [`${name} ${value}`, value, seat !== null ? `${seat}` : ""];
    part.textContent = labels.find(label => label && labelPen.measureText(label).width <= space) || "";
    part.title = `${name}: ${percent(cells, total)} % des Sandes${seat !== null ? `, ${seat} Sitze` : ""}${low ? ", unter der Hürde: fällt bei der Zwischenwahl weg" : ""}`;
    part.classList.toggle("low", !!low);
  });
}

// A blitz election runs on its own clock: seconds until the polls close,
// counted on from the last state unless the room stands still.
function blitzLeft() {
  const still = room && room.paused;
  const ticks = snap.tick + (still ? 0 : ((performance.now() - snapAt) / 1000) * 30);
  return { countdown: (snap.start_tick - ticks) / 30, left: (snap.end_tick - ticks) / 30 };
}

function blitz() {
  return !!(snap && snap.end_tick > 0);
}

function renderClock() {
  const clock = $("clock");
  if (!clock || !snap) return;
  if (blitz() && snap.result === PLAYING) {
    const { countdown, left } = blitzLeft();
    if (countdown > 0) clock.textContent = `${Math.ceil(countdown)} …`;
    else {
      const seconds = Math.max(0, Math.ceil(left));
      clock.textContent = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
    }
    clock.className = left <= 10 ? "late" : "";
    return;
  }
  if (snap.turn_left === null || snap.result !== PLAYING) {
    clock.textContent = "";
    return;
  }
  const left = Math.max(0, snap.turn_left - (performance.now() - snapAt) / 1000);
  const twist = twistRule();
  clock.textContent = `${twist && twist.speaking_time ? "Redezeit " : ""}${Math.ceil(left)} s`;
  clock.className = "";
}

let overShown = false;
// Election night: the result first comes as a forecast and a projection,
// a little off, before the final figures stand.
const TICKER = [["Prognose · 18:00 Uhr", 0.3], ["Hochrechnung · 18:30 Uhr", 0.1], ["Vorläufiges amtliches Endergebnis", 0]];
const TICKER_STEP = 1400;
let tickerAt = 0;

function tickerStage() {
  if (!papers()) return TICKER.length - 1;
  return Math.min(TICKER.length - 1, Math.floor((performance.now() - tickerAt) / TICKER_STEP));
}
function renderOver() {
  const over = snap.result !== PLAYING;
  $("over").hidden = !over;
  if (!over) { overShown = false; return; }
  $("chooser").hidden = true;
  const mine = snap.result === myIndex() && !shared();
  if (!overShown) {
    overShown = true;
    if (mine || (shared() && snap.result >= 0 && !room.players[snap.result].bot)) sound.win(); else sound.lose();
    // A finished game is nothing to go on with.
    if (room && room.solo) keepSave(null);
    for (const layer of ["pause", "handover", "telex", "fact-note", "poll-gain"]) $(layer).hidden = true;
    closeThrow();
    cancelAnimationFrame(replayFrame);
    $("replay").hidden = true;
    $("over-replay").hidden = !throwBest;
    $("over-timelapse").hidden = roundSteps.length < 3;
    showAd("ad-over");
    const fresh = award();
    recordStats();
    lastDaily = recordDaily();
    $("over-daily").hidden = !lastDaily;
    $("over-daily-share").hidden = !lastDaily;
    $("over-daily").textContent = !lastDaily ? "" : lastDaily.first
      ? `📅 Tageswahl ${dateLabel(lastDaily.date)} gewertet: ${dailyEntryText(lastDaily.entry)}. ${lastDaily.streak} ${lastDaily.streak === 1 ? "Tag" : "Tage"} in Folge.`
      : `📅 Außer Wertung: Heute zählt dein erster Lauf (${dailyEntryText(lastDaily.entry)}).`;
    $("over-orden").hidden = !fresh.length && !unlocked.length;
    $("over-orden").textContent = [
      fresh.length ? `🎖️ Neuer Orden: ${fresh.join(", ")}` : "",
      unlocked.length ? `🗺️ Freigeschaltet: ${unlocked.join(", ")}, ab jetzt unter „Gelände“ für Sofort spielen.` : "",
    ].filter(Boolean).join(" ");
    if (unlocked.length) renderTerrain();
    if (room && room.campaign > 0 && mine) {
      localStorage.setItem("campaign", Math.max(campaignWon(), room.campaign));
    }
    tickerAt = performance.now();
    for (let step = 1; step < TICKER.length; step++) {
      setTimeout(() => { if (snap && snap.result !== PLAYING) renderOver(); }, step * TICKER_STEP + 20);
    }
  }
  const [kicker, error] = TICKER[tickerStage()];
  $("over-kicker").textContent = kicker;
  const together = room && room.coalition && snap.result >= 0;
  const ours = together && !shared() && allied(snap.result, myIndex());
  $("over-title").textContent =
    snap.result < 0 ? "Unentschieden. Alle abgewählt." :
    together && (mine || ours) ? "Ihr regiert. Gemeinsam." :
    together ? `Die Koalition aus ${coalitionName(snap.result % 2, " und ")} regiert.` :
    mine ? "Du regierst. Sehr gut." : `${playerName(snap.result)} regiert.`;
  $("over-quote").textContent = snap.result < 0 ? "" : `„${line("win", headKey(snap.result), snap.tick)}“`;
  const seatLines = (rules.texts || {}).seats || {};
  const seatsOf = seatTotal() ? sainteLague(snap.shares.slice(1), seatTotal()) : null;
  const winnerOut = snap.result >= 0 && snap.heads[snap.result] && snap.heads[snap.result].hp <= 0;
  $("over-how").textContent = seatsOf
    ? [
      (seatLines.how || "").replace("{wann}", blitz() ? "Um 18 Uhr" : `Nach ${snap.turn_limit} Zügen`).replace("{n}", seatTotal()),
      seatsOf.last >= 0 ? (seatLines.last || "").replaceAll("{n}", seatTotal()).replace("{partei}", rules.parties[seatsOf.last].name) : "",
      winnerOut ? seatLines.out || "" : "",
    ].filter(Boolean).join(" ")
    : snap.by_vote && blitz()
    ? "18 Uhr. Die Wahllokale sind geschlossen, der Sand wurde ausgezählt. Es zählt die Partei, mit der du am häufigsten geworfen hast."
    : snap.by_vote && (snap.districts || []).length
    ? `Nach ${snap.turn_limit} Zügen wurden die Wahlkreise ausgezählt. ${districtLine()}`
    : snap.by_vote
    ? `Nach ${snap.turn_limit} Zügen wurde der Sand ausgezählt. Es zählt die Partei, mit der du am häufigsten geworfen hast.`
    : "Entschieden, bevor ausgezählt werden konnte.";
  // Off by up to `error` either way, the same way for the same round.
  const off = (index) => 1 + error * Math.sin(index * 12.9898 + snap.round * 78.233 + 1);
  const shown = snap.shares.map((cells, index) => index === 0 ? cells : Math.round(cells * off(index)));
  const total = shown.reduce((sum, n) => sum + n, 0);
  // With seats the forecast hands them out from the shown sand, too.
  const shownSeats = seatTotal() ? sainteLague(shown.slice(1), seatTotal()).seats : null;
  const ranked = rules.parties
    .map((party, index) => ({ party, index, cells: shown[index + 1] || 0, seats: shownSeats ? shownSeats[index] : 0 }))
    .filter((entry) => entry.cells > 0)
    .sort((a, b) => b.seats - a.seats || b.cells - a.cells);
  const bars = $("over-bars");
  bars.textContent = "";
  const hurdle = shownSeats ? 0 : rules.turn.min_share || 0;
  for (const entry of ranked) {
    const low = entry.cells / total < hurdle;
    const who = snap.heads
      .map((head, index) => ({ head, index }))
      .filter(({ head }) => head.home === entry.index)
      .map(({ index }) => playerName(index));
    const name = document.createElement("span");
    name.textContent = entry.party.name + (who.length ? ` (${who.join(", ")})` : "");
    const bar = document.createElement("i");
    bar.style.background = entry.party.color;
    bar.style.width = shownSeats
      ? `${Math.max(2, entry.seats * 100 / Math.max(1, ranked[0].seats))}%`
      : `${Math.max(2, entry.cells * 100 / ranked[0].cells)}%`;
    const value = document.createElement("span");
    value.textContent = shownSeats
      ? `${entry.seats} ${entry.seats === 1 ? "Sitz" : "Sitze"} · ${percent(entry.cells, total)} %`
      : `${percent(entry.cells, total)} %` + (low ? " · unter der Hürde" : "");
    if (low) { name.className = "low"; value.className = "low"; }
    bars.append(name, bar, value);
  }
  const stats = $("over-stats");
  stats.textContent = "";
  for (const title of ["", "Würfe", "Treffer", "Schaden", "Sonder", "Kisten"]) {
    const cell = document.createElement("b");
    cell.textContent = title;
    stats.append(cell);
  }
  snap.heads.forEach((head, index) => {
    const cells = [playerName(index), head.shots ?? 0, head.hits ?? 0, (head.dealt ?? 0).toLocaleString("de-DE"), head.specials ?? 0, head.collected ?? 0];
    cells.forEach((text, column) => {
      const cell = document.createElement("span");
      cell.textContent = text;
      if (index === snap.result) cell.className = "winner";
      if (column === 0) cell.style.textAlign = "left";
      stats.append(cell);
    });
  });
  renderBilanz();
  // Counted against the painted sand only, as seats are against valid votes.
  const painted = ranked.reduce((sum, entry) => sum + entry.cells, 0);
  const lines = (rules.texts || {}).coalition || {};
  const pick = (list) => (list && list.length ? list[snap.round % list.length] : "");
  $("over-joke").textContent = together
    ? pick((mine || ours) ? lines.won : lines.lost)
    : ranked.length >= 2
    ? `Rechnerisch möglich: ${ranked[0].party.name} + ${ranked[1].party.name} mit ${percent(ranked[0].cells + ranked[1].cells, painted)} % des bemalten Sandes. Inhaltlich wie immer egal.`
    : "Eine Koalition kam mangels Masse nicht zustande.";
  // One serious line at the end, with paper on.
  const serious = (rules.texts || {}).serious;
  $("over-serious").textContent = serious && papers() && tickerStage() === TICKER.length - 1
    ? serious.replace("{n}", percent(snap.shares[0] || 0, snap.shares.reduce((sum, n) => sum + n, 0)))
    : "";
  const host = room && room.host === myId;
  const stages = rules.campaign || [];
  const campaign = room && room.campaign > 0 ? room.campaign : 0;
  const texts = (rules.texts || {}).campaign || {};
  $("over-campaign").hidden = !campaign;
  $("over-campaign").textContent = !campaign ? "" :
    mine && campaign >= stages.length ? texts.done || "" :
    mine ? texts.won || "" : texts.lost || "";
  const next = campaign > 0 && mine && campaign < stages.length;
  $("next-election").hidden = !next || !host;
  $("again").hidden = !host || next;
  $("again").textContent = campaign ? "Noch einmal antreten" : "Noch eine Runde";
  $("over-hint").textContent = host ? "" : "Wer den Raum eröffnet hat, startet die nächste Runde.";
}

// ---------- districts ----------
// With the special rule `districts`: thin lines in the field, and a row of
// fields in the colour of each district's winner under the poll.

function drawDistricts() {
  const held = snap.districts || [];
  if (!held.length) return;
  g.save();
  g.strokeStyle = "rgba(27, 27, 27, 0.35)";
  g.lineWidth = 2;
  g.setLineDash([6, 8]);
  // The borders in cells; without the reform (or from an older server)
  // districts of equal width.
  const bounds = snap.bounds && snap.bounds.length === held.length + 1 ? snap.bounds : null;
  for (let d = 1; d < held.length; d++) {
    const x = Math.round((bounds ? bounds[d] / W : d / held.length) * canvas.width);
    g.beginPath();
    g.moveTo(x, 0);
    g.lineTo(x, canvas.height);
    g.stroke();
  }
  g.restore();
}

function renderDistricts() {
  const row = $("districts");
  const held = (snap && snap.districts) || [];
  row.hidden = !held.length;
  if (!held.length) return;
  if (row.children.length !== held.length) {
    row.textContent = "";
    for (let d = 0; d < held.length; d++) row.append(document.createElement("span"));
  }
  const bounds = snap.bounds && snap.bounds.length === held.length + 1 ? snap.bounds : null;
  [...row.children].forEach((field, d) => {
    const party = rules.parties[held[d]];
    // As wide as the district, once the reform moved its borders.
    field.style.flex = bounds ? `${bounds[d + 1] - bounds[d]} 1 0` : "";
    field.style.background = party ? party.color : "transparent";
    field.style.color = party && luminance(party.color) > 0.55 ? "#1b1b1b" : "#fff";
    field.textContent = party ? party.name.replace("Die ", "").slice(0, 6) : "–";
    field.title = `Wahlkreis ${d + 1}: ${party ? party.name : "niemand"}`;
  });
}

function districtLine() {
  const held = snap.districts || [];
  if (!held.length) return "";
  const counts = new Map();
  for (const p of held) if (p >= 0) counts.set(p, (counts.get(p) || 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1])
    .map(([p, n]) => `${rules.parties[p].name}: ${n} von ${held.length} Wahlkreisen`).join(", ") + ".";
}

// ---------- midterm ----------
// All parties of one count in one banner.
let midtermLost = [];
let midtermTimer = 0;
function showMidterm() {
  const texts = (rules.texts || {}).midterm || {};
  const lost = midtermLost.filter((event) => event.damage > 0);
  midtermLost = [];
  const total = (snap ? snap.shares.reduce((sum, n) => sum + n, 0) : 0) + lost.reduce((sum, e) => sum + e.damage, 0);
  const list = lost.map((event) => `${(rules.parties[event.party] || {}).name || "?"}: ${percent(event.damage, total)} %`).join(", ");
  const text = lost.length ? (texts.lost || "{liste}.").replace("{liste}", list) : texts.none || "";
  sound.drop();
  effects.push({ kind: "banner", title: texts.title || "Zwischenwahl", text, stripe: "#c4161c", start: performance.now(), life: 5200 });
}

// ---------- telex and balance ----------
// Both can be switched off in the menu; then the banner and the table stay.

function papers() { return localStorage.getItem("papers") !== "0"; }

let telexTimer = 0;
// In a room of one's own the game waits until the telex is put away.
/** The key of a rule's telex and fact: a poll carried from the round before has its own. */
function textKey(twist) {
  return twist.poll && snap && snap.poll ? "nachwahl" : twist.key;
}

/** Fills in where the poll of the special rule `poll` comes from. */
function pollText(text, twist) {
  const poll = twist && twist.poll && ((snap && snap.poll) || twist.poll);
  if (!poll) return text;
  return text.replaceAll("{quelle}", poll.source).replaceAll("{stand}", poll.date);
}

function showTelex(twist) {
  const quip = pollText(((rules.texts || {}).telex || {})[textKey(twist)] || "", twist);
  const { stage, name: stageName } = campaignStage();
  $("telex-file").textContent = stage ? `${room.campaign}. Wahl: ${stageName} · Sonderregel` : "Sonderregel dieser Partie";
  $("telex-title").textContent = twist.name;
  $("telex-text").textContent = quip;
  $("telex-fact").textContent = "";
  if (twist.text) {
    const mark = document.createElement("b");
    mark.textContent = "Das heißt: ";
    $("telex-fact").append(mark, twist.text);
  }
  $("telex").hidden = false;
  clearTimeout(telexTimer);
  if (room && room.solo) send({ type: "pause", on: true });
  else telexTimer = setTimeout(closeTelex, 12000);
}

function closeTelex() {
  clearTimeout(telexTimer);
  if ($("telex").hidden) return;
  $("telex").hidden = true;
  if (room && room.solo && $("pause").hidden && $("handover").hidden) {
    send({ type: "pause", on: false });
    handOver();
  }
}
// A true line for a collected drop, once per kind and round, on paper.
let factTimer = 0;
const factsShown = new Set();
function showFact(key) {
  const fact = ((rules.texts || {}).facts || {})[key];
  const seen = `${snap ? snap.round : 0}:${key}`;
  if (!fact || !papers() || factsShown.has(seen)) return;
  factsShown.add(seen);
  const mark = document.createElement("b");
  mark.textContent = "Kein Witz: ";
  $("fact-note").replaceChildren(mark, fact);
  $("fact-note").hidden = false;
  clearTimeout(factTimer);
  factTimer = setTimeout(() => { $("fact-note").hidden = true; }, 9000);
}
$("fact-note").onclick = () => { $("fact-note").hidden = true; };

$("telex-ok").onclick = closeTelex;

// One dry sentence for every head instead of the table of numbers.
function verdict(head, index) {
  const texts = (rules.texts || {}).bilanz || {};
  const twist = twistRule();
  const shots = head.shots ?? 0, hits = head.hits ?? 0;
  const pick =
    index === snap.result ? ["won"] :
    head.hp <= 0 ? ["out"] :
    shots === 0 ? ["idle"] :
    hits === 0 && shots >= 3 ? ["missed", shots] :
    (head.collected ?? 0) >= 2 ? ["crates", head.collected] :
    hits / shots >= 0.6 ? ["sharp"] :
    (head.specials ?? 0) === 0 && !(twist && twist.no_special) ? ["thrifty"] : ["plain"];
  return (texts[pick[0]] || "").replace("{n}", pick[1]);
}

function renderBilanz() {
  const on = papers();
  $("over-stats").hidden = on;
  const list = $("over-bilanz");
  list.hidden = !on;
  list.textContent = "";
  if (!on) return;
  snap.heads.forEach((head, index) => {
    const item = document.createElement("li");
    const name = document.createElement("b");
    name.textContent = playerName(index);
    const dealt = (head.dealt ?? 0).toLocaleString("de-DE");
    item.append(name, `: ${head.shots ?? 0} Würfe, ${head.hits ?? 0} Treffer, ${dealt} Schaden. ${verdict(head, index)}`);
    if (index === snap.result) item.className = "winner";
    else if (head.hp <= 0) item.className = "gone";
    list.append(item);
  });
  const twist = twistRule();
  const fact = twist && pollText(((rules.texts || {}).facts || {})[textKey(twist)] || "", twist);
  if (fact) {
    const item = document.createElement("li");
    item.className = "fact";
    const mark = document.createElement("b");
    mark.textContent = `${twist.name}, kein Witz: `;
    item.append(mark, fact);
    list.append(item);
  }
  const { land } = campaignStage();
  if (land && land.fact) {
    const item = document.createElement("li");
    item.className = "fact";
    const mark = document.createElement("b");
    mark.textContent = `${land.name}, kein Witz: `;
    item.append(mark, land.fact);
    list.append(item);
  }
}

// ---------- effects ----------

// The same line on every screen: picked by the event id.
function line(kind, key, id) {
  const lines = (rules.texts[kind] || {})[key] || [];
  return lines.length ? lines[id % lines.length] : "";
}

function say(index, text) {
  if (!text) return;
  text = sehrGut(text);
  for (let i = effects.length - 1; i >= 0; i--) if (effects[i].kind === "bubble" && effects[i].head === index) effects.splice(i, 1);
  effects.push({ kind: "bubble", head: index, text, start: performance.now(), life: 2800 });
}

// A third head calls out after a heavy hit, as in the Plenarprotokoll: not the
// thrower, not the one hit, still standing and of another party. Picked by the
// event id, so every screen shows the same one; at most once per throw.
let heckled = false;
let lastFirer = -1;
function heckle(event, now) {
  const texts = (rules.texts || {}).zuruf;
  if (heckled || !texts || !room || snap.heads.length < 3) return;
  const party = (index) => { const p = room.players[index]; return p ? rules.heads[p.head].party : ""; };
  const victim = party(event.player);
  const callers = snap.heads.map((h, i) => i).filter((i) => i !== event.player && i !== lastFirer
    && snap.heads[i].hp > 0 && party(i) && party(i) !== victim);
  if (!callers.length) return;
  const caller = callers[event.id % callers.length];
  const key = party(caller);
  const lines = [...(texts[key] || []), ...(texts.alle || [])];
  if (!lines.length) return;
  heckled = true;
  const speaker = snap.heads[caller];
  effects.push({ kind: "bubble", head: caller, text: sehrGut(lines[(event.id * 7) % lines.length]), start: now + 600, life: 2600 });
  effects.push({ kind: "text", x: speaker.x, y: speaker.y + 18, text: `(Zuruf ${(texts.von || {})[key] || ""})`, colour: "#5a5a5a", small: true, start: now + 600, life: 2600 });
}

function headKey(index) {
  const player = room && room.players[index];
  return player ? rules.heads[player.head].key : "";
}

// Hit feedback: where the last impact was, and the shares when the last
// turn began, to show what a throw won.
const HULL = 4;
let lastImpact = null;
let turnStart = null;

// Shield a head lost since the last state, as a grey number above it. The
// shield comes back at the own turn; only a drop counts.
function shieldLoss(before) {
  const now = performance.now();
  snap.heads.forEach((head, index) => {
    const old = before.heads[index];
    if (!old || head.hp <= 0) return;
    const lost = old.shield - head.shield;
    if (lost > 0) {
      shieldFlash[index] = now;
      effects.push({ kind: "text", x: head.x, y: head.y - 20, text: `−${lost} Schild`, colour: "#2a6db0", small: true, start: now, life: 800 });
    }
  });
}
const shieldFlash = [];

// When a turn passes: by how many points the thrower's party grew or
// shrank, at its segment of the poll.
function showGain() {
  if (!snap || !snap.shares) return;
  const total = snap.shares.reduce((sum, n) => sum + n, 0);
  const last = turnStart;
  turnStart = { round: snap.round, turn: snap.turn_no, shares: snap.shares.slice(), thrower: snap.active };
  if (!last || last.round !== snap.round || snap.turn_no !== last.turn + 1 || !total) return;
  const head = snap.heads[last.thrower];
  if (!head) return;
  const colour = head.home + 1;
  const before = last.shares.reduce((sum, n) => sum + n, 0);
  const points = (snap.shares[colour] * 100) / total - (last.shares[colour] * 100) / Math.max(1, before);
  if (Math.abs(points) < 0.05) return;
  const part = $("poll").children[colour];
  const badge = $("poll-gain");
  if (!part || !badge) return;
  const box = part.getBoundingClientRect();
  const sign = points > 0 ? "+" : "−";
  badge.textContent = `${rules.parties[head.home].name} ${sign}${Math.abs(points).toLocaleString("de-DE", { maximumFractionDigits: 1, minimumFractionDigits: 1 })}`;
  badge.className = `poll-gain ${points > 0 ? "up" : "down"}`;
  badge.style.left = `${Math.min(window.innerWidth - 60, Math.max(60, box.left + box.width / 2))}px`;
  badge.style.top = `${box.bottom + 4}px`;
  badge.hidden = false;
  void badge.offsetWidth;
  badge.classList.add("show");
  clearTimeout(gainTimer);
  gainTimer = setTimeout(() => { badge.hidden = true; }, 2000);
}
let gainTimer = 0;

function playEvent(event) {
  const now = performance.now();
  const colour = rules.parties[event.party] ? rules.parties[event.party].color : "#fff";
  if (event.kind === "impact") {
    lastImpact = { tick: event.tick, x: event.x, y: event.y };
    effects.push({ kind: "ring", x: event.x, y: event.y, colour, start: now, life: 450 });
    const thrown = rules.parties[event.party];
    const weapon = thrown && event.special && thrown.special ? thrown.special : thrown;
    const size = weapon ? Math.max(weapon.crater || 0, weapon.fill || 0, (weapon.wall || 0) / 3) : 8;
    sound.impact(size);
    effects.push({ kind: "splat", x: event.x, y: event.y, colour, seed: event.id, size: Math.max(6, size), start: now, life: 1100 });
    if (!calm) {
      shake = { until: now + 260, amp: Math.min(9, size * 0.5) };
      for (let i = 0; i < 26; i++) {
        const angle = Math.PI * (1.1 + 0.8 * ((i * 37) % 26) / 26);
        const speed = 20 + ((i * 53) % 40);
        effects.push({ kind: "grain", x: event.x, y: event.y, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed, colour: i % 3 ? MUD : colour, start: now, life: 700 });
      }
    }
    if (event.factor !== 1) {
      const text = `×${event.factor.toLocaleString("de-DE")}`;
      effects.push({ kind: "text", x: event.x, y: event.y - 6, text, colour: event.factor > 1 ? "#1c7a1c" : "#b01212", start: now, life: 1400 });
    }
  } else if (event.kind === "hit") {
    if (throwNow && event.player !== throwNow.player && event.damage > 0) throwNow.damage += event.damage;
    if (event.damage > 0) {
      flinch[event.player] = now;
      sound.hit();
      const victim = snap.heads[event.player];
      if (victim && victim.hp <= 0) {
        say(event.player, line("out", headKey(event.player), event.id));
        effects.push({ kind: "stamp", x: event.x, y: event.y - 4, text: "Rücktritt", colour: "#5a5a5a", start: now + 200, life: 2500 });
        heckle(event, now);
      } else if (event.damage >= 60) {
        say(event.player, line("hit", headKey(event.player), event.id));
        heckle(event, now);
      }
      if (lastImpact && lastImpact.tick === event.tick && Math.hypot(lastImpact.x - event.x, lastImpact.y - event.y) <= 4.1 + HULL && !(victim && victim.hp <= 0)) {
        effects.push({ kind: "stamp", x: event.x, y: event.y - 4, text: "Volltreffer", colour: "#c4161c", start: now + 100, life: 1000 });
      }
      if (event.player === myIndex()) {
        effects.push({ kind: "edge", start: now, life: 300 });
        if (!muted) navigator.vibrate?.(120);
      }
    } else sound.heal();
    const text = event.damage > 0 ? `−${event.damage}` : `+${-event.damage}`;
    effects.push({ kind: "text", x: event.x, y: event.y - 12, text, colour: event.damage > 0 ? "#b01212" : "#1c7a1c", start: now + 150, life: 1400 });
  } else if (event.kind === "turn") {
    closeThrow();
    // Saved at every turn, so closing the app costs one throw at most.
    requestSave();
    showGain();
    if (event.player === myIndex()) {
      sound.turn();
      // The server stopped every head when the turn passed on; a key or
      // button still held drives again.
      driving = 0;
      updateDrive();
    }
  } else if (event.kind === "fire" || event.kind === "split") {
    if (event.kind === "fire") {
      recordThrow(event);
      heckled = false;
      lastFirer = event.player;
    }
    sound.fire(event.kind === "split");
    const party = rules.parties[event.party];
    if (event.kind === "fire" && party) {
      say(event.player, (event.special && line("special", party.key, event.id)) || line("fire", party.key, event.id));
      if (event.special && party.special) {
        effects.push({ kind: "text", x: event.x, y: event.y - 16, text: `★ ${party.special.weapon}`, colour: "#8a5a00", start: now, life: 1800 });
      }
    }
    effects.push({ kind: "ring", x: event.x, y: event.y, colour: event.special ? "#ffd23e" : "#ffffff", start: now, life: event.special ? 420 : 200, small: !event.special });
  } else if (event.kind === "duck") {
    const lines = (rules.texts || {}).sitout || [];
    if (lines.length) say(event.player, lines[event.id % lines.length]);
    effects.push({ kind: "text", x: event.x, y: event.y - 24, text: `${playerName(event.player)} sitzt das aus.`, colour: "#5a5a5a", small: true, start: now, life: 2400 });
  } else if (event.kind === "core") {
    const lines = (rules.texts || {}).core || [];
    if (lines.length && event.damage <= 8) say(event.player, lines[event.id % lines.length]);
    effects.push({ kind: "text", x: event.x, y: event.y - 24, text: `Hochburg (${event.damage})`, colour: "#5a3a00", small: true, start: now, life: 2400 });
  } else if (event.kind === "apathy") {
    const lines = (rules.texts || {}).apathy || [];
    const text = lines.length ? lines[event.id % lines.length].replace("{n}", event.damage) : `Nichtwähler +${event.damage}`;
    effects.push({ kind: "text", x: W / 2, y: 18, text, colour: "#5a5a5a", start: now, life: 3200 });
  } else if (event.kind === "redraw") {
    redraws.push(event.party);
    const lines = (rules.texts || {}).redraw || [];
    const party = rules.parties[event.party];
    const name = party ? party.name : "Die Mehrheit";
    const text = lines.length ? lines[event.id % lines.length].replace("{partei}", name) : `${name} schneidet einen Wahlkreis neu zu.`;
    effects.push({ kind: "text", x: Math.min(W - 60, Math.max(60, event.x)), y: 18, text: "Wahlkreis neu zugeschnitten", colour: party ? party.color : "#5a5a5a", start: now, life: 3200 });
    effects.push({ kind: "text", x: W / 2, y: 40, text, colour: "#5a5a5a", small: true, start: now, life: 4200 });
  } else if (event.kind === "midterm") {
    midtermLost.push(event);
    clearTimeout(midtermTimer);
    midtermTimer = setTimeout(showMidterm, 0);
  } else if (event.kind === "card") {
    const card = (rules.cards || [])[event.damage];
    if (!card) return;
    sound.drop();
    const party = event.player >= 0 ? rules.parties[event.party] : null;
    const who = event.player >= 0 ? ` (${playerName(event.player)})` : "";
    effects.push({ kind: "banner", title: `Meldung: ${card.name}${who}`, text: card.text || "", stripe: party ? party.color : "#c4161c", start: now, life: 3200 });
    effects.push({ kind: "ring", x: event.x, y: event.y, colour: party ? party.color : "#ffd23e", start: now, life: 900 });
  } else if (event.kind === "drop" || event.kind === "drop_taken") {
    const kind = ((rules.drops || {}).kinds || [])[event.damage];
    if (!kind) return;
    if (event.kind === "drop") {
      sound.drop();
      effects.push({ kind: "text", x: event.x, y: event.y + 14, text: `Abwurf: ${kind.name}`, colour: "#1b1b1b", start: now, life: 2200 });
    } else {
      sound.heal();
      say(event.player, line("drop", kind.key, event.id));
      showFact(kind.key);
      effects.push({ kind: "ring", x: event.x, y: event.y, colour: "#ffd23e", start: now, life: 500 });
      effects.push({ kind: "text", x: event.x, y: event.y - 8, text: `${playerName(event.player)}: ${kind.name}`, colour: "#8a5a00", start: now, life: 2200 });
    }
  }
}

// ---------- drawing ----------

// How much larger text on the canvas has to be so that it stays readable when
// the sandbox is shrunk to a narrow (portrait) screen: 1 from about 600 px up.
let ui = 1;
function textScale() {
  const shown = canvas.clientWidth || canvas.width;
  return Math.min(2.4, Math.max(1, (canvas.width / shown) * 0.62));
}
const px = (size) => Math.round(size * ui);
// Speech bubbles of this frame, so that two at once do not cover each other.
let bubbleBoxes = [];

function drawHead(head, index) {
  const player = room.players[index];
  const faces = headImages[player ? player.head : 0] || [];
  const stunned = performance.now() - (flinch[index] || -1e9) < 700;
  const image = faces[head.hp <= 0 ? 2 : stunned ? 1 : 0];
  const x = head.x * SCALE, y = head.y * SCALE;
  const size = 44;
  g.save();
  g.translate(x, y);
  const hurt = calm ? 1 : (performance.now() - (flinch[index] || -1e9)) / 350;
  if (hurt < 1) {
    g.rotate(Math.sin(hurt * 25) * 0.25 * (1 - hurt));
    g.scale(1 + 0.25 * (1 - hurt), 1 - 0.15 * (1 - hurt));
  }
  g.rotate(head.tilt);
  g.globalAlpha = head.hp > 0 ? 1 : 0.55;
  // Sitting it out: the head sinks halfway into the sand.
  const sunk = head.ducked ? 14 : 0;
  if (sunk) {
    g.beginPath();
    g.rect(-size, -size * 1.5, size * 2, size * 1.5 + 4);
    g.clip();
  }
  if (image && image.complete && image.naturalWidth) g.drawImage(image, -size / 2, -size / 2 - 7 + sunk, size, size);
  else {
    g.fillStyle = "#e8b88f";
    g.beginPath();
    g.arc(0, 0, 13, 0, Math.PI * 2);
    g.fill();
  }
  g.restore();
  if (head.hp <= 0) return;

  const top = y - 42;
  const share = Math.min(1, head.hp / (head.max_hp || rules.max_hp));
  g.fillStyle = "#1b1b1b";
  g.fillRect(x - 21, top - 1, 42, 8);
  g.fillStyle = share > 0.5 ? "#39a845" : share > 0.25 ? "#e0a020" : "#d02a2a";
  g.fillRect(x - 19, top + 1, 38 * share, 4);
  if (head.shield > 0) {
    g.fillStyle = performance.now() - (shieldFlash[index] || -1e9) < 300 ? "#ffffff" : "#3aa0ff";
    g.fillRect(x - 19, top + 6, 38 * head.shield / rules.max_shield, 2);
  }
  g.font = `bold ${px(12)}px Trebuchet MS, sans-serif`;
  g.textAlign = "center";
  g.lineWidth = 3 * ui;
  g.strokeStyle = "#fff";
  g.fillStyle = "#1b1b1b";
  // Narrow screens: the surname only ("Merz" instead of "Bot Merz").
  const name = player ? player.name : "";
  const short = ui > 1.2 ? name.replace(/^Bot /, "").split(" ").pop() : name;
  const label = allied(index, myIndex()) ? `🤝 ${short}` : short;
  g.strokeText(label, x, top - 5);
  g.fillText(label, x, top - 5);
  g.fillStyle = rules.parties[head.party].color;
  g.strokeStyle = "#1b1b1b";
  g.lineWidth = 2;
  g.beginPath();
  g.arc(x + 27, top + 3, 5, 0, Math.PI * 2);
  g.fill();
  g.stroke();
  if (head.limit > 0) {
    const text = `Tempo ${Math.round(head.limit)}`;
    g.font = "bold 11px Trebuchet MS, sans-serif";
    g.lineWidth = 3;
    g.strokeStyle = "#fff";
    g.fillStyle = "#c4161c";
    g.strokeText(text, x, top + 20);
    g.fillText(text, x, top + 20);
    g.strokeStyle = "#1b1b1b";
    g.lineWidth = 2;
  }
  if (snap.turn_based && snap.active === index && snap.phase === "aim" && snap.result === PLAYING) {
    const bob = Math.sin(performance.now() / 180) * 3;
    g.fillStyle = "#c4161c";
    g.beginPath();
    g.moveTo(x - 7, top - 30 + bob);
    g.lineTo(x + 7, top - 30 + bob);
    g.lineTo(x, top - 20 + bob);
    g.fill();
    g.stroke();
  }
}

// How far the own colour reaches to each side: a line under the own head with
// a cap at each end, longer on the side of the last throw.
function drawReach(head) {
  if (!head || head.hp <= 0 || !head.reach) return;
  const y = (head.y + 7) * SCALE;
  const from = Math.max(0, head.x - head.spread - head.reach[0]) * SCALE;
  const to = Math.min(W, head.x + head.spread + head.reach[1]) * SCALE;
  g.save();
  g.lineWidth = 2;
  g.setLineDash([6, 5]);
  g.strokeStyle = "#ffffffcc";
  g.beginPath();
  g.moveTo(from, y);
  g.lineTo(to, y);
  g.stroke();
  g.setLineDash([]);
  g.fillStyle = rules.parties[head.party].color;
  g.strokeStyle = "#fff";
  for (const x of [from, to]) {
    g.beginPath();
    g.rect(x - 3, y - 7, 6, 14);
    g.fill();
    g.stroke();
  }
  g.restore();
}

// The flag a drop carries, 18 by 12, its pole at the left edge.
function drawFlag(kind, party) {
  const flag = kind.flag || (kind.party ? "party" : "weiss");
  g.lineWidth = 1.5;
  g.strokeStyle = "#1b1b1b";
  if (flag === "bund") {
    ["#1b1b1b", "#dd0000", "#ffce00"].forEach((colour, i) => { g.fillStyle = colour; g.fillRect(0, i * 4, 18, 4); });
  } else if (flag === "europa") {
    g.fillStyle = "#003399";
    g.fillRect(0, 0, 18, 12);
    g.fillStyle = "#ffcc00";
    for (let i = 0; i < 12; i++) g.fillRect(9 + Math.cos(i * Math.PI / 6) * 4 - 0.7, 6 + Math.sin(i * Math.PI / 6) * 4 - 0.7, 1.4, 1.4);
  } else if (flag === "pfeil") {
    g.fillStyle = "#fff";
    g.fillRect(0, 0, 18, 12);
    g.strokeStyle = "#2e8b2e";
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(3, 9); g.lineTo(8, 5); g.lineTo(11, 7); g.lineTo(15, 2);
    g.moveTo(11, 2); g.lineTo(15, 2); g.lineTo(15, 6);
    g.stroke();
    g.lineWidth = 1.5;
    g.strokeStyle = "#1b1b1b";
  } else if (flag === "kurve") {
    g.fillStyle = "#fff";
    g.fillRect(0, 0, 18, 12);
    g.strokeStyle = "#1b1b1b";
    g.setLineDash([2, 2]);
    g.beginPath();
    g.moveTo(2, 10); g.quadraticCurveTo(9, -6, 16, 10);
    g.stroke();
    g.setLineDash([]);
  } else if (flag === "schwarz") {
    g.fillStyle = "#1b1b1b";
    g.fillRect(0, 0, 18, 12);
    g.fillStyle = "#ffd23e";
    g.font = "bold 10px Arial, sans-serif";
    g.textAlign = "center";
    g.fillText("€", 9, 10);
  } else if (flag === "gold") {
    g.fillStyle = "#e8b923";
    g.fillRect(0, 0, 18, 12);
    g.fillStyle = "#1b1b1b";
    g.font = "bold 9px Arial, sans-serif";
    g.textAlign = "center";
    g.fillText("+%", 9, 9);
  } else if (flag === "tank") {
    g.fillStyle = "#fff";
    g.fillRect(0, 0, 18, 12);
    // A fuel pump: body, hose, nozzle.
    g.fillStyle = "#c4161c";
    g.fillRect(5, 2, 6, 9);
    g.fillStyle = "#fff";
    g.fillRect(6, 3, 4, 3);
    g.beginPath();
    g.moveTo(11, 4); g.lineTo(14, 4); g.lineTo(14, 9);
    g.stroke();
  } else if (flag === "party" && party) {
    g.fillStyle = party.color;
    g.fillRect(0, 0, 18, 12);
    g.fillStyle = luminance(party.color) > 0.55 ? "#1b1b1b" : "#fff";
    g.font = "bold 8px Arial, sans-serif";
    g.textAlign = "center";
    g.fillText(party.name.replace("Die ", "").slice(0, 3).toUpperCase(), 9, 9);
  } else {
    g.fillStyle = "#fff";
    g.fillRect(0, 0, 18, 12);
  }
  g.strokeRect(0, 0, 18, 12);
}

function drawDrop(drop) {
  const kind = ((rules.drops || {}).kinds || [])[drop.kind];
  if (!kind) return;
  const x = drop.x * SCALE, y = drop.y * SCALE;
  g.save();
  g.translate(x, y);
  g.strokeStyle = "#1b1b1b";
  g.lineWidth = 2;
  if (drop.hanging) {
    const sway = calm ? 0 : Math.sin(performance.now() / 400) * 0.08;
    g.rotate(sway);
    g.beginPath();
    for (const end of [-20, -7, 7, 20]) { g.moveTo(end, -34); g.lineTo(0, -6); }
    g.lineWidth = 1;
    g.stroke();
    g.lineWidth = 2;
    g.fillStyle = "#fffaf0";
    g.beginPath();
    g.arc(0, -34, 21, Math.PI, 0);
    g.closePath();
    g.fill();
    g.stroke();
    g.fillStyle = "#c4161c";
    for (const from of [-21, 7]) {
      g.beginPath();
      g.moveTo(from, -34);
      g.arc(0, -34, 21, Math.PI + Math.acos(-from / 21), Math.PI + Math.acos(-(from + 14) / 21));
      g.lineTo(from + 14, -34);
      g.closePath();
      g.fill();
    }
  }
  // The crate, and the flag on a pole beside it.
  g.fillStyle = "#c9944a";
  g.fillRect(-7, -6, 14, 12);
  g.strokeRect(-7, -6, 14, 12);
  g.beginPath();
  g.moveTo(-7, -6); g.lineTo(7, 6); g.moveTo(7, -6); g.lineTo(-7, 6);
  g.lineWidth = 1;
  g.stroke();
  g.lineWidth = 2;
  g.beginPath();
  g.moveTo(8, 6); g.lineTo(8, -24);
  g.stroke();
  g.translate(8, -24);
  drawFlag(kind, rules.parties[drop.party]);
  g.restore();
}

function drawBubble(x, y, text) {
  g.font = `bold ${px(13)}px Trebuchet MS, sans-serif`;
  const words = text.split(" ");
  const lines = [""];
  const most = Math.min(canvas.width * 0.46, 170 * ui);
  for (const word of words) {
    const next = lines[lines.length - 1] ? `${lines[lines.length - 1]} ${word}` : word;
    if (g.measureText(next).width > most && lines[lines.length - 1]) lines.push(word);
    else lines[lines.length - 1] = next;
  }
  const step = px(16);
  const width = Math.max(...lines.map((l) => g.measureText(l).width)) + px(18);
  const height = lines.length * step + px(10);
  const left = Math.min(canvas.width - width - 4, Math.max(4, x - width / 2));
  let top = Math.max(4, y - height);
  // Above a bubble already drawn this frame instead of over it.
  for (const box of bubbleBoxes) {
    if (left < box.right && left + width > box.left && top < box.bottom + 12 && top + height + 12 > box.top) {
      top = Math.max(4, box.top - height - 14);
    }
  }
  bubbleBoxes.push({ left, right: left + width, top, bottom: top + height });
  g.fillStyle = "#fffaf0";
  g.strokeStyle = "#1b1b1b";
  g.lineWidth = 2.5;
  g.beginPath();
  g.roundRect(left, top, width, height, 9);
  g.fill();
  g.stroke();
  g.beginPath();
  const tip = Math.min(Math.max(x, left + 12), left + width - 12);
  g.moveTo(tip - 6, top + height - 1);
  g.lineTo(tip, top + height + 9);
  g.lineTo(tip + 6, top + height - 1);
  g.fill();
  g.stroke();
  g.fillStyle = "#1b1b1b";
  g.textAlign = "center";
  lines.forEach((l, i) => g.fillText(l, left + width / 2, top + px(19) + i * step));
}

function mayFire() {
  if (!snap || snap.result !== PLAYING) return false;
  const index = myIndex();
  const me = snap.heads[index];
  if (!me || me.hp <= 0) return false;
  if (!(armed && specialReady(me, rules.parties[me.party])) && me.ammo[me.party] === 0) return false;
  return snap.turn_based ? snap.active === index && snap.phase === "aim" : me.cooldown === 0;
}

// The server's flight of a shot, on the terrain this client was sent: the
// same steps as `Game::fly`, with bouncing and splitting. Only for the
// display. Returns the paths flown and where they end.
function flights(me, weapon) {
  const radians = aim.angle * Math.PI / 180;
  const dx = Math.cos(radians), dy = -Math.sin(radians);
  const power = throwPower(me);
  const result = { paths: [], impacts: [] };
  const solid = (x, y) => {
    const cx = Math.floor(x), cy = Math.floor(y);
    return cx >= 0 && cx < W && cy >= 0 && cy < H && terrain[cy * W + cx] !== 0;
  };
  const normal = (px, py) => {
    let nx = 0, ny = 0;
    const cx = Math.floor(px), cy = Math.floor(py);
    for (let oy = -2; oy <= 2; oy++) for (let ox = -2; ox <= 2; ox++) {
      if (!solid(cx + ox, cy + oy)) continue;
      nx -= cx + ox + 0.5 - px;
      ny -= cy + oy + 0.5 - py;
    }
    const length = Math.hypot(nx, ny);
    return length * length > 0.01 ? [nx / length, ny / length] : [0, -1];
  };
  const queue = [{ x: me.x + dx * 6.5, y: me.y + dy * 6.5, vx: dx * power, vy: dy * power, splinter: false }];
  while (queue.length && result.paths.length < 12) {
    const shot = queue.shift();
    const path = [[shot.x, shot.y]];
    result.paths.push(path);
    const fuse = shot.splinter ? 0 : weapon.fuse || 0;
    const fragments = shot.splinter ? 0 : weapon.fragments || 0;
    flight: for (let age = 0; age <= 360;) {
      const rising = shot.vy < 0;
      shot.vy += GRAVITY / 30;
      shot.vx += (snap.wind || 0) / 30;
      const speed = Math.hypot(shot.vx, shot.vy);
      if (!shot.splinter && age < (weapon.burn || 0) && speed * speed > 0.01) {
        shot.vx += shot.vx / speed * weapon.thrust / 30;
        shot.vy += shot.vy / speed * weapon.thrust / 30;
      }
      age++;
      if (fragments > 0 && rising && shot.vy >= 0) {
        for (let f = 0; f < fragments; f++) {
          const fan = (f - (fragments - 1) / 2) * 9;
          queue.push({ x: shot.x, y: shot.y, vx: shot.vx + fan, vy: shot.vy - 4 + Math.abs(fan) * 0.3, splinter: true });
        }
        break;
      }
      const count = Math.min(256, Math.max(1, Math.ceil(Math.hypot(shot.vx, shot.vy) / 30 * 2)));
      for (let i = 0; i < count; i++) {
        const px = shot.x, py = shot.y;
        shot.x += shot.vx / 30 / count;
        shot.y += shot.vy / 30 / count;
        const victim = snap.heads.find((h) => h.hp > 0 && (h.x - shot.x) ** 2 + (h.y - shot.y) ** 2 <= 16);
        if (victim) { path.push([shot.x, shot.y]); result.impacts.push({ x: shot.x, y: shot.y, victim, splinter: shot.splinter }); break flight; }
        if (solid(shot.x, shot.y)) {
          if (fuse > 0) {
            shot.x = px; shot.y = py;
            const [nx, ny] = normal(px, py);
            const dot = shot.vx * nx + shot.vy * ny;
            shot.vx = (shot.vx - nx * 2 * dot) * 0.45;
            shot.vy = (shot.vy - ny * 2 * dot) * 0.45;
            if (Math.hypot(shot.vx, shot.vy) < 3) { shot.vx = 0; shot.vy = 0; }
            break;
          }
          path.push([shot.x, shot.y]);
          result.impacts.push({ x: shot.x, y: shot.y, splinter: shot.splinter });
          break flight;
        }
      }
      path.push([shot.x, shot.y]);
      if (fuse > 0 && age >= fuse) { result.impacts.push({ x: shot.x, y: shot.y, splinter: false }); break; }
      if (!(shot.x >= 0 && shot.x < W && shot.y < H)) break;
    }
  }
  return result;
}

function drawAim() {
  const me = snap.heads[myIndex()];
  if (!me || !mayFire()) return;
  const party = rules.parties[me.party];
  const weapon = weaponOf(me);
  const flown = flights(me, weapon);
  const first = flown.paths[0];
  if (me.foresee) {
    // The forecast: every path to its end, and what the impact reaches.
    g.save();
    g.lineCap = "round";
    for (const [width, colour, dash] of [[5, "#ffffffcc", []], [2.5, "#1b1b1b", [2, 7]]]) {
      g.lineWidth = width;
      g.strokeStyle = colour;
      g.setLineDash(dash);
      for (const path of flown.paths) {
        g.beginPath();
        path.forEach(([x, y], i) => (i ? g.lineTo(x * SCALE, y * SCALE) : g.moveTo(x * SCALE, y * SCALE)));
        g.stroke();
      }
    }
    g.setLineDash([]);
    for (const impact of flown.impacts) {
      const reach = impact.splinter ? weapon.fragment_blast || 0 : weapon.blast || 0;
      g.lineWidth = 2;
      g.strokeStyle = "#c4161c";
      g.fillStyle = "#c4161c22";
      g.beginPath();
      g.arc(impact.x * SCALE, impact.y * SCALE, reach * SCALE, 0, Math.PI * 2);
      g.fill();
      g.stroke();
      g.lineWidth = 3;
      g.beginPath();
      g.moveTo(impact.x * SCALE - 6, impact.y * SCALE - 6); g.lineTo(impact.x * SCALE + 6, impact.y * SCALE + 6);
      g.moveTo(impact.x * SCALE + 6, impact.y * SCALE - 6); g.lineTo(impact.x * SCALE - 6, impact.y * SCALE + 6);
      g.stroke();
    }
    g.restore();
  } else {
    // The first half second of the flight.
    g.fillStyle = "#1b1b1bcc";
    for (let step = 1; step < Math.min(15, first.length); step += 2) {
      g.beginPath();
      g.arc(first[step][0] * SCALE, first[step][1] * SCALE, 2.5, 0, Math.PI * 2);
      g.fill();
    }
  }
  const [x, y] = first[Math.min(14, first.length - 1)];
  // What the shot will land on decides the factor; say so before firing.
  const colour = predictColour(weapon, flown);
  let text = "Ergebnis offen";
  let fill = "#1b1b1b";
  if (colour === null) text = "geht ins Leere";
  else if (colour !== undefined) {
    const key = colour === 0 ? "neutral" : rules.parties[colour - 1].key;
    const factor = rules.matrix[party.key][key];
    const name = colour === 0 ? "neutralen Sand" : rules.parties[colour - 1].name;
    text = `auf ${name} ×${factor.toLocaleString("de-DE")}`;
    fill = factor > 1 ? "#1c7a1c" : factor < 1 ? "#b01212" : "#1b1b1b";
  }
  if (me.limit > 0) text += ` · Tempo ${Math.round(me.limit)}`;
  g.font = `bold ${px(14)}px Trebuchet MS, sans-serif`;
  g.textAlign = x > W / 2 ? "right" : "left";
  g.lineWidth = 4;
  g.strokeStyle = "#fff";
  g.fillStyle = fill;
  const tx = x * SCALE + (x > W / 2 ? -10 : 10), ty = Math.max(16, y * SCALE - 8);
  g.strokeText(text, tx, ty);
  g.fillText(text, tx, ty);
}

// The colour the server will read at the impact, by the same majority count.
// undefined: cannot be told (bouncing or splitting shots); null: no impact.
function predictColour(weapon, flown) {
  if (weapon.fuse || weapon.fragments) return undefined;
  const impact = flown.impacts[0];
  if (!impact) return null;
  return impact.victim ? colourAt(impact.victim.x, impact.victim.y + 4) : colourAt(impact.x, impact.y);
}

// What to do, for as long as somebody is new to it.
function drawCoach() {
  if (!mayFire() || Number(localStorage.getItem("throws") || 0) >= 6) return;
  const touch = matchMedia("(pointer: coarse)").matches;
  const text = touch ? "Im Sandkasten ziehen: Richtung und Stärke. Dann „Werfen!“ drücken."
    : "Maus bewegen: Richtung und Stärke. Klick oder „Werfen!“ wirft.";
  g.font = "bold 17px Trebuchet MS, sans-serif";
  const width = g.measureText(text).width + 28;
  const left = (canvas.width - width) / 2, top = canvas.height - 44;
  g.fillStyle = "#ffe26aee";
  g.strokeStyle = "#1b1b1b";
  g.lineWidth = 3;
  g.beginPath();
  g.roundRect(left, top, width, 32, 9);
  g.fill();
  g.stroke();
  g.fillStyle = "#1b1b1b";
  g.textAlign = "center";
  g.fillText(text, canvas.width / 2, top + 22);
}

// A speed limit caps the next throw.
function throwPower(me) {
  return me.limit > 0 ? Math.min(aim.power, Math.max(MIN_POWER, me.limit)) : aim.power;
}

function colourAt(cx, cy) {
  const counts = new Array(rules.parties.length + 1).fill(0);
  for (let y = Math.max(0, Math.trunc(cy - 3)); y < Math.min(H, Math.trunc(cy + 3) + 1); y++) {
    for (let x = Math.max(0, Math.trunc(cx - 3)); x < Math.min(W, Math.trunc(cx + 3) + 1); x++) {
      if ((x - cx) ** 2 + (y - cy) ** 2 >= 9) continue;
      const cell = terrain[y * W + x];
      if (cell === 1) counts[0]++;
      else if (cell >= 128) counts[cell - 127]++;
      else if (cell >= 3) counts[cell - 2]++;
    }
  }
  let best = 0;
  counts.forEach((count, colour) => { if (count > counts[best]) best = colour; });
  return best;
}

const MUD = "#5b3a1e", MUD_DARK = "#2e1c0c";

// A lump: an uneven outline that wobbles a little.
function lump(radius, phase, wobble) {
  g.beginPath();
  for (let i = 0; i <= 10; i++) {
    const angle = i * Math.PI / 5;
    const r = radius * (0.82 + 0.2 * Math.sin(i * 2.3 + phase) + wobble * Math.sin(i * 1.7 + phase * 3));
    if (i) g.lineTo(Math.cos(angle) * r, Math.sin(angle) * r); else g.moveTo(Math.cos(angle) * r, Math.sin(angle) * r);
  }
  g.closePath();
}

// Every throw is a lump of mud in the party's colour, dripping behind it.
function drawShot([x, y, party, vx, vy, splinter, special], index) {
  const entry = rules.parties[party];
  const radius = splinter ? 6.5 : special ? 14 : 11;
  const speed = Math.hypot(vx, vy) || 1;
  const ux = vx / speed, uy = vy / speed;
  const phase = index * 1.9 + (calm ? 0 : performance.now() / 140);
  g.save();
  g.translate(x * SCALE, y * SCALE);
  if (special) {
    g.fillStyle = "#ffd23e88";
    g.beginPath();
    g.arc(0, 0, radius + 6, 0, Math.PI * 2);
    g.fill();
  }
  // Drips trail behind, mud and colour in turn.
  for (let i = 1; i <= (splinter ? 2 : 4); i++) {
    const back = radius + i * (3 + Math.min(6, speed / 14));
    const side = Math.sin(phase + i * 2.1) * 2.5;
    g.fillStyle = i % 2 ? MUD : entry.color;
    g.strokeStyle = MUD_DARK;
    g.lineWidth = 1;
    g.beginPath();
    g.arc(-ux * back - uy * side, -uy * back + ux * side, Math.max(1.2, radius * 0.42 - i * 0.6), 0, Math.PI * 2);
    g.fill();
    g.stroke();
  }
  g.fillStyle = MUD;
  g.strokeStyle = MUD_DARK;
  g.lineWidth = 2;
  lump(radius, phase, 0.08);
  g.fill();
  g.stroke();
  // The party's colour, smeared into the mud.
  g.fillStyle = entry.color;
  g.strokeStyle = luminance(entry.color) > 0.55 ? MUD_DARK : "#ffffffaa";
  g.lineWidth = 1;
  g.save();
  g.translate(-radius * 0.12, radius * 0.08);
  lump(radius * 0.62, phase + 1.3, 0.05);
  g.fill();
  g.stroke();
  g.restore();
  // A wet shine.
  g.fillStyle = "#ffffff99";
  g.beginPath();
  g.ellipse(-radius * 0.35, -radius * 0.42, radius * 0.22, radius * 0.12, -0.6, 0, Math.PI * 2);
  g.fill();
  g.restore();
}

// ---------- sound: generated here, no audio files ----------

let audio = null;
let muted = localStorage.getItem("muted") === "1";

function wake() {
  if (!audio && (window.AudioContext || window.webkitAudioContext)) audio = new (window.AudioContext || window.webkitAudioContext)();
  if (audio && audio.state === "suspended") audio.resume();
}

function tone(type, from, to, time, volume, delay = 0) {
  if (!audio || muted) return;
  const start = audio.currentTime + delay;
  const oscillator = audio.createOscillator();
  const gain = audio.createGain();
  oscillator.type = type;
  oscillator.frequency.setValueAtTime(from, start);
  oscillator.frequency.exponentialRampToValueAtTime(Math.max(20, to), start + time);
  gain.gain.setValueAtTime(volume, start);
  gain.gain.exponentialRampToValueAtTime(0.001, start + time);
  oscillator.connect(gain).connect(audio.destination);
  oscillator.start(start);
  oscillator.stop(start + time);
}

function noise(time, volume, cutoff) {
  if (!audio || muted) return;
  const buffer = audio.createBuffer(1, Math.ceil(audio.sampleRate * time), audio.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / data.length) ** 2;
  const source = audio.createBufferSource();
  const filter = audio.createBiquadFilter();
  const gain = audio.createGain();
  source.buffer = buffer;
  filter.type = "lowpass";
  filter.frequency.value = cutoff;
  gain.gain.value = volume;
  source.connect(filter).connect(gain).connect(audio.destination);
  source.start();
}

const sound = {
  fire(split) { tone("square", split ? 900 : 520, split ? 300 : 140, 0.16, 0.08); noise(0.12, 0.12, 2400); },
  impact(size) { noise(0.25 + size * 0.02, 0.35, 500 + 60 * size); tone("sine", 120, 40, 0.3, 0.3); },
  hit() { tone("sawtooth", 440, 110, 0.22, 0.1, 0.05); },
  heal() { tone("triangle", 440, 880, 0.2, 0.08, 0.05); },
  drop() { tone("sine", 990, 660, 0.25, 0.07); tone("sine", 660, 990, 0.2, 0.06, 0.2); },
  turn() { tone("triangle", 660, 660, 0.1, 0.1); tone("triangle", 880, 880, 0.16, 0.1, 0.11); },
  win() { [523, 659, 784, 1047].forEach((f, i) => tone("square", f, f, 0.18, 0.08, i * 0.14)); },
  lose() { [392, 330, 262].forEach((f, i) => tone("triangle", f, f * 0.97, 0.25, 0.1, i * 0.2)); },
};

function renderMute() {
  $("mute").textContent = muted ? "Ton aus" : "Ton an";
  $("mute").setAttribute("aria-pressed", muted);
}
$("mute").onclick = () => {
  muted = !muted;
  localStorage.setItem("muted", muted ? "1" : "0");
  renderMute();
  $("pause-sound").textContent = muted ? "Ton aus" : "Ton an";
};
$("pause-sound").onclick = () => $("mute").click();

// ---------- music ----------

// Optional and off until asked for: the official YouTube player with the
// video named in the rules. Nothing is loaded from YouTube before the click.
let musicOn = false;

function musicId() {
  const id = rules && rules.music && rules.music.youtube;
  return /^[\w-]{11}$/.test(id || "") ? id : null;
}

function buildMusic() {
  $("pause-music").hidden = !musicId();
  renderMusic();
}

function renderMusic() {
  const title = (rules && rules.music && rules.music.title) || "Musik";
  $("pause-music").textContent = musicOn ? "♫ Musik aus" : `♫ ${title} (lädt YouTube)`;
}

function setMusic(on) {
  const id = musicId();
  musicOn = on && !!id;
  const frame = $("music-frame");
  frame.textContent = "";
  if (musicOn) {
    const player = document.createElement("iframe");
    player.src = `https://www.youtube-nocookie.com/embed/${id}?autoplay=1&loop=1&playlist=${id}&playsinline=1&rel=0`;
    player.allow = "autoplay; encrypted-media";
    player.referrerPolicy = "strict-origin-when-cross-origin";
    player.title = "Musik";
    player.width = 240;
    player.height = 135;
    frame.append(player);
  }
  $("music").hidden = !musicOn;
  renderMusic();
  placeMusic();
}

// The player is on screen in the menu and in the pause; while the game runs
// it plays on beside the screen.
function placeMusic() {
  $("music").classList.toggle("away", !$("game").hidden && $("pause").hidden);
}
$("pause-music").onclick = () => setMusic(!musicOn);
$("music-off").onclick = () => setMusic(false);
renderMute();
addEventListener("pointerdown", wake);
addEventListener("keydown", wake);

function draw() {
  requestAnimationFrame(draw);
  if (!snap || $("game").hidden) return;
  const sky = g.createLinearGradient(0, 0, 0, canvas.height);
  sky.addColorStop(0, "#8fd0f0");
  sky.addColorStop(1, "#e6f5fb");
  g.fillStyle = sky;
  g.fillRect(0, 0, canvas.width, canvas.height);
  const now = performance.now();
  ui = textScale();
  bubbleBoxes = [];
  g.save();
  if (now < shake.until) {
    const left = (shake.until - now) / 260;
    g.translate(Math.sin(now / 13) * shake.amp * left, Math.cos(now / 17) * shake.amp * left);
  }
  g.imageSmoothingEnabled = false;
  g.drawImage(terrainCanvas, 0, 0, canvas.width, canvas.height);
  g.imageSmoothingEnabled = true;
  drawDistricts();

  if (snap.result === PLAYING) drawReach(snap.heads[myIndex()]);
  if (snap.drop && snap.result === PLAYING) drawDrop(snap.drop);
  snap.heads.forEach(drawHead);
  snap.shots.forEach(drawShot);
  drawAim();
  drawCoach();

  for (let i = effects.length - 1; i >= 0; i--) {
    const effect = effects[i];
    const t = (now - effect.start) / effect.life;
    if (t >= 1) { effects.splice(i, 1); continue; }
    if (t < 0) continue;
    g.globalAlpha = 1 - t;
    if (effect.kind === "ring") {
      g.strokeStyle = effect.colour;
      g.lineWidth = effect.small ? 3 : 6;
      g.beginPath();
      g.arc(effect.x * SCALE, effect.y * SCALE, (effect.small ? 4 : 10) + t * (effect.small ? 14 : 40), 0, Math.PI * 2);
      g.stroke();
    } else if (effect.kind === "bubble") {
      const speaker = snap.heads[effect.head];
      if (speaker) {
        g.globalAlpha = Math.min(1, (1 - t) * 5);
        drawBubble(speaker.x * SCALE, speaker.y * SCALE - 52 - px(20), effect.text);
      }
    } else if (effect.kind === "stamp") {
      // A rubber stamp: comes down large, then sits slightly crooked.
      g.globalAlpha = Math.min(1, (1 - t) * 4);
      const grow = 1 + 0.6 * Math.max(0, 1 - t * 8);
      g.save();
      g.translate(effect.x * SCALE, effect.y * SCALE - 58);
      g.rotate(-0.12);
      g.scale(grow, grow);
      g.font = "900 20px Arial Black, sans-serif";
      const width = g.measureText(effect.text).width + 18;
      g.strokeStyle = effect.colour;
      g.lineWidth = 3;
      g.strokeRect(-width / 2, -16, width, 28);
      g.fillStyle = effect.colour;
      g.textAlign = "center";
      g.fillText(effect.text, 0, 5);
      g.restore();
    } else if (effect.kind === "edge") {
      // The own head was hit: a red frame around the field.
      g.strokeStyle = "#d02a2a";
      g.lineWidth = 14;
      g.strokeRect(7, 7, canvas.width - 14, canvas.height - 14);
    } else if (effect.kind === "banner") {
      g.globalAlpha = Math.min(1, (1 - t) * 4, t * 12);
      g.font = "900 22px Arial Black, sans-serif";
      const width = Math.min(canvas.width - 40, Math.max(g.measureText(effect.title).width, 520) + 40);
      g.font = "bold 14px Trebuchet MS, sans-serif";
      const long = g.measureText(effect.text).width > width - 32;
      const height = long ? 94 : 74;
      const left = (canvas.width - width) / 2;
      g.fillStyle = "#fffaf0";
      g.strokeStyle = "#1b1b1b";
      g.lineWidth = 4;
      g.beginPath();
      g.roundRect(left, 24, width, height, 12);
      g.fill();
      if (effect.stripe) {
        g.fillStyle = effect.stripe;
        g.fillRect(left + 2, 26, 12, height - 4);
      }
      g.stroke();
      g.textAlign = "center";
      g.font = "900 22px Arial Black, sans-serif";
      g.fillStyle = "#c4161c";
      g.fillText(effect.title, canvas.width / 2, 56, width - 32);
      g.font = "bold 14px Trebuchet MS, sans-serif";
      g.fillStyle = "#1b1b1b";
      if (long) wrapText(g, effect.text, canvas.width / 2, 80, width - 40, 18);
      else g.fillText(effect.text, canvas.width / 2, 82, width - 24);
    } else if (effect.kind === "splat") {
      // Mud lands: blots around the impact that soak away.
      g.globalAlpha = Math.min(1, (1 - t) * 1.6);
      for (let i = 0; i < 9; i++) {
        const angle = i * 0.7 + effect.seed;
        const out = effect.size * (0.25 + 0.75 * ((i * 37 + effect.seed * 11) % 10) / 10) * Math.min(1, t * 6);
        g.fillStyle = i % 3 === 0 ? effect.colour : MUD;
        g.beginPath();
        g.arc((effect.x + Math.cos(angle) * out) * SCALE, (effect.y + Math.sin(angle) * out * 0.7) * SCALE, 3 + (i * 5) % 6, 0, Math.PI * 2);
        g.fill();
      }
    } else if (effect.kind === "grain") {
      const s = (now - effect.start) / 1000;
      g.fillStyle = effect.colour;
      g.fillRect((effect.x + effect.vx * s) * SCALE - 2, (effect.y + effect.vy * s + GRAVITY * s * s) * SCALE - 2, 4, 4);
    } else {
      g.font = effect.small ? `bold ${px(13)}px Trebuchet MS, sans-serif` : `900 ${px(20)}px Arial Black, sans-serif`;
      g.textAlign = "center";
      g.lineWidth = 4;
      g.strokeStyle = "#fff";
      g.fillStyle = effect.colour;
      g.strokeText(effect.text, effect.x * SCALE, effect.y * SCALE - t * 30);
      g.fillText(effect.text, effect.x * SCALE, effect.y * SCALE - t * 30);
    }
    g.globalAlpha = 1;
  }
  g.restore();
  renderClock();
}

// ---------- input ----------

function aimAt(event) {
  if (!snap) return;
  const me = snap.heads[myIndex()];
  if (!me) return;
  const box = canvas.getBoundingClientRect();
  const x = (event.clientX - box.left) / box.width * W;
  const y = (event.clientY - box.top) / box.height * H;
  const dx = x - me.x, dy = y - me.y;
  const angle = Math.atan2(-dy, dx) * 180 / Math.PI;
  // Pointing below the horizon keeps the nearer limit.
  aim.angle = Math.min(MAX_ANGLE, Math.max(MIN_ANGLE, angle < -90 ? 180 : angle));
  aim.power = Math.min(MAX_POWER, Math.max(MIN_POWER, Math.hypot(dx, dy) * 0.9));
  if (mayFire()) guideDone("aim");
}

function fire() {
  if (!mayFire()) return;
  const me = snap.heads[myIndex()];
  send({ type: "fire", angle: aim.angle, power: aim.power, special: armed && specialReady(me, rules.parties[me.party]) });
  armed = false;
  localStorage.setItem("throws", Number(localStorage.getItem("throws") || 0) + 1);
  guideDone("fire");
}

function foresee() {
  if (mayFire()) send({ type: "foresee" });
}

function duck() {
  const me = snap && snap.heads[myIndex()];
  if (mayFire() && me && me.ducks > 0) { armed = false; send({ type: "duck" }); }
}

function drive(direction) {
  if (direction === driving) return;
  driving = direction;
  send({ type: "drive", dir: direction });
  if (direction && mayFire()) guideDone("drive");
}

canvas.addEventListener("pointermove", aimAt);
canvas.addEventListener("pointerdown", (event) => {
  canvas.setPointerCapture(event.pointerId);
  aimAt(event);
});
// A finger only aims and the button throws, so a stray tap costs no turn.
// The mouse aims by moving, so its click throws.
canvas.addEventListener("pointerup", (event) => {
  aimAt(event);
  if (event.pointerType === "mouse") fire();
});

const held = new Set();
function updateDrive() {
  const left = held.has("left"), right = held.has("right");
  drive(left === right ? 0 : left ? -1 : 1);
}
function driveKey(event) {
  if (event.key === "a" || event.key === "A" || event.key === "ArrowLeft") return "left";
  if (event.key === "d" || event.key === "D" || event.key === "ArrowRight") return "right";
  return null;
}
addEventListener("keydown", (event) => {
  if ($("game").hidden || event.target.tagName === "INPUT") return;
  const side = driveKey(event);
  if (side) { held.add(side); updateDrive(); event.preventDefault(); }
  else if (event.key === " ") { fire(); event.preventDefault(); }
  else if (event.key === "s" || event.key === "S") toggleSpecial();
  else if (event.key === "p" || event.key === "P") foresee();
  else if (event.key === "k" || event.key === "K") duck();
});
addEventListener("keyup", (event) => {
  const side = driveKey(event);
  if (side) { held.delete(side); updateDrive(); }
});
addEventListener("blur", () => { held.clear(); updateDrive(); });
for (const [id, side] of [["left", "left"], ["right", "right"]]) {
  const button = $(id);
  button.addEventListener("pointerdown", () => { held.add(side); updateDrive(); });
  for (const end of ["pointerup", "pointerleave", "pointercancel"]) {
    button.addEventListener(end, () => { held.delete(side); updateDrive(); });
  }
}

function playSolo(extra) {
  guideWanted = !!extra.tutorial;
  const level = $("quick-level");
  localStorage.setItem("level", level.value);
  const terrain = !extra.campaign && !extra.daily && !extra.tutorial ? terrainWanted() : null;
  lastSolo = { solo: true, ...(level.options.length ? { level: Number(level.value) } : {}), ...(terrain != null ? { landscape: terrain } : {}), ...extra };
  keepSave(null);
  handSeat = null;
  $("error").textContent = "";
  send({ type: "join", name: extra.seats ? "Spieler 1" : $("name").value.trim(), head: chosenHead, ...lastSolo });
}
$("quick").onclick = () => playSolo(firstVisit() ? { tutorial: true } : {});
$("over-replay").onclick = () => {
  $("replay-canvas").setAttribute("aria-label", "Wurf der Partie in Zeitlupe");
  playReplay();
};
$("over-timelapse").onclick = playTimelapse;
$("tutorial").onclick = () => playSolo({ tutorial: true });
$("next-election").onclick = () => {
  const next = room ? room.campaign + 1 : 0;
  leaveRoom();
  if (next > 0) playElection(next);
};
$("blitz").onclick = () => playSolo({ blitz: true });
$("coalition").onclick = () => playSolo({ coalition: true });
$("together").onclick = () => playSolo({
  seats: Number($("seats").value),
  ...($("as-coalition").checked ? { coalition: true } : $("fill").checked ? {} : { bots: 0 }),
});
$("resume").onclick = () => {
  const save = savedGame();
  if (!save) return renderMenu();
  resuming = true;
  handSeat = null;
  lastSolo = null;
  $("error").textContent = "";
  send({ type: "join", name: "", head: chosenHead, solo: true, save });
};
$("pause-button").onclick = () => ($("pause").hidden ? openPause() : closePause());
$("pause-on").onclick = closePause;
$("pause-menu").onclick = () => {
  // The save asked for when the pause opened is on its way or here.
  requestSave();
  leaveRoom();
};
$("pause-new").onclick = () => {
  const again = lastSolo;
  leaveRoom();
  if (again) { lastSolo = again; keepSave(null); send({ type: "join", name: again.seats ? "Spieler 1" : $("name").value.trim(), head: chosenHead, ...again }); }
};
$("handover-ok").onclick = () => {
  handSeat = snap ? snap.active : null;
  $("handover").hidden = true;
  if ($("pause").hidden) send({ type: "pause", on: false });
};
$("speed").onclick = () => {
  const fast = !(room && room.fast);
  localStorage.setItem("fast", fast ? "1" : "0");
  send({ type: "speed", fast });
};
addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !$("game").hidden && $("handover").hidden) $("pause-button").click();
});
// ---------- hidden ----------

// Up, up, down, down, left, right, left, right, B, A on a keyboard, or seven
// quick taps on the "Satire" stamp: the secret coalition committee. Until
// the page is loaded again every line ends the way the chairman likes it.
let secret = false;
function sehrGut(text) {
  return secret && !/Sehr gut\.$/.test(text) ? `${text} Sehr gut.` : text;
}

function toggleSecret() {
  secret = !secret;
  document.body.classList.toggle("secret", secret);
  wake();
  if (secret) [392, 523, 659, 784, 659, 784, 1047].forEach((f, i) => tone("square", f, f, 0.16, 0.08, i * 0.12));
  else tone("triangle", 392, 196, 0.4, 0.08);
  const note = document.createElement("div");
  note.className = "secret-note";
  note.textContent = secret
    ? "Geheimer Koalitionsausschuss gefunden. Ab jetzt endet jeder Spruch, wie es sich gehört. Sehr gut."
    : "Der Koalitionsausschuss hat sich vertagt.";
  document.body.append(note);
  setTimeout(() => note.remove(), 4500);
  if (!secret || calm) return;
  const colours = rules ? rules.parties.map((p) => p.color) : ["#c8161d"];
  for (let i = 0; i < 70; i++) {
    const bit = document.createElement("i");
    bit.className = "confetti";
    bit.style.left = `${Math.random() * 100}vw`;
    bit.style.background = colours[i % colours.length];
    bit.style.animationDelay = `${Math.random() * 0.8}s`;
    bit.style.animationDuration = `${1.8 + Math.random() * 1.6}s`;
    document.body.append(bit);
    setTimeout(() => bit.remove(), 4500);
  }
}

const CODE = ["ArrowUp", "ArrowUp", "ArrowDown", "ArrowDown", "ArrowLeft", "ArrowRight", "ArrowLeft", "ArrowRight", "b", "a"];
let codeAt = 0;
addEventListener("keydown", (event) => {
  const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
  codeAt = key === CODE[codeAt] ? codeAt + 1 : key === CODE[0] ? 1 : 0;
  if (codeAt === CODE.length) { codeAt = 0; toggleSecret(); }
});
let stampTaps = [];
document.querySelector(".stamp").addEventListener("pointerdown", () => {
  const now = Date.now();
  stampTaps = [...stampTaps.filter((at) => now - at < 3000), now];
  if (stampTaps.length >= 7) { stampTaps = []; toggleSecret(); }
});

// The back key of the Android app: pauses the game, closes what is open,
// leaves a lobby. False lets the app close.
// ---- quiz ----------------------------------------------------------------
// Questions come from data/texts.json ("quiz"). The first answer in the data
// is the right one; they are shuffled for showing.

const QUIZ_ROUND = 10;
let quiz = null;

function mixed(list) {
  const out = list.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function quizData() { return (rules && rules.texts && rules.texts.quiz) || null; }

function startQuiz() {
  const data = quizData();
  if (!data || !data.questions.length) return;
  quiz = { list: mixed(data.questions).slice(0, QUIZ_ROUND), at: 0, right: 0 };
  $("quiz-sources").textContent = "Quellen: " + data.sources.join("; ") + ". Die falschen Antworten sind erfunden.";
  show("quiz");
  askQuiz();
}

function askQuiz() {
  const item = quiz.list[quiz.at];
  $("quiz-step").textContent = `Frage ${quiz.at + 1} von ${quiz.list.length} · ${item.from}`;
  $("quiz-question").textContent = item.q;
  $("quiz-note").textContent = "";
  $("quiz-next").hidden = true;
  const box = $("quiz-answers");
  box.textContent = "";
  for (const text of mixed(item.a)) {
    const button = document.createElement("button");
    button.textContent = text;
    button.onclick = () => answerQuiz(button, text === item.a[0]);
    box.append(button);
  }
}

function answerQuiz(chosen, right) {
  const item = quiz.list[quiz.at];
  for (const button of $("quiz-answers").children) {
    button.disabled = true;
    if (button.textContent === item.a[0]) button.classList.add("right");
  }
  if (right) quiz.right += 1; else chosen.classList.add("wrong");
  if (right) { tone("triangle", 520, 780, 0.12, 0.12); tone("triangle", 780, 1040, 0.16, 0.12, 0.1); }
  else tone("sawtooth", 220, 120, 0.3, 0.1);
  $("quiz-note").textContent = (right ? "Richtig. " : "Falsch. ") + item.note;
  const next = $("quiz-next");
  next.textContent = quiz.at + 1 < quiz.list.length ? "Weiter" : "Ergebnis";
  next.hidden = false;
  next.focus();
}

function nextQuiz() {
  quiz.at += 1;
  if (quiz.at < quiz.list.length) { askQuiz(); return; }
  const data = quizData();
  const share = quiz.right / quiz.list.length;
  const verdict = data.verdicts[Math.min(data.verdicts.length - 1, Math.floor(share * data.verdicts.length))];
  $("quiz-step").textContent = "Ergebnis";
  $("quiz-question").textContent = `${quiz.right} von ${quiz.list.length} richtig`;
  $("quiz-answers").textContent = "";
  $("quiz-note").textContent = sehrGut(verdict);
  $("quiz-next").textContent = "Noch einmal";
  quiz = null;
}

$("patterns").checked = patterns();
$("patterns").onchange = () => {
  localStorage.setItem("patterns", $("patterns").checked ? "1" : "0");
  if (palette.length) paintTerrain();
};
$("papers").checked = papers();
$("papers").onchange = () => localStorage.setItem("papers", $("papers").checked ? "1" : "0");
$("quiz-open").onclick = startQuiz;
$("quiz-next").onclick = () => { if (quiz) nextQuiz(); else startQuiz(); };
$("quiz-leave").onclick = () => { quiz = null; show("menu"); };

window.androidBack = () => {
  if (!$("game").hidden) {
    if (!$("telex").hidden) $("telex-ok").click();
    else if (!$("chooser").hidden) $("chooser").hidden = true;
    else if ($("handover").hidden && $("adbreak").hidden && $("pause").hidden) openPause();
    return true;
  }
  if (!$("lobby").hidden) { leaveRoom(); return true; }
  if (!$("quiz").hidden) { quiz = null; show("menu"); return true; }
  return false;
};
// Put away or covered: a game of one's own waits and is saved.
document.addEventListener("visibilitychange", () => {
  if (document.hidden && room && room.solo && snap && snap.result === PLAYING && $("handover").hidden) openPause();
});
$("open").onclick = () => join({});
$("fire").onclick = fire;
$("foresee").onclick = foresee;
$("duck").onclick = duck;
$("switch").onclick = openChooser;
$("chooser-cancel").onclick = () => { $("chooser").hidden = true; };
$("chooser-ok").onclick = () => {
  if (wanted !== null) send({ type: "party", party: wanted });
  $("chooser").hidden = true;
};
$("over-leave").onclick = leaveRoom;

// ---------- feedback and sharing ----------
// Nothing goes to a server: the text goes to the share sheet (Telegram and
// the like) or to the clipboard.

function notice(text) {
  const note = document.createElement("div");
  note.className = "secret-note";
  note.textContent = text;
  document.body.append(note);
  setTimeout(() => note.remove(), 3500);
}

function device() {
  const agent = navigator.userAgent;
  const system = (agent.match(/iPhone OS [\d_]+|iPad|Android [\d.]+|Mac OS X [\d_]+|Windows NT [\d.]+|Linux/) || ["?"])[0].replace(/_/g, ".");
  const browser = (agent.match(/SandkastenApp|; wv\)|CriOS|FxiOS|Edg|Firefox|Chrome|Safari/) || ["?"])[0]
    .replace("; wv)", "Android-App").replace("CriOS", "Chrome").replace("FxiOS", "Firefox").replace("SandkastenApp", "iPhone-App");
  return `${system}, ${browser}, ${innerWidth}×${innerHeight}`;
}

function feedbackText() {
  const build = window.SANDKASTEN_LOCAL && window.SANDKASTEN_LOCAL.build;
  const lines = [
    "Rückmeldung zu Sandkasten der Macht",
    `Fassung: ${(rules && rules.version) || "?"}${build ? ` (${build})` : ""}`,
    `Gerät: ${device()}`,
  ];
  if (snap) {
    const level = $("quick-level").selectedOptions[0];
    const twist = twistRule();
    lines.push(`Partie: Zug ${snap.turn_no ?? "?"} von ${snap.turn_limit || "?"}${level ? `, Gegner ${level.textContent}` : ""}${twist ? `, Sonderregel ${twist.name}` : ""}`);
  }
  lines.push("", "Was ist passiert?", "");
  return lines.join("\n");
}

async function feedback() {
  const text = feedbackText();
  try {
    if (navigator.share) { await navigator.share({ text }); return; }
  } catch (error) {
    if (error.name === "AbortError") return;
  }
  try {
    await navigator.clipboard.writeText(text);
    notice("Kopiert – in den Chat einfügen.");
  } catch {
    prompt("Zum Kopieren:", text);
  }
}
$("pause-feedback").onclick = feedback;

// The result as a square picture to pass on. Only "% Sand", no forecast
// words, and a footer that says what it is.
function wrapText(g, text, x, y, width, height) {
  const words = text.split(" ");
  let row = "";
  for (const word of words) {
    if (row && g.measureText(`${row} ${word}`).width > width) { g.fillText(row, x, y); y += height; row = word; }
    else row = row ? `${row} ${word}` : word;
  }
  if (row) g.fillText(row, x, y);
  return y + height;
}

function drawShareImage() {
  const size = 1200;
  const picture = document.createElement("canvas");
  picture.width = picture.height = size;
  const g = picture.getContext("2d");
  g.fillStyle = "#fffaf0";
  g.fillRect(0, 0, size, size);
  g.fillStyle = "#c4161c";
  g.fillRect(0, 0, size, 70);
  g.fillStyle = "#fff";
  g.font = "900 36px Arial Black, sans-serif";
  g.textAlign = "center";
  g.fillText("Sandkasten der Macht", size / 2, 48);
  // Date and special rule in the corners of the red band.
  const twist = twistRule();
  g.font = "bold 20px Trebuchet MS, sans-serif";
  g.textAlign = "left";
  g.fillText(new Date().toLocaleDateString("de-DE"), 24, 44);
  g.textAlign = "right";
  g.fillText(blitz() ? "Blitzwahl" : twist && twist.key !== "normal" ? twist.name : "", size - 24, 44);
  g.textAlign = "center";
  // The field at the end, as large as fits.
  const scale = Math.min((size - 80) / canvas.width, 470 / canvas.height);
  const w = canvas.width * scale, h = canvas.height * scale;
  g.drawImage(canvas, (size - w) / 2, 90, w, h);
  g.strokeStyle = "#1b1b1b";
  g.lineWidth = 5;
  g.strokeRect((size - w) / 2, 90, w, h);
  let y = 90 + h + 70;
  g.fillStyle = "#1b1b1b";
  if (snap.result >= 0) {
    const player = room && room.players[snap.result];
    const head = player ? rules.heads[player.head] : null;
    g.font = "900 40px Arial Black, sans-serif";
    y = wrapText(g, line("win", headKey(snap.result), snap.tick), size / 2, y, size - 140, 48);
    g.font = "bold 28px Trebuchet MS, sans-serif";
    g.fillStyle = "#c4161c";
    g.fillText(`Es regiert: ${head ? head.name : playerName(snap.result)}`, size / 2, y + 4);
  } else {
    g.font = "900 40px Arial Black, sans-serif";
    g.fillText("Unentschieden. Alle abgewählt.", size / 2, y);
  }
  y += 50;
  // Bars: parties under 5 % together as "Sonstige", the unpainted sand apart.
  const total = snap.shares.reduce((sum, n) => sum + n, 0) || 1;
  const rows = [];
  let others = 0;
  rules.parties.forEach((party, index) => {
    const cells = snap.shares[index + 1] || 0;
    if (cells / total >= 0.05) rows.push({ name: party.name, color: party.color, cells });
    else others += cells;
  });
  rows.sort((a, b) => b.cells - a.cells);
  // With seats every party with a seat gets its own row.
  const seatsOf = seatTotal() ? sainteLague(snap.shares.slice(1), seatTotal()).seats : null;
  if (seatsOf) {
    rows.length = 0;
    others = 0;
    rules.parties.forEach((party, index) => {
      if (seatsOf[index] > 0) rows.push({ name: party.name, color: party.color, cells: snap.shares[index + 1] || 0, seats: seatsOf[index] });
    });
    rows.sort((a, b) => b.seats - a.seats || b.cells - a.cells);
  }
  if (others > 0) rows.push({ name: "Sonstige", color: "#9a958c", cells: others });
  rows.push({ name: "Ohne Farbe", color: "#e9dfc8", cells: snap.shares[0] || 0 });
  const top = Math.max(...rows.map((row) => row.cells), 1);
  const rowHeight = Math.min(44, (size - 110 - y) / rows.length);
  g.textBaseline = "middle";
  for (const row of rows) {
    g.textAlign = "right";
    g.fillStyle = "#1b1b1b";
    g.font = `bold ${Math.round(rowHeight * 0.55)}px Trebuchet MS, sans-serif`;
    g.fillText(row.name, 330, y + rowHeight / 2);
    g.fillStyle = row.color;
    const topSeats = Math.max(1, ...rows.map((r) => r.seats || 0));
    const width = Math.max(4, row.seats !== undefined ? 620 * row.seats / topSeats : 620 * row.cells / top);
    g.fillRect(350, y + 6, width, rowHeight - 12);
    g.lineWidth = 3;
    g.strokeRect(350, y + 6, width, rowHeight - 12);
    g.textAlign = "left";
    g.fillStyle = "#1b1b1b";
    g.fillText(row.seats !== undefined ? `${row.seats} von ${seatTotal()} Sitzen` : `${percent(row.cells, total)} % Sand`, 360 + width, y + rowHeight / 2);
    y += rowHeight;
  }
  g.textBaseline = "alphabetic";
  g.textAlign = "center";
  g.fillStyle = "#4a4a4a";
  g.font = "18px Trebuchet MS, sans-serif";
  g.fillText("Satire. Spielstand, kein Wahlergebnis und keine Umfrage. Köpfe gezeichnet, Sprüche erfunden.", size / 2, size - 52);
  g.font = "bold 20px Trebuchet MS, sans-serif";
  g.fillText(location.origin + location.pathname.replace(/[^/]*$/, ""), size / 2, size - 22);
  return picture;
}

async function shareImage() {
  const blob = await new Promise((done) => drawShareImage().toBlob(done, "image/png"));
  const file = new File([blob], "sandkasten-der-macht.png", { type: "image/png" });
  try {
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], text: "Sandkasten der Macht" });
      return;
    }
  } catch (error) {
    if (error.name === "AbortError") return;
  }
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = file.name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 5000);
}
$("over-share").onclick = shareImage;
// The Android app's web view can neither share nor download a picture.
$("over-share").hidden = !navigator.share && /; wv\)/.test(navigator.userAgent);

// A new build is waiting: offered in the menu only, never during a game.
function placeUpdate() {
  $("update").hidden = !window.SANDKASTEN_UPDATE || $("menu").hidden;
}
window.addEventListener("sandkasten-update", placeUpdate);
$("update").onclick = () => { $("update").disabled = true; window.SANDKASTEN_UPDATE(); };
$("over-feedback").onclick = feedback;
// A long press drives or aims; it opens no menu.
$("game").addEventListener("contextmenu", (event) => event.preventDefault());
// The keyboard goes away with "Fertig" or Enter, and with a tap anywhere else.
for (const id of ["name", "code"]) {
  $(id).addEventListener("keydown", (event) => { if (event.key === "Enter") event.target.blur(); });
}
addEventListener("pointerdown", (event) => {
  const active = document.activeElement;
  if (active && active.tagName === "INPUT" && event.target !== active) active.blur();
});
$("create").onclick = () => join({ create: true, turns: !$("realtime").checked });
$("join").onclick = () => {
  const code = $("code").value.trim();
  if (code) join({ room: code });
  else $("error").textContent = "Bitte den Raum-Code eingeben.";
};
$("start").onclick = () => send({ type: "start" });
$("bot").onclick = () => {
  const levels = $("bot-level");
  send(levels.options.length ? { type: "bot", level: Number(levels.value) } : { type: "bot" });
};
$("unbot").onclick = () => send({ type: "unbot" });
$("twists").onchange = () => send({ type: "twists", on: $("twists").checked });
$("special").onclick = toggleSpecial;
$("leave-lobby").onclick = leaveRoom;
$("leave-game").onclick = () => {
  const playing = snap && snap.result === PLAYING && snap.heads[myIndex()] && snap.heads[myIndex()].hp > 0;
  // Asked on the button itself: the Android app shows no browser dialogs,
  // there confirm() just says no.
  const button = $("leave-game");
  if (!playing || button.dataset.sure) {
    clearTimeout(leaveTimer);
    delete button.dataset.sure;
    button.textContent = "Aufgeben";
    keepSave(null);
    leaveRoom();
    return;
  }
  button.dataset.sure = "1";
  button.textContent = "Wirklich raus?";
  leaveTimer = setTimeout(() => {
    delete button.dataset.sure;
    button.textContent = "Aufgeben";
  }, 3000);
};
let leaveTimer = 0;
// Between two rounds of one's own: a break for an ad that is none.
let adTimer = 0;
$("again").onclick = () => {
  const text = room && room.solo ? adLine() : "";
  if (!text) return send({ type: "again" });
  $("adbreak-text").textContent = text;
  const skip = $("adbreak-skip");
  let left = 3;
  const count = () => {
    skip.disabled = left > 0;
    skip.textContent = left > 0 ? `Überspringen in ${left} …` : "Weiter zur Partei-, äh, Partie";
    if (left-- > 0) adTimer = setTimeout(count, 1000);
  };
  clearTimeout(adTimer);
  count();
  $("adbreak").hidden = false;
};
$("adbreak-skip").onclick = () => {
  $("adbreak").hidden = true;
  handSeat = null;
  send({ type: "again" });
};
$("name").value = localStorage.getItem("name") || "";

// The official logo is only shown when the file was put there (see web/logo/LIESMICH.md).
const logo = $("logo");
const showLogo = () => { logo.hidden = false; $("wordmark").hidden = true; };
if (logo.complete && logo.naturalWidth) showLogo();
else logo.onload = showLogo;

// The Android app with its own server on the phone reaches nobody else: two
// phones would each look for the room on themselves. Rooms are only offered
// where the page comes from a server others can reach as well.
const ownServer = !!window.SANDKASTEN_LOCAL ||
  (/; wv\)|SandkastenApp/.test(navigator.userAgent) && ["127.0.0.1", "localhost", "[::1]"].includes(location.hostname));
$("online").hidden = ownServer;

connect();
requestAnimationFrame(draw);
