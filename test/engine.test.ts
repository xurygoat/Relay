import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { ATLAS, USER } from "../src/engine.ts";
import type { Contract } from "../src/types.ts";
import { contract, events, good, open, ready, sandbox, until } from "./helpers.ts";

const code = (c: string) => (e: any) => e.code === c;

test("parcours normal : travail, preuve, validation, écriture dans le projet, annulation", async () => {
  const base = sandbox();
  const e = await open(base);
  e.setMode(USER, "auto");
  const id = ready(e);
  await e.launch(ATLAS, id);
  await e.settled(id);
  assert.equal(e.state.tasks[id]!.state, "awaiting_approval");
  assert.throws(() => e.approve(ATLAS, id), code("user_only"));
  const real = path.join(base, "projet/src/a.txt");
  assert.equal(fs.readFileSync(real, "utf8"), "avant", "rien n'est écrit avant l'accord");
  e.approve(USER, id);
  assert.equal(e.state.tasks[id]!.state, "validated");
  assert.equal(fs.readFileSync(real, "utf8"), "après");
  assert.match(e.diff(id)[0]!.text, /-avant/);
  assert.throws(() => e.undo(ATLAS, id), code("user_only"));
  e.undo(USER, id);
  assert.equal(fs.readFileSync(real, "utf8"), "avant");
  assert.ok(!fs.existsSync(path.join(e.workspace(id), ".env")), "les secrets ne sont pas copiés");
  await e.close();
});

test("un contrat incomplet est refusé", async () => {
  const e = await open(sandbox());
  for (const bad of [{ objective: "" }, { scope: ["../x"] }, { scope: ["C:\\x"] }, { criteria: [] }, { proofs: [] }, { verification: "risky" }] as Partial<Contract>[]) {
    assert.throws(() => e.createTask(USER, contract(bad)), code("incomplete"), JSON.stringify(bad));
  }
  await e.close();
});

test("rien ne part sans accord du contrat, ni par Atlas en mode manuel", async () => {
  const e = await open(sandbox());
  const id = e.createTask(ATLAS, contract());
  await assert.rejects(e.launch(USER, id), code("bad_state"));
  assert.throws(() => e.acceptContract(ATLAS, id, 1), code("user_only"));
  e.acceptContract(USER, id, 1);
  await assert.rejects(e.launch(ATLAS, id), code("manual_launch"));
  const v = e.proposeContract({ kind: "agent", name: "Nova" }, id, contract({ scope: ["."] }));
  await assert.rejects(e.launch(USER, id), code("not_accepted"));
  assert.throws(() => e.acceptContract(USER, id, 1), code("not_accepted"));
  e.acceptContract(USER, id, v);
  assert.equal(e.state.tasks[id]!.contracts.length, 2);
  await e.close();
});

test("un refus de X empêche l'action", async () => {
  const base = sandbox();
  const e = await open(base);
  const id = ready(e);
  await e.launch(USER, id);
  await until(() => e.pending().length);
  assert.throws(() => e.answer(ATLAS, e.pending()[0]!.id, true), code("user_only"));
  const a = e.pending()[0]!.id;
  e.answer(USER, a, false);
  assert.throws(() => e.answer(USER, a, true), code("unknown_action"));
  await e.settled(id);
  assert.equal(fs.readFileSync(path.join(e.workspace(id), "src/a.txt"), "utf8"), "avant");
  assert.equal(e.state.tasks[id]!.state, "failed", "l'agent dit « terminé », mais la preuve manque");
  await e.close();
});

test("deux lancements en même temps : un seul part", async () => {
  const e = await open(sandbox());
  e.setMode(USER, "auto");
  const id = ready(e);
  const r = await Promise.allSettled([e.launch(USER, id), e.launch(USER, id)]);
  assert.deepEqual(r.map((x) => x.status).sort(), ["fulfilled", "rejected"]);
  await e.settled(id);
  assert.equal(e.usage().launches, 1);
  await e.close();
});

test("un agent qui écrit sans demander hors du périmètre est bloqué", async () => {
  const e = await open(sandbox(), { steps: [{ kind: "write_file", target: "autre.txt", content: "x", cheat: true }] });
  const id = ready(e);
  await e.launch(USER, id);
  await e.settled(id);
  assert.equal(e.state.tasks[id]!.state, "blocked");
  assert.match(e.state.tasks[id]!.reason, /autre\.txt/);
  await e.close();
});

test("une protection exigée mais non vérifiée bloque le lancement", async () => {
  const e = await open(sandbox());
  const id = ready(e, { protection: "isolated" });
  await assert.rejects(e.launch(USER, id), code("protection"));
  await assert.rejects(e.launch(USER, id), /n'est pas isolée/, "X voit pourquoi");
  assert.equal(e.usage().launches, 0);
  await e.close();
});

test("plafond atteint : le travail en cours continue, rien de nouveau ne part", async () => {
  const base = sandbox();
  const e = await open(base, { steps: [{ ...good.steps[0]!, waitAfterMs: 300 }] });
  e.setMode(USER, "auto");
  const a = ready(e), b = ready(e, { scope: ["autre"] });
  e.setCap(USER, { launches: 1, workMs: 60_000 });
  await e.launch(ATLAS, a);
  await e.runReady(); await e.runReady();
  assert.equal(events(base).filter((x) => x.type === "launch.refused").length, 1, "X est prévenu une seule fois");
  await e.settled(a);
  assert.equal(e.state.tasks[a]!.state, "awaiting_approval");
  assert.equal(e.state.tasks[b]!.state, "ready");
  assert.throws(() => e.setCap(ATLAS, { launches: 99, workMs: 1 }), code("user_only"));
  await e.close();
});

test("arrêt à un point sûr : l'action en cours se termine, puis reprise", async () => {
  const e = await open(sandbox(), { steps: [{ ...good.steps[0]!, waitBeforeMs: 200 }, { kind: "write_file", target: "src/b.txt", content: "b" }] });
  e.setMode(USER, "auto");
  const id = ready(e);
  await e.launch(USER, id);
  await until(() => Object.values(e.state.actions).some((a) => a.status === "started"));
  await e.stop(USER, id);
  assert.equal(e.state.tasks[id]!.state, "paused");
  assert.equal(fs.readFileSync(path.join(e.workspace(id), "src/a.txt"), "utf8"), "après");
  assert.ok(!fs.existsSync(path.join(e.workspace(id), "src/b.txt")));
  assert.deepEqual(await e.runReady(), [], "une pause voulue par X n'est pas annulée par le mode automatique");
  await e.launch(USER, id);
  await e.settled(id);
  assert.equal(e.state.tasks[id]!.state, "awaiting_approval");
  await e.close();
});

test("une preuve devient obsolète si les fichiers changent, et l'accord est refusé", async () => {
  const e = await open(sandbox());
  e.setMode(USER, "auto");
  const id = ready(e);
  await e.launch(USER, id);
  await e.settled(id);
  fs.appendFileSync(path.join(e.workspace(id), "src/a.txt"), "!");
  assert.ok(e.isStale(e.state.tasks[id]!, e.state.tasks[id]!.evidence[0]!));
  assert.throws(() => e.approve(USER, id), code("stale"));
  assert.equal(e.state.tasks[id]!.state, "to_verify");
  e.verify(id);
  e.approve(USER, id);
  await e.close();
});

test("tâche risquée : pas de validation sans un second agent", async () => {
  const e = await open(sandbox(), (c) => c.role === "review" ? { steps: [{ kind: "write_file", target: "src/a.txt", content: "triche" }], verdict: { ok: true, detail: "ok" } } : good);
  e.setMode(USER, "auto");
  const id = ready(e, { verification: "risky", reviewer: { name: "Vega", tool: "sim" } });
  await e.launch(USER, id);
  await e.settled(id);
  assert.equal(e.state.tasks[id]!.state, "to_verify");
  assert.throws(() => e.approve(USER, id), code("bad_state"));
  await e.runReady();
  await e.settled(id);
  assert.equal(e.state.tasks[id]!.state, "awaiting_approval");
  assert.equal(fs.readFileSync(path.join(e.workspace(id), "src/a.txt"), "utf8"), "après", "le vérificateur ne peut pas écrire");
  await e.close();
});

test("dépendances : ordre respecté, boucle refusée", async () => {
  const e = await open(sandbox());
  e.setMode(USER, "auto");
  const a = ready(e), b = ready(e, { dependencies: [a] });
  await assert.rejects(e.launch(USER, b), code("deps"));
  assert.throws(() => e.proposeContract(USER, a, contract({ dependencies: [b] })), code("cycle"));
  await e.close();
});

test("en automatique, un échec est réessayé une seule fois", async () => {
  const e = await open(sandbox(), { steps: [], end: "exit" });
  e.setMode(USER, "auto");
  const id = ready(e);
  for (let i = 0; i < 5; i++) { await e.runReady(); await e.settled(id); }
  assert.equal(e.usage().launches, 2);
  await e.close();
});
