// Schnitt-Seite: Video + Text + Zeitleiste. Jede Änderung geht als Operation an den Server (POST …/ops).
import { applyOps, createOpQueue, cutForWord, inverseOps, keepRanges, keptDuration, lautheitModus, snapTime, tonZeile, wordCut } from "./schnitt-core.mjs";

const $ = (id) => document.getElementById(id);
const fmt = (s) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, "0")}`;
const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const LABEL = { badtake: "Bad Take", pause: "Pause", filler: "Füllwort", unklar: "Unklar", manual: "Von dir" };
const SNAP_PX = 8, EDGE_PX = 7, POLL_MS = 2000;
const UNGESPEICHERT = "Es gibt noch ungespeicherte Änderungen (Server nicht erreichbar). Wenn du jetzt wechselst, gehen sie verloren. Trotzdem wechseln?";

const P = decodeURIComponent(location.hash.slice(1));
// Anderes Video in der Adresszeile → komplett neu laden, sonst ginge jede Änderung ins vorige Video.
// Mit ungespeicherten Änderungen erst nachfragen (beim Neuladen ginge die Warteschlange verloren).
let lastHash = location.hash, wechselBestaetigt = false;
window.addEventListener("hashchange", () => {
  if (queue.pending && !wechselBestaetigt && !confirm(UNGESPEICHERT)) { history.replaceState(null, "", lastHash); return; }
  location.reload();
});
window.addEventListener("beforeunload", (e) => { if (queue.pending) { e.preventDefault(); e.returnValue = ""; } });
let plan = null, words = [], rms = [];
let view = { start: 0, span: 30 }, selId = null, drag = null;
const undo = [], redo = [];
const video = $("video"), canvas = $("tl"), ctx = canvas.getContext("2d");

const queue = createOpQueue(async (ops) => {
  const r = await fetch(`/api/projects/${encodeURIComponent(P)}/ops`, { method: "POST", body: JSON.stringify({ ops }) });
  if (!r.ok) throw new Error(await r.text());
  const res = await r.json();
  skippedSeitLadung += res.skipped.length;
  return res.plan;
}, (state, serverPlan) => {
  const el = $("status");
  el.className = "status " + (state === "fehler" || skippedSeitLadung ? "fehler" : state === "gespeichert" ? "ok" : "");
  el.textContent = state === "fehler" ? "nicht gespeichert – versuche erneut" : state === "speichert" ? "speichert…"
    : `gespeichert ${new Date().toLocaleTimeString("de-DE")}` + (skippedSeitLadung ? ` · ${skippedSeitLadung} Änderung(en) nicht übernommen – der Schnitt wurde inzwischen geändert, bitte prüfen` : "");
  if (state === "gespeichert" && serverPlan && !drag) { plan = serverPlan; renderAll(); }
}, 2000);
let skippedSeitLadung = 0;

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
const selCut = () => plan?.cuts.find((c) => c.id === selId) || null;
const newId = () => "u" + Date.now().toString(36) + Math.floor(Math.random() * 36 ** 2).toString(36);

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
  $("zuEin").href = "einblendungen.html#" + encodeURIComponent(P);
  const r = await fetch(`/api/projects/${encodeURIComponent(P)}/schnitt`);
  if (!r.ok) return meldung(`Für „${P}“ gibt es noch keinen Schnittplan.`);
  plan = await r.json();
  const [tr, si] = await Promise.all([
    fetch(`/files/${encodeURIComponent(P)}/transcript_${plan.transcript || "filler"}.json`).then((x) => (x.ok ? x.json() : { words: [] })),
    fetch(`/files/${encodeURIComponent(P)}/silence.json`).then((x) => (x.ok ? x.json() : { rms_db: [] })),
  ]);
  words = tr.words || []; rms = si.rms_db || [];
  video.src = `/files/${encodeURIComponent(P)}/proxy.mp4`;
  view = { start: 0, span: Math.min(plan.duration, 30) };
  $("text").innerHTML = words.map((w, i) => `<span data-i="${i}">${esc(w.w)}</span>`).join(" ");
  setupEvents();
  setupFarbe();
  setupLautheit();
  renderAll();
  setInterval(poll, POLL_MS);
  requestAnimationFrame(tick);
}
function meldung(t) { $("meldung").textContent = t; $("meldung").hidden = false; }

// Änderungen von Claude übernehmen (nur wenn gerade nichts von uns unterwegs ist)
async function poll() {
  if (drag || queue.pending) return;
  const r = await fetch(`/api/projects/${encodeURIComponent(P)}/schnitt`).catch(() => null);
  if (!r?.ok) return;
  const disk = await r.json();
  // jeder neuere Stand (Claude oder die alte Oberfläche) wird übernommen; eigene Speicherungen kommen über die Warteschlange
  if ((disk.version || 0) > (plan.version || 0)) { plan = disk; renderAll(); }
}

// ---------- Anzeige ----------
function renderAll() {
  if (selId && !selCut()) selId = null;
  syncFarbe();
  $("lautheit").value = lautheitModus(plan);
  $("laenge").textContent = `${fmt(plan.duration)} → ${fmt(keptDuration(plan.duration, plan.cuts))}`;
  const spans = $("text").children;
  words.forEach((w, i) => {
    const cut = wordCut(w, plan.cuts), c = cut ? cutForWord(w, plan.cuts) : null;
    spans[i].className = cut ? `cut ${c?.reason || ""}` : "";
    if (c && c.id === selId) spans[i].classList.add("gewaehlt");
  });
  renderAuswahl();
  draw();
}
function renderAuswahl() {
  const c = selCut();
  $("auswahl").hidden = !c;
  if (!c) return;
  $("auswahlGrund").textContent = `${LABEL[c.reason] || c.reason} · ${fmt(c.start)}–${fmt(c.end)}${c.active ? "" : " · aufgehoben"}`;
  $("auswahlGrund").style.background = css(`--${c.reason}`) + "55";
  $("auswahlNotiz").textContent = c.note || "";
  $("auswahlNotiz").title = c.note || "";
  $("behalten").textContent = c.active ? "Behalten" : "Wieder schneiden";
  $("loeschen").hidden = !(c.reason === "manual" && c.byUser);
}

const x2t = (x) => view.start + (x / canvas.clientWidth) * view.span;
const t2x = (t) => ((t - view.start) / view.span) * canvas.clientWidth;
const RULER = 18;

function draw() {
  const dpr = devicePixelRatio || 1, W = canvas.clientWidth, H = canvas.clientHeight;
  if (!W || !plan) return;
  if (canvas.width !== W * dpr || canvas.height !== H * dpr) { canvas.width = W * dpr; canvas.height = H * dpr; }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, W, H);
  const top = RULER + 4, h = H - top - 4, mid = top + h / 2;
  ctx.font = "10px system-ui"; ctx.fillStyle = css("--muted");
  const step = [0.5, 1, 2, 5, 10, 15, 30, 60].find((s) => (s / view.span) * W > 70) || 120;
  for (let t = Math.ceil(view.start / step) * step; t < view.start + view.span; t += step) {
    const x = t2x(t); ctx.fillRect(x, 12, 1, 6); ctx.fillText(fmt(t).replace(/\.0$/, ""), x + 3, 10);
  }
  ctx.fillStyle = "#3b6ea8";
  for (let x = 0; x < W; x++) {
    const a = Math.floor(x2t(x) / 0.01), b = Math.max(a + 1, Math.floor(x2t(x + 1) / 0.01));
    let mx = -100; for (let i = a; i < b && i < rms.length; i++) if (rms[i] > mx) mx = rms[i];
    const amp = Math.max(0, Math.min(1, (mx + 60) / 55)) * (h / 2);
    ctx.fillRect(x, mid - amp, 1, amp * 2 || 1);
  }
  const shown = drag?.preview ? [...plan.cuts.filter((c) => c.id !== drag.preview.id), drag.preview] : plan.cuts;
  for (const c of shown) {
    const x1 = t2x(c.start), x2 = t2x(c.end);
    if (x2 < 0 || x1 > W) continue;
    const col = css(`--${c.reason}`) || css("--manual"), w = Math.max(1, x2 - x1);
    if (c.active) {
      ctx.fillStyle = col + (c.reason === "pause" ? "77" : "55"); ctx.fillRect(x1, top, w, h);
      if (c.reason === "badtake") stripes(x1, top, w, h, col);
      ctx.fillStyle = col; ctx.fillRect(x1, top, 2, h); ctx.fillRect(x2 - 2, top, 2, h);
    } else { ctx.setLineDash([4, 3]); ctx.strokeStyle = col; ctx.strokeRect(x1 + 0.5, top + 0.5, w - 1, h - 1); ctx.setLineDash([]); }
    if (c.id === selId || w > 16) {
      ctx.fillStyle = c.id === selId ? "#fff" : col;
      ctx.fillRect(x1 - 3, mid - 11, 6, 22); ctx.fillRect(x2 - 3, mid - 11, 6, 22);
    }
    if (c.id === selId) { ctx.strokeStyle = "#fff"; ctx.lineWidth = 2; ctx.strokeRect(x1, top, w, h); ctx.lineWidth = 1; }
  }
  if (drag?.type === "range" && drag.end != null) {
    const a = Math.min(drag.start, drag.end), b = Math.max(drag.start, drag.end);
    ctx.fillStyle = css("--manual") + "66"; ctx.fillRect(t2x(a), top, t2x(b) - t2x(a), h);
  }
  ctx.fillStyle = "#ffd84a"; ctx.fillRect(t2x(video.currentTime || 0) - 1, 0, 2, H);
}
function stripes(x, y, w, h, col) {
  ctx.save(); ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip();
  ctx.strokeStyle = col + "aa"; ctx.lineWidth = 3;
  for (let i = x - h; i < x + w; i += 12) { ctx.beginPath(); ctx.moveTo(i, y + h); ctx.lineTo(i + h, y); ctx.stroke(); }
  ctx.restore();
}

// ---------- Wiedergabe ----------
let lastWord = -1;
function tick() {
  const t = video.currentTime;
  if (!video.paused) {
    const c = plan.cuts.find((x) => x.active && t >= x.start && t < x.end - 0.01);
    if (c) {
      const next = keepRanges(plan.duration, plan.cuts).find(([a]) => a >= c.end - 0.001);
      if (next) video.currentTime = next[0]; else video.pause();
    }
    if (t > view.start + view.span * 0.92 || t < view.start) { view.start = Math.max(0, Math.min(plan.duration - view.span, t - view.span * 0.1)); }
  }
  $("zeit").textContent = `${fmt(t)} / ${fmt(plan.duration)}`;
  const wi = words.findIndex((w) => t >= w.start && t < w.end);
  if (wi !== lastWord) {
    $("text").children[lastWord]?.classList.remove("jetzt");
    const el = $("text").children[wi];
    if (el) { el.classList.add("jetzt"); if (!video.paused) el.scrollIntoView({ block: "nearest" }); }
    lastWord = wi;
  }
  $("play").textContent = video.paused ? "▶ Ergebnis abspielen" : "❚❚ Pause";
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
function seek(t) { video.currentTime = Math.max(0, Math.min(plan.duration, t)); ensureVisible(t); }
function ensureVisible(t) { if (t < view.start || t > view.start + view.span) view.start = Math.max(0, Math.min(plan.duration - view.span, t - view.span * 0.2)); }

// ---------- Zeitleiste: Maus ----------
function hitEdge(x) {
  const tol = (EDGE_PX / canvas.clientWidth) * view.span, t = x2t(x);
  let best = null;
  for (const c of plan.cuts) for (const edge of ["start", "end"]) {
    const d = Math.abs(c[edge] - t);
    if (d < tol && (!best || d < best.d || (c.id === selId && d <= best.d))) best = { cut: c, edge, d };
  }
  return best;
}
const hitCut = (x) => { const t = x2t(x); return plan.cuts.find((c) => t >= c.start && t <= c.end && c.id === selId) || plan.cuts.find((c) => t >= c.start && t <= c.end && c.reason !== "pause") || plan.cuts.find((c) => t >= c.start && t <= c.end); };
const snap = (t, edge, e) => (e.altKey ? t : snapTime(t, { words, rms, tol: (SNAP_PX / canvas.clientWidth) * view.span, edge }));
const clampT = (t) => Math.max(0, Math.min(plan.duration, t));

function setupEvents() {
  canvas.addEventListener("mousedown", (e) => {
    const h = hitEdge(e.offsetX);
    if (h) { selId = h.cut.id; drag = { type: "edge", id: h.cut.id, edge: h.edge, orig: { ...h.cut }, preview: { ...h.cut } }; video.pause(); }
    else drag = { type: "maybe", x0: e.offsetX, start: clampT(snap(x2t(e.offsetX), "start", e)), hit: hitCut(e.offsetX) };
    renderAll();
  });
  window.addEventListener("mousemove", (e) => {
    const r = canvas.getBoundingClientRect(), x = e.clientX - r.left;
    if (!drag) { canvas.style.cursor = x >= 0 && x <= r.width && hitEdge(x) ? "ew-resize" : "crosshair"; return; }
    if (e.buttons === 0) return finishDrag(e);
    if (drag.type === "edge") {
      const t = clampT(snap(x2t(x), drag.edge, e)), p = drag.preview;
      if (drag.edge === "start") p.start = Math.min(t, p.end - 0.02); else p.end = Math.max(t, p.start + 0.02);
      video.currentTime = drag.edge === "start" ? p.start : p.end;
    } else {
      if (drag.type === "maybe" && Math.abs(x - drag.x0) > 4) drag.type = "range";
      if (drag.type === "range") drag.end = clampT(snap(x2t(x), x2t(x) > drag.start ? "end" : "start", e));
    }
    draw();
  });
  window.addEventListener("mouseup", finishDrag);
  canvas.addEventListener("wheel", (e) => {
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) {
      const t = x2t(e.offsetX);
      view.span = Math.min(plan.duration, Math.max(2, view.span * Math.exp(e.deltaY * 0.01)));
      view.start = t - (e.offsetX / canvas.clientWidth) * view.span;
    } else view.start += ((e.deltaX || e.deltaY) / canvas.clientWidth) * view.span;
    view.start = Math.max(0, Math.min(plan.duration - view.span, view.start));
    draw();
  }, { passive: false });

  $("text").addEventListener("click", (e) => {
    const i = e.target.dataset?.i;
    if (i == null) return;
    const w = words[+i], c = wordCut(w, plan.cuts) ? cutForWord(w, plan.cuts) : null;
    selId = c ? c.id : null;
    seek(c ? Math.max(0, c.start - 0.01) : w.start);
    renderAll();
  });
  $("play").onclick = togglePlay;
  $("undo").onclick = () => undoStep(true);
  $("behalten").onclick = () => { const c = selCut(); if (c) apply([{ op: "active", id: c.id, value: !c.active }]); };
  $("loeschen").onclick = () => { const c = selCut(); if (c) { apply([{ op: "delete", id: c.id }]); selId = null; renderAll(); } };
  $("anhoeren").onclick = () => { const c = selCut(); if (c) { seek(Math.max(0, c.start - 1.5)); video.play(); } };
  $("render").onclick = fertigRendern;
  document.addEventListener("keydown", (e) => {
    if (["SELECT", "TEXTAREA"].includes(e.target.tagName) || (e.target.tagName === "INPUT" && e.target.type !== "checkbox")) return;
    if (e.key === " ") { e.preventDefault(); togglePlay(); }
    else if (e.key.toLowerCase() === "z" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); undoStep(!e.shiftKey); }
    else if (e.key === "Escape") { selId = null; renderAll(); }
    else if ((e.key === "Backspace" || e.key === "Delete") && selCut()?.reason === "manual" && selCut()?.byUser) $("loeschen").click();
  });
  window.addEventListener("resize", draw);
}

function finishDrag(e) {
  if (!drag) return;
  const d = drag;
  drag = null;
  if (d.type === "edge") {
    const p = d.preview, o = d.orig;
    if (p.start !== o.start || p.end !== o.end) {
      const op = { op: "set", id: d.id, [d.edge]: Math.round(p[d.edge] * 1000) / 1000 };
      apply([op], [{ op: "set", id: o.id, start: o.start, end: o.end }]);
    } else renderAll();
  } else if (d.type === "range" && d.end != null) {
    const a = Math.min(d.start, d.end), b = Math.max(d.start, d.end);
    if (b - a >= 0.02) { const id = newId(); selId = id; apply([{ op: "add", id, start: a, end: b }]); }
  } else {
    selId = d.hit?.id || null;
    if (!d.hit) seek(x2t(d.x0));
    renderAll();
  }
}

// ---------- Automatische Farboptimierung ----------
let farbWerte = null, farbLaden = null, vorherGedrueckt = false;
function ladeFarbe() {
  farbLaden ??= fetch(`/api/projects/${encodeURIComponent(P)}/farbe`).then((r) => (r.ok ? r.json() : Promise.reject()))
    .then((f) => { farbWerte = f.korrektur; setzeFilter(farbWerte); syncFarbe(); })
    .catch(() => { farbLaden = null; meldung("Farbmessung fehlgeschlagen."); });
  return farbLaden;
}
// ffmpeg: Kanal-Verstärkung → gamma (x^(1/γ)) → Kontrast um 0,5 → Sättigung; hier dieselbe Reihenfolge als SVG-Filter
function setzeFilter(k) {
  const exp = 1 / k.gamma;
  for (const [id, gain] of [["fR", k.r], ["fG", k.g], ["fB", k.b]]) {
    $(id).setAttribute("amplitude", Math.pow(gain, exp)); $(id).setAttribute("exponent", exp);
  }
  for (const f of document.querySelectorAll(".fK")) { f.setAttribute("slope", k.kontrast); f.setAttribute("intercept", 0.5 * (1 - k.kontrast)); }
  $("fS").setAttribute("values", k.saettigung);
}
function syncFarbe() {
  const an = !!plan?.color?.auto;
  $("farbeAuto").checked = an;
  $("vorher").hidden = !an;
  if (an && !farbWerte) ladeFarbe();
  video.style.filter = an && farbWerte && !vorherGedrueckt ? "url(#farbfilter)" : "none";
}
function setupFarbe() {
  // Fokus sofort abgeben: sonst schaltet die Leertaste (Play) den Schalter um
  $("farbeAuto").onchange = (e) => { e.target.blur(); apply([{ op: "color", auto: e.target.checked }]); };
  const halten = (v) => () => { vorherGedrueckt = v; syncFarbe(); };
  for (const ev of ["pointerdown"]) $("vorher").addEventListener(ev, halten(true));
  for (const ev of ["pointerup", "pointerleave", "pointercancel"]) $("vorher").addEventListener(ev, halten(false));
}

// ---------- Lautstärke beim Rendern ----------
function setupLautheit() {
  // Fokus sofort abgeben: sonst schaltet die Leertaste (Play) bzw. die Pfeiltasten die Auswahl um
  $("lautheit").onchange = (e) => { e.target.blur(); apply([{ op: "ton", lautheit: e.target.value }]); };
}

// ---------- Fertig rendern ----------
async function fertigRendern() {
  const btn = $("render"), st = $("renderStatus");
  btn.disabled = true;
  while (queue.pending) { st.textContent = "speichert noch…"; await new Promise((ok) => setTimeout(ok, 300)); }
  st.textContent = "rendert…";
  const r = await fetch(`/api/projects/${encodeURIComponent(P)}/render`, { method: "POST", body: JSON.stringify({ quality: "final", nurSchnitt: true }) });
  const { kopie } = await r.json().catch(() => ({}));
  if (!r.ok) { st.textContent = "Render konnte nicht starten"; btn.disabled = false; return; }
  const poller = setInterval(async () => {
    const s = await (await fetch(`/api/projects/${encodeURIComponent(P)}/render`)).json();
    if (s.status === "läuft") { const m = (s.log || "").match(/time=(\S+)/g); st.textContent = "rendert… " + (m ? m.at(-1).slice(5, 13) : ""); return; }
    clearInterval(poller); btn.disabled = false;
    const ton = tonZeile(s.log);
    st.textContent = s.status === "fertig" ? `Fertig: ${kopie.replace(/^.*\/video\//, "")}${ton ? " · " + ton : ""}` : "Fehler beim Rendern";
    if (s.status === "fertig") { st.insertAdjacentHTML("beforeend", ` · <a href="ein-board.html#${encodeURIComponent(P)}">Weiter zum Storyboard →</a>`); }
    const opt = [...$("projekt").options].find((o) => o.value === P);
    if (s.status === "fertig" && opt && !opt.textContent.startsWith("✓")) opt.textContent = "✓ " + opt.textContent;
  }, 1000);
}

boot();
