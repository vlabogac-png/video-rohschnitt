// Reine Logik der Schnitt-Seite (im Browser und in Node-Tests nutzbar).
const MIN_KEEP = 0.02, MIN_CUT = 0.02, MIN_GFX = 0.3, WORD_KEEP = 0.08, FRAME = 0.01;
const GFX_STATUS = ["vorschlag", "angenommen", "abgelehnt"];
const round = (t) => Math.round(t * 1000) / 1000;
const activeSorted = (cuts) => cuts.filter((c) => c.active).sort((a, b) => a.start - b.start);

// Behaltene Bereiche – gleiche Logik wie render_cut.keep_ranges.
export function keepRanges(duration, cuts) {
  const keep = [];
  let pos = 0;
  for (const c of activeSorted(cuts)) {
    if (c.start > pos + MIN_KEEP) keep.push([pos, c.start]);
    pos = Math.max(pos, c.end);
  }
  if (duration > pos + MIN_KEEP) keep.push([pos, duration]);
  return keep;
}

export const keptDuration = (duration, cuts) => round(keepRanges(duration, cuts).reduce((s, [a, b]) => s + b - a, 0));

// Ein Wort gilt als geschnitten, wenn davon weniger als 80 ms übrig bleiben (nicht nach seiner Mitte:
// Whisper lässt Wörter oft zu früh beginnen, die Mitte liegt dann in der geschnittenen Pause davor).
export function wordCut(word, cuts) {
  let pos = word.start, kept = 0;
  for (const c of activeSorted(cuts)) {
    if (c.end <= pos) continue;
    if (c.start >= word.end) break;
    if (c.start > pos) kept += c.start - pos;
    pos = Math.max(pos, c.end);
    if (pos >= word.end) break;
  }
  if (pos < word.end) kept += word.end - pos;
  return kept < WORD_KEEP;
}

export function cutForWord(word, cuts) {
  let best = null, bestLen = 0;
  for (const c of cuts) {
    if (!c.active) continue;
    const len = Math.min(c.end, word.end) - Math.max(c.start, word.start);
    if (len > bestLen) { best = c; bestLen = len; }
  }
  return best;
}

// Kante einrasten: nächste Wortgrenze innerhalb tol, sonst leisester 10-ms-Frame innerhalb tol, sonst t.
export function snapTime(t, { words, rms, tol, edge }) {
  let best = null, bestD = Infinity;
  for (const w of words) for (const b of [w.start, w.end]) {
    const d = Math.abs(b - t);
    if (d > tol) continue;
    const better = d < bestD - 1e-9 || (Math.abs(d - bestD) < 1e-9 && (edge === "start" ? b > best : b < best));
    if (better) { best = b; bestD = d; }
  }
  if (best !== null) return best;
  const a = Math.max(0, Math.ceil((t - tol) / FRAME - 1e-9)), z = Math.min(rms.length - 1, Math.floor((t + tol) / FRAME + 1e-9));
  let bi = -1;
  for (let i = a; i <= z; i++) {
    if (bi < 0 || rms[i] < rms[bi] || (rms[i] === rms[bi] && Math.abs(i * FRAME - t) < Math.abs(bi * FRAME - t))) bi = i;
  }
  return bi < 0 ? t : round(bi * FRAME);
}

// Lautstärke beim Rendern (Plan-Feld ton.lautheit): "maximal" = pro Video gemessen so laut wie sauber möglich,
// "normal" = −14 LUFS. Fehlt das Feld, gilt maximal (wie render_cut.py).
export const LAUTHEIT = ["maximal", "normal"];
export const lautheitModus = (plan) => (LAUTHEIT.includes(plan?.ton?.lautheit) ? plan.ton.lautheit : "maximal");

// Kurzfassung der „Ton: …“-Zeilen von lautheit.py für die Statuszeile nach dem Rendern, z. B. „Ton: maximal, −13,0 LUFS“.
export function tonZeile(log = "") {
  const zeilen = log.split(/[\r\n]/).filter((z) => z.startsWith("Ton:"));
  const z = zeilen.at(-1);
  if (!z) return "";
  if (z.startsWith("Ton: still")) return "Ton: still";
  const m = z.match(/^Ton: (\w+), \S+ LUFS → (-?[\d.]+) LUFS/);
  if (!m) return "";
  const lufs = Number(m[2]).toFixed(1).replace(".", ",").replace("-", "−");
  return `Ton: ${m[1]}, ${lufs} LUFS` + (zeilen.some((x) => x.includes("nehme normal")) ? " (maximal klang hier nicht sauber)" : "");
}

// Gegen-Operationen für Rückgängig; vor dem Anwenden von ops berechnen.
export function inverseOps(plan, ops) {
  const inv = [];
  for (const op of ops) {
    const c = plan.cuts.find((x) => x.id === op.id);
    if (op.op === "einStil") inv.push({ op: "einStil", wert: plan.einStil || "fein" });
    else if (op.op === "color") inv.push({ op: "color", auto: !!plan.color?.auto });
    else if (op.op === "ton") inv.push({ op: "ton", lautheit: lautheitModus(plan) });
    else if (op.op === "gfxStatus" || op.op === "gfxSet") {
      const g = (plan.graphics || []).find((x) => x.id === op.id);
      if (g) inv.push(op.op === "gfxStatus" ? { op: "gfxStatus", id: g.id, status: g.status } : { op: "gfxSet", id: g.id, start: g.start, end: g.end });
    }
    else if (op.op === "add") inv.push({ op: "delete", id: op.id });
    else if (!c) continue;
    else if (op.op === "set") inv.push({ op: "set", id: c.id, start: c.start, end: c.end });
    else if (op.op === "active") inv.push({ op: "active", id: c.id, value: c.active });
    else if (op.op === "delete") inv.push({ op: "add", id: c.id, start: c.start, end: c.end });
  }
  return inv.reverse();
}

// Speicher-Warteschlange: sendet streng nacheinander, behält Ops bei Fehlern und versucht es erneut.
export function createOpQueue(send, onState, retryMs = 2000) {
  const queue = [];
  let running = false;
  async function run() {
    running = true;
    while (queue.length) {
      onState("speichert");
      try {
        const plan = await send(queue[0]);
        queue.shift();
        if (!queue.length) onState("gespeichert", plan);
      } catch {
        onState("fehler");
        await new Promise((ok) => setTimeout(ok, retryMs));
      }
    }
    running = false;
  }
  return { push(ops) { if (ops.length) queue.push(ops); if (!running) run(); }, get pending() { return queue.length; } };
}

// Einzelne Änderungen der Schnitt-Seite auf einen Plan anwenden. Rein: der Eingabeplan bleibt unverändert.
export function applyOps(plan, ops, now = new Date()) {
  const out = structuredClone(plan), skipped = [];
  let applied = 0;
  const skip = (op, grund) => skipped.push({ op, grund });
  const clamp = (t) => round(Math.max(0, Math.min(out.duration, t)));
  for (const op of ops) {
    const cut = out.cuts.find((c) => c.id === op.id);
    if (op.op === "reviewDone") { out.reviewDone = now.toISOString(); applied++; continue; }
    if (op.op === "color") { out.color = { ...(out.color || {}), auto: !!op.auto }; applied++; continue; }
    if (op.op === "ton") {
      if (!LAUTHEIT.includes(op.lautheit)) { skip(op, "unbekannte Lautstärke"); continue; }
      out.ton = { ...(out.ton || {}), lautheit: op.lautheit }; applied++; continue;
    }
    if (op.op === "einStil") {
      if (!["fein", "kraeftig"].includes(op.wert)) { skip(op, "unbekannter Stil"); continue; }
      out.einStil = op.wert; applied++; continue;
    }
    if (op.op === "stufeFertig") { out.stufen = { ...(out.stufen || {}), [op.stufe]: { fertig: now.toISOString() } }; applied++; continue; }
    if (op.op === "gfxStatus" || op.op === "gfxSet") {
      // nur Einblendungen im neuen Stil; alte Prototyp-Grafiken gehören der alten Oberfläche
      const g = (out.graphics || []).find((x) => x.id === op.id && x.stil === "sw");
      if (!g) { skip(op, "unbekannte Einblendung"); continue; }
      if (op.op === "gfxStatus") {
        if (!GFX_STATUS.includes(op.status)) { skip(op, "unbekannter Status"); continue; }
        Object.assign(g, { status: op.status, byUser: true });
      } else {
        const start = clamp(op.start ?? g.start), end = clamp(op.end ?? g.end);
        if (end - start < MIN_GFX) { skip(op, "zu kurz"); continue; }
        Object.assign(g, { start, end, byUser: true });
      }
      applied++; continue;
    }
    if (op.op === "add") {
      if (cut) { skip(op, "id existiert schon"); continue; }
      const start = clamp(op.start), end = clamp(op.end);
      if (end - start < MIN_CUT) { skip(op, "zu kurz"); continue; }
      out.cuts.push({ id: op.id, start, end, reason: "manual", active: true, byUser: true, reviewed: true });
      applied++; continue;
    }
    if (!cut) { skip(op, "unbekannte id"); continue; }
    if (op.op === "set") {
      const start = clamp(op.start ?? cut.start), end = clamp(op.end ?? cut.end);
      if (end - start < MIN_CUT) { skip(op, "zu kurz"); continue; }
      Object.assign(cut, { start, end, byUser: true });
      if (cut.reason !== "manual") cut.edited = true;
    } else if (op.op === "active") {
      Object.assign(cut, { active: !!op.value, byUser: true, reviewed: true });
    } else if (op.op === "delete") {
      if (cut.reason !== "manual" || !cut.byUser) { skip(op, "nur eigene Hand-Schnitte löschbar"); continue; }
      out.cuts = out.cuts.filter((c) => c !== cut);
    } else { skip(op, "unbekannte Operation"); continue; }
    applied++;
  }
  out.cuts.sort((a, b) => a.start - b.start);
  return { plan: out, applied, skipped };
}
