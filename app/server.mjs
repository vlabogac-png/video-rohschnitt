// Lokaler Server für Claude Cutter: liefert die Oberfläche, Projektdateien (mit Range-Support
// fürs Video-Scrubben) und die API für Upload, Analyse, Schnittplan, Untertitel und Rendern.
// Start: node app/server.mjs  →  http://localhost:4317
import { createServer } from "node:http";
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { basename, extname, join, normalize, resolve } from "node:path";
import { homedir } from "node:os";
import { applyOps, wholePlanPut, withPlanLock } from "./plan_store.mjs";
import { ProjektSperre, claudeArgs } from "./claude_job.mjs";
import { randomUUID } from "node:crypto";

const PORT = Number(process.env.PORT) || 4317;  // PORT=… für eine zweite Instanz (z. B. zum Testen)
const APP_DIR = resolve(import.meta.dirname);
const PIPELINE = resolve(APP_DIR, "../pipeline");
const VIDEO = join(homedir(), "Claude/video");
const PROJECTS = join(VIDEO, "projekte");
const PY = join(VIDEO, ".venv/bin/python");
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css",
  ".json": "application/json", ".mp4": "video/mp4", ".wav": "audio/wav", ".svg": "image/svg+xml",
  ".jpg": "image/jpeg", ".png": "image/png", ".ttf": "font/ttf", ".mjs": "text/javascript", ".jpeg": "image/jpeg", ".webp": "image/webp", ".woff2": "font/woff2" };
const jobs = {}; // "render:<p>" / "analyze:<p>" -> {status, log}

function send(res, code, body, type = "application/json") {
  res.writeHead(code, { "content-type": type, "cache-control": "no-store" });
  res.end(typeof body === "string" ? body : JSON.stringify(body));
}

function serveFile(req, res, file) {
  if (!existsSync(file) || !statSync(file).isFile()) return send(res, 404, { error: "nicht gefunden" });
  const size = statSync(file).size;
  const type = TYPES[extname(file).toLowerCase()] || "application/octet-stream";
  const range = req.headers.range?.match(/bytes=(\d*)-(\d*)/);
  if (range) {
    const start = range[1] ? +range[1] : 0;
    const end = range[2] ? Math.min(+range[2], size - 1) : size - 1;
    res.writeHead(206, { "content-type": type, "content-range": `bytes ${start}-${end}/${size}`,
      "accept-ranges": "bytes", "content-length": end - start + 1 });
    return createReadStream(file, { start, end }).pipe(res);
  }
  res.writeHead(200, { "content-type": type, "content-length": size, "accept-ranges": "bytes", "cache-control": "no-store" });
  createReadStream(file).pipe(res);
}

const safeProject = (name) => (/^[\w.-]+$/.test(name) && existsSync(join(PROJECTS, name)) ? join(PROJECTS, name) : null);
const readJson = (f, fallback = null) => { try { return JSON.parse(readFileSync(f, "utf8")); } catch { return fallback; } };
const readBody = (req) => new Promise((ok) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => ok(b)); });
const mtime = (f) => (existsSync(f) ? statSync(f).mtimeMs : 0);

function run(cmd, args) {
  return new Promise((ok) => {
    const p = spawn(cmd, args); let out = "";
    p.stdout.on("data", (d) => (out += d)); p.stderr.on("data", (d) => (out += d));
    p.on("close", (code) => ok({ code, out }));
  });
}

function startJob(key, cmd, args) {
  const job = (jobs[key] = { status: "läuft", log: "", started: Date.now() });
  const proc = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
  proc.stdout.on("data", (d) => (job.log = (job.log + d).slice(-6000)));
  proc.stderr.on("data", (d) => (job.log = (job.log + d).slice(-6000)));
  proc.on("close", (code) => (job.status = code === 0 ? "fertig" : "fehler"));
  return job;
}

// Mehrere Befehle nacheinander als ein Auftrag (bricht beim ersten Fehler ab)
function startJobKette(key, schritte) {
  const job = (jobs[key] = { status: "läuft", log: "", started: Date.now() });
  const weiter = (i) => {
    if (i >= schritte.length) { job.status = "fertig"; return; }
    const [cmd, args] = schritte[i];
    const proc = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
    proc.stdout.on("data", (d) => (job.log = (job.log + d).slice(-6000)));
    proc.stderr.on("data", (d) => (job.log = (job.log + d).slice(-6000)));
    proc.on("close", (code) => (code === 0 ? weiter(i + 1) : (job.status = "fehler")));
  };
  weiter(0);
  return job;
}

// claude -p im Hintergrund über das Abo. CLAUDECODE entfernen (falls der Server aus einer Claude-Code-Sitzung läuft),
// stdin schließen (sonst wartet claude -p auf Eingabe).
function runClaude(key, prompt) {
  const env = { ...process.env }; delete env.CLAUDECODE;
  const job = (jobs[key] = { status: "läuft", log: "", answer: "", started: Date.now() });
  const proc = spawn("claude", ["-p", prompt, "--allowedTools", `Bash(python3 ${PIPELINE}/*)`, "Bash(python3:*)", "--output-format", "text"],
    { env, stdio: ["ignore", "pipe", "pipe"] });
  proc.stdout.on("data", (d) => (job.answer += d));
  proc.stderr.on("data", (d) => (job.log = (job.log + d).slice(-4000)));
  proc.on("close", (code) => { job.status = code === 0 ? "fertig" : "fehler"; job.answer = job.answer.trim().slice(-1500); });
  return job;
}
// Claude für die Einblendungs-Stufe: Planen und Chat, pro Projekt nur ein Auftrag gleichzeitig
const claudeSperre = new ProjektSperre();
function claudeLauf(args) {
  const env = { ...process.env }; delete env.CLAUDECODE;
  return new Promise((ok) => {
    const proc = spawn("claude", args, { env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "", err = "";
    proc.stdout.on("data", (d) => (out += d)); proc.stderr.on("data", (d) => (err = (err + d).slice(-4000)));
    proc.on("close", (code) => {
      let antwort = "";
      try { const j = JSON.parse(out); antwort = String(j.result ?? ""); if (j.is_error) code = code || 1; } catch { antwort = out.trim(); }
      ok({ code, antwort: antwort.trim().slice(-2000), err });
    });
  });
}

const fillPrompt = (file, vars) => Object.entries(vars).reduce((t, [k, v]) => t.replaceAll(`{${k}}`, String(v)), readFileSync(join(PIPELINE, file), "utf8"));

function listProjects() {
  if (!existsSync(PROJECTS)) return [];
  return readdirSync(PROJECTS).filter((n) => existsSync(join(PROJECTS, n, "status.json")) || existsSync(join(PROJECTS, n, "proxy.mp4")))
    .map((n) => {
      const dir = join(PROJECTS, n);
      const plan = readJson(join(dir, "schnitt.json"));
      const status = readJson(join(dir, "status.json"));
      const meta = readJson(join(dir, "meta.json"));
      return { name: n, duration: meta ? +meta.format.duration : null, hasPlan: !!plan, reviewDone: !!plan?.reviewDone, style: plan?.style || null,
        analyzing: !!status && !status.finished, modified: mtime(join(dir, "schnitt.json")) || mtime(dir) };
    }).sort((a, b) => b.modified - a.modified);
}

createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  const p = decodeURIComponent(url.pathname);
  try {
    if (p === "/api/projects") return send(res, 200, listProjects());

    // Upload: Rohvideo direkt in ~/Claude/video/raw streamen, danach Analyse starten
    if (p === "/api/upload" && req.method === "POST") {
      const name = basename(url.searchParams.get("name") || "").replace(/[^\w.-]/g, "_");
      if (!/\.(mov|mp4|m4v)$/i.test(name)) return send(res, 400, { error: "Bitte MOV oder MP4" });
      mkdirSync(join(VIDEO, "raw"), { recursive: true });
      const target = join(VIDEO, "raw", name);
      const out = createWriteStream(target);
      req.pipe(out);
      out.on("finish", () => {
        const project = name.replace(/\.[^.]+$/, "");
        startJob("analyze:" + project, PY, [join(PIPELINE, "analyze.py"), target]);
        send(res, 200, { project });
      });
      return;
    }

    let m = p.match(/^\/api\/projects\/([^/]+)\/(\w+)$/);
    if (m) {
      const [, name, what] = m;
      const dir = safeProject(name); if (!dir) return send(res, 404, { error: "Projekt?" });
      const planFile = join(dir, "schnitt.json");

      // Schnitt-Seite: einzelne Änderungen, angewendet auf den aktuellen Stand der Platte
      if (what === "ops" && req.method === "POST") {
        const { ops } = JSON.parse(await readBody(req));
        if (!Array.isArray(ops)) return send(res, 400, { error: "ops fehlt" });
        let skipped = [];
        const plan = await withPlanLock(dir, (p) => { const r = applyOps(p, ops); skipped = r.skipped; return r.plan; }, "schnitt");
        return send(res, 200, { plan, skipped });
      }

      // Abgeleitete Messwerte (Farbe, Bewegung/Gesicht): bei älteren Projekten beim ersten Abruf berechnen
      const ABGELEITET = { farbe: "farbe.py", bildanalyse: "bildanalyse.py" };
      if (ABGELEITET[what]) {
        const f = join(dir, `${what}.json`);
        if (!existsSync(f)) {
          const r = await run(PY, [join(PIPELINE, ABGELEITET[what]), dir]);
          if (r.code !== 0) return send(res, 500, { error: r.out.slice(-500) });
        }
        return serveFile(req, res, f);
      }

      // Einblendungen planen (erstes Mal automatisch von der Seite, danach „Neu planen“)
      if (what === "planen") {
        const key = "planen:" + name;
        if (req.method === "POST") {
          if (!claudeSperre.belegen(name)) return send(res, 409, { error: "Claude arbeitet noch" });
          const { neu } = JSON.parse((await readBody(req)) || "{}");
          jobs[key] = { status: "läuft", started: Date.now(), antwort: "" };
          const prompt = fillPrompt("einblendungen_prompt.md", { proj: dir, pipeline: PIPELINE, py: PY,
            neu: neu ? `NEU PLANEN: Entferne zuerst alle offenen Vorschläge: python3 ${PIPELINE}/plan_edit.py ${dir} gfx clear-proposals` : "Erster Planungslauf für dieses Video." });
          claudeLauf(claudeArgs({ prompt, sessionId: null, pipeline: PIPELINE, py: PY })).then(async (r) => {
            await run(PY, [join(PIPELINE, "plan_edit.py"), dir, "snapshot-einblendungen"]);
            Object.assign(jobs[key], { status: r.code === 0 ? "fertig" : "fehler", antwort: r.code === 0 ? r.antwort : r.err.slice(-500) || r.antwort });
          }).finally(() => claudeSperre.freigeben(name));
          return send(res, 200, { ok: true });
        }
        return send(res, 200, { ...(jobs[key] || { status: "nie" }), laeuft: claudeSperre.belegt(name) });
      }

      // Chat mit Claude auf der Einblendungs-Seite; Verlauf und Sitzung pro Video in chat.json
      if (what === "chat") {
        const chatFile = join(dir, "chat.json");
        const chat = readJson(chatFile, { sessionId: null, gestartet: false, nachrichten: [] });
        if (req.method === "POST") {
          if (!claudeSperre.belegen(name)) return send(res, 409, { error: "Claude arbeitet noch" });
          const { text, markiert } = JSON.parse(await readBody(req));
          chat.sessionId ??= randomUUID();
          chat.nachrichten.push({ von: "du", text: String(text).slice(0, 2000), markiert: markiert || null, zeit: new Date().toISOString() });
          writeFileSync(chatFile, JSON.stringify(chat, null, 1));
          const prompt = fillPrompt("chat_prompt.md", { proj: dir, pipeline: PIPELINE, py: PY, text: String(text).slice(0, 2000), markiert: markiert || "keine" });
          (async () => {
            let r = await claudeLauf(claudeArgs({ prompt, sessionId: chat.sessionId, neu: !chat.gestartet, pipeline: PIPELINE, py: PY }));
            if (r.code !== 0 && chat.gestartet) { // Sitzung verloren → neu beginnen
              chat.sessionId = randomUUID();
              r = await claudeLauf(claudeArgs({ prompt, sessionId: chat.sessionId, neu: true, pipeline: PIPELINE, py: PY }));
            }
            chat.gestartet = r.code === 0 || chat.gestartet;
            chat.nachrichten.push({ von: "claude", text: r.code === 0 ? r.antwort : `Das hat nicht geklappt: ${(r.err || r.antwort).slice(-300)}`, zeit: new Date().toISOString() });
            writeFileSync(chatFile, JSON.stringify(chat, null, 1));
          })().finally(() => claudeSperre.freigeben(name));
          return send(res, 200, { ok: true });
        }
        return send(res, 200, { ...chat, laeuft: claudeSperre.belegt(name) });
      }

      if (what === "status") {
        const s = readJson(join(dir, "status.json"), { steps: [] });
        return send(res, 200, { ...s, job: jobs["analyze:" + name]?.status });
      }

      if (what === "schnitt") {
        if (req.method === "PUT") { // alte Oberfläche: ganzer Plan, unter derselben Sperre wie alle Schreiber
          const plan = JSON.parse(await readBody(req));
          let conflict = null;
          const saved = await withPlanLock(dir, (disk) => {
            const r = wholePlanPut(disk, plan);
            if (r.conflict !== undefined) { conflict = r.conflict; throw new Error("409"); }
            return r.plan;
          }).catch((e) => { if (conflict === null) throw e; });
          if (conflict !== null) return send(res, 409, { error: "Claude hat den Plan geändert", version: conflict });
          return send(res, 200, { ok: true, savedAt: saved.savedAt });
        }
        return existsSync(planFile) ? serveFile(req, res, planFile) : send(res, 404, { error: "kein Schnittplan" });
      }

      // Untertitel: bei Bedarf neu berechnen (Plan oder Stil hat sich geändert)
      if (what === "captions") {
        const capFile = join(dir, "captions.json");
        if (mtime(planFile) > mtime(capFile)) {
          const r = await run(PY, [join(PIPELINE, "captions.py"), dir]);
          if (r.code !== 0) return send(res, 500, { error: r.out.slice(-500) });
        }
        return serveFile(req, res, capFile);
      }

      // „Claude etwas sagen“
      if (what === "ask") {
        const key = "ask:" + name;
        if (req.method === "POST") {
          if (jobs[key]?.status === "läuft") return send(res, 409, { error: "Claude arbeitet noch" });
          const { text } = JSON.parse(await readBody(req));
          runClaude(key, fillPrompt("ask_prompt.md", { proj: dir, pipeline: PIPELINE, text: String(text).slice(0, 2000) }));
          return send(res, 200, { ok: true });
        }
        return send(res, 200, jobs[key] || { status: "nie" });
      }

      // Grafik-Vorschläge von Claude (abhängig von Stil und Edit-Stärke)
      if (what === "graphics") {
        const key = "gfx:" + name;
        if (req.method === "POST") {
          if (jobs[key]?.status === "läuft") return send(res, 409, { error: "Claude plant noch" });
          const plan = readJson(planFile, {}), styles = readJson(join(APP_DIR, "public/styles.json"));
          const lvl = plan.settings?.intensity ?? 2, preset = styles.presets.find((x) => x.id === plan.style?.preset) || styles.presets[2];
          runClaude(key, fillPrompt("graphics_prompt.md", { proj: dir, pipeline: PIPELINE, style: preset.name, level: lvl + 1,
            level_name: styles.levels[lvl].name, level_desc: styles.levels[lvl].desc }));
          return send(res, 200, { ok: true });
        }
        return send(res, 200, jobs[key] || { status: "nie" });
      }

      // Standbild zu einem Zeitpunkt (für die Grafik-Karten), aus der Arbeitskopie, gecacht
      if (what === "frame") {
        const t = Math.max(0, Math.round(+(url.searchParams.get("t") || 0) * 2) / 2);
        mkdirSync(join(dir, "frames"), { recursive: true });
        const f = join(dir, "frames", `${t.toFixed(1)}.jpg`);
        if (!existsSync(f)) await run("ffmpeg", ["-v", "error", "-y", "-ss", String(t), "-i", join(dir, "proxy.mp4"), "-frames:v", "1", "-vf", "scale=270:-1", "-q:v", "5", f]);
        return serveFile(req, res, f);
      }

      // Eigenes Bild für eine Bild-Grafik
      if (what === "image" && req.method === "POST") {
        const fname = basename(url.searchParams.get("name") || "bild.png").replace(/[^\w.-]/g, "_");
        mkdirSync(join(dir, "images"), { recursive: true });
        const out = createWriteStream(join(dir, "images", fname));
        req.pipe(out); out.on("finish", () => send(res, 200, { src: "images/" + fname }));
        return;
      }

      if (what === "render") {
        const key = "render:" + name;
        if (req.method === "POST") {
          if (jobs[key]?.status === "läuft") return send(res, 409, { error: "Render läuft schon" });
          const opts = JSON.parse((await readBody(req)) || "{}");
          if (opts.stufe === "einblendungen") { // Einblendungs-Seite: Grafiken rendern, dann Schnitt + Farbe + Einblendungen
            await withPlanLock(dir, (p) => applyOps(p, [{ op: "stufeFertig", stufe: "einblendungen" }]).plan, "schnitt");
            const kopie = join(VIDEO, "eingang/schnitt/fertig", name + "_einblendungen.mp4");
            startJobKette(key, [[process.execPath, [join(APP_DIR, "render_overlay.mjs"), dir]],
              [PY, [join(PIPELINE, "render_cut.py"), dir, "final", "--einblendungen", "--kopie", kopie]]]);
            jobs[key].kopie = kopie;
            return send(res, 200, { ok: true, kopie });
          }
          if (opts.nurSchnitt) { // Schnitt-Seite: „Fertig rendern“ = fertig korrigiert + reiner Schnitt + Kopie
            await withPlanLock(dir, (p) => applyOps(p, [{ op: "reviewDone" }]).plan, "schnitt");
            const kopie = join(VIDEO, "eingang/schnitt/fertig", name + ".mp4");
            startJob(key, PY, [join(PIPELINE, "render_cut.py"), dir, "final", "--nur-schnitt", "--kopie", kopie]);
            jobs[key].kopie = kopie;
            return send(res, 200, { ok: true, kopie });
          }
          startJob(key, PY, [join(PIPELINE, "render_cut.py"), dir, opts.quality === "draft" ? "draft" : "final"]);
          return send(res, 200, { ok: true });
        }
        return send(res, 200, jobs[key] || { status: "nie" });
      }
      return send(res, 404, { error: "unbekannt" });
    }

    // Sammlung (B-Roll/Bilder): Vorschaubilder, 720p-Proxy, Originalbild – nur über den Hash aus bibliothek/index.json
    m = p.match(/^\/sammlung\/([0-9a-f]{12})\/(vorschau\/v[0-2]\.jpg|proxy\.mp4|bild)$/);
    if (m) {
      const eintrag = readJson(join(VIDEO, "bibliothek/index.json"), { eintraege: {} }).eintraege[m[1]];
      if (!eintrag) return send(res, 404, { error: "nicht in der Sammlung" });
      if (!existsSync(eintrag.pfad)) return send(res, 404, { error: "Original fehlt" }); // Proxy bleibt im Cache liegen, die Seite soll „Datei fehlt“ zeigen
      const cache = join(VIDEO, "bibliothek/.cache", m[1]);
      if (m[2] === "bild") return eintrag.art === "bild" ? serveFile(req, res, eintrag.pfad) : send(res, 404, { error: "kein Bild" });
      return serveFile(req, res, join(cache, m[2].replace("vorschau/", "")));
    }

    m = p.match(/^\/files\/([^/]+)\/(.+)$/);
    if (m) {
      const dir = safeProject(m[1]); if (!dir) return send(res, 404, { error: "Projekt?" });
      const file = normalize(join(dir, m[2]));
      if (!file.startsWith(dir)) return send(res, 403, { error: "nein" });
      return serveFile(req, res, file);
    }

    const file = normalize(join(APP_DIR, "public", p === "/" ? "index.html" : p));
    if (!file.startsWith(join(APP_DIR, "public"))) return send(res, 403, { error: "nein" });
    return serveFile(req, res, file);
  } catch (e) {
    send(res, 500, { error: String(e) });
  }
}).listen(PORT, "127.0.0.1", () => console.log(`Claude Cutter läuft auf http://localhost:${PORT}`));
