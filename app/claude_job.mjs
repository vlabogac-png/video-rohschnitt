// Claude im Hintergrund (claude -p über das Abo, nie --bare): Argumente bauen und pro Projekt nur einen Auftrag zulassen.

// Erster Chat-Aufruf legt die Sitzung mit fester id an, alle weiteren setzen sie fort (Verlauf pro Video).
// Ohne sessionId (z. B. Planen) läuft ein einzelner, unabhängiger Aufruf.
export function claudeArgs({ prompt, sessionId, neu, pipeline, py }) {
  const args = ["-p", prompt, "--output-format", "json",
    "--allowedTools", `Bash(python3 ${pipeline}/*)`, `Bash(${py} ${pipeline}/*)`, "Read"];
  if (sessionId) args.push(neu ? "--session-id" : "--resume", sessionId);
  return args;
}

// Pro Projekt höchstens ein Claude-Auftrag (Planen oder Chat) – sonst schreiben zwei Läufe gleichzeitig am Plan
export class ProjektSperre {
  #belegt = new Set();
  belegen(key) { if (this.#belegt.has(key)) return false; this.#belegt.add(key); return true; }
  freigeben(key) { this.#belegt.delete(key); }
  belegt(key) { return this.#belegt.has(key); }
}
