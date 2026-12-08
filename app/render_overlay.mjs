// Grafik-Einblendungen eines Projekts Bild für Bild als Videos mit Alpha rendern (Chrome per DevTools-Protokoll).
// Usage: node app/render_overlay.mjs <projektordner> [--vorschlaege]
// Ergebnis: <proj>/einblendungen/<id>.mov (qtrle, argb, volle 1080×1920-Bühne) bzw. <id>.png bei statischen,
// dazu einblendungen/index.json {id: {datei, start, ende, key}} mit Ergebniszeiten. Unveränderte kommen aus dem Cache.
// Vollbild-B-Roll und Vollbild-Bilder setzt render_cut.py direkt per ffmpeg ein, nicht dieses Skript.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { extname, join, normalize, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const APP = resolve(import.meta.dirname);
const PUBLIC = join(APP, "public");
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const BIB = process.env.CUTTER_BIBLIOTHEK || join(homedir(), "Claude/video/bibliothek");
const FPS = 30;
const FALLBACK_GESICHT = { x: 300, y: 250, w: 480, h: 600 };
const TYP = { ".html": "text/html; charset=utf-8", ".mjs": "text/javascript", ".js": "text/javascript", ".woff2": "font/woff2",
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp" };

export function bildzeiten(dauer, fps) {
  const n = Math.max(1, Math.round(dauer * fps));
  return Array.from({ length: n }, (_, i) => i / fps);
}

// Nacheinander aufnehmen (nie mehrere Bilder parallel – 8 GB RAM)
export async function cdpFrames(zeiten, aufnahme) {
  const out = [];
  for (const t of zeiten) out.push(await aufnahme(t));
  return out;
}

// Kleiner statischer Server für die Render-Seite, Vorlagen, Schriften und Sammlungs-Bilder
function starteServer() {
  const server = createServer((req, res) => {
    const p = decodeURIComponent(new URL(req.url, "http://x").pathname);
    let datei = null;
    const m = p.match(/^\/sammlung\/([0-9a-f]{12})\/bild$/);
    if (m) {
      const e = JSON.parse(readFileSync(join(BIB, "index.json"), "utf8")).eintraege?.[m[1]];
      datei = e?.art === "bild" ? e.pfad : null;
    } else {
      const f = normalize(join(PUBLIC, p));
      datei = f.startsWith(PUBLIC) ? f : null;
    }
    if (!datei || !existsSync(datei) || !statSync(datei).isFile()) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { "content-type": TYP[extname(datei).toLowerCase()] || "application/octet-stream" });
    createReadStream(datei).pipe(res);
  });
  return new Promise((ok) => server.listen(0, "127.0.0.1", () => ok(server)));
}

// Minimaler DevTools-Client über das eingebaute WebSocket
async function starteChrome() {
  const profil = mkdtempSync(join(tmpdir(), "cutter-chrome-"));
  const proc = spawn(CHROME, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profil}`, "--hide-scrollbars",
    "--disable-gpu", "--window-size=1080,1920", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
  const wsUrl = await new Promise((ok, fail) => {
    let puffer = "";
    const zeit = setTimeout(() => fail(new Error("Chrome startet nicht")), 20000);
    proc.stderr.on("data", (d) => {
      puffer += d;
      const m = puffer.match(/DevTools listening on (ws:\/\/\S+)/);
      if (m) { clearTimeout(zeit); ok(m[1]); }
    });
  });
  const ws = new WebSocket(wsUrl);
  await new Promise((ok, fail) => { ws.onopen = ok; ws.onerror = fail; });
  let nr = 0;
  const offen = new Map();
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && offen.has(msg.id)) {
      const { ok, fail } = offen.get(msg.id);
      offen.delete(msg.id);
      msg.error ? fail(new Error(msg.error.message)) : ok(msg.result);
    }
  };
  const senden = (method, params = {}, sessionId) => new Promise((ok, fail) => {
    const id = ++nr;
    offen.set(id, { ok, fail });
    ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
  const { targetId } = await senden("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await senden("Target.attachToTarget", { targetId, flatten: true });
  const seite = (method, params) => senden(method, params, sessionId);
  await seite("Emulation.setDeviceMetricsOverride", { width: 1080, height: 1920, deviceScaleFactor: 1, mobile: false });
  await seite("Emulation.setDefaultBackgroundColorOverride", { color: { r: 0, g: 0, b: 0, a: 0 } });
  // erst warten, bis Chrome wirklich beendet ist – sonst schreibt es beim Löschen noch ins Profil (ENOTEMPTY)
  const beenden = async () => {
    try { ws.close(); } catch {}
    const ende = new Promise((ok) => proc.once("exit", ok));
    proc.kill();
    await Promise.race([ende, new Promise((ok) => setTimeout(ok, 5000))]);
    try { rmSync(profil, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {}
  };
  return { seite, beenden };
}

async function warteBereit(seite) {
  for (let i = 0; i < 200; i++) {
    const r = await seite("Runtime.evaluate", { expression: "window.bereit === true", returnByValue: true });
    if (r.result?.value) return;
    await new Promise((ok) => setTimeout(ok, 50));
  }
  throw new Error("Render-Seite wird nicht fertig");
}

async function main() {
  const proj = resolve(process.argv[2]);
  const { keepRanges } = await import(pathToFileURL(join(PUBLIC, "schnitt-core.mjs")));
  const { sichtbar, platzFuer } = await import(pathToFileURL(join(PUBLIC, "ein-core.mjs")));
  const { TYPEN } = await import(pathToFileURL(join(PUBLIC, "ein-vorlagen.mjs")));
  const plan = JSON.parse(readFileSync(join(proj, "schnitt.json"), "utf8"));
  const analyse = existsSync(join(proj, "bildanalyse.json")) ? JSON.parse(readFileSync(join(proj, "bildanalyse.json"), "utf8")) : {};
  const gesicht = analyse.gesicht || FALLBACK_GESICHT, zonen = plan.untertitel?.zonen;
  const keep = keepRanges(plan.duration, plan.cuts.map((c) => ({ ...c, active: c.active !== false })));
  const ordner = join(proj, "einblendungen");
  mkdirSync(ordner, { recursive: true });
  const altIndex = existsSync(join(ordner, "index.json")) ? JSON.parse(readFileSync(join(ordner, "index.json"), "utf8")) : {};
  // --vorschlaege: offene Vorschläge mitrendern (fürs Storyboard); das fertige Video nimmt trotzdem nur angenommene
  const status = process.argv.includes("--vorschlaege") ? ["angenommen", "vorschlag"] : ["angenommen"];
  const grafiken = (plan.graphics || []).filter((g) => g.stil === "sw" && status.includes(g.status) && g.type !== "broll"
    && !(g.type === "bild" && !g.params?.karte));
  const index = {};
  let chrome = null, server = null;
  try {
    for (const g of grafiken) {
      const s = sichtbar(g, keep);
      if (!s) { console.error(`  ${g.id} liegt im Schnitt – übersprungen`); continue; }
      const platz = platzFuer(g, gesicht, zonen), dauer = s.end - s.start;
      const daten = { g: { type: g.type, params: g.params || {}, datei: g.datei, start: g.start, end: g.end }, platz, base: "/sammlung/", stil: plan.einStil || "fein" };
      const key = createHash("sha1").update(JSON.stringify({ ...daten, dauer })).digest("hex").slice(0, 12);
      const statisch = TYPEN[g.type]?.statisch;
      const datei = `${g.id}.${statisch ? "png" : "mov"}`;
      if (altIndex[g.id]?.key === key && existsSync(join(ordner, datei))) { index[g.id] = { ...altIndex[g.id], start: s.start, ende: s.end }; continue; }
      server ??= await starteServer();
      chrome ??= await starteChrome();
      const url = `http://127.0.0.1:${server.address().port}/einblendung-render.html?k=${key}#${encodeURIComponent(JSON.stringify(daten))}`;
      await chrome.seite("Page.navigate", { url });
      await warteBereit(chrome.seite);
      const bilder = mkdtempSync(join(tmpdir(), `cutter-${g.id}-`));
      try {
        await cdpFrames(statisch ? [dauer] : bildzeiten(dauer, FPS), async (t) => {
          await chrome.seite("Runtime.evaluate", { expression: `window.setzeZeit(${t})` });
          const { data } = await chrome.seite("Page.captureScreenshot", { format: "png" });
          const f = join(bilder, `${String(readdirSync(bilder).length).padStart(5, "0")}.png`);
          writeFileSync(f, Buffer.from(data, "base64"));
          return f;
        });
        if (statisch) writeFileSync(join(ordner, datei), readFileSync(join(bilder, "00000.png")));
        else {
          const r = spawnSync("ffmpeg", ["-v", "error", "-y", "-framerate", String(FPS), "-i", join(bilder, "%05d.png"),
            "-c:v", "qtrle", "-pix_fmt", "argb", join(ordner, datei)], { stdio: ["ignore", "inherit", "inherit"] });
          if (r.status !== 0) throw new Error(`ffmpeg für ${g.id} fehlgeschlagen`);
        }
      } finally { rmSync(bilder, { recursive: true, force: true }); }
      index[g.id] = { datei, start: s.start, ende: s.end, key };
      console.error(`  Grafik ${g.id} (${g.type}) gerendert`);
    }
  } finally {
    await chrome?.beenden();
    server?.close();
  }
  for (const f of readdirSync(ordner)) {  // Reste alter Grafiken aufräumen
    if (f !== "index.json" && !Object.values(index).some((o) => o.datei === f)) unlinkSync(join(ordner, f));
  }
  writeFileSync(join(ordner, "index.json"), JSON.stringify(index, null, 1));
  console.log(JSON.stringify(index));
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) main().catch((e) => { console.error(e.message); process.exit(1); });
