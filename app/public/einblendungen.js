// Einblendungs-Seite: Video mit Live-Vorschau der S/W-Einblendungen, Liste, Chat mit Claude, Zeitleiste in Ergebniszeit.
// Jede Änderung geht als Operation (gfxStatus / gfxSet) an den Server (POST …/ops), wie auf der Schnitt-Seite.
import { applyOps, createOpQueue, inverseOps, keepRanges, keptDuration, lautheitModus, tonZeile } from "./schnitt-core.mjs";
import { ergebnisZeit, luecken, platzFuer, sichtbar, veraenderungen } from "./ein-core.mjs";
import { TYPEN, VORLAGEN_CSS, setzeZeit, vorlageHTML } from "./ein-vorlagen.mjs";

const $ = (id) => document.getElementById(id);
const fmt = (s) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, "0")}`;
const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const EDGE_PX = 7, POLL_MS = 2000, MIN_DAUER = 0.5;
const UNGESPEICHERT = "Es gibt noch ungespeicherte Änderungen (Server nicht erreichbar). Wenn du jetzt wechselst, gehen sie verloren. Trotzdem wechseln?";
const STATUS = { vorschlag: "Vorschlag", angenommen: "angenommen", abgelehnt: "abgelehnt" };
const api = (was, extra = {}) => fetch(`/api/projects/${encodeURIComponent(P)}/${was}`, extra);

const P = decodeURIComponent(location.hash.slice(1));
let lastHash = location.hash, wechselBestaetigt = false;
window.addEventListener("hashchange", () => {
  if (queue.pending && !wechselBestaetigt && !confirm(UNGESPEICHERT)) { history.replaceState(null, "", lastHash); return; }
  location.reload();
});
window.addEventListener("beforeunload", (e) => { if (queue.pending) { e.preventDefault(); e.returnValue = ""; } });

let plan = null, rms = [], bewegung = [], gesicht = { x: 0, y: 0, w: 0, h: 0 };
let view = { start: 0, span: 30 }, selId = null, drag = null, keep = [], ergDauer = 0, zeiten = [], lueckenListe = [];
let chat = { nachrichten: [], laeuft: false }, planStatus = { status: "nie", laeuft: false }, planFragen = false;
const undo = [], redo = [];
const dateiOk = new Map(); // Sammlungs-Hash → true/false (Datei vorhanden?)
const video = $("video"), canvas = $("tl"), ctx = canvas.getContext("2d");
let skippedSeitLadung = 0;

const queue = createOpQueue(async (ops) => {
  const r = await api("ops", { method: "POST", body: JSON.stringify({ ops }) });
  if (!r.ok) throw new Error(await r.text());
  const res = await r.json();
  skippedSeitLadung += res.skipped.length;
  return res.plan;
}, (state, serverPlan) => {
  const el = $("status");
  el.className = "status " + (state === "fehler" || skippedSeitLadung ? "fehler" : state === "gespeichert" ? "ok" : "");
  el.textContent = state === "fehler" ? "nicht gespeichert – versuche erneut" : state === "speichert" ? "speichert…"
    : `gespeichert ${new Date().toLocaleTimeString("de-DE")}` + (skippedSeitLadung ? ` · ${skippedSeitLadung} Änderung(en) nicht übernommen – der Plan wurde inzwischen geändert, bitte prüfen` : "");
  if (state === "gespeichert" && serverPlan && !drag) { plan = serverPlan; renderAll(); }
}, 2000);

// ---------- Hilfen ----------
const swListe = () => (plan?.graphics || []).filter((g) => g.stil === "sw").sort((a, b) => a.start - b.start);
const selG = () => swListe().find((g) => g.id === selId) || null;
const vollbildArt = (g) => g.type === "broll" || (g.type === "bild" && !g.params?.karte);
// Originalzeit ↔ Ergebniszeit (Schnitte entfernt). ergKlemme: Zeit in einem Schnitt → Stelle, an der es weitergeht.
function ergKlemme(t) { let off = 0; for (const [a, b] of keep) { if (t < a) return off; if (t <= b) return off + t - a; off += b - a; } return off; }
function origZeit(r) { let off = 0; for (const [a, b] of keep) { if (r <= off + b - a) return a + Math.max(0, r - off); off += b - a; } return keep.length ? keep.at(-1)[1] : r; }

function kurz(g) {
  const p = g.params || {};
  const teile = { schlagwort: [p.text, p.unter], zahl: [p.wert, p.einheit], checkliste: [p.titel, (p.punkte || []).join(", ")], liste: [p.titel, (p.punkte || []).join(", ")],
    callout: [p.text], vergleich: [p.links, "↔", p.rechts], icon: [p.text || p.name], pfeil: [p.text], bild: [p.text], broll: [] }[g.type] || [];
  const s = teile.filter((x) => x !== undefined && x !== "").join(" · ");
  return s || (g.datei ? `Sammlung ${g.datei.slice(0, 6)}` : "");
}

// ---------- Änderungen ----------
function apply(ops, inv = inverseOps(plan, ops), { record = true } = {}) {
  const r = applyOps(plan, ops);
  if (!r.applied) return false;
  plan = r.plan;
  if (record) { undo.push({ ops, inv }); redo.length = 0; }
  queue.push(ops);
  renderAll();
  return true;
}
function undoStep(back) {
  const from = back ? undo : redo, to = back ? redo : undo, step = from.pop();
  if (!step) return;
  const ops = back ? step.inv : step.ops;
  if (apply(ops, inverseOps(plan, ops), { record: false })) to.push(step);
}
const setStatus = (g, status) => apply([{ op: "gfxStatus", id: g.id, status: g.status === status ? "vorschlag" : status }]);

// ---------- Laden ----------
async function boot() {
  const projects = (await (await fetch("/api/projects")).json()).filter((p) => p.hasPlan);
  $("projekt").innerHTML = projects.map((p) => `<option value="${esc(p.name)}" ${p.name === P ? "selected" : ""}>${p.reviewDone ? "✓ " : ""}${esc(p.name)}</option>`).join("");
  $("projekt").onchange = (e) => {
    if (queue.pending && !confirm(UNGESPEICHERT)) { e.target.value = P; return; }
    wechselBestaetigt = true;
    location.hash = encodeURIComponent(e.target.value);
  };
  if (!P) { if (projects[0]) { location.hash = encodeURIComponent(projects[0].name); location.reload(); } else meldung("Noch kein vorbereitetes Video."); return; }
  $("zuSchnitt").href = "schnitt.html#" + encodeURIComponent(P);
  const r = await api("schnitt");
  if (!r.ok) return meldung(`Für „${P}“ gibt es noch keinen Schnittplan.`);
  plan = await r.json();
  document.head.insertAdjacentHTML("beforeend", `<style>${VORLAGEN_CSS}</style>`);
  $("status").textContent = "lädt …"; // Bildanalyse wird bei älteren Videos beim ersten Öffnen berechnet (dauert etwas)
  const [si, ba] = await Promise.all([
    fetch(`/files/${encodeURIComponent(P)}/silence.json`).then((x) => (x.ok ? x.json() : { rms_db: [] })),
    api("bildanalyse").then((x) => (x.ok ? x.json() : {})),
  ]);
  rms = si.rms_db || []; bewegung = ba.bewegung || []; if (ba.gesicht) gesicht = ba.gesicht;
  video.src = `/files/${encodeURIComponent(P)}/proxy.mp4`;
  view = { start: 0, span: 30 };
  setupEvents();
  renderAll();
  view.span = Math.min(ergDauer || plan.duration, 30);
  setInterval(poll, POLL_MS);
  requestAnimationFrame(tick);
  await ladeChat();
  await erstePlanung();
}
function meldung(t) { $("meldung").textContent = t; $("meldung").hidden = false; }

// Erstes Öffnen ohne Einblendungen: Claude plant automatisch (vorher Rückfrage, wenn der Schnitt noch nicht fertig geprüft ist)
async function erstePlanung() {
  planStatus = await (await api("planen")).json();
  if (planStatus.laeuft) return;
  if (swListe().length || planStatus.status !== "nie") return;
  if (!plan.reviewDone && !confirm("Der Schnitt ist noch nicht als fertig markiert. Einblendungen trotzdem jetzt planen lassen? Spätere Schnitt-Änderungen verschieben die Zeiten.")) {
    $("liste").innerHTML = `<div class="leer">Noch keine Einblendungen. Mit „Neu planen“ startest du die Planung.</div>`;
    return;
  }
  await planen(false);
}
async function planen(neu) {
  const r = await api("planen", { method: "POST", body: JSON.stringify({ neu }) });
  if (r.status === 409) meldung("Claude arbeitet noch – bitte kurz warten.");
  planStatus = { status: "läuft", laeuft: true };
  renderListe(); renderStatus();
}

// Änderungen von Claude (Planen, Chat) und anderer Fenster übernehmen
async function poll() {
  if (drag) return;
  const [pl, ch] = await Promise.all([api("planen").then((x) => x.json()).catch(() => null), api("chat").then((x) => x.json()).catch(() => null)]);
  let reload = false;
  if (pl) { if (planStatus.laeuft && !pl.laeuft) reload = true; if (pl.status === "fehler") meldung("Planen fehlgeschlagen: " + (pl.antwort || "")); planStatus = pl; }
  if (ch) { if (chat.laeuft && !ch.laeuft) reload = true; chat = ch; renderChat(); }
  if (queue.pending) { renderStatus(); return; }
  const r = await api("schnitt").catch(() => null);
  if (r?.ok) {
    const disk = await r.json();
    if (reload || (disk.version || 0) > (plan.version || 0)) { plan = disk; renderAll(); }
  }
  renderStatus();
}
async function ladeChat() { chat = await (await api("chat")).json().catch(() => chat); renderChat(); }

// ---------- Anzeige ----------
function berechne() {
  keep = keepRanges(plan.duration, plan.cuts);
  ergDauer = keptDuration(plan.duration, plan.cuts);
  zeiten = veraenderungen({ keep, einblendungen: plan.graphics || [], bewegung });
  lueckenListe = luecken(zeiten, ergDauer);
}
function renderAll() {
  if (selId && !selG()) selId = null;
  berechne();
  $("laenge").textContent = `${fmt(plan.duration)} → ${fmt(ergDauer)}`;
  $("lautheit").value = lautheitModus(plan);
  renderListe(); renderStatus(); renderChat(); draw();
}
function renderStatus() {
  const offen = swListe().filter((g) => g.status === "vorschlag").length;
  $("offen").textContent = offen ? `${offen} ${offen === 1 ? "Vorschlag" : "Vorschläge"} noch offen` : "";
  const busy = planStatus.laeuft || chat.laeuft;
  $("plant").hidden = planStatus.status !== "läuft";
  $("neuPlanen").disabled = busy;
  $("chatText").disabled = busy; $("senden").disabled = busy;
}
function hinweise(g) {
  const h = [];
  if (!sichtbar(g, keep)) h.push("liegt im Schnitt");
  if ((vollbildArt(g) || (g.type === "bild" && g.params?.karte)) && (!g.datei || dateiOk.get(g.datei) === false)) h.push("Datei fehlt");
  if (!vollbildArt(g)) {
    const k = platzFuer(g, gesicht, plan.untertitel?.zonen).konflikt;
    if (k === "gesicht") h.push("überdeckt Gesicht"); else if (k === "untertitel") h.push("überdeckt Untertitel"); else if (k === "kein-platz") h.push("kein freier Platz");
  }
  return h;
}
function renderListe() {
  const liste = swListe();
  if (!liste.length) { if (planStatus.status !== "läuft") $("liste").innerHTML = `<div class="leer">Noch keine Einblendungen.</div>`; else $("liste").innerHTML = `<div class="leer">Claude plant …</div>`; return; }
  for (const g of liste) if (g.datei && !dateiOk.has(g.datei)) {
    dateiOk.set(g.datei, true);
    fetch(`/sammlung/${g.datei}/${g.type === "bild" ? "bild" : "proxy.mp4"}`, { method: "HEAD" }).then((r) => { if (!r.ok) { dateiOk.set(g.datei, false); renderListe(); } }).catch(() => {});
  }
  $("liste").innerHTML = liste.map((g) => {
    const s = sichtbar(g, keep), h = hinweise(g);
    return `<div class="eintrag ${g.status} ${g.id === selId ? "gewaehlt" : ""}" data-id="${esc(g.id)}">
      <span class="zeit">${s ? fmt(s.start) : "–"}</span>
      <span class="inhalt"><span class="art">${esc(TYPEN[g.type]?.name || g.type)}</span>${esc(kurz(g))} <span class="muted">· ${STATUS[g.status] || g.status}</span></span>
      <span class="knoepfe"><button data-act="angenommen" class="${g.status === "angenommen" ? "an" : ""}" aria-label="annehmen" title="Annehmen">✓</button><button data-act="abgelehnt" class="${g.status === "abgelehnt" ? "aus" : ""}" aria-label="ablehnen" title="Ablehnen">✕</button></span>
      ${g.note ? `<span class="grund">${esc(g.note)}</span>` : ""}
      ${h.length ? `<span class="hinweise">⚠ ${esc(h.join(" · "))}</span>` : ""}</div>`;
  }).join("");
}
function renderChat() {
  const v = $("verlauf"), unten = v.scrollTop + v.clientHeight >= v.scrollHeight - 30;
  v.innerHTML = (chat.nachrichten || []).map((m) => `<div class="msg ${m.von === "du" ? "du" : ""}">${esc(m.text)}</div>`).join("")
    + (chat.laeuft ? `<div class="msg denkt">Claude denkt …</div>` : "");
  if (unten) v.scrollTop = v.scrollHeight;
  const sel = selG();
  $("markiert").hidden = !sel;
  if (sel) $("markiert").textContent = `markiert: ${TYPEN[sel.type]?.name || sel.type} ${sel.id}`;
  renderStatus();
}

// ---------- Vorschau über dem Video ----------
const ebenen = new Map(); // id → { el, key }
function grafikEbene(g) {
  const platz = platzFuer(g, gesicht, plan.untertitel?.zonen);
  const key = JSON.stringify([g.type, g.params, g.datei, platz, plan.einStil]);
  let e = ebenen.get(g.id);
  if (!e || e.key !== key) {
    e?.el.remove();
    const el = document.createElement("div");
    el.style.cssText = "position:absolute;inset:0";
    el.innerHTML = vorlageHTML({ type: g.type, params: g.params || {}, datei: g.datei, start: g.start, end: g.end }, { base: "/sammlung/", platz, stil: plan.einStil });
    $("grafiken").append(el);
    e = { el, key }; ebenen.set(g.id, e);
  }
  return e.el;
}
function vorschau(t) {
  const sc = $("buehne").clientWidth / 1080;
  $("grafiken").style.transform = `scale(${sc})`;
  const live = new Set();
  let voll = null;
  for (const g of swListe()) {
    if (g.status === "abgelehnt" || t < g.start || t >= g.end) continue;
    if (vollbildArt(g)) { if (g.datei && dateiOk.get(g.datei) !== false) voll = g; continue; }
    live.add(g.id);
    setzeZeit(grafikEbene(g), t - g.start);
  }
  for (const [id, e] of ebenen) e.el.style.display = live.has(id) ? "" : "none";
  vollbildZeigen(voll, t);
}
function vollbildZeigen(g, t) {
  const box = $("vollbild"), bv = $("bvideo"), bb = $("bbild");
  box.hidden = !g;
  if (!g) { if (!bv.paused) bv.pause(); return; }
  if (g.type === "broll") {
    bv.hidden = false; bb.hidden = true;
    const url = `/sammlung/${g.datei}/proxy.mp4`;
    if (!bv.src.endsWith(url)) bv.src = url;
    const soll = (g.clipStart || 0) + (t - g.start);
    if (Math.abs(bv.currentTime - soll) > 0.3 || video.paused) bv.currentTime = soll;
    if (!video.paused && bv.paused) bv.play().catch(() => {}); else if (video.paused && !bv.paused) bv.pause();
  } else {
    bv.hidden = true; bb.hidden = false;
    const url = `/sammlung/${g.datei}/bild`;
    if (!bb.src.endsWith(url)) bb.src = url;
  }
}

// ---------- Zeitleiste (Ergebniszeit) ----------
const x2t = (x) => view.start + (x / canvas.clientWidth) * view.span;
const t2x = (t) => ((t - view.start) / view.span) * canvas.clientWidth;
const RULER = 18, WAVE_H = 44, SPUR_Y = RULER + WAVE_H + 8, SPUR_H = 36, ZONE_Y = SPUR_Y + SPUR_H + 4, ZONE_H = 8;
function balken(g) {
  const s = drag?.id === g.id ? drag.vorschau : sichtbar(g, keep);
  return s ? { x1: t2x(s.start), x2: t2x(s.end), s } : null;
}
function draw() {
  const dpr = devicePixelRatio || 1, W = canvas.clientWidth, H = canvas.clientHeight;
  if (!W || !plan) return;
  if (canvas.width !== W * dpr || canvas.height !== H * dpr) { canvas.width = W * dpr; canvas.height = H * dpr; }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, W, H);
  ctx.font = "10px system-ui"; ctx.fillStyle = css("--muted");
  const step = [0.5, 1, 2, 5, 10, 15, 30, 60].find((s) => (s / view.span) * W > 70) || 120;
  for (let t = Math.ceil(view.start / step) * step; t < view.start + view.span; t += step) {
    const x = t2x(t); ctx.fillRect(x, 12, 1, 6); ctx.fillText(fmt(t).replace(/\.0$/, ""), x + 3, 10);
  }
  // Tonspur (Ergebniszeit → Originalzeit)
  const mid = RULER + 4 + WAVE_H / 2;
  ctx.fillStyle = "#3b6ea8";
  for (let x = 0; x < W; x++) {
    const a = Math.floor(origZeit(x2t(x)) / 0.01), b = Math.max(a + 1, Math.floor(origZeit(x2t(x + 1)) / 0.01));
    let mx = -100; for (let i = a; i < b && i < rms.length; i++) if (rms[i] > mx) mx = rms[i];
    const amp = Math.max(0, Math.min(1, (mx + 60) / 55)) * (WAVE_H / 2);
    ctx.fillRect(x, mid - amp, 1, amp * 2 || 1);
  }
  // Einblendungen
  ctx.fillStyle = css("--panel2"); ctx.fillRect(0, SPUR_Y, W, SPUR_H);
  for (const g of swListe()) {
    const b = balken(g); if (!b || b.x2 < 0 || b.x1 > W) continue;
    const w = Math.max(2, b.x2 - b.x1), farbe = g.status === "abgelehnt" ? "#6b6f7d" : g.status === "angenommen" ? css("--ok") : css("--manual");
    ctx.fillStyle = farbe + (g.status === "vorschlag" ? "66" : "cc"); ctx.fillRect(b.x1, SPUR_Y + 2, w, SPUR_H - 4);
    if (g.status === "vorschlag") { ctx.setLineDash([4, 3]); ctx.strokeStyle = farbe; ctx.strokeRect(b.x1 + .5, SPUR_Y + 2.5, w - 1, SPUR_H - 5); ctx.setLineDash([]); }
    if (g.id === selId) { ctx.strokeStyle = "#fff"; ctx.lineWidth = 2; ctx.strokeRect(b.x1, SPUR_Y + 2, w, SPUR_H - 4); ctx.lineWidth = 1; }
    ctx.save(); ctx.beginPath(); ctx.rect(b.x1, SPUR_Y, w, SPUR_H); ctx.clip();
    ctx.fillStyle = "#fff"; ctx.fillText(TYPEN[g.type]?.name || g.type, b.x1 + 4, SPUR_Y + 14); ctx.fillStyle = "#ffffffb0"; ctx.fillText(kurz(g), b.x1 + 4, SPUR_Y + 28); ctx.restore();
  }
  // Untertitel-Zonen (oben/unten) als schmaler Streifen
  for (const z of plan.untertitel?.zonen || [{ start: 0, end: plan.duration, pos: "unten" }]) {
    const x1 = t2x(ergKlemme(z.start)), x2 = t2x(ergKlemme(z.end));
    if (x2 <= x1) continue;
    ctx.fillStyle = z.pos === "oben" ? "#f0a33a" : "#8b8b9a"; ctx.fillRect(x1, ZONE_Y, x2 - x1, ZONE_H);
    if (x2 - x1 > 50) { ctx.fillStyle = "#000"; ctx.fillText("Untertitel " + z.pos, x1 + 3, ZONE_Y + 7); }
  }
  // Lücken > 2 s: rot gestreift mit Dauer
  for (const l of lueckenListe) {
    const x1 = t2x(l.start), x2 = t2x(l.end); if (x2 < 0 || x1 > W) continue;
    const y = RULER + 2, h = ZONE_Y + ZONE_H - y;
    ctx.save(); ctx.beginPath(); ctx.rect(x1, y, x2 - x1, h); ctx.clip();
    ctx.fillStyle = css("--badtake") + "22"; ctx.fillRect(x1, y, x2 - x1, h);
    ctx.strokeStyle = css("--badtake") + "aa"; ctx.lineWidth = 2;
    for (let i = x1 - h; i < x2; i += 12) { ctx.beginPath(); ctx.moveTo(i, y + h); ctx.lineTo(i + h, y); ctx.stroke(); }
    ctx.restore(); ctx.lineWidth = 1;
    ctx.fillStyle = css("--badtake"); ctx.fillText(`${l.dauer.toFixed(1)} s`, Math.max(x1, 0) + 4, ZONE_Y + ZONE_H + 12);
  }
  const t = ergKlemme(video.currentTime || 0);
  ctx.fillStyle = "#ffd84a"; ctx.fillRect(t2x(t) - 1, 0, 2, H);
}

// ---------- Wiedergabe ----------
function tick() {
  const t = video.currentTime;
  if (!video.paused) {
    const c = plan.cuts.find((x) => x.active && t >= x.start && t < x.end - 0.01);
    if (c) {
      const next = keepRanges(plan.duration, plan.cuts).find(([a]) => a >= c.end - 0.001);
      if (next) video.currentTime = next[0]; else video.pause();
    }
    const r = ergKlemme(t);
    if (r > view.start + view.span * 0.92 || r < view.start) view.start = Math.max(0, Math.min(ergDauer - view.span, r - view.span * 0.1));
  }
  $("zeit").textContent = `${fmt(ergKlemme(t))} / ${fmt(ergDauer)}`;
  $("play").textContent = video.paused ? "▶ Ergebnis abspielen" : "❚❚ Pause";
  vorschau(t);
  draw();
  requestAnimationFrame(tick);
}
function togglePlay() {
  if (video.paused) {
    const c = plan.cuts.find((x) => x.active && video.currentTime >= x.start && video.currentTime < x.end);
    if (c) video.currentTime = c.end;
    video.play();
  } else video.pause();
}
function seekErg(r) { video.currentTime = Math.max(0, Math.min(plan.duration, origZeit(Math.max(0, Math.min(ergDauer, r))))); }

// ---------- Maus & Tasten ----------
function hit(x, y) {
  if (y < SPUR_Y || y > SPUR_Y + SPUR_H) return null;
  const tol = EDGE_PX;
  let best = null;
  for (const g of swListe()) {
    const b = balken(g); if (!b) continue;
    if (x < b.x1 - tol || x > b.x2 + tol) continue;
    const kante = Math.abs(x - b.x1) <= tol ? "start" : Math.abs(x - b.x2) <= tol ? "end" : "mitte";
    if (!best || g.id === selId) best = { g, kante, b };
  }
  return best;
}
function waehle(g) { selId = g?.id || null; renderAll(); }

function setupEvents() {
  canvas.addEventListener("mousedown", (e) => {
    const h = hit(e.offsetX, e.offsetY);
    if (h) {
      waehle(h.g);
      drag = { id: h.g.id, kante: h.kante, x0: e.offsetX, s0: h.b.s, vorschau: { ...h.b.s }, bewegt: false, orig: { start: h.g.start, end: h.g.end } };
      video.pause();
    } else { selId = null; seekErg(x2t(e.offsetX)); renderAll(); }
  });
  window.addEventListener("mousemove", (e) => {
    const r = canvas.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
    if (!drag) { const h = x >= 0 && x <= r.width ? hit(x, y) : null; canvas.style.cursor = h ? (h.kante === "mitte" ? "grab" : "ew-resize") : "crosshair"; return; }
    if (e.buttons === 0) return finishDrag();
    const dt = ((x - drag.x0) / canvas.clientWidth) * view.span, s0 = drag.s0, v = drag.vorschau;
    if (Math.abs(x - drag.x0) > 3) drag.bewegt = true;
    if (drag.kante === "mitte") { const d = Math.max(-s0.start, Math.min(ergDauer - s0.end, dt)); v.start = s0.start + d; v.end = s0.end + d; }
    else if (drag.kante === "start") v.start = Math.max(0, Math.min(s0.end - MIN_DAUER, s0.start + dt));
    else v.end = Math.min(ergDauer, Math.max(s0.start + MIN_DAUER, s0.end + dt));
    draw();
  });
  window.addEventListener("mouseup", finishDrag);
  canvas.addEventListener("wheel", (e) => {
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) {
      const t = x2t(e.offsetX);
      view.span = Math.min(ergDauer, Math.max(2, view.span * Math.exp(e.deltaY * 0.01)));
      view.start = t - (e.offsetX / canvas.clientWidth) * view.span;
    } else view.start += ((e.deltaX || e.deltaY) / canvas.clientWidth) * view.span;
    view.start = Math.max(0, Math.min(ergDauer - view.span, view.start));
    draw();
  }, { passive: false });

  $("liste").addEventListener("click", (e) => {
    const row = e.target.closest(".eintrag"); if (!row) return;
    const g = swListe().find((x) => x.id === row.dataset.id); if (!g) return;
    const btn = e.target.closest("button");
    if (btn) { setStatus(g, btn.dataset.act); return; }
    waehle(g);
    video.pause(); video.currentTime = g.start;
    const s = sichtbar(g, keep); if (s && (s.start < view.start || s.start > view.start + view.span)) view.start = Math.max(0, Math.min(ergDauer - view.span, s.start - view.span * 0.2));
  });
  $("play").onclick = togglePlay;
  $("undo").onclick = () => undoStep(true);
  $("redo").onclick = () => undoStep(false);
  $("render").onclick = fertigRendern;
  // Fokus sofort abgeben: sonst schalten Tastenkürzel die Auswahl um
  $("lautheit").onchange = (e) => { e.target.blur(); apply([{ op: "ton", lautheit: e.target.value }]); };
  $("neuPlanen").onclick = () => {
    if (confirm("Alle noch offenen Vorschläge werden entfernt und Claude plant neu. Angenommene und selbst geänderte Einblendungen bleiben. Fortfahren?")) planen(true);
  };
  $("chatForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const text = $("chatText").value.trim(); if (!text) return;
    while (queue.pending) await new Promise((ok) => setTimeout(ok, 200)); // Claude arbeitet auf dem gespeicherten Stand
    const r = await api("chat", { method: "POST", body: JSON.stringify({ text, markiert: selId }) });
    if (r.status === 409) return meldung("Claude arbeitet noch – bitte kurz warten.");
    $("chatText").value = "";
    await ladeChat();
  });
  document.addEventListener("keydown", (e) => {
    if (["SELECT", "TEXTAREA", "INPUT"].includes(e.target.tagName) && !(e.target.tagName === "INPUT" && e.target.type === "checkbox")) return;
    if (e.key === " ") { e.preventDefault(); togglePlay(); }
    else if (e.key.toLowerCase() === "z" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); undoStep(!e.shiftKey); }
    else if (e.key === "Escape") waehle(null);
  });
  window.addEventListener("resize", draw);
}

function finishDrag() {
  if (!drag) return;
  const d = drag, g = swListe().find((x) => x.id === d.id);
  drag = null;
  if (!g) return renderAll();
  if (!d.bewegt) { video.currentTime = g.start; return renderAll(); }
  const v = d.vorschau, s0 = d.s0;
  let start = g.start, end = g.end;
  if (d.kante === "mitte") { start = origZeit(v.start); end = origZeit(v.end); } // sichtbare Dauer bleibt gleich, auch über Schnitte hinweg
  else if (d.kante === "start") start = origZeit(v.start);
  else end = origZeit(v.end);
  if (v.start === s0.start && v.end === s0.end) return renderAll();
  const r3 = (x) => Math.round(x * 1000) / 1000;
  apply([{ op: "gfxSet", id: g.id, start: r3(start), end: r3(end) }], [{ op: "gfxSet", id: g.id, start: d.orig.start, end: d.orig.end }]);
}

// ---------- Fertig rendern ----------
async function fertigRendern() {
  const btn = $("render"), st = $("renderStatus");
  const offen = swListe().filter((g) => g.status === "vorschlag").length;
  if (offen && !confirm(`${offen} ${offen === 1 ? "Vorschlag ist" : "Vorschläge sind"} noch offen und ${offen === 1 ? "wird" : "werden"} nicht eingebaut. Trotzdem rendern?`)) return;
  btn.disabled = true;
  while (queue.pending) { st.textContent = "speichert noch…"; await new Promise((ok) => setTimeout(ok, 300)); }
  st.textContent = "rendert…";
  const r = await api("render", { method: "POST", body: JSON.stringify({ stufe: "einblendungen" }) });
  const { kopie } = await r.json().catch(() => ({}));
  if (!r.ok) { st.textContent = "Render konnte nicht starten"; btn.disabled = false; return; }
  const poller = setInterval(async () => {
    const s = await (await api("render")).json();
    if (s.status === "läuft") { const m = (s.log || "").match(/time=(\S+)/g); st.textContent = "rendert… " + (m ? m.at(-1).slice(5, 13) : ""); return; }
    clearInterval(poller); btn.disabled = false;
    const ton = tonZeile(s.log);
    st.textContent = s.status === "fertig" ? `Fertig: ${kopie.replace(/^.*\/video\//, "")}${ton ? " · " + ton : ""}` : "Fehler beim Rendern";
  }, 1000);
}

boot();
