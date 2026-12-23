// Défauts trouvés en parcourant la page comme X, sur la 0.6.1.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { App } from "../src/app.ts";
import { USER } from "../src/engine.ts";
import { createRole, assign, readTeam } from "../src/team.ts";
import { SimulatedAdapter } from "../src/simulated.ts";
import { openJobs, type Jobs } from "../src/job.ts";
import { contract, good, open, ready, runUnisolated, sandbox, until } from "./helpers.ts";

// Sous Windows, Relay refuse de lancer un test qu'il ne pourrait pas arrêter : il lui faut un groupe de programmes.
let jobs: Promise<Jobs> | undefined;
const attach = async (pid: number, at: number) => (await (jobs ??= openJobs())).attach(pid, at);
test.after(async () => { await (await jobs)?.close(); });

test("réécrire un fichier de la copie n'est pas annoncé comme une action peut-être déjà faite", async () => {
  const base = sandbox();
  const write = (content: string) => ({ kind: "write_file" as const, target: "src/a.txt", content });
  const out = path.join(base, "envoi.txt");
  const send = { kind: "publish" as const, target: out };
  const e = await open(base, { steps: [write("un"), send, write("après"), send] });
  const id = ready(e);
  await e.launch(USER, id);
  const seen: [string, boolean][] = [];
  for (let n = 0; n < 4; n++) {
    await until(() => e.pending().length);
    const a = e.pending()[0]!;
    seen.push([a.request.kind, e.alreadyTried(a)]);
    e.answer(USER, a.id, true);
  }
  await e.settled(id);
  assert.deepEqual(seen, [["write_file", false], ["publish", false], ["write_file", false], ["publish", true]]);
  await e.close();
});

test("la page sait qu'un agent a travaillé, pour montrer ses changements avant un test", async () => {
  const base = sandbox();
  const app = new App(path.join(base, "relay"), {
    simulation: new SimulatedAdapter(() => ({ steps: [{ kind: "write_file", target: "src/a.txt", content: "après" }] })),
  });
  const id = app.addProject(path.join(base, "projet"));
  const e = await app.engine(id);
  const task = ready(e, { agent: { name: "Nova", tool: "simulation" }, proofs: [{ kind: "command", label: "essai", file: "node", args: ["-e", "0"], timeoutMs: 10_000 }] });
  assert.equal(((await app.view(id)) as any).tasks[0].worked, false);
  await e.launch(USER, task);
  await until(() => e.pending().length);
  e.answer(USER, e.pending()[0]!.id, true);
  await e.settled(task);
  const v = (await app.view(id)) as any;
  assert.equal(v.tasks[0].state, "to_verify");
  assert.equal(v.tasks[0].worked, true);
  const d = (await app.act(id, "diff", { task })) as any;
  assert.equal(d.files[0].path, "src/a.txt");
  await app.close();
});

test("un droit manquant est dit en français", () => {
  const team = createRole(readTeam(sandbox(), [{ tool: "sim", label: "Simulation" }]), { kind: "work", name: "Ada", mission: "Documenter", tool: "sim", model: "", rights: [] });
  const ada = team.roles.find((r) => r.name === "Ada")!;
  assert.throws(() => assign(team, contract(), ada.id), /n’a pas le droit de modifier les fichiers, demandé par le contrat/);
});

test("un test en cours est rendu à part, pour être mesuré hors de Relay", async () => {
  const base = sandbox();
  const e = await open(base, good, false, { attach });
  const id = ready(e, { proofs: [{ kind: "command", label: "lent", file: "node", args: ["-e", "setTimeout(() => {}, 60000)"], timeoutMs: 30_000 }] });
  await e.launch(USER, id);
  await until(() => e.pending().length);
  e.answer(USER, e.pending()[0]!.id, true);
  await e.settled(id);
  assert.deepEqual(e.checkRoots(), []);
  await runUnisolated(e, id);
  await until(() => e.checkRoots().length);
  assert.ok(e.checkRoots()[0]!.pid > 0);
  await e.stopChecks(USER, id);
  assert.deepEqual(e.checkRoots(), []);
  await e.close();
});
