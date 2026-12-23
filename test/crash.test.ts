import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { USER } from "../src/engine.ts";
import { Journal } from "../src/journal.ts";
import type { Scenario } from "../src/simulated.ts";
import { events, good, open, ready, sandbox, until } from "./helpers.ts";

/** Lance un moteur dans un autre processus et le tue dès que la condition est vraie. */
async function crash(base: string, s: Scenario, when: () => unknown) {
  const p = spawn(process.execPath, [fileURLToPath(new URL("./crash-child.ts", import.meta.url)), base, JSON.stringify(s)], { stdio: ["ignore", "ignore", "inherit"] });
  const gone = new Promise((r) => p.once("exit", r));
  await until(when);
  p.kill("SIGKILL");
  await gone;
}
const started = (base: string) => events(base).some((e) => e.type === "action.started");
const file = (base: string) => path.join(base, "donnees/workspaces/T1/src/a.txt");

test("tué après un envoi externe : incertaine, jamais relancée seule, un seul envoi", async () => {
  const base = sandbox();
  const log = path.join(base, "envois.log");
  const s: Scenario = { steps: [{ kind: "publish", target: log, content: "envoi", waitAfterMs: 5000 }, ...good.steps] };
  await crash(base, s, () => fs.existsSync(log));
  let e = await open(base, s);
  assert.equal(e.state.tasks.T1!.state, "uncertain");
  assert.deepEqual(await e.runReady(), []);
  await assert.rejects(e.launch(USER, "T1"), (x: any) => x.code === "bad_state");
  await e.close();
  e = await open(base, s);
  assert.equal(e.state.tasks.T1!.state, "uncertain", "toujours incertaine après une seconde ouverture");
  const [a] = e.uncertainActions("T1");
  assert.throws(() => e.resolveUncertain(USER, "T1", {}), (x: any) => x.code === "bad_state");
  e.resolveUncertain(USER, "T1", { [a!.id]: "done" });
  await e.launch(USER, "T1");
  await e.settled("T1");
  assert.equal(e.state.tasks.T1!.state, "awaiting_approval");
  assert.equal(fs.readFileSync(log, "utf8"), "envoi\n");
  await e.close();
});

test("tué après une écriture : le fichier prouve qu'elle est faite", async () => {
  const base = sandbox();
  await crash(base, { steps: [{ ...good.steps[0]!, waitAfterMs: 5000 }] }, () => fs.existsSync(file(base)) && fs.readFileSync(file(base), "utf8") === "après");
  const e = await open(base);
  assert.equal(e.state.tasks.T1!.state, "interrupted");
  assert.deepEqual(Object.values(e.state.actions).map((a) => a.status), ["done"]);
  await e.runReady();
  await e.settled("T1");
  assert.equal(e.state.tasks.T1!.state, "awaiting_approval");
  await e.close();
});

test("tué avant une écriture : le fichier prouve qu'elle n'est pas faite", async () => {
  const base = sandbox();
  await crash(base, { steps: [{ ...good.steps[0]!, waitBeforeMs: 5000 }] }, () => started(base));
  const e = await open(base);
  assert.equal(e.state.tasks.T1!.state, "interrupted");
  assert.deepEqual(Object.values(e.state.actions).map((a) => a.status), ["not_done"]);
  await e.close();
});

test("programme encore actif après le crash : incertaine, et X ne peut pas reprendre avant sa fin", async () => {
  const base = sandbox();
  await crash(base, { steps: [{ ...good.steps[0]!, waitBeforeMs: 5000 }] }, () => started(base));
  // Un programme témoin prend la place de l'agent dans le journal : même situation sur tous les systèmes.
  const witness = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  const over = new Promise((r) => witness.once("exit", r));
  const j = new Journal(path.join(base, "donnees"));
  const run = j.open().find((e) => e.type === "run.starting")!.data;
  j.append("run.spawned", USER, { runId: run.runId, taskId: run.taskId, pid: witness.pid });
  j.close();
  const e = await open(base);
  try {
    assert.equal(e.state.tasks.T1!.state, "uncertain");
    const answers = Object.fromEntries(e.uncertainActions("T1").map((a) => [a.id, "not_done" as const]));
    assert.throws(() => e.resolveUncertain(USER, "T1", answers), (x: any) => x.code === "program_alive");
    witness.kill("SIGKILL");
    await over;
    e.resolveUncertain(USER, "T1", answers);
    assert.equal(e.state.tasks.T1!.state, "interrupted");
  } finally {
    witness.kill("SIGKILL");
    await e.close();
  }
});

test("agent qui voudrait continuer sans Relay : fermé par Windows, détecté sous Linux", async () => {
  const base = sandbox();
  await crash(base, { steps: [{ ...good.steps[0]!, waitBeforeMs: 60_000 }], surviveMs: 60_000 }, () => started(base));
  const e = await open(base);
  const pid = Object.values(e.state.runs)[0]!.pid!;
  try {
    assert.equal(e.state.tasks.T1!.state, process.platform === "win32" ? "interrupted" : "uncertain");
  } finally {
    try { process.kill(pid, "SIGKILL"); } catch (x: any) { if (x.code !== "ESRCH") throw x; }
    await e.close();
  }
});

test("tué à des moments au hasard : le journal reste lisible et rien n'est doublé", async () => {
  for (let i = 0; i < 12; i++) {
    const base = sandbox();
    const log = path.join(base, "envois.log");
    const s: Scenario = { steps: [good.steps[0]!, { kind: "publish", target: log, content: "envoi" }, { kind: "write_file", target: "src/b.txt", content: "b" }] };
    const n = 3 + i;
    await crash(base, s, () => events(base).length >= n);
    const e = await open(base, s);
    const t = e.state.tasks.T1;
    if (t?.state === "uncertain") {
      const sent = fs.existsSync(log) ? "done" : "not_done";
      const answers = Object.fromEntries(e.uncertainActions("T1").map((a) => [a.id, a.request.kind === "publish" ? sent : "not_done"] as const));
      // Machine chargée : l'agent peut mettre plus de 2 secondes à se fermer. Relay refuse alors, à raison.
      await until(() => { try { e.resolveUncertain(USER, "T1", answers); return true; } catch (x: any) { if (x.code !== "program_alive") throw x; return false; } });
    }
    if (t && ["ready", "interrupted"].includes(t.state)) {
      e.setMode(USER, "auto");
      await e.launch(USER, "T1");
      while (t.activeRun) { for (const a of e.pending()) e.answer(USER, a.id, true); await new Promise((r) => setTimeout(r, 5)); }
      assert.equal(t.state, "awaiting_approval");
      assert.equal(fs.readFileSync(log, "utf8"), "envoi\n");
    }
    await e.close();
  }
});

test("dernière ligne coupée : réparée. Milieu abîmé : ouverture refusée", async () => {
  const base = sandbox();
  const j = path.join(base, "donnees/journal.jsonl");
  let e = await open(base);
  ready(e);
  await e.close();
  fs.appendFileSync(j, '{"seq":99,"ty');
  e = await open(base);
  assert.equal(e.state.tasks.T1!.state, "ready");
  await e.close();
  const text = fs.readFileSync(j, "utf8");
  fs.writeFileSync(j, text.replace("Changer a.txt", "Changer b.txt"));
  await assert.rejects(open(base), /abîmé/);
  assert.ok(fs.readFileSync(j, "utf8").includes("Changer b.txt"), "le fichier abîmé n'est pas touché");
});

test("un seul moteur par dossier, et l'état relu est identique", async () => {
  const base = sandbox();
  const e = await open(base);
  e.setMode(USER, "auto");
  const id = ready(e);
  await e.launch(USER, id);
  await e.settled(id);
  await assert.rejects(open(base), /déjà ouvert/);
  const before = structuredClone(e.state);
  await e.close();
  const again = await open(base);
  assert.deepEqual(again.state, before);
  await again.close();
});
