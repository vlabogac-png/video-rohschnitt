import { test } from "node:test";
import assert from "node:assert/strict";
import { ProjektSperre, claudeArgs } from "../../app/claude_job.mjs";

const basis = { prompt: "Hallo", sessionId: "11111111-2222-3333-4444-555555555555", pipeline: "/p", py: "/venv/python" };

test("claudeArgs erstes Mal session-id", () => {
  const a = claudeArgs({ ...basis, neu: true });
  assert.deepEqual(a.slice(0, 2), ["-p", "Hallo"]);
  assert.equal(a[a.indexOf("--session-id") + 1], basis.sessionId);
  assert.ok(!a.includes("--resume"));
  assert.equal(a[a.indexOf("--output-format") + 1], "json");
});

test("claudeArgs danach resume", () => {
  const a = claudeArgs({ ...basis, neu: false });
  assert.equal(a[a.indexOf("--resume") + 1], basis.sessionId);
  assert.ok(!a.includes("--session-id"));
});

test("claudeArgs ohne Sitzung (Planen)", () => {
  const a = claudeArgs({ ...basis, sessionId: null });
  assert.ok(!a.includes("--resume") && !a.includes("--session-id"));
});

test("nie --bare, nur Pipeline-Werkzeuge und Read", () => {
  const a = claudeArgs({ ...basis, neu: true });
  assert.ok(!a.includes("--bare"));
  const tools = a.slice(a.indexOf("--allowedTools") + 1, a.indexOf("--allowedTools") + 4);
  assert.deepEqual(tools, ["Bash(python3 /p/*)", "Bash(/venv/python /p/*)", "Read"]);
});

test("nur ein Claude-Auftrag pro Projekt", () => {
  const s = new ProjektSperre();
  assert.equal(s.belegen("A"), true);
  assert.equal(s.belegen("A"), false);
  assert.equal(s.belegen("B"), true);
  s.freigeben("A");
  assert.equal(s.belegen("A"), true);
  assert.equal(s.belegt("B"), true);
});
