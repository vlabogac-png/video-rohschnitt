// Claude Cutter – Oberfläche (Assistent + Editor). Gemeinsamer Zustand ist schnitt.json im Projektordner.
const $ = (id) => document.getElementById(id);
const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
const fmt = (s) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, "0")}`;
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const REASONS = {
  pause: { label: "Pausen", one: "Pause", color: "--pause" },
  filler: { label: "Füllwörter", one: "Füllwort", color: "--filler" },
  badtake: { label: "Bad Takes", one: "Bad Take", color: "--badtake" },
  unklar: { label: "Unklar", one: "Unklar", color: "--unklar" },
  manual: { label: "Manuell", one: "Manuell", color: "--manual" },
};
const FPS = 30, EDGE_PX = 6;

let STY = null;            // styles.json
let P = null;              // aktuelles Projekt
let choice = null;         // Auswahl im Assistenten
let plan = null, words = [], rms = [], caps = null;
let hidden = new Set(), view = { start: 0, span: 1 };
let selCut = null, selRange = null, drag = null, skipCuts = true, stopAt = null;
let undo = [], redo = [], saveTimer = null, lastSeen = null, pollers = [];

// ---------------- Start ----------------
async function boot() {
  STY = await (await fetch("styles.json")).json();
  const faces = [...new Set(STY.presets.map((p) => p.caption.file))]
    .map((f) => `@font-face{font-family:"F-${f}";src:url(fonts/${f}) format("truetype");}`).join("");
  document.head.insertAdjacentHTML("beforeend", `<style>${faces}</style>`);
  setupStart(); setupWizard(); setupEditor();
  window.addEventListener("hashchange", route); route();
}
const nav = (path) => (location.hash = "#/" + path);

function show(id) {
  pollers.forEach(clearInterval); pollers = [];
  document.querySelectorAll(".screen").forEach((s) => s.classList.toggle("on", s.id === id));
  document.querySelectorAll(".steps").forEach(renderSteps);
  document.querySelectorAll(".pname").forEach((el) => (el.textContent = P || ""));
  if (id !== "editor") $("video").pause();
}

function renderSteps(el) {
  const cur = +el.dataset.step, names = ["Video", "Stil", "Feinschliff", "Editor"];
  el.innerHTML = names.map((n, i) => {
    const st = i + 1 < cur ? "done" : i + 1 === cur ? "on" : "";
    return `${i ? '<div class="step-line"></div>' : ""}<div class="step ${st}"><b>${st === "done" ? "✓" : i + 1}</b>${n}</div>`;
  }).join("");
}

async function route() {
  const parts = location.hash.replace(/^#\/?/, "").split("/").filter(Boolean);
  if (parts[0] !== "p" || !parts[1]) { P = null; show("start"); return loadProjects(); }
  if (P !== parts[1]) { P = parts[1]; choice = null; plan = null; }
  const v = parts[2] || "editor";
  if (!choice) await initChoice();
  if (v === "analyse") { show("analyse"); return pollStatus(renderAnalyse); }
  if (v === "stil") { show("stil"); renderPresets(); return pollStatus(renderBg); }
  if (v === "fein") { show("fein"); renderFein(); return pollStatus(renderBg); }
  if (v === "warten") { show("warten"); return pollStatus(renderWait); }
  show("editor"); openEditor();
}

async function loadProjects() {
  const list = await (await fetch("/api/projects")).json();
  const pre = (id) => STY.presets.find((p) => p.id === id)?.name;
  $("projList").innerHTML = list.length ? list.map((p) => `
    <div class="proj" onclick="openProject('${p.name}', ${!!p.analyzing}, ${!!p.style})">
      <img src="/files/${p.name}/thumb.jpg" onerror="this.style.visibility='hidden'" alt="">
      <div><b>${esc(p.name)}</b><div class="muted">${p.duration ? fmt(p.duration).replace(/\.\d$/, "") : ""}${p.analyzing ? " · Analyse läuft …" : ""}</div></div>
      <div class="spacer"></div>${p.style ? `<span class="tag v">${pre(p.style.preset) || ""}</span>` : `<span class="tag">noch kein Stil</span>`}
    </div>`).join("") : `<div class="muted">Noch keine Projekte.</div>`;
}
function openProject(name, analyzing, styled) { nav(`p/${name}/${analyzing ? "analyse" : styled ? "editor" : "stil"}`); }

function setupStart() {
  const drop = $("drop");
  ["dragenter", "dragover"].forEach((e) => drop.addEventListener(e, (ev) => { ev.preventDefault(); drop.classList.add("over"); }));
  ["dragleave", "drop"].forEach((e) => drop.addEventListener(e, (ev) => { ev.preventDefault(); drop.classList.remove("over"); }));
  drop.addEventListener("drop", (ev) => ev.dataTransfer.files[0] && upload(ev.dataTransfer.files[0]));
  $("fileInput").onchange = (e) => e.target.files[0] && upload(e.target.files[0]);
}
function upload(file) {
  $("dropTitle").textContent = `Lade ${file.name} hoch …`; $("upBar").hidden = false;
  const xhr = new XMLHttpRequest();
  xhr.open("POST", "/api/upload?name=" + encodeURIComponent(file.name));
  xhr.upload.onprogress = (e) => { const p = (100 * e.loaded) / e.total; $("upBar").firstElementChild.style.width = p + "%";
    $("dropSub").textContent = `${(e.loaded / 1e6).toFixed(0)} von ${(e.total / 1e6).toFixed(0)} MB`; };
  xhr.onload = () => {
    $("upBar").hidden = true; $("dropTitle").textContent = "Video hierher ziehen";
    if (xhr.status !== 200) { $("dropSub").textContent = "Fehler: " + xhr.responseText; return; }
    nav(`p/${JSON.parse(xhr.responseText).project}/analyse`);
  };
  xhr.send(file);
}

// ---------------- Analyse-Fortschritt ----------------
let lastStatus = null;
function pollStatus(render) {
  const tick = async () => { lastStatus = await (await fetch(`/api/projects/${P}/status`)).json(); render(lastStatus); };
  tick(); pollers.push(setInterval(tick, 1200));
}
const isDone = (s) => !!s?.finished || (!s?.steps?.length && !!plan);
function stepsHTML(s) {
  if (!s.steps?.length) return `<div class="an-row"><span class="st" style="color:var(--ok)">✓</span>Bereits analysiert</div>`;
  return s.steps.map((x) => {
    const ico = { fertig: ["✓", "--ok"], läuft: ["◐", "--accent-hi"], fehler: ["✕", "--badtake"], wartet: ["○", "--dim"] }[x.state] || ["○", "--dim"];
    return `<div class="an-row ${x.state === "fehler" ? "err" : ""}"><span class="st" style="color:var(${ico[1]})">${ico[0]}</span>
      <div><div class="${x.state === "wartet" ? "dim" : ""}">${esc(x.label)}</div>${x.detail ? `<div class="dt">${esc(x.detail)}</div>` : ""}</div></div>`;
  }).join("");
}
function renderAnalyse(s) {
  $("anSteps").innerHTML = stepsHTML(s);
  if (!$("anThumb").querySelector("img")) $("anThumb").innerHTML = `<img src="/files/${P}/thumb.jpg?${Date.now()}" onerror="this.remove()" alt="">`;
}
function renderBg(s) {
  const run = s.steps?.find((x) => x.state === "läuft"), err = s.steps?.find((x) => x.state === "fehler");
  const t = err ? "Analyse-Fehler: " + err.label : run ? "Analyse läuft · " + run.label : "Analyse fertig ✓";
  document.querySelectorAll(".bgstatus").forEach((el) => (el.textContent = t));
}
async function renderWait(s) {
  $("waitSteps").innerHTML = stepsHTML(s);
  if (s.finished) { await applyChoice(); await autoSuggestGfx(); nav(`p/${P}/editor`); }
}

// ---------------- Assistent: Stil & Feinschliff ----------------
async function initChoice() {
  const r = await fetch(`/api/projects/${P}/schnitt`);
  plan = r.ok ? await r.json() : null;
  const st = plan?.style || {}, se = plan?.settings || {}, o = plan?.output || {};
  choice = { preset: st.preset || "dynamic", intensity: se.intensity ?? 2, reorder: !!se.reorder, aiImages: !!se.aiImages,
    audio: !!se.audio, output: `${o.width || 1080}x${o.height || 1920}x${o.fps || 30}` };
}
const presetById = (id) => STY.presets.find((p) => p.id === id) || STY.presets[2];

// Untertitel-CSS in cqw (Prozent der Containerbreite) – dieselben Zahlen wie im Render (Basis 1080 px)
function capCSS(c) {
  const u = (px) => `${(px / 10.8).toFixed(3)}cqw`;
  let s = `font-family:'F-${c.file}';font-size:${u(c.size)};color:${c.color};top:${c.posY}%;`;
  if (c.upper) s += "text-transform:uppercase;";
  if (c.box) s += `background:${c.boxColor};padding:${u(10)} ${u(22)};border-radius:${u(10)};left:50%;right:auto;transform:translate(-50%,-50%);max-width:84%;`;
  else if (c.outline) s += `-webkit-text-stroke:${u(c.outline * 2)} ${c.outlineColor};paint-order:stroke fill;`;
  if (c.shadow) s += `text-shadow:0 ${u(c.shadow)} ${u(c.shadow * 1.6)} rgba(0,0,0,.65);`;
  return s;
}
function capWords(c, list, hl) {
  return list.map((w, i) => `<span class="w${i === hl ? " hl" : ""}"${i === hl ? ` style="color:${c.highlight}"` : ""}>${esc(w)}</span>`).join(" ");
}
function sampleThumb(p, look) {
  const c = p.caption;
  return `<img src="/files/${P}/thumb.jpg" style="filter:${STY.looks[look || p.look]?.css || "none"}" onerror="this.style.visibility='hidden'" alt="">
    <div class="capbox" style="${capCSS(c)}">${capWords(c, ["einfach", "mal", "anfangen"], 2)}</div>`;
}
function renderPresets() {
  $("presets").innerHTML = STY.presets.map((p) => `
    <div class="preset ${p.id === choice.preset ? "sel" : ""}" onclick="choice.preset='${p.id}';renderPresets()">
      <div class="thumb">${sampleThumb(p)}</div><div class="nm">${p.name}</div><div class="ds">${p.desc}</div></div>`).join("") +
    `<div class="preset" style="opacity:.55" title="kommt bald"><div class="thumb" style="display:grid;place-items:center;font-size:26px;color:var(--muted)">＋</div><div class="nm">Aus Referenzvideo <span class="tag">bald</span></div><div class="ds">Claude analysiert ein Beispiel-Reel</div></div>`;
}
function setupWizard() {
  document.querySelectorAll("#fein .sw[data-set]").forEach((el) => el.onclick = () => { choice[el.dataset.set] = !choice[el.dataset.set]; renderFein(); });
  $("outSel").onchange = (e) => (choice.output = e.target.value);
  $("goEditor").onclick = async () => {
    const s = await (await fetch(`/api/projects/${P}/status`)).json();
    if (s.steps?.length && !s.finished) return nav(`p/${P}/warten`);
    await applyChoice(); await autoSuggestGfx(); nav(`p/${P}/editor`);
  };
}
function renderFein() {
  $("intens").innerHTML = STY.levels.map((l, i) => `<div class="lvl ${i === choice.intensity ? "sel" : ""}" onclick="choice.intensity=${i};renderFein()"><b>${i + 1}</b><span>${l.name}</span></div>`).join("");
  $("lvlDesc").textContent = STY.levels[choice.intensity].desc + (choice.intensity > 0 ? " (Zooms und Grafiken kommen im nächsten Ausbauschritt.)" : "");
  document.querySelectorAll("#fein .sw[data-set]").forEach((el) => el.classList.toggle("on", !!choice[el.dataset.set]));
  $("outSel").value = choice.output;
  const p = presetById(choice.preset);
  $("sumThumb").innerHTML = sampleThumb(p); $("sumName").textContent = p.name; $("sumDesc").textContent = p.desc;
}
// Nach dem Assistenten: Claude plant Grafiken, wenn die Edit-Stärke > 1 ist und es noch keine gibt
async function autoSuggestGfx() {
  if (choice.intensity === 0) return;
  const fresh = await (await fetch(`/api/projects/${P}/schnitt`)).json();
  if (!(fresh.graphics || []).length) await fetch(`/api/projects/${P}/graphics`, { method: "POST" });
}
async function applyChoice() {
  for (let attempt = 0; attempt < 3; attempt++) {
    const fresh = await (await fetch(`/api/projects/${P}/schnitt`)).json();
    const [w, h, fps] = choice.output.split("x").map(Number);
    const old = fresh.style || {};
    fresh.style = old.preset === choice.preset ? old : { preset: choice.preset }; // neuer Stil → Untertitel-Anpassungen zurücksetzen
    fresh.settings = { intensity: choice.intensity, reorder: choice.reorder, aiImages: choice.aiImages, audio: choice.audio };
    fresh.output = { width: w, height: h, fps };
    fresh.version = (fresh.version || 0) + 1;
    const r = await fetch(`/api/projects/${P}/schnitt`, { method: "PUT", body: JSON.stringify(fresh) });
    if (r.ok) { plan = null; return; }
  }
}

// ---------------- Editor ----------------
async function openEditor() {
  const r = await fetch(`/api/projects/${P}/schnitt`);
  if (!r.ok) return nav(`p/${P}/analyse`);
  plan = await r.json(); lastSeen = plan.savedAt || plan.version;
  plan.style = plan.style || { preset: "dynamic" };
  selCut = selRange = null; undo = []; redo = [];
  const [t, s] = await Promise.all([
    fetch(`/files/${P}/transcript_${plan.transcript}.json`).then((r) => r.json()),
    fetch(`/files/${P}/silence.json`).then((r) => r.json()),
  ]);
  words = t.words; rms = s.rms_db;
  if (!$("video").src.endsWith(`/files/${P}/proxy.mp4`)) $("video").src = `/files/${P}/proxy.mp4`;
  view = { start: 0, span: plan.duration }; $("zoom").value = 0;
  await loadCaps();
  renderAll(); setStatus(plan.savedBy === "claude" ? "Vorschlag von Claude" : "geladen");
  pollers.push(setInterval(pollPlan, 2000));
  const gj = await (await fetch(`/api/projects/${P}/graphics`)).json();
  if (gj.status === "läuft") watchGfxJob();
}
async function loadCaps() { const r = await fetch(`/api/projects/${P}/captions`); caps = r.ok ? await r.json() : null; lastCapKey = ""; }

// Änderungen von Claude (schnitt.json auf der Platte) automatisch übernehmen
async function pollPlan() {
  if (!plan || saveTimer) return;
  const r = await fetch(`/api/projects/${P}/schnitt`); if (!r.ok) return;
  const fresh = await r.json(), stamp = fresh.savedAt || fresh.version;
  if (stamp !== lastSeen && fresh.savedBy !== "ui") {
    pushUndo(); plan = fresh; plan.style = plan.style || { preset: "dynamic" }; lastSeen = stamp; selCut = null;
    await loadCaps(); renderAll(); setStatus("Claude hat den Plan aktualisiert");
  }
}

function pushUndo() { if (plan) { undo.push(JSON.stringify({ cuts: plan.cuts, style: plan.style, graphics: plan.graphics || [] })); if (undo.length > 200) undo.shift(); redo = []; } }
function change(fn) { pushUndo(); fn(); afterChange(); }
function afterChange() { renderAll(); saveSoon(); }
function saveSoon() {
  setStatus("ungespeichert …");
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    plan.version = (plan.version || 0) + 1;
    const resp = await fetch(`/api/projects/${P}/schnitt`, { method: "PUT", body: JSON.stringify(plan) });
    saveTimer = null;
    if (resp.status === 409) { setStatus("Claude hat parallel geändert – neu geladen"); lastSeen = null; return; }
    const r = await resp.json(); plan.savedBy = "ui"; plan.savedAt = r.savedAt; lastSeen = r.savedAt;
    setStatus("gespeichert " + new Date().toLocaleTimeString("de-DE"));
    await loadCaps(); renderTimelineOnly();
  }, 500);
}
function undoStep(back) {
  const from = back ? undo : redo, to = back ? redo : undo;
  if (!from.length) return;
  to.push(JSON.stringify({ cuts: plan.cuts, style: plan.style, graphics: plan.graphics || [] }));
  Object.assign(plan, JSON.parse(from.pop())); selCut = null; afterChange();
}
const setStatus = (t) => ($("status").textContent = t);
const activeCuts = () => (plan ? plan.cuts.filter((c) => c.active && !hidden.has(c.reason)) : []);
const cutAt = (t) => activeCuts().find((c) => t >= c.start && t < c.end);
// Ein Wort gilt nur als geschnitten, wenn davon kaum etwas übrig bleibt (< 80 ms). Whisper lässt Wörter oft
// zu früh beginnen, deshalb liegt die Wortmitte manchmal in der Pause davor, obwohl das Wort hörbar bleibt.
function wordCut(w) {
  let pos = w.start, kept = 0;
  for (const c of activeCuts().slice().sort((a, b) => a.start - b.start)) {
    if (c.end <= pos) continue;
    if (c.start >= w.end) break;
    if (c.start > pos) kept += c.start - pos;
    pos = Math.max(pos, c.end);
    if (pos >= w.end) break;
  }
  if (pos < w.end) kept += w.end - pos;
  return kept < 0.08;
}
const isFiller = (w) => /^(äh|ähm|äm|öh|öhm|ehm|em|hm+|mh|mhm)$/i.test(w.w.replace(/[^\wäöü]/gi, ""));
function newId() { let i = plan.cuts.length + 1; while (plan.cuts.some((c) => c.id === "c" + i)) i++; return "c" + i; }
function keptDuration() {
  const cs = activeCuts().slice().sort((a, b) => a.start - b.start);
  let removed = 0, pos = 0;
  for (const c of cs) { const s = Math.max(c.start, pos); if (c.end > s) removed += c.end - s; pos = Math.max(pos, c.end); }
  return plan.duration - removed;
}
function capStyle() { const p = presetById(plan.style?.preset); return { ...p.caption, ...(plan.style?.caption || {}) }; }
function lookId() { return plan.style?.look || presetById(plan.style?.preset).look; }

function renderAll() {
  if (!plan) return;
  const p = presetById(plan.style?.preset);
  $("styleTag").textContent = `${p.name} · Stärke ${(plan.settings?.intensity ?? 2) + 1}`;
  $("video").style.filter = STY.looks[lookId()]?.css || "none";
  $("capbox").style.cssText = capCSS(capStyle()); lastCapKey = "";
  renderStats(); renderTranscript(); renderSugs(); renderCapTab(); renderColTab(); renderGallery(); renderGfxTab(); lastGfxKey = ""; draw();
}
function renderTimelineOnly() { lastCapKey = ""; draw(); }

function renderStats() {
  $("stLen").textContent = fmt(keptDuration()); $("stOrig").textContent = fmt(plan.duration);
  $("legend").innerHTML = Object.entries(REASONS).map(([k, r]) => {
    const n = plan.cuts.filter((c) => c.reason === k && c.active).length;
    return `<label><input type="checkbox" data-r="${k}" ${hidden.has(k) ? "" : "checked"}><span class="dot" style="background:var(${r.color})"></span>${r.label} <span class="dim">${n}</span></label>`;
  }).join("");
  $("legend").querySelectorAll("input").forEach((el) => el.onchange = () => { el.checked ? hidden.delete(el.dataset.r) : hidden.add(el.dataset.r); renderAll(); });
}
function renderTranscript() {
  $("transcript").innerHTML = "<h3>Transkript</h3>" + words.map((w, i) =>
    `<span data-i="${i}" class="${wordCut(w) ? "cut" : ""} ${isFiller(w) ? "filler" : ""}">${esc(w.w)}</span>`).join(" ");
}

// ---- Vorschläge (Bad Takes, Unklares, Füllwörter) als Karten
function renderSugs() {
  const list = plan.cuts.filter((c) => ["badtake", "unklar", "filler"].includes(c.reason)).sort((a, b) => a.start - b.start);
  $("sugCount").textContent = list.filter((c) => !c.reviewed).length;
  $("t-sug").innerHTML = `<div class="group-h"><h3>Claudes Vorschläge</h3>${list.some((c) => !c.reviewed) ? `<button class="btn-ghost" style="padding:3px 8px;font-size:12px" onclick="acceptAll()">Alle annehmen</button>` : ""}</div>` +
    (list.length ? "" : `<div class="muted">Keine offenen Vorschläge. Pausen sind automatisch geschnitten.</div>`) +
    list.map((c) => {
      const r = REASONS[c.reason];
      const state = c.reviewed ? (c.active ? "angenommen" : "abgelehnt") : "";
      return `<div class="sug ${c.reviewed ? "done" : ""} ${c === selCut ? "sel" : ""}" onclick="selectCut('${c.id}')">
        <div class="hd"><span class="dot" style="background:var(${r.color})"></span><b>${r.one}${state ? ` · ${state}` : ""}</b><span class="tc">${fmt(c.start)} – ${fmt(c.end)}</span></div>
        ${c.note ? `<p>${esc(c.note)}</p>` : ""}
        <div class="acts" onclick="event.stopPropagation()">
          <button class="btn-accent" onclick="decide('${c.id}', true)">${c.reason === "unklar" ? "Schneiden" : "Annehmen"}</button>
          <button onclick="selectCut('${c.id}');playAround()">Anhören</button>
          <button onclick="decide('${c.id}', false)">${c.reason === "unklar" ? "Behalten" : "Ablehnen"}</button>
        </div></div>`;
    }).join("");
}
function decide(id, keep) { const c = plan.cuts.find((x) => x.id === id); change(() => { c.active = keep; c.reviewed = true; }); }
function acceptAll() { change(() => plan.cuts.forEach((c) => { if (["badtake", "unklar", "filler"].includes(c.reason) && !c.reviewed) c.reviewed = true; })); }
function selectCut(id) { selCut = plan.cuts.find((x) => x.id === id); selRange = null; $("video").currentTime = Math.max(0, selCut.start - 0.5); ensureVisible(selCut.start); renderSugs(); draw(); }

// ---- Untertitel-Tab
function setCap(key, val) { change(() => { plan.style = plan.style || {}; plan.style.caption = { ...(plan.style.caption || {}), [key]: val }; }); }
function renderCapTab() {
  const c = capStyle(), on = plan.style?.captions !== false;
  const fonts = [...new Map(STY.presets.map((p) => [p.caption.file, p.caption])).values()];
  const hls = [...new Set([c.highlight, "#C4B5FD", "#FFD60A", "#5EEAD4", "#FB923C", "#F472B6", "#86EFAC", "#FFFFFF"].map((x) => x.toUpperCase()))];
  const cols = ["#FFFFFF", "#F5E9D6", "#0F172A", "#FFD60A"];
  $("t-cap").innerHTML = `
    <div class="opt" style="border:none;padding-top:0"><div class="t"><div>Untertitel anzeigen</div><div>Werden ins Video eingebrannt</div></div><div class="sw ${on ? "on" : ""}" onclick="change(()=>{plan.style.captions=${!on}})"></div></div>
    <h3>Schrift</h3><div class="fonts">${fonts.map((f) => `<div class="font ${f.file === c.file ? "sel" : ""}" style="font-family:'F-${f.file}'" onclick="change(()=>{plan.style.caption={...(plan.style.caption||{}),font:'${f.font}',file:'${f.file}'}})">${f.font.replace(/ (SemiBold|ExtraBold)$/, "")}</div>`).join("")}</div>
    <h3>Hervorhebung</h3><div class="swatches">${hls.map((x) => `<div class="swatch ${x === c.highlight.toUpperCase() ? "sel" : ""}" style="background:${x}" onclick="setCap('highlight','${x}')"></div>`).join("")}
      <input type="color" value="${c.highlight}" onchange="setCap('highlight',this.value.toUpperCase())" title="Eigene Farbe"></div>
    <h3>Textfarbe</h3><div class="swatches">${cols.map((x) => `<div class="swatch ${x === c.color.toUpperCase() ? "sel" : ""}" style="background:${x}" onclick="setCap('color','${x}')"></div>`).join("")}
      <input type="color" value="${c.color}" onchange="setCap('color',this.value.toUpperCase())"></div>
    <div class="ctl"><label>Größe <span>${c.size} px</span></label><input type="range" min="30" max="140" value="${c.size}" oninput="liveCap('size',+this.value)" onchange="setCap('size',+this.value)"></div>
    <div class="ctl"><label>Position (Höhe) <span>${c.posY} %</span></label><input type="range" min="15" max="85" value="${c.posY}" oninput="liveCap('posY',+this.value)" onchange="setCap('posY',+this.value)"></div>
    <div class="ctl"><label>Wörter gleichzeitig <span>${c.words}</span></label><input type="range" min="1" max="6" value="${c.words}" onchange="setCap('words',+this.value)"></div>
    <div class="ctl"><label>Kontur <span>${c.box ? "Box" : c.outline + " px"}</span></label><input type="range" min="0" max="12" value="${c.outline}" ${c.box ? "disabled" : ""} onchange="setCap('outline',+this.value)"></div>
    <div class="opt"><div class="t"><div>Hintergrund-Box</div><div>Text auf farbiger Fläche</div></div><div class="sw ${c.box ? "on" : ""}" onclick="setCap('box',${!c.box})"></div></div>
    <div class="opt"><div class="t"><div>Großbuchstaben</div></div><div class="sw ${c.upper ? "on" : ""}" onclick="setCap('upper',${!c.upper})"></div></div>
    <div class="opt"><div class="t"><div>Animation</div><div>Wie das aktuelle Wort erscheint</div></div>
      <select onchange="setCap('anim',this.value)">${[["pop", "Pop"], ["fade", "Einblenden"], ["none", "Keine"]].map(([v, n]) => `<option value="${v}" ${c.anim === v ? "selected" : ""}>${n}</option>`).join("")}</select></div>
    <button class="btn-ghost" style="margin-top:8px" onclick="change(()=>{delete plan.style.caption})">Auf Stil „${presetById(plan.style?.preset).name}“ zurücksetzen</button>`;
}
function liveCap(key, val) { const c = { ...capStyle(), [key]: val }; $("capbox").style.cssText = capCSS(c); }

// ---- Farbe-Tab
function renderColTab() {
  const cur = lookId();
  $("t-col").innerHTML = `<h3>Look</h3><div class="looks">${Object.entries(STY.looks).map(([id, l]) =>
    `<div class="look ${id === cur ? "sel" : ""}" onclick="change(()=>{plan.style.look='${id}'})"><img src="/files/${P}/thumb.jpg" style="filter:${l.css}" alt=""><span>${l.name}</span></div>`).join("")}</div>
    <div class="muted" style="font-size:12px">Die Vorschau zeigt den Look ungefähr, der Render nutzt ffmpeg-Filter. Manuelle Regler (Belichtung, Kontrast, Temperatur), Hauttöne schützen und Vorher/Nachher kommen im nächsten Ausbauschritt.</div>`;
}

// ---------------- Timeline ----------------
const canvas = $("tl"), ctx = canvas.getContext("2d");
const x2t = (x) => view.start + (x / canvas.clientWidth) * view.span;
const t2x = (t) => ((t - view.start) / view.span) * canvas.clientWidth;
const ROW = { ruler: 18, words: 26, caps: 22, gfx: 24 };

function draw() {
  const dpr = devicePixelRatio || 1, W = canvas.clientWidth, H = canvas.clientHeight;
  if (!W) return;
  if (canvas.width !== W * dpr || canvas.height !== H * dpr) { canvas.width = W * dpr; canvas.height = H * dpr; }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, W, H);
  if (!plan) return;
  const capTop = ROW.ruler + ROW.words, gfxTop = capTop + ROW.caps, waveTop = gfxTop + ROW.gfx, waveH = H - waveTop - 2, mid = waveTop + waveH / 2;
  ctx.font = "10px Inter, sans-serif"; ctx.fillStyle = css("--muted"); ctx.textBaseline = "alphabetic";
  const step = [0.5, 1, 2, 5, 10, 15, 30, 60].find((s) => (s / view.span) * W > 70) || 120;
  for (let t = Math.ceil(view.start / step) * step; t < view.start + view.span; t += step) {
    const x = t2x(t); ctx.fillRect(x, 12, 1, 6); ctx.fillText(fmt(t).replace(/\.0$/, ""), x + 3, 10);
  }
  ctx.fillStyle = "#3b6ea8";
  for (let x = 0; x < W; x++) {
    const a = Math.floor(x2t(x) / 0.01), b = Math.max(a + 1, Math.floor(x2t(x + 1) / 0.01));
    let mx = -100; for (let i = a; i < b && i < rms.length; i++) if (rms[i] > mx) mx = rms[i];
    const amp = Math.max(0, Math.min(1, (mx + 60) / 55)) * (waveH / 2);
    ctx.fillRect(x, mid - amp, 1, amp * 2 || 1);
  }
  for (const c of plan.cuts) {
    if (hidden.has(c.reason)) continue;
    const x1 = t2x(c.start), x2 = t2x(c.end); if (x2 < 0 || x1 > W) continue;
    const col = css(REASONS[c.reason]?.color || "--manual");
    if (c.active) { ctx.fillStyle = col + "99"; ctx.fillRect(x1, waveTop, Math.max(1, x2 - x1), waveH + 2); ctx.fillStyle = col; ctx.fillRect(x1, waveTop, Math.max(1, x2 - x1), 3); }
    else { ctx.setLineDash([3, 3]); ctx.strokeStyle = col; ctx.strokeRect(x1 + .5, waveTop + .5, x2 - x1 - 1, waveH + 1); ctx.setLineDash([]); }
    if (c === selCut) { ctx.strokeStyle = "#fff"; ctx.lineWidth = 2; ctx.strokeRect(x1, waveTop, x2 - x1, waveH + 2); ctx.lineWidth = 1; }
  }
  // Untertitel-Spur
  if (caps && plan.style?.captions !== false) {
    ctx.font = "10.5px Inter, sans-serif"; ctx.textBaseline = "middle";
    for (const ch of caps.chunks) {
      const x1 = t2x(ch.start), x2 = t2x(ch.end); if (x2 < 0 || x1 > W) continue;
      ctx.fillStyle = css("--accent") + "40"; ctx.fillRect(x1, capTop + 3, Math.max(1, x2 - x1 - 1), ROW.caps - 6);
      if (x2 - x1 < 34) continue;
      ctx.save(); ctx.beginPath(); ctx.rect(x1, capTop, x2 - x1 - 2, ROW.caps); ctx.clip();
      ctx.fillStyle = "#ddd6fe"; ctx.fillText(ch.words.map((w) => w.w).join(" "), x1 + 4, capTop + ROW.caps / 2); ctx.restore();
    }
  }
  drawGfxTrack(gfxTop, W);
  ctx.font = "11px Inter, sans-serif"; ctx.textBaseline = "middle";
  let lastEnd = -1;
  for (const w of words) {
    const x1 = t2x(w.start), x2 = t2x(w.end); if (x2 < 0 || x1 > W) continue;
    const cut = wordCut(w);
    ctx.fillStyle = isFiller(w) ? css("--filler") + "33" : "#ffffff10"; ctx.fillRect(x1, ROW.ruler + 3, Math.max(1, x2 - x1 - 1), ROW.words - 6);
    if (x1 > lastEnd) { ctx.fillStyle = cut ? "#ffffff55" : "#e8e8ea"; ctx.fillText(w.w, x1 + 2, ROW.ruler + ROW.words / 2); lastEnd = x1 + ctx.measureText(w.w).width + 4; }
  }
  if (selRange) { ctx.fillStyle = css("--manual") + "40"; ctx.fillRect(t2x(selRange.start), ROW.ruler, t2x(selRange.end) - t2x(selRange.start), H - ROW.ruler); }
  ctx.fillStyle = css("--accent-hi"); ctx.fillRect(t2x($("video").currentTime || 0) - 1, 0, 2, H);
}

function hit(x, y) {
  const t = x2t(x), tol = (EDGE_PX / canvas.clientWidth) * view.span, waveTop = ROW.ruler + ROW.words + ROW.caps + ROW.gfx;
  const cands = plan.cuts.filter((c) => !hidden.has(c.reason));
  for (const c of cands) {
    if (y > waveTop && Math.abs(t - c.start) < tol) return { cut: c, edge: "start" };
    if (y > waveTop && Math.abs(t - c.end) < tol) return { cut: c, edge: "end" };
  }
  const c = cands.find((c) => t >= c.start && t <= c.end && y > waveTop);
  return c ? { cut: c } : null;
}
function setupEditor() {
  const video = $("video");
  canvas.addEventListener("mousedown", (e) => {
    if (!plan) return;
    const gh = hitGfx(e.offsetX, e.offsetY);
    if (gh) { pushUndo(); drag = { type: "g" + gh.mode, g: gh.g, t0: x2t(e.offsetX), s0: gh.g.start, e0: gh.g.end, moved: false }; selectGfx(gh.g.id, false); return; }
    const h = hit(e.offsetX, e.offsetY);
    if (h?.edge) { pushUndo(); drag = { type: "edge", cut: h.cut, edge: h.edge }; selCut = h.cut; selRange = null; }
    else drag = { type: "maybe", x0: e.offsetX, t0: x2t(e.offsetX), hit: h };
    draw();
  });
  window.addEventListener("mousemove", (e) => {
    if (!plan || !$("editor").classList.contains("on")) return;
    const r = canvas.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
    if (drag && e.buttons === 0) { window.dispatchEvent(new MouseEvent("mouseup")); return; }
    if (!drag) { const h = x >= 0 && y >= 0 && y <= r.height && x <= r.width ? hit(x, y) : null; const gh = x >= 0 && y >= 0 ? hitGfx(x, y) : null;
      canvas.style.cursor = gh ? (gh.mode === "move" ? "grab" : "ew-resize") : h?.edge ? "ew-resize" : h ? "pointer" : "crosshair"; return; }
    const t = Math.max(0, Math.min(plan.duration, x2t(x)));
    if (drag.type[0] === "g") { dragGfx(t); return; }
    if (drag.type === "edge") {
      const c = drag.cut;
      if (drag.edge === "start") c.start = +Math.min(t, c.end - 0.02).toFixed(3); else c.end = +Math.max(t, c.start + 0.02).toFixed(3);
      video.currentTime = drag.edge === "start" ? c.start : c.end; renderStats(); draw();
    } else if (drag.type === "maybe" && Math.abs(x - drag.x0) > 4) drag.type = "range";
    if (drag.type === "range") { selRange = { start: Math.min(drag.t0, t), end: Math.max(drag.t0, t) }; selCut = null; draw(); }
  });
  window.addEventListener("mouseup", () => {
    if (!drag) return;
    if (drag.type[0] === "g") { if (drag.moved) afterChange(); drag = null; return; }
    if (drag.type === "edge") afterChange();
    else if (drag.type === "maybe") {
      selRange = null;
      if (drag.hit?.cut) { selCut = drag.hit.cut; renderSugs(); } else { selCut = null; video.currentTime = drag.t0; }
      draw();
    }
    drag = null;
  });
  canvas.addEventListener("dblclick", (e) => { const h = hit(e.offsetX, e.offsetY); if (h?.cut) { selCut = h.cut; toggleCut(); } });
  canvas.addEventListener("wheel", (e) => {
    if (!plan) return; e.preventDefault();
    if (e.ctrlKey || e.metaKey) {
      const t = x2t(e.offsetX); view.span = Math.min(plan.duration, Math.max(2, view.span * Math.exp(e.deltaY * 0.01)));
      view.start = t - (e.offsetX / canvas.clientWidth) * view.span; syncZoom();
    } else view.start += ((e.deltaX || e.deltaY) / canvas.clientWidth) * view.span;
    clampView(); draw();
  }, { passive: false });
  $("zoom").oninput = (e) => {
    if (!plan) return;
    view.span = plan.duration / Math.pow(plan.duration / 2, e.target.value / 100);
    view.start = video.currentTime - view.span / 2; clampView(); draw();
  };
  $("transcript").onclick = (e) => { const i = e.target.dataset?.i; if (i == null) return; video.currentTime = words[i].start; ensureVisible(words[i].start); };
  video.onplay = video.onpause = () => ($("playBtn").textContent = video.paused ? "▶" : "❚❚");
  $("playBtn").onclick = () => (video.paused ? video.play() : video.pause());
  $("skipBtn").onclick = () => { skipCuts = !skipCuts; $("skipBtn").classList.toggle("on", skipCuts); };
  $("safeBtn").onclick = () => { $("safe").classList.toggle("on"); $("safeBtn").classList.toggle("on"); };
  document.querySelectorAll(".tabs button").forEach((b) => b.onclick = () => {
    document.querySelectorAll(".tabs button").forEach((x) => x.classList.toggle("on", x === b));
    document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("on", t.id === b.dataset.tab));
  });
  document.addEventListener("keydown", (e) => {
    if (!$("editor").classList.contains("on") || ["SELECT", "INPUT", "TEXTAREA"].includes(e.target.tagName)) return;
    const k = e.key.toLowerCase();
    if (k === " ") { e.preventDefault(); video.paused ? video.play() : video.pause(); }
    else if (k === "x") cutSelection();
    else if (k === "r") toggleCut();
    else if (k === "delete" || k === "backspace") deleteCut();
    else if (k === "escape") { selCut = selRange = null; draw(); }
    else if (k === "arrowleft" || k === "arrowright") { e.preventDefault(); video.currentTime = Math.max(0, video.currentTime + (e.shiftKey ? 1 : 1 / FPS) * (k === "arrowleft" ? -1 : 1)); ensureVisible(video.currentTime); }
    else if (k === "z" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); undoStep(!e.shiftKey); }
  });
  $("renderDraft").onclick = () => render("draft");
  $("renderFinal").onclick = () => render("final");
  $("askBtn").onclick = ask; $("askInput").onkeydown = (e) => e.key === "Enter" && ask();
  window.addEventListener("resize", draw);
  requestAnimationFrame(tick);
}
function clampView() { view.start = Math.max(0, Math.min(plan.duration - view.span, view.start)); }
function syncZoom() { $("zoom").value = Math.round((100 * Math.log(plan.duration / view.span)) / Math.log(plan.duration / 2)); }
function ensureVisible(t) { if (t < view.start || t > view.start + view.span) { view.start = t - view.span * 0.2; clampView(); } }

function cutSelection() {
  if (!selRange || selRange.end - selRange.start < 0.02) return;
  const r = selRange;
  change(() => { const c = { id: newId(), start: +r.start.toFixed(3), end: +r.end.toFixed(3), reason: "manual", active: true, reviewed: true };
    plan.cuts.push(c); plan.cuts.sort((a, b) => a.start - b.start); selCut = c; selRange = null; });
}
function toggleCut() { if (selCut) change(() => { selCut.active = !selCut.active; selCut.reviewed = true; }); }
function deleteCut() { if (selCut) change(() => { plan.cuts = plan.cuts.filter((c) => c !== selCut); selCut = null; }); }
function playAround() { const v = $("video"), c = selCut; if (!c) return; stopAt = { t: c.end + 1.2, restore: skipCuts }; skipCuts = false; v.currentTime = Math.max(0, c.start - 1.2); v.play(); }

// ---------------- Wiedergabe + Live-Untertitel ----------------
let lastCapKey = "", lastWord = -1;
function tick() {
  const video = $("video");
  if (plan && $("editor").classList.contains("on")) {
    const t = video.currentTime;
    if (!video.paused) {
      if (stopAt && t >= stopAt.t) { video.pause(); skipCuts = stopAt.restore; stopAt = null; }
      else if (skipCuts) { const c = cutAt(t + 0.01); if (c) video.currentTime = c.end; }
      if (t > view.start + view.span * 0.92) { view.start = t - view.span * 0.1; clampView(); }
    }
    $("time").textContent = `${fmt(t)} / ${fmt(plan.duration)}`;
    updateCaption(t); updateGfx(t); highlightWord(t); draw();
  }
  requestAnimationFrame(tick);
}
function updateCaption(t) {
  const box = $("capbox");
  const ch = caps && plan.style?.captions !== false && !cutAt(t) ? caps.chunks.find((c) => t >= c.start && t < c.end) : null;
  let hl = -1; if (ch) ch.words.forEach((w, i) => { if (w.start <= t + 0.02) hl = i; });
  const key = ch ? ch.start + ":" + hl : "";
  if (key === lastCapKey) return;
  lastCapKey = key;
  box.style.visibility = ch ? "visible" : "hidden";
  if (ch) box.innerHTML = capWords(capStyle(), ch.words.map((w) => w.w), capStyle().highlight.toLowerCase() === capStyle().color.toLowerCase() ? -1 : hl);
}
function highlightWord(t) {
  const i = words.findIndex((w) => t >= w.start && t < w.end);
  if (i === lastWord) return;
  $("transcript").querySelector(".now")?.classList.remove("now");
  if (i >= 0) { const el = $("transcript").querySelector(`[data-i="${i}"]`); el?.classList.add("now"); if (!$("video").paused) el?.scrollIntoView({ block: "nearest" }); }
  lastWord = i;
}

// ---------------- Rendern ----------------
async function render(quality) {
  const open = (plan.graphics || []).filter((g) => g.status === "vorschlag").length;
  if (quality === "final" && open && !confirm(`${open} Grafik-Vorschläge sind noch nicht angenommen. Trotzdem mitrendern? (Abgelehnte werden nie gerendert.)`)) return;
  await fetch(`/api/projects/${P}/render`, { method: "POST", body: JSON.stringify({ quality }) });
  $("renderDraft").disabled = $("renderFinal").disabled = true; setStatus("Rendern läuft …");
  const poll = setInterval(async () => {
    const s = await (await fetch(`/api/projects/${P}/render`)).json();
    const prog = s.log?.match(/time=(\d+:\d+:[\d.]+)/g)?.pop();
    if (s.status === "läuft") return setStatus("Rendern … " + (prog ? prog.slice(5, 13) : ""));
    clearInterval(poll); $("renderDraft").disabled = $("renderFinal").disabled = false;
    if (s.status === "fertig") $("status").innerHTML = `✓ <a href="/files/${P}/rohschnitt_${quality}.mp4" target="_blank" style="color:var(--accent-hi)">${quality === "draft" ? "Entwurf" : "Finales Video"} öffnen</a>`;
    else setStatus("Render-Fehler: " + (s.log || "").slice(-200));
  }, 1000);
}

// ---------------- Claude fragen ----------------
async function ask() {
  const text = $("askInput").value.trim(); if (!text) return;
  $("askInput").value = ""; $("answer").hidden = false; $("answer").textContent = "Claude arbeitet an: „" + text + "“ …";
  const r = await fetch(`/api/projects/${P}/ask`, { method: "POST", body: JSON.stringify({ text }) });
  if (!r.ok) { $("answer").textContent = "Fehler: " + (await r.text()); return; }
  const poll = setInterval(async () => {
    const s = await (await fetch(`/api/projects/${P}/ask`)).json();
    if (s.status === "läuft") return;
    clearInterval(poll);
    $("answer").textContent = s.status === "fertig" ? (s.answer || "Erledigt.") : "Fehler: " + (s.log || "").slice(-300);
    pollPlan();
  }, 1500);
}


// ---------------- Grafiken ----------------
let selGfx = null, lastGfxKey = "", gfxJobPoll = null;
const gfxList = () => (plan.graphics = plan.graphics || []);
function keepRangesJS() {
  const cs = plan.cuts.filter((c) => c.active).slice().sort((a, b) => a.start - b.start);
  const keep = []; let pos = 0;
  for (const c of cs) { if (c.start > pos + 0.02) keep.push([pos, c.start]); pos = Math.max(pos, c.end); }
  if (plan.duration > pos + 0.02) keep.push([pos, plan.duration]);
  return keep;
}
function outTime(t) { let acc = 0; for (const [a, b] of keepRangesJS()) { if (t < a) return acc; if (t <= b) return acc + t - a; acc += b - a; } return acc; }
function theme() {
  const c = capStyle();
  return { font: ["SpaceMono-Bold.ttf", "SpecialElite-Regular.ttf"].includes(c.file) ? "Poppins-ExtraBold.ttf" : c.file,
    accent: c.highlight.toUpperCase() !== "#FFFFFF" ? c.highlight : "#8B5CF6" };
}
const gfxActiveAt = (t) => gfxList().filter((g) => g.status !== "abgelehnt" && g.type !== "zoom" && t >= g.start && t < g.end);
const zoomAt = (t) => gfxList().find((g) => g.status !== "abgelehnt" && g.type === "zoom" && t >= g.start && t < g.end);

function updateGfx(t) {
  const act = cutAt(t) ? [] : gfxActiveAt(t), z = cutAt(t) ? null : zoomAt(t);
  $("video").style.transform = z ? `scale(${z.params?.scale || 1.18})` : "";
  const key = act.map((g) => g.id + (g.id === selGfx ? "*" : "")).join(",") + "|" + $("phone").clientWidth;
  if (key === lastGfxKey) return;
  lastGfxKey = key;
  const cv = $("gfxcanvas"), th = theme();
  cv.style.transform = `scale(${$("phone").clientWidth / 1080})`;
  cv.innerHTML = act.map((g) => `<div class="g in-${g.anim || "pop"} ${g.id === selGfx ? "sel" : ""} ${g.status === "vorschlag" ? "pending" : ""}">${gfxHTML(g, th, `/files/${P}/`)}</div>`).join("");
}

function renderGallery() {
  const list = gfxList().slice().sort((a, b) => a.start - b.start), th = theme();
  const open = list.filter((g) => g.status === "vorschlag").length;
  $("gfxStatus").textContent = list.length ? `${list.length} · ${open} offen` : "";
  $("gallery").innerHTML = list.length ? list.map((g) => {
    const T = GFX_TYPES[g.type] || { name: g.type, icon: "?" };
    const inCut = !!cutAt((g.start + g.end) / 2);
    const ft = g.start + Math.min(0.6, (g.end - g.start) / 2);
    const visual = g.type === "zoom"
      ? `<img src="/api/projects/${P}/frame?t=${ft.toFixed(1)}" style="transform:scale(${g.params?.scale || 1.18});transform-origin:50% 35%" alt=""><div class="zoombadge">Zoom ${Math.round((g.params?.scale || 1.18) * 100)} %</div>`
      : `<img src="/api/projects/${P}/frame?t=${ft.toFixed(1)}" alt=""><div class="gfxcanvas">${gfxHTML(g, th, `/files/${P}/`)}</div>`;
    return `<div class="gcard ${g.id === selGfx ? "sel" : ""} ${g.status === "abgelehnt" ? "rejected" : ""}" onclick="selectGfx('${g.id}')">
      <div class="gthumb">${visual}</div>
      <div class="gi"><b>${T.name}<span class="st-badge st-${g.status}">${g.status}</span></b>
        <div class="tm">${fmt(g.start)} – ${fmt(g.end)}${inCut ? " · ⚠︎ im Schnitt" : ` · im Video ${fmt(outTime(g.start))}`}</div></div>
      <div class="acts" onclick="event.stopPropagation()">${g.status === "abgelehnt"
        ? `<button onclick="setGfxStatus('${g.id}','vorschlag')">Wiederherstellen</button>`
        : `${g.status !== "angenommen" ? `<button class="btn-accent" onclick="setGfxStatus('${g.id}','angenommen')">Annehmen</button>` : ""}<button onclick="setGfxStatus('${g.id}','abgelehnt')">Ablehnen</button>`}</div>
    </div>`;
  }).join("") : `<div class="muted" style="grid-column:1/-1">Noch keine Grafiken. Lass Claude welche vorschlagen oder füge selbst eine hinzu. Sie erscheinen dann hier, in der Timeline-Spur „Grafiken“ und live im Video.</div>`;
  requestAnimationFrame(() => document.querySelectorAll(".gthumb .gfxcanvas").forEach((c) => (c.style.transform = `scale(${c.parentElement.clientWidth / 1080})`)));
}
function setGfxStatus(id, st) { const g = gfxList().find((x) => x.id === id); change(() => (g.status = st)); }
function selectGfx(id, seek = true) {
  selGfx = id; selCut = null; lastGfxKey = "";
  const g = gfxList().find((x) => x.id === id);
  if (seek && g) { $("video").currentTime = g.start + 0.05; ensureVisible(g.start); }
  document.querySelector('[data-tab="t-gfx"]').click();
  renderGallery(); renderGfxTab(); draw();
}
function addGfx(type) {
  $("gfxAddMenu").hidden = true;
  const t = $("video").currentTime, ids = new Set(gfxList().map((g) => g.id));
  let i = gfxList().length + 1; while (ids.has("g" + i)) i++;
  const g = { id: "g" + i, type, start: +t.toFixed(2), end: +Math.min(plan.duration, t + (type === "zoom" ? 2 : 2.5)).toFixed(2),
    params: JSON.parse(JSON.stringify(GFX_TYPES[type].defaults)), status: "angenommen", anim: "pop", note: "Von dir hinzugefügt" };
  change(() => gfxList().push(g)); selectGfx(g.id, false);
}
function editGfx(fn, full = false) {
  const g = gfxList().find((x) => x.id === selGfx); if (!g) return;
  pushUndo(); fn(g); lastGfxKey = ""; saveSoon(); renderGallery(); draw();
  if (full) renderGfxTab();
}
function gfxField(label, key, val, kind = "text") {
  if (kind === "range") { const [mn, mx, st] = val.range; return `<div class="ctl"><label>${label} <span>${val.v}</span></label><input type="range" min="${mn}" max="${mx}" step="${st}" value="${val.v}" oninput="editGfx(g=>g.params['${key}']=+this.value);this.previousElementSibling.lastElementChild.textContent=this.value"></div>`; }
  if (kind === "area") return `<div class="field"><label>${label}</label><textarea oninput="editGfx(g=>g.params['${key}']=this.value.split('\\n').filter(Boolean))">${esc((val || []).join("\n"))}</textarea></div>`;
  if (kind === "color") return `<div class="field"><label>${label}</label><input type="color" value="${val || theme().accent}" oninput="editGfx(g=>g.params['${key}']=this.value)"></div>`;
  return `<div class="field"><label>${label}</label><input type="text" value="${esc(val ?? "")}" oninput="editGfx(g=>g.params['${key}']=this.value)"></div>`;
}
function renderGfxTab() {
  const g = gfxList().find((x) => x.id === selGfx);
  if (!g) { $("t-gfx").innerHTML = `<div class="muted">Wähle eine Grafik in der Galerie oder in der Timeline-Spur „Grafiken“ – oder füge über „＋ Grafik“ eine an der aktuellen Stelle hinzu.</div>`; return; }
  const T = GFX_TYPES[g.type], p = { ...T.defaults, ...(g.params || {}) };
  const F = {
    keyword: () => gfxField("Text", "text", p.text) + gfxField("Farbe", "color", p.color, "color") + gfxField("Größe", "size", { v: p.size, range: [60, 260, 2] }, "range") + gfxField("Höhe (%)", "y", { v: p.y, range: [8, 80, 1] }, "range"),
    callout: () => gfxField("Emoji", "emoji", p.emoji) + gfxField("Text", "text", p.text) + gfxField("Höhe (%)", "y", { v: p.y, range: [8, 80, 1] }, "range"),
    title: () => gfxField("Überschrift", "text", p.text) + gfxField("Unterzeile", "sub", p.sub) + gfxField("Farbe", "color", p.color, "color") + gfxField("Höhe (%)", "y", { v: p.y, range: [8, 80, 1] }, "range"),
    compare: () => gfxField("Links", "left", p.left) + gfxField("Rechts", "right", p.right) + gfxField("Höhe (%)", "y", { v: p.y, range: [8, 80, 1] }, "range"),
    list: () => gfxField("Titel", "title", p.title) + gfxField("Punkte (einer pro Zeile)", "items", p.items, "area") + gfxField("Höhe (%)", "y", { v: p.y, range: [8, 80, 1] }, "range"),
    emoji: () => gfxField("Emoji", "emoji", p.emoji) + gfxField("Größe", "size", { v: p.size, range: [80, 400, 4] }, "range") + gfxField("Links ↔ rechts (%)", "x", { v: p.x, range: [5, 95, 1] }, "range") + gfxField("Höhe (%)", "y", { v: p.y, range: [5, 90, 1] }, "range"),
    image: () => `<div class="field"><label>Bild</label><input type="file" accept="image/*" onchange="uploadGfxImage(this.files[0])"></div>` + gfxField("Bildunterschrift", "caption", p.caption) + gfxField("Breite", "w", { v: p.w, range: [300, 1000, 10] }, "range") + gfxField("Höhe (%)", "y", { v: p.y, range: [5, 80, 1] }, "range"),
    zoom: () => gfxField("Vergrößerung", "scale", { v: p.scale, range: [1.05, 1.5, 0.01] }, "range"),
  };
  $("t-gfx").innerHTML = `
    <div class="group-h"><h3>${T.name}</h3><span class="st-badge st-${g.status}">${g.status}</span></div>
    ${g.note ? `<div class="muted" style="margin:-4px 0 12px;font-size:12px">✦ ${esc(g.note)}</div>` : ""}
    ${F[g.type]()}
    <h3 style="margin-top:6px">Zeitpunkt (im Original)</h3>
    <div class="row2 field"><div><label>Start (s)</label><input type="number" step="0.1" value="${g.start}" onchange="editGfx(g=>g.start=+this.value,true)"></div>
      <div><label>Ende (s)</label><input type="number" step="0.1" value="${g.end}" onchange="editGfx(g=>g.end=+this.value,true)"></div></div>
    <div class="row2 field"><button onclick="editGfx(g=>{const d=g.end-g.start;g.start=+$('video').currentTime.toFixed(2);g.end=+(g.start+d).toFixed(2)},true)">Hierhin verschieben</button><button onclick="editGfx(g=>g.end=Math.max(g.start+0.2,+$('video').currentTime.toFixed(2)),true)">Ende = Playhead</button></div>
    <div class="muted" style="font-size:12px;margin-bottom:12px">Im fertigen Video: ${fmt(outTime(g.start))} – ${fmt(outTime(g.end))}</div>
    ${g.type !== "zoom" ? `<div class="opt"><div class="t"><div>Animation</div></div><select onchange="editGfx(g=>g.anim=this.value)">${[["pop", "Pop"], ["fade", "Einblenden"], ["slide", "Von unten"]].map(([v, n]) => `<option value="${v}" ${g.anim === v ? "selected" : ""}>${n}</option>`).join("")}</select></div>` : ""}
    <div class="acts" style="display:flex;gap:6px;margin-top:12px">
      ${g.status !== "angenommen" ? `<button class="btn-accent" onclick="setGfxStatus('${g.id}','angenommen')">Annehmen</button>` : ""}
      ${g.status !== "abgelehnt" ? `<button onclick="setGfxStatus('${g.id}','abgelehnt')">Ablehnen</button>` : ""}
      <button onclick="previewGfx()">▶ Anschauen</button>
      <button class="btn-ghost" onclick="change(()=>{plan.graphics=gfxList().filter(x=>x.id!=='${g.id}')});selGfx=null;renderGfxTab()">Löschen</button></div>
    <div class="ask" style="display:flex;gap:6px;margin-top:14px"><input type="text" id="gfxAsk" style="flex:1" placeholder="Per Text ändern … z. B. „rot und weiter oben“"><button onclick="askGfx()">↵</button></div>`;
}
function previewGfx() { const g = gfxList().find((x) => x.id === selGfx); if (!g) return; const v = $("video"); stopAt = { t: g.end + 0.5, restore: skipCuts }; skipCuts = false; v.currentTime = Math.max(0, g.start - 0.8); v.play(); }
function dragGfx(t) {
  const d = t - drag.t0, g = drag.g; drag.moved = true;
  if (drag.type === "gmove") { const len = drag.e0 - drag.s0; g.start = +Math.max(0, Math.min(plan.duration - len, drag.s0 + d)).toFixed(2); g.end = +(g.start + len).toFixed(2); }
  else if (drag.type === "gstart") g.start = +Math.min(g.end - 0.2, Math.max(0, drag.s0 + d)).toFixed(2);
  else g.end = +Math.max(g.start + 0.2, Math.min(plan.duration, drag.e0 + d)).toFixed(2);
  $("video").currentTime = drag.type === "gend" ? g.end : g.start; lastGfxKey = ""; draw();
}
function hitGfx(x, y) {
  const top = ROW.ruler + ROW.words + ROW.caps;
  if (y < top || y > top + ROW.gfx || !plan) return null;
  const t = x2t(x), tol = (EDGE_PX / canvas.clientWidth) * view.span;
  for (const g of gfxList().filter((g) => g.status !== "abgelehnt")) {
    if (Math.abs(t - g.start) < tol) return { g, mode: "start" };
    if (Math.abs(t - g.end) < tol) return { g, mode: "end" };
    if (t > g.start && t < g.end) return { g, mode: "move" };
  }
  return null;
}
function drawGfxTrack(top, W) {
  ctx.font = "10.5px Inter, sans-serif"; ctx.textBaseline = "middle";
  for (const g of gfxList()) {
    if (g.status === "abgelehnt") continue;
    const x1 = t2x(g.start), x2 = t2x(g.end); if (x2 < 0 || x1 > W) continue;
    const col = g.type === "zoom" ? css("--unklar") : css("--accent");
    ctx.fillStyle = col + (g.status === "angenommen" ? "cc" : "44"); ctx.fillRect(x1, top + 3, Math.max(2, x2 - x1), ROW.gfx - 6);
    if (g.status === "vorschlag") { ctx.setLineDash([3, 2]); ctx.strokeStyle = col; ctx.strokeRect(x1 + .5, top + 3.5, x2 - x1 - 1, ROW.gfx - 7); ctx.setLineDash([]); }
    if (g.id === selGfx) { ctx.strokeStyle = "#fff"; ctx.lineWidth = 2; ctx.strokeRect(x1, top + 2, x2 - x1, ROW.gfx - 4); ctx.lineWidth = 1; }
    if (x2 - x1 > 30) { const p = g.params || {}; const label = (GFX_TYPES[g.type]?.name || g.type) + (p.text ? ": " + p.text : p.left ? `: ${p.left} → ${p.right}` : p.title ? ": " + p.title : "");
      ctx.save(); ctx.beginPath(); ctx.rect(x1, top, x2 - x1 - 2, ROW.gfx); ctx.clip(); ctx.fillStyle = "#fff"; ctx.fillText(label, x1 + 5, top + ROW.gfx / 2); ctx.restore(); }
  }
}
async function uploadGfxImage(file) {
  if (!file) return;
  const r = await (await fetch(`/api/projects/${P}/image?name=${encodeURIComponent(file.name)}`, { method: "POST", body: file })).json();
  editGfx((g) => (g.params.src = r.src), true);
}
async function suggestGfx() {
  if ((plan.settings?.intensity ?? 2) === 0 && !confirm("Edit-Stärke steht auf 1 (Minimal = keine Grafiken). Trotzdem Vorschläge holen?")) return;
  const r = await fetch(`/api/projects/${P}/graphics`, { method: "POST" });
  if (!r.ok && r.status !== 409) return;
  watchGfxJob();
}
function watchGfxJob() {
  clearInterval(gfxJobPoll);
  $("gfxSuggest").disabled = true; $("gfxStatus").textContent = "✦ Claude plant Grafiken …";
  gfxJobPoll = setInterval(async () => {
    const s = await (await fetch(`/api/projects/${P}/graphics`)).json();
    if (s.status === "läuft") return;
    clearInterval(gfxJobPoll); $("gfxSuggest").disabled = false;
    await pollPlan(); renderGallery();
    $("answer").hidden = false; $("answer").textContent = s.status === "fertig" ? "✦ " + (s.answer || "Grafiken vorgeschlagen.") : "Fehler beim Planen: " + (s.log || "").slice(-300);
  }, 2000);
}
function askGfx() {
  const txt = $("gfxAsk").value.trim(); if (!txt) return;
  const g = gfxList().find((x) => x.id === selGfx);
  $("askInput").value = `Ändere Grafik ${g.id} (${GFX_TYPES[g.type].name}, ${g.start}–${g.end} s): ${txt}. Nutze plan_edit.py gfx set.`;
  ask();
}
function setupGfx() {
  $("gfxAddMenu").innerHTML = Object.entries(GFX_TYPES).map(([k, t]) => `<div onclick="addGfx('${k}')"><i>${t.icon}</i><div>${t.name}<span>${t.desc}</span></div></div>`).join("");
  $("gfxAddBtn").onclick = (e) => { e.stopPropagation(); $("gfxAddMenu").hidden = !$("gfxAddMenu").hidden; };
  document.addEventListener("click", () => ($("gfxAddMenu").hidden = true));
  $("gfxSuggest").onclick = suggestGfx;
  window.addEventListener("resize", () => { lastGfxKey = ""; renderGallery(); });
}

setupGfx();
boot();
