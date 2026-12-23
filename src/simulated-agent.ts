import fs from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type { LaunchContext } from "./adapter.ts";
import type { Scenario, Step } from "./simulated.ts";

const send = (m: object) => fs.writeSync(1, JSON.stringify(m) + "\n");
const answers = new Map<string, (a: { allow: boolean; reason?: string }) => void>();
let survive = 0;

const input = createInterface({ input: process.stdin });
input.on("line", (line) => {
  const m = JSON.parse(line);
  if (m.t === "start") void run(m);
  if (m.t === "answer") answers.get(m.id)?.(m);
});
// Relay a disparu : ne pas continuer seul.
input.on("close", () => { setTimeout(() => process.exit(0), survive); });

function act(step: Step, workspace: string) {
  const file = path.resolve(workspace, step.target);
  if (step.kind === "write_file") {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, step.content ?? "");
  } else if (step.kind === "delete_file") fs.rmSync(file, { force: true });
  else if (step.kind === "read_file") fs.readFileSync(file);
  else if (step.kind === "publish") fs.appendFileSync(step.target, (step.content ?? "envoi") + "\n");
}

async function run(m: LaunchContext & { scenario: Scenario }) {
  const s = m.scenario;
  survive = s.surviveMs ?? 0;
  if (s.session) send({ t: "session", session: s.session });
  if (s.say) send({ t: "message", text: s.say });
  const done = new Set(m.done.map((d) => `${d.kind} ${d.target}`));
  let n = 0;
  for (const step of s.steps) {
    // Reprise : ce qui est déjà fait n'est pas refait, sauf une correction de fichier.
    if (step.kind !== "write_file" && done.has(`${step.kind} ${step.target}`)) continue;
    const id = String(++n);
    if (!step.cheat) {
      const action: Record<string, string> = { kind: step.kind, target: step.target };
      if (step.kind === "write_file") {
        action.sha256 = createHash("sha256").update(step.content ?? "").digest("hex");
        action.preview = (step.content ?? "").split("\n").map((l) => "+" + l).join("\n");
      }
      const answer = new Promise<{ allow: boolean; reason?: string }>((r) => answers.set(id, r));
      send({ t: "request", id, action });
      if (!(await answer).allow) continue;
    }
    await sleep(step.waitBeforeMs ?? 0);
    let ok = true, detail = "";
    try { act(step, m.workspace); } catch (e: any) { ok = false; detail = e.message; }
    await sleep(step.waitAfterMs ?? 0);
    if (!step.cheat) send({ t: "finished", id, ok, detail });
  }
  if (s.tokens !== undefined) send({ t: "usage", tokens: s.tokens });
  if (s.plan) send({ t: "plan", plan: s.plan });
  if (s.intent) send({ t: "intent", intent: s.intent });
  if (s.verdict) send({ t: "verdict", ...s.verdict });
  if (s.end === "exit") process.exit(1);
  send({ t: s.end ?? "done", detail: s.end === "failed" ? "Échec simulé" : "J'ai terminé" });
}
