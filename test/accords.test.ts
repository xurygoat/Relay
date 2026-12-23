import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { App } from "../src/app.ts";
import { ATLAS, USER } from "../src/engine.ts";
import { SimulatedAdapter } from "../src/simulated.ts";
import type { Run } from "../src/types.ts";
import { contract, ready } from "./helpers.ts";

async function projet(t: TestContext) {
  const parent = fs.realpathSync(".");
  const base = fs.mkdtempSync(path.join(parent, "essai accords "));
  const dir = path.join(base, "projet");
  fs.mkdirSync(dir);
  const agent = Object.assign(new SimulatedAdapter(() => ({ steps: [] })), { models: async () => [{ model: "choisi" }] as any });
  const app = new App(path.join(base, "relay"), { claude: agent, codex: agent });
  t.after(async () => {
    await app.close();
    assert.equal(path.dirname(fs.realpathSync(base)), parent);
    fs.rmSync(base, { recursive: true });
  });
  const id = app.addProject(dir);
  const e = await app.engine(id);
  return { app, id, e };
}

test("réaffecter une tâche conserve le contrat accepté", async (t) => {
  const { app, id, e } = await projet(t);
  const task = ready(e);
  e.proposeContract({ kind: "agent", name: "Nova" }, task, contract({ scope: ["."], objective: "Objectif élargi" }));
  await app.act(id, "teamAssign", { task, id: "vega" });
  const current = e.state.tasks[task]!;
  const accepted = current.contracts[current.acceptedVersion - 1]!;
  assert.deepEqual(accepted, { ...contract(), reviewer: { name: "Vega", tool: "codex", teamRoleId: "vega" } });
});

test("réaffecter un brouillon reprend sa dernière version et attend l’accord", async (t) => {
  const { app, id, e } = await projet(t);
  const task = e.createTask(USER, contract());
  e.proposeContract(USER, task, contract({ objective: "Objectif revu" }));
  await app.act(id, "teamAssign", { task, id: "vega" });
  const draft = e.state.tasks[task]!;
  assert.equal(draft.acceptedVersion, 0);
  assert.equal(draft.contracts.at(-1)!.objective, "Objectif revu");
  assert.equal(draft.contracts.at(-1)!.reviewer?.name, "Vega");
});

const plan = { taches: [{ objectif: "Changer a", perimetre: ["src/a.txt"], criteres: ["a a changé"], outil: "claude" }] };
const run: Run = {
  id: "essai", taskId: "", role: "plan", agent: { ...ATLAS, tool: "claude" },
  contractVersion: 0, protectionVerified: false, startedAt: "", lastEventAt: "",
};
const nova = { name: "Aurore", kind: "work", mission: "Réaliser le travail.", tool: "codex" };

async function carteAffichee(app: App, id: string) {
  const view = await app.view(id);
  assert.ok("card" in view);
  return view.card;
}

test("un plan sans mention respecte les droits du rôle par défaut et donne la marche à suivre", async (t) => {
  const { app, id, e } = await projet(t);
  e["atlasTools"] = app["tools"]();
  await app.act(id, "teamUpdate", { id: "nova", role: { ...nova, rights: [] } });
  assert.throws(() => e["receivePlan"](run, plan), /Aurore.*modifier les fichiers.*Équipe/);
  assert.equal(e.state.plans.length, 0);
  e["record"]("chat.message", USER, { text: "@Aurore Change a", to: "Aurore" });
  assert.throws(() => e["receivePlan"](run, plan), /Aurore.*modifier les fichiers.*Équipe/);
});

test("un plan sans mention utilise le nom et l’outil configurés pour le rôle par défaut", async (t) => {
  const { app, id, e } = await projet(t);
  const { outil: _, ...libre } = plan.taches[0]!; // Atlas n'a pas choisi d'outil
  e["atlasTools"] = app["tools"]();
  await app.act(id, "teamUpdate", { id: "nova", role: { ...nova, rights: ["write", "test"], model: "choisi" } });
  e["receivePlan"](run, { taches: [{ ...libre, risquee: true }] });
  const draft = e.state.tasks.T1!.contracts[0]!;
  assert.deepEqual(draft.agent, { name: "Aurore", tool: "codex", model: "choisi", teamRoleId: "nova" });
  assert.deepEqual(draft.rights, ["write"]);
  assert.equal(draft.reviewer?.tool, "claude");
  await app.act(id, "editPlanTask", { plan: e.state.plans[0]!.id, task: "T1", change: { risky: false } });
  assert.deepEqual(e.state.tasks.T1!.contracts.at(-1)!.agent, draft.agent);
  await app.act(id, "teamUpdate", { id: "nova", role: { ...nova, tool: null, rights: ["write"] } });
  assert.throws(() => e["receivePlan"](run, { taches: [libre] }), /Aurore.*disponible.*Équipe/);
  assert.equal(e.state.plans[0]!.decided, undefined);
});

test("une carte expire après une restauration qui ramène la tâche au même état", async (t) => {
  const { app, id, e } = await projet(t);
  const task = ready(e);
  const change = (to: "running" | "to_verify" | "awaiting_approval") => ({ taskId: task, to, reason: "Essai" });
  for (const to of ["running", "to_verify", "awaiting_approval"] as const) e["record"]("task.changed", USER, { taskId: task }, change(to));
  const proposer = async () => {
    await app["propose"](id, { name: "cancel", args: { task } });
    const card = await carteAffichee(app, id);
    assert.ok(card);
    return card;
  };
  const carte = await proposer();
  e["record"]("workspace.restored", USER, { taskId: task }, change("to_verify"));
  e["record"]("task.changed", USER, { taskId: task }, change("awaiting_approval"));
  await assert.rejects(app.act(id, "confirmCard", { card: carte.id }), { code: "expired", message: /périmée/ });
  assert.equal(e.state.tasks[task]!.state, "awaiting_approval");
  await proposer();
  e.setDue(USER, task, null);
  assert.equal(await carteAffichee(app, id), null);
});

test("une carte reste valable quand une autre tâche change", async (t) => {
  const { app, id, e } = await projet(t);
  const task = ready(e), autre = ready(e);
  await app["propose"](id, { name: "cancel", args: { task } });
  const card = await carteAffichee(app, id);
  assert.ok(card);
  e.cancel(USER, autre);
  assert.equal((await carteAffichee(app, id))?.id, card.id);
  await app.act(id, "confirmCard", { card: card.id });
  assert.equal(e.state.tasks[task]!.state, "cancelled");
});

test("un accord ne vaut que pour le projet, la tâche et les fichiers que X a lus", async (t) => {
  const un = await projet(t), deux = await projet(t), seen: string[] = [];
  for (const { app, id, e } of [un, deux]) {
    const task = ready(e);
    for (const to of ["running", "to_verify", "awaiting_approval"] as const) e["record"]("task.changed", USER, { taskId: task }, { taskId: task, to, reason: "Essai" });
    fs.mkdirSync(e.workspace(task), { recursive: true });
    fs.mkdirSync(path.dirname(e["baseFile"](task)), { recursive: true });
    fs.writeFileSync(e["baseFile"](task), "{}");
    seen.push((app as any).seen(id, e, task));
  }
  assert.notEqual(seen[0], seen[1]);
  await assert.rejects(deux.app.act(deux.id, "approve", { task: "T1", vu: seen[0] }), { code: "stale", message: /lus/ });
  await assert.rejects(deux.app.act(deux.id, "approve", { task: "T1" }), { code: "stale", message: /lus/ });
  fs.writeFileSync(path.join(deux.e.workspace("T1"), "ajout.txt"), "changé après la lecture");
  await assert.rejects(deux.app.act(deux.id, "approve", { task: "T1", vu: seen[1] }), { code: "stale", message: /lus/ });
  assert.equal(deux.e.state.tasks.T1!.state, "awaiting_approval");
});
