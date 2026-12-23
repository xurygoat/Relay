import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { ATLAS, Engine, USER } from "../src/engine.ts";
import { briefing, LIMITS } from "../src/briefing.ts";
import { nextLaunches, situation } from "../src/follow.ts";
import { apply, emptyState } from "../src/state.ts";
import type { EventRecord, TaskState } from "../src/types.ts";
import { SimulatedAdapter, type Scenario } from "../src/simulated.ts";
import type { LaunchContext } from "../src/adapter.ts";
import { contract, good, open, ready, sandbox, until } from "./helpers.ts";

const code = (c: string) => (e: any) => e.code === c;
const vega = { name: "Vega", tool: "sim" };
const write = (target: string, content = "x", wait = 0): Scenario => ({ steps: [{ kind: "write_file", target, content, waitBeforeMs: wait }] });
const manual = [{ kind: "manual" as const, description: "à voir" }];

/** Comme app.ts : après chaque événement utile, Atlas lance la suite puis fait le point. */
async function follow(base: string, scenario: (c: LaunchContext) => Scenario) {
  const seen: LaunchContext[] = [];
  let e: Engine | undefined, busy: Promise<void> = Promise.resolve();
  const tick = () => { busy = busy.then(async () => { await e?.runReady(); e?.reportPlans(); }); };
  e = await open(base, (c) => { seen.push(structuredClone(c)); return scenario(c); }, false, { onEvent: (x) => { if (!/^(atlas|launch)\./.test(x.type)) setImmediate(tick); } });
  const eng = e;
  return { e: eng, seen, close: async () => { e = undefined; await busy; await eng.close(); } };
}
const reports = (e: Engine) => e.events.filter((x) => x.type === "atlas.report").map((x) => x.data.text as string);
const works = (seen: LaunchContext[], id = "T1") => seen.filter((c) => c.taskId === id && c.role === "work");
const plan = (...taches: object[]) => ({ steps: [], plan: { resume: "Refaire le site", taches } });
async function accept(e: Engine) {
  await e.askAtlas(USER, "Demande très longue de X", { name: "Atlas", tool: "sim" });
  await e.atlasSettled();
  e.acceptPlan(USER, e.state.plans.at(-1)!.id);
}

test("plan complet : tâches indépendantes en parallèle, suite après l'accord de X, bilan", async () => {
  const base = sandbox();
  const { e, seen, close } = await follow(base, (c) => c.role === "plan"
    ? plan({ objectif: "Page A", perimetre: ["a"], criteres: ["A existe"] }, { objectif: "Page B", perimetre: ["b"], criteres: ["B existe"] }, { objectif: "Lien", perimetre: ["c"], criteres: ["C existe"], apres: [1, 2] })
    : { ...write(`${c.contract!.scope[0]}/f.txt`, "ok", 400), say: `Fait ${c.taskId}` });
  e.setMode(USER, "auto");
  await accept(e);
  await until(() => e.state.tasks.T1!.activeRun && e.state.tasks.T2!.activeRun);
  assert.equal(e.state.tasks.T3!.state, "ready");
  await until(() => reports(e).length === 1);
  assert.match(reports(e)[0]!, /0 sur 3/);
  assert.match(reports(e)[0]!, /T1 \(Page A\) : à toi de décider, 1 critère non testé/);
  assert.match(reports(e)[0]!, /T3 \(Lien\) : attend T1, T2/);
  assert.match(situation(e.state), /T1 \(Page A\)/);
  e.approve(USER, "T1"); e.approve(USER, "T2");
  await until(() => e.state.tasks.T3!.state === "awaiting_approval");
  const text = works(seen, "T3")[0]!.briefing!;
  assert.match(text, /T1, Page A\. Fichiers : a\/f\.txt\. Fait T1/);
  assert.match(text, /Refaire le site/);
  assert.doesNotMatch(text, /Demande très longue/, "la discussion n'est pas transmise");
  e.approve(USER, "T3");
  await until(() => e.state.plans[0]!.report?.complete);
  assert.equal(reports(e).at(-1), "Plan terminé : 3 tâches enregistrées dans ton projet.");
  const n = reports(e).length;
  await close();
  const again = await open(base);
  again.reportPlans();
  assert.equal(reports(again).length, n, "pas de bilan en double après une réouverture");
  await again.close();
});

test("le vérificateur refuse : une correction avec sa remarque, puis nouvelle vérification", async () => {
  let reviews = 0;
  const { e, seen, close } = await follow(sandbox(), (c) => c.role === "review"
    ? { steps: [], verdict: ++reviews === 1 ? { ok: false, detail: "Il manque le titre" } : { ok: true, detail: "Bien" } }
    : write("src/a.txt", works(seen).length > 1 ? "après titre" : "après"));
  e.setMode(USER, "auto");
  const id = ready(e, { reviewer: vega });
  await until(() => e.state.tasks[id]!.state === "awaiting_approval");
  assert.equal(works(seen).length, 2);
  assert.match(works(seen)[1]!.briefing!, /Vega a refusé : Il manque le titre/);
  assert.equal(works(seen)[1]!.session, undefined);
  assert.match(seen.filter((c) => c.role === "review")[1]!.briefing!, /Contrôle qu'ils sont corrigés :\n- Vega : Il manque le titre/);
  await close();
});

test("les corrections s'arrêtent après un nouvel essai, et X est prévenu", async () => {
  const { e, seen, close } = await follow(sandbox(), (c) => c.role === "plan"
    ? plan({ objectif: "Page A", perimetre: ["src"], criteres: ["A"], risquee: true })
    : c.role === "review" ? { steps: [], verdict: { ok: false, detail: "Toujours faux" } } : good);
  e.setMode(USER, "auto");
  await accept(e);
  await until(() => reports(e).length);
  assert.equal(works(seen).length, 2);
  assert.equal(e.state.tasks.T1!.state, "failed");
  assert.match(reports(e)[0]!, /Toujours faux, même après un nouvel essai\. Relance-la ou annule-la/);
  e.cancel(USER, "T1");
  await until(() => reports(e).length === 2);
  assert.equal(reports(e)[1], "Plan terminé : 1 tâche annulée.");
  await close();
});

for (const [name, bad] of [["échoue", { steps: [], end: "failed" }], ["disparaît", { steps: [], end: "exit" }], ["ne donne pas d'avis", { steps: [] }]] as [string, Scenario][]) {
  test(`un vérificateur qui ${name} n'est relancé qu'une fois`, async () => {
    const { e, seen, close } = await follow(sandbox(), (c) => (c.role === "review" ? bad : good));
    e.setMode(USER, "auto");
    const id = ready(e, { reviewer: vega });
    const count = () => seen.filter((c) => c.role === "review").length;
    await until(() => count() === 2 && !e.state.tasks[id]!.activeRun);
    for (let i = 0; i < 3; i++) assert.deepEqual(await e.runReady(), []);
    assert.equal(count(), 2);
    assert.equal(e.state.tasks[id]!.state, "to_verify");
    assert.match(situation(e.state), /Vega n'a pas donné d'avis/);
    assert.throws(() => e.approve(USER, id), code("bad_state"));
    await e.launch(USER, id, "review");
    await close();
  });
}

test("une vérification ratée est expliquée à l'agent au nouvel essai", async () => {
  const { e, seen, close } = await follow(sandbox(), () => write("src/a.txt", works(seen).length > 1 ? "après" : "faux"));
  e.setMode(USER, "auto");
  const id = ready(e);
  await until(() => e.state.tasks[id]!.state === "awaiting_approval");
  assert.match(works(seen)[1]!.briefing!, /Vérification ratée : src\/a\.txt contient « après »/);
  assert.match(works(seen)[1]!.briefing!, /déjà été commencée/);
  await close();
});

test("deux tâches sur les mêmes fichiers passent l'une après l'autre, sans écraser", async () => {
  const base = sandbox();
  const { e, seen, close } = await follow(base, (c) => write(c.taskId === "T1" ? "src/a.txt" : "src/b.txt", c.taskId, 100));
  e.setMode(USER, "auto");
  ready(e, { scope: ["./src/"], proofs: manual }); ready(e, { scope: ["src/b.txt"], proofs: manual }); ready(e, { scope: ["autre"], proofs: manual });
  await until(() => e.state.tasks.T1!.state === "awaiting_approval" && !e.state.tasks.T3!.activeRun && works(seen, "T3").length);
  assert.equal(works(seen, "T2").length, 0);
  assert.equal(e.events.filter((x) => x.type === "launch.refused").length, 0, "une simple attente n'est pas une alerte");
  await assert.rejects(e.launch(USER, "T2"), code("overlap"));
  // Un refus de X ne laisse pas l'autre tâche passer devant.
  e.reject(USER, "T1", "encore");
  await until(() => works(seen).length === 2 && e.state.tasks.T1!.state === "awaiting_approval");
  assert.equal(works(seen, "T2").length, 0);
  e.approve(USER, "T1");
  await until(() => e.state.tasks.T2!.state === "awaiting_approval");
  assert.equal(fs.readFileSync(path.join(e.workspace("T2"), "src/a.txt"), "utf8"), "T1", "T2 part du projet à jour");
  e.approve(USER, "T2");
  assert.equal(fs.readFileSync(path.join(base, "projet/src/a.txt"), "utf8"), "T1");
  await close();
});

test("deux lancements en même temps sur les mêmes fichiers : un seul part", async () => {
  const e = await open(sandbox(), write("src/a.txt", "après", 200));
  e.setMode(USER, "auto");
  const a = ready(e), b = ready(e);
  const r = await Promise.allSettled([e.launch(USER, a), e.launch(USER, b)]);
  assert.deepEqual(r.map((x) => x.status), ["fulfilled", "rejected"]);
  await e.settled(a);
  await e.close();
});

test("mode manuel : rien ne part seul, le bilan dit quoi lancer", async () => {
  const { e, seen, close } = await follow(sandbox(), (c) => c.role === "plan"
    ? plan({ objectif: "Page A", perimetre: ["a"], criteres: ["A"] }, { objectif: "Page B", perimetre: ["b"], criteres: ["B"] })
    : { steps: [] });
  await accept(e);
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(works(seen).length, 0);
  assert.equal(reports(e).length, 0);
  await e.launch(USER, "T1");
  await until(() => reports(e).length);
  assert.match(reports(e)[0]!, /T2 \(Page B\) : prête à lancer/);
  await close();
});

test("plafond atteint et pause : Atlas s'arrête et le dit", async () => {
  const { e, seen, close } = await follow(sandbox(), (c) => c.role === "plan"
    ? plan({ objectif: "Page A", perimetre: ["a"], criteres: ["A"] }, { objectif: "Page B", perimetre: ["b"], criteres: ["B"] })
    : { steps: [] });
  e.setMode(USER, "auto");
  e.setCap(USER, { launches: 2, workMs: 60_000 });
  await accept(e);
  await until(() => reports(e).length);
  assert.equal(works(seen, "T2").length, 0);
  assert.match(reports(e)[0]!, /T2 \(Page B\) : Plafond local atteint/);
  e.setPaused(USER, true);
  e.setCap(USER, { launches: 9, workMs: 60_000 });
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(works(seen, "T2").length, 0);
  e.setPaused(USER, false);
  await until(() => e.state.tasks.T2!.state === "awaiting_approval");
  await close();
});

test("une tâche incertaine n'est jamais relancée et passe en premier dans le bilan", async () => {
  const base = sandbox(), out = path.join(base, "service.txt");
  const { e, seen, close } = await follow(base, (c) => c.role === "plan"
    ? plan({ objectif: "Page A", perimetre: ["a"], criteres: ["A"] }, { objectif: "Envoi", perimetre: ["b"], criteres: ["B"] })
    : c.taskId === "T2" ? { steps: [{ kind: "publish", target: out, waitAfterMs: 20_000 }] } : { steps: [] });
  e.setMode(USER, "auto");
  await accept(e);
  await until(() => e.pending().length);
  e.answer(USER, e.pending()[0]!.id, true);
  await until(() => fs.existsSync(out));
  await e.stop(USER, "T2", { force: true });
  assert.equal(e.state.tasks.T2!.state, "uncertain");
  await until(() => reports(e).length);
  assert.match(reports(e)[0]!, /T2 \(Envoi\) : incertaine/);
  assert.equal(works(seen, "T2").length, 1);
  await assert.rejects(e.launch(ATLAS, "T2"), code("bad_state"));
  await close();
});

test("la consigne reste courte, sans couper le contrat ni la dernière remarque de X", () => {
  const long = "z".repeat(100_000), last = "dernière " + "y".repeat(4000);
  const c = contract({ objective: "But " + "o".repeat(3000) });
  const text = briefing({
    role: "work", contract: c, goal: long, comments: ["vieux " + "v".repeat(4000), last], started: true, problems: [long],
    handoffs: [{ taskId: "T1", objective: "avant", summary: long, files: Array.from({ length: 500 }, (_, i) => `f${i}`) }],
  });
  assert.ok(text.includes(c.objective) && text.includes(last) && !text.includes("vieux"));
  assert.match(text, /1 remarques? plus ancienne/);
  assert.match(text, /et 480 autres/);
  assert.ok(text.length < 15_000, String(text.length));
  const review = briefing({ role: "review", contract: c, comments: [], diff: long });
  assert.ok(review.length < LIMITS.diff + 5000);
  assert.match(review, /Suite coupée/);
});

const failure: Scenario = { steps: [], end: "failed" };

async function launchOnce(e: Engine, id: string) {
  assert.equal((await e.runReady()).length, 1);
  await e.settled(id);
}

for (const succeeds of [true, false]) {
  test(`un seul nouvel essai de travail, ${succeeds ? "réussi" : "échoué"}`, async (t) => {
    let attempts = 0;
    const e = await open(sandbox(), () => ++attempts === 2 && succeeds ? good : failure);
    t.after(() => e.close());
    const id = ready(e);
    e.setMode(USER, "auto");
    await launchOnce(e, id);
    assert.equal(e.state.tasks[id]!.failures, 1);
    await launchOnce(e, id);
    assert.equal(e.state.tasks[id]!.state, succeeds ? "awaiting_approval" : "failed");
    assert.equal(e.state.tasks[id]!.failures, succeeds ? 1 : 2);
    assert.deepEqual(await e.runReady(), []);
    const starts = e.events.filter((x) => x.type === "run.starting" && x.data.taskId === id);
    assert.deepEqual(starts.map((x) => x.actor.kind), ["atlas", "atlas"]);
    assert.deepEqual(starts.map((x) => x.data.retry), [undefined, true]);
  });
}

test("après un refus de X, la correction part automatiquement et s’arrête si elle échoue", async (t) => {
  let attempts = 0;
  const e = await open(sandbox(), () => ++attempts === 1 ? good : failure);
  t.after(() => e.close());
  const id = ready(e);
  e.setMode(USER, "auto");
  await launchOnce(e, id);
  e.reject(USER, id, "À revoir");
  await launchOnce(e, id);
  assert.equal(e.state.tasks[id]!.state, "failed");
  assert.equal(e.state.tasks[id]!.failures, 1);
  assert.deepEqual(await e.runReady(), []);
});

test("arrêt demandé par X, puis annulation : aucune relance", async (t) => {
  const e = await open(sandbox(), write("src/a.txt", "après", 20_000));
  t.after(() => e.close());
  const id = ready(e);
  e.setMode(USER, "auto");
  await e.runReady();
  await e.stop(USER, id, { force: true });
  assert.equal(e.state.tasks[id]!.state, "paused");
  assert.deepEqual(await e.runReady(), []);
  e.cancel(USER, id);
  assert.deepEqual(await e.runReady(), []);
});

test("les anciens échecs manuels sont conservés à la réouverture et en automatique", async (t) => {
  const base = sandbox();
  const first = await open(base, failure);
  const id = ready(first);
  try {
    await first.launch(USER, id);
    await first.settled(id);
    assert.deepEqual(await first.runReady(), []);
  } finally {
    await first.close();
  }
  const e = await open(base, failure);
  t.after(() => e.close());
  assert.equal(e.state.tasks[id]!.failures, 1);
  e.setMode(USER, "auto");
  await launchOnce(e, id);
  assert.equal(e.state.tasks[id]!.failures, 2);
  e.setMode(USER, "manual");
  e.setMode(USER, "auto");
  assert.deepEqual(await e.runReady(), []);
});

test("le plafond et la pause empêchent de consommer le nouvel essai", async (t) => {
  const e = await open(sandbox(), failure);
  t.after(() => e.close());
  const id = ready(e);
  e.setMode(USER, "auto");
  e.setCap(USER, { launches: 1, workMs: 60_000 });
  await launchOnce(e, id);
  assert.deepEqual(await e.runReady(), []);
  assert.equal(e.state.tasks[id]!.lastRefusal, "cap");
  e.setPaused(USER, true);
  e.setCap(USER, { launches: 3, workMs: 60_000 });
  assert.deepEqual(await e.runReady(), []);
  assert.equal(e.state.tasks[id]!.failures, 1);
  e.setPaused(USER, false);
  await launchOnce(e, id);
});

test("seule une nouvelle version acceptée remet à zéro les échecs", async (t) => {
  const e = await open(sandbox(), failure);
  t.after(() => e.close());
  const id = ready(e);
  e.setMode(USER, "auto");
  await launchOnce(e, id);
  await launchOnce(e, id);
  e.acceptContract(USER, id, 1);
  assert.equal(e.state.tasks[id]!.failures, 2);
  const version = e.proposeContract(USER, id, contract({ objective: "Réviser a.txt" }));
  e.acceptContract(USER, id, version);
  assert.equal(e.state.tasks[id]!.failures, 0);
  await launchOnce(e, id);
  await launchOnce(e, id);
  assert.deepEqual(await e.runReady(), []);
});

test("le journal conserve le compte même si le deuxième travail est interrompu", () => {
  const entries: EventRecord[] = [];
  const state = emptyState();
  const id = "T1";
  const record = (type: string, data: EventRecord["data"], change?: EventRecord["change"]) => {
    const event = { seq: entries.length + 1, time: new Date().toISOString(), type, actor: USER, data, change, prev: "", sum: "" };
    entries.push(event);
    apply(state, event);
  };
  const move = (to: TaskState) => ({ taskId: id, to, reason: to });
  const start = (runId: string) => record("run.starting", {
    taskId: id, runId, role: "work", agent: contract().agent, contractVersion: 1, protectionVerified: false,
  }, move("running"));
  const end = (runId: string, outcome: string, to: TaskState) => record("run.ended", {
    taskId: id, runId, outcome, workMs: 0, workMsIsMinimum: outcome === "crash",
  }, move(to));
  const replay = () => {
    const reopened = emptyState();
    for (const entry of entries) apply(reopened, entry);
    return reopened;
  };
  const live = { launching: new Set<string>(), needsReview: () => false };

  record("task.created", { taskId: id, contract: contract() });
  record("contract.accepted", { taskId: id, version: 1 }, move("ready"));
  record("settings.mode", { mode: "auto" });
  start("R1");
  end("R1", "failed", "failed");
  assert.equal(replay().tasks[id]!.failures, 1);
  assert.deepEqual(nextLaunches(replay(), live), [{ taskId: id, role: "work", retry: true }]);
  start("R2");
  end("R2", "crash", "interrupted");
  assert.equal(replay().tasks[id]!.failures, 2);
  assert.deepEqual(nextLaunches(replay(), live), []);
});

test("une vérification sans avis a droit à un seul nouvel essai", () => {
  const s = emptyState();
  const id = "T1";
  const c = contract({ reviewer: vega });
  const record = (type: string, data: EventRecord["data"], change?: EventRecord["change"]) =>
    apply(s, { seq: 1, time: "", type, actor: USER, data, change, prev: "", sum: "" });
  const move = (to: TaskState) => ({ taskId: id, to, reason: to });
  const start = (runId: string, role: "work" | "review" | "reply", change?: EventRecord["change"]) =>
    record("run.starting", { taskId: id, runId, role, agent: c.agent, contractVersion: 1 }, change);
  const end = (runId: string, outcome: string, change?: EventRecord["change"]) =>
    record("run.ended", { taskId: id, runId, outcome, workMs: 0, workMsIsMinimum: false }, change);
  const live = { launching: new Set<string>(), needsReview: () => true };

  record("task.created", { taskId: id, contract: c });
  record("contract.accepted", { taskId: id, version: 1 }, move("ready"));
  start("R1", "work", move("running"));
  end("R1", "done", move("to_verify"));
  assert.deepEqual(nextLaunches(s, live), [{ taskId: id, role: "review" }]);
  start("R2", "review");
  end("R2", "crash");
  start("R3", "reply");
  end("R3", "lost");
  assert.deepEqual(nextLaunches(s, live), [{ taskId: id, role: "review", retry: true }]);
  start("R4", "review");
  end("R4", "done");
  assert.deepEqual(nextLaunches(s, live), []);
  assert.equal(s.tasks[id]!.failures, 0);
});

test("le journal conserve le refus de X et laisse partir une seule correction", () => {
  const s = emptyState();
  const id = "T1";
  const c = contract();
  const record = (type: string, data: EventRecord["data"], to?: TaskState) =>
    apply(s, { seq: 1, time: "", type, actor: USER, data, prev: "", sum: "",
      change: to ? { taskId: id, to, reason: to } : undefined });
  const start = (runId: string) =>
    record("run.starting", { taskId: id, runId, role: "work", agent: c.agent, contractVersion: 1 }, "running");
  const end = (runId: string, outcome: string, to: TaskState) =>
    record("run.ended", { taskId: id, runId, outcome, workMs: 0, workMsIsMinimum: false }, to);
  const live = { launching: new Set<string>(), needsReview: () => false };

  record("task.created", { taskId: id, contract: c });
  record("contract.accepted", { taskId: id, version: 1 }, "ready");
  record("settings.mode", { mode: "auto" });
  start("R1");
  end("R1", "done", "to_verify");
  record("task.changed", { taskId: id }, "awaiting_approval");
  record("result.rejected", { taskId: id, comment: "Revoir le titre" }, "ready");
  assert.deepEqual(nextLaunches(s, live), [{ taskId: id, role: "work" }]);

  start("R2");
  end("R2", "failed", "failed");
  assert.equal(s.tasks[id]!.failures, 1);
  assert.deepEqual(nextLaunches(s, live), []);
});
