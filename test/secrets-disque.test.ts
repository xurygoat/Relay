// De faux secrets passent partout où un texte entre dans Relay, puis tout le dossier de données est relu.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { App } from "../src/app.ts";
import { parseCommand } from "../src/checks.ts";
import { openJobs } from "../src/job.ts";
import { SimulatedAdapter } from "../src/simulated.ts";
import { ready, runUnisolated, sandbox, until } from "./helpers.ts";

const S = {
  message: "ghp_" + "Ab1".repeat(12), plan: "sk-" + "Cd2".repeat(12), parole: "Ef3Gh4".repeat(4), test: "AKIA" + "IJ5K".repeat(4), note: "xoxb-" + "Lm6".repeat(8),
};

test("un secret reconnu n'est écrit nulle part dans les données de Relay", async (t) => {
  const base = sandbox(), root = path.join(base, "relay"), jobs = await openJobs();
  t.after(async () => { await app.close(); await jobs.close(); });
  const app = new App(root, { simulation: new SimulatedAdapter((c) => c.role === "plan"
    ? { steps: [], say: `J'ai vu la clé ${S.plan}.`, plan: { resume: "Un essai", taches: [{ objectif: `Retirer ${S.plan}`, perimetre: ["src"], criteres: ["fait"] }] } }
    : { steps: [{ kind: "write_file", target: "src/a.txt", content: "après" }], say: `password=${S.parole}` }) });
  const id = app.addProject(path.join(base, "projet"));
  app.setTool("simulation", "sonnet");
  const e = await app.engine(id);
  (e as any).opt.attach = (pid: number, at: number) => jobs.attach(pid, at);
  (e as any).opt.openCheckSandbox = undefined;
  await app.act(id, "ask", { text: `Voici mon jeton ${S.message}` });
  await until(() => e.state.plans.length);
  const task = ready(e, { agent: { name: "Nova", tool: "simulation" }, proofs: [{ ...parseCommand("node x"), args: ["-e", `console.log("clé " + ["AKIA", "${S.test.slice(4)}"].join("")); process.exit(1)`] }] });
  await app.act(id, "launch", { task });
  await until(() => e.pending().length);
  await app.act(id, "answer", { action: e.pending()[0]!.id, allow: true });
  await e.settled(task);
  await runUnisolated(e, task); await e.checksSettled(task);
  assert.equal(e.state.tasks[task]!.state, "failed");
  await app.act(id, "memoryAdd", { version: ((await app.act(id, "memory", {})) as any).version, saisie: { type: "fait", texte: `Le jeton est ${S.note}` } });
  await app.close();
  const files = fs.readdirSync(root, { recursive: true, encoding: "utf8" }).filter((f) => fs.statSync(path.join(root, f)).isFile());
  const all = files.map((f) => [f, fs.readFileSync(path.join(root, f), "utf8")] as const);
  assert.ok(all.some(([f, text]) => f.endsWith("journal.jsonl") && text.split("[masqué]").length > 4), "les textes sont bien passés par le journal");
  for (const [name, secret] of Object.entries(S)) assert.deepEqual(all.filter(([, text]) => text.includes(secret)).map(([f]) => f), [], name);
});
