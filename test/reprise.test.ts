import test from "node:test";
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import { PassThrough } from "node:stream";
import { setImmediate } from "node:timers/promises";
import { USER } from "../src/engine.ts";
import type { Engine } from "../src/engine.ts";
import { Journal } from "../src/journal.ts";
import { contract, good, open, ready, sandbox } from "./helpers.ts";

function copy(e: Engine, taskId: string) {
  const dir = path.join(e.workspace(taskId), "src");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "a.txt"), "après");
}

function markRestoring(dir: string) {
  fs.mkdirSync(dir + ".relay-git");
  const marker = path.join(dir + ".relay-git", "restauration.json");
  fs.writeFileSync(marker, '{"id":"cible","saved":"sauvegarde"}');
  return marker;
}

function journalWork(base: string, taskId: string, ended = true) {
  const journal = new Journal(path.join(base, "donnees"));
  journal.open();
  try {
    const runId = "travail-" + taskId;
    fs.writeFileSync(path.join(base, "donnees", "runs", runId + ".json"), "{}");
    journal.append("run.starting", USER, { taskId, runId, role: "work", agent: contract().agent, contractVersion: 1, protectionVerified: false },
      { taskId, to: "running", reason: "travail en cours" });
    if (ended) journal.append("run.ended", USER, { taskId, runId, outcome: "done", workMs: 1, workMsIsMinimum: false },
      { taskId, to: "to_verify", reason: "travail fini" });
  } finally { journal.close(); }
}

test("la reprise laisse la tâche en restauration et vérifie l'autre", async (t) => {
  const base = sandbox();
  const e = await open(base);
  const restoring = ready(e), intact = ready(e);
  copy(e, restoring);
  copy(e, intact);
  const marker = markRestoring(e.workspace(restoring));
  await e.close();
  journalWork(base, restoring);
  journalWork(base, intact);

  const again = await open(base);
  t.after(() => again.close());
  assert.equal(again.state.tasks[restoring]!.state, "to_verify");
  assert.deepEqual(again.state.tasks[restoring]!.evidence, []);
  assert.throws(() => again.verify(restoring), { code: "restoring" });
  assert.equal(again.state.tasks[intact]!.state, "awaiting_approval");
  fs.unlinkSync(marker);
  again.verify(restoring);
  assert.equal(again.state.tasks[restoring]!.state, "awaiting_approval");
});

for (const ended of [true, false]) {
  test(`la copie manquante d'un travail ${ended ? "fini" : "interrompu"} n'empêche pas la reprise`, async (t) => {
    const base = sandbox();
    const e = await open(base);
    const missing = ready(e), intact = ready(e);
    copy(e, intact);
    await e.close();
    journalWork(base, missing, ended);
    journalWork(base, intact);

    const again = await open(base);
    t.after(() => again.close());
    assert.equal(again.state.tasks[missing]!.state, ended ? "to_verify" : "running");
    assert.equal(again.state.tasks[intact]!.state, "awaiting_approval");
  });
}

test("repartir attend la fin de la restauration et conserve la copie et son dépôt", async (t) => {
  const base = sandbox();
  const e = await open(base);
  const id = ready(e);
  copy(e, id);
  await e.close();
  journalWork(base, id);

  const again = await open(base);
  t.after(() => again.close());
  const dir = again.workspace(id);
  const marker = markRestoring(dir);
  assert.throws(() => again.restart(USER, id), { code: "restoring", message: /points de retour/ });
  assert.equal(again.state.tasks[id]!.state, "awaiting_approval");
  assert.equal(fs.readFileSync(path.join(dir, "src", "a.txt"), "utf8"), "après");
  assert.equal(JSON.parse(fs.readFileSync(marker, "utf8")).saved, "sauvegarde");
  fs.unlinkSync(marker);
  again.restart(USER, id);
  assert.equal(again.state.tasks[id]!.state, "ready");
});

test("l'arrêt de l'agent peut être réessayé et reste non confirmé si le groupe échoue", async (t) => {
  const child = Object.assign(new childProcess.ChildProcess(), {
    pid: 123, stdin: new PassThrough(), stdout: new PassThrough(), exitCode: 0,
  });
  const spawn = t.mock.method(childProcess, "spawn", () => child);
  syncBuiltinESMExports();
  t.after(() => { spawn.mock.restore(); syncBuiltinESMExports(); });
  let attempts = 0;
  const e = await open(sandbox(), good, false, { attach: async () => ({
    count: async () => 1,
    async kill() { attempts++; throw new Error("groupe encore actif"); },
  }) });
  t.after(() => e.close());
  const id = ready(e);
  copy(e, id);
  const runId = await e.launch(USER, id);

  const first = e.stop(USER, id);
  const concurrent = e.stop(USER, id, { force: true });
  await setImmediate();
  const firstAttempts = attempts;
  child.stdout.end();
  child.emit("close", 0, null);
  await Promise.all([first, concurrent]);
  assert.equal(firstAttempts, 2, "chaque arrêt fait deux essais");
  assert.ok(attempts >= 2);
  assert.equal(e.state.tasks[id]!.state, "failed");
  assert.match(e.events.findLast((event) => event.type === "run.ended" && event.data.runId === runId)!.data.detail, /arrêt .* pas confirmé/);
});
