// Tests du projet lancés par Relay après le travail d'un agent.
import test from "node:test";
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import { PassThrough } from "node:stream";
import { ATLAS, USER, type Engine } from "../src/engine.ts";
import { appDataNote, checkCopy, checksDir, dropCheckCopy, launcher, parseCommand } from "../src/checks.ts";
import { editPlan, toContracts } from "../src/plan.ts";
import { openJobs, type Jobs } from "../src/job.ts";
import type { Contract } from "../src/types.ts";
import { contract, events, good, open, ready, runUnisolated, sandbox, until } from "./helpers.ts";

let jobs: Promise<Jobs> | undefined;
const attach = async (pid: number, at: number) => (await (jobs ??= openJobs())).attach(pid, at);
test.after(async () => { await (await jobs)?.close(); });

const check = (code: string): Contract["proofs"][number] => ({ ...parseCommand("node -e x"), args: ["-e", code] });
const proofs = (...codes: string[]) => [...contract().proofs, ...codes.map(check)];
const AFTER = `if (require("fs").readFileSync("src/a.txt", "utf8") !== "après") process.exit(3)`;

async function worked(base: string, ...codes: string[]): Promise<{ e: Engine; id: string }> {
  const e = await open(base, good, false, { attach });
  const id = ready(e, { proofs: proofs(...codes) });
  e.setMode(USER, "auto");
  await e.launch(USER, id); await e.settled(id);
  return { e, id };
}

test("une commande est lue sans interpréteur", () => {
  assert.deepEqual(parseCommand(`npm run "mes tests" --a=b`), { kind: "command", file: "npm", args: ["run", "mes tests", "--a=b"], timeoutMs: 600_000, label: `npm run "mes tests" --a=b` });
  for (const bad of ["", "npm test && rm x", "npm test > f", "cmd /c x", "powershell x", `npm "test`]) assert.throws(() => parseCommand(bad), bad);
});

test("Atlas propose des tests, X les change, et ils restent quand les critères changent", () => {
  const atlas = { name: "Atlas", tool: "sim" };
  const make = (tests: unknown) => toContracts({ taches: [{ objectif: "x", perimetre: ["src"], criteres: ["ok"], tests }] }, atlas, 0).tasks;
  const labels = (t: { contract: Contract }) => t.contract.proofs.flatMap((p) => p.kind === "command" ? [p.label] : []);
  const plan = make(["npm test"]);
  assert.deepEqual(labels(plan[0]!), ["npm test"]);
  assert.deepEqual(plan[0]!.contract.rights, ["write"], "l'agent n'a pas le droit de les lancer");
  assert.throws(() => make(["npm test && echo"]), /ne peut pas être lancé/);
  assert.throws(() => make(["a", "b", "c", "d"]), /3 tests au plus/);
  assert.deepEqual(labels(editPlan(plan, "T1", { criteria: ["autre"] }, [])[0]!), ["npm test"]);
  assert.deepEqual(labels(editPlan(plan, "T1", { tests: [] }, [])[0]!), []);
});

test("rien ne part sans X, même en automatique, puis une réussite permet la validation", async () => {
  const base = sandbox();
  fs.mkdirSync(path.join(base, "projet/node_modules/outil"), { recursive: true });
  fs.writeFileSync(path.join(base, "projet/node_modules/outil/index.js"), "module.exports = 1");
  const { e, id } = await worked(base, `${AFTER}; require("outil"); require("fs").writeFileSync("sortie.txt", "x")`);
  assert.equal(e.state.tasks[id]!.state, "to_verify");
  await e.runReady();
  await e.checksSettled(id); // sans isolation prouvée, Relay s'arrête après la sonde
  assert.ok(!events(base).some((x) => x.type === "check.started"));
  assert.throws(() => e.runChecks(ATLAS, id), /Seul X/);
  assert.throws(() => e.approve(USER, id), /Impossible/);

  await runUnisolated(e, id);
  assert.throws(() => e.runChecks(USER, id), /tests du projet tournent/);
  assert.throws(() => e.cancel(USER, id), /tests du projet tournent/);
  await e.checksSettled(id);
  assert.equal(e.state.tasks[id]!.state, "awaiting_approval");
  assert.deepEqual(e.proofs(id).map((p) => p.status), ["réussi", "réussi"]);
  assert.ok(!fs.existsSync(path.join(e.workspace(id), "sortie.txt")), "la copie de la tâche reste propre");
  assert.ok(!fs.existsSync(checksDir(path.join(base, "donnees"))) || !fs.readdirSync(checksDir(path.join(base, "donnees"))).length);
  assert.ok(fs.existsSync(path.join(base, "projet/node_modules/outil/index.js")), "les dépendances de X sont intactes");

  fs.writeFileSync(path.join(e.workspace(id), "src/a.txt"), "après et modifié");
  assert.deepEqual(e.proofs(id).map((p) => p.status), ["obsolète", "obsolète"]);
  assert.throws(() => e.approve(USER, id), /obsolète/);
  await e.close();
});

test("un test raté va à l'agent avec sa sortie, et X peut continuer sans lui", async () => {
  const base = sandbox();
  const { e, id } = await worked(base, `console.log("la raison"); process.exit(2)`);
  await runUnisolated(e, id); await e.checksSettled(id);
  const t = e.state.tasks[id]!;
  assert.equal(t.state, "failed");
  assert.match(t.evidence.at(-1)!.detail, /la raison/);
  assert.equal(e.pendingChecks(t).length, 1);
  e.skipChecks(USER, id);
  assert.equal(t.state, "awaiting_approval");
  assert.equal(e.proofs(id)[1]!.status, "non testé");
  e.approve(USER, id);
  assert.equal(t.state, "validated");
  await e.close();
  const again = await open(base);
  assert.equal(again.state.tasks[id]!.state, "validated");
  await again.close();
});

test("un programme introuvable n'est ni une réussite ni un échec", async () => {
  const base = sandbox();
  const e = await open(base, good, false, { attach });
  const id = ready(e, { proofs: [...contract().proofs, parseCommand("programme-inconnu-de-relay")] });
  e.setMode(USER, "auto");
  await e.launch(USER, id); await e.settled(id);
  await runUnisolated(e, id); await e.checksSettled(id);
  assert.equal(e.state.tasks[id]!.state, "to_verify");
  assert.match(e.state.tasks[id]!.evidence.at(-1)!.detail, /introuvable/);
  await e.close();
});

test("arrêter les tests ferme aussi ce qu'ils ont lancé", async () => {
  const base = sandbox(), pidFile = path.join(base, "pid").replaceAll("\\", "/");
  const child = `const c = require("child_process").spawn(process.execPath, ["-e", "setTimeout(()=>{},60000)"], { stdio: "ignore" }); require("fs").writeFileSync(${JSON.stringify(pidFile)}, String(c.pid)); setTimeout(()=>{},60000)`;
  const { e, id } = await worked(base, child);
  await runUnisolated(e, id);
  await until(() => fs.existsSync(pidFile) && fs.readFileSync(pidFile, "utf8"));
  const pid = Number(fs.readFileSync(pidFile, "utf8"));
  await e.stopChecks(USER, id);
  await until(() => { try { process.kill(pid, 0); return false; } catch { return true; } });
  assert.equal(e.state.tasks[id]!.state, "to_verify");
  assert.equal(e.state.tasks[id]!.evidence.at(-1)!.ok, null);
  await e.close();
});

test("l'arrêt d'un test est réessayé après un échec, une fois à la fois", async (t) => {
  const child = Object.assign(new childProcess.ChildProcess(), { pid: 123, stdin: new PassThrough() });
  const spawn = t.mock.method(childProcess, "spawn", () => child);
  syncBuiltinESMExports();
  t.after(() => { spawn.mock.restore(); syncBuiltinESMExports(); });
  let attempts = 0;
  const launch = launcher(async () => ({
    count: async () => 0,
    async kill() { if (++attempts <= 2) throw new Error("groupe encore actif"); },
  }));
  const { stop } = launch("node", [], { cwd: import.meta.dirname, env: {} });
  const first = stop();
  assert.equal(stop(), first);
  await assert.rejects(first, /groupe encore actif/);
  assert.equal(attempts, 2, "chaque arrêt fait deux essais");
  const retry = stop();
  assert.equal(stop(), retry);
  await retry;
  await stop();
  assert.equal(attempts, 3);
});

test("sans groupe fermé, le test n'est pas lancé", async () => {
  const base = sandbox(), mark = path.join(base, "lancé").replaceAll("\\", "/");
  const e = await open(base, good);
  const id = ready(e, { proofs: proofs(`require("fs").writeFileSync(${JSON.stringify(mark)}, "x")`) });
  e.setMode(USER, "auto");
  await e.launch(USER, id); await e.settled(id);
  (e as any).opt.attach = async () => { throw new Error("groupe refusé"); };
  await runUnisolated(e, id); await e.checksSettled(id);
  assert.match(e.state.tasks[id]!.evidence.at(-1)!.detail, /groupe refusé/);
  assert.equal(e.state.tasks[id]!.state, "to_verify");
  assert.ok(!fs.existsSync(mark));
  delete (e as any).opt.attach;
  await e.close();
});

test("coupure pendant un test : il est noté interrompu et rien ne repart seul", async () => {
  const base = sandbox();
  const { e, id } = await worked(base, AFTER);
  await e.close();
  const journal = path.join(base, "donnees/journal.jsonl");
  const { Journal } = await import("../src/journal.ts");
  const j = new Journal(path.dirname(journal)); j.open();
  j.append("check.started", USER, { taskId: id, checkId: "c1", index: 1, label: "x", contractVersion: 1 }); j.close();
  const left = path.join(base, "donnees/essais/c1");
  fs.mkdirSync(path.join(base, "projet/node_modules"), { recursive: true });
  fs.writeFileSync(path.join(base, "projet/node_modules/garde"), "x");
  fs.mkdirSync(path.dirname(left), { recursive: true });
  checkCopy(e.workspace(id), path.join(base, "projet"), left);

  const again = await open(base, good, false, { attach });
  assert.equal(again.state.tasks[id]!.checking, undefined);
  assert.equal(again.state.tasks[id]!.state, "to_verify");
  assert.equal(events(base).filter((x) => x.type === "check.started").length, 1);
  assert.ok(!fs.existsSync(left));
  assert.ok(fs.existsSync(path.join(base, "projet/node_modules/garde")));
  dropCheckCopy(left);
  await again.close();
});

test("X exige l'isolation pour une tâche, et rien d'autre ne la retire", () => {
  const plan = toContracts({ taches: [{ objectif: "x", perimetre: ["src"], criteres: ["ok"], isolated: true }] }, { name: "Atlas", tool: "sim" }, 0).tasks;
  assert.equal(plan[0]!.contract.protection, "standard");
  const strict = editPlan(plan, "T1", { isolated: true }, []);
  assert.equal(strict[0]!.contract.protection, "isolated");
  assert.equal(editPlan(strict, "T1", { objective: "y" }, [])[0]!.contract.protection, "isolated");
});

test("des dépendances placées dans AppData : Relay dit pourquoi l'isolation manque et quoi faire", async () => {
  const base = sandbox(), projectDir = path.join(base, "AppData", "Local", "projet");
  fs.cpSync(path.join(base, "projet"), projectDir, { recursive: true });
  assert.equal(appDataNote(projectDir), "", "sans dépendances, la copie suffit à l'isolation");
  fs.mkdirSync(path.join(projectDir, "node_modules", "d"), { recursive: true });
  const e = await open(base, good, false, { attach, projectDir });
  const id = ready(e, { proofs: proofs("process.exit(0)") });
  e.setMode(USER, "auto");
  await e.launch(USER, id); await e.settled(id);
  e.runChecks(USER, id); await e.checksSettled(id);
  const t = e.state.tasks[id]!;
  assert.match(t.checkIsolation!.reason, /node_modules.*dans AppData.*déplace le projet hors d’AppData/);
  assert.equal(events(base).filter((x) => x.type === "check.started").length, 0);
  await e.close();
});
