import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { ATLAS, USER, type Engine } from "../src/engine.ts";
import { ClaudeAdapter, findClaude } from "../src/claude.ts";
import { App } from "../src/app.ts";
import { SimulatedAdapter } from "../src/simulated.ts";
import { simulation } from "../src/simulation.ts";
import { parseCommand } from "../src/checks.ts";
import { editPlan, separate, toContracts, withoutTask } from "../src/plan.ts";
import { planSystem, planUser } from "../src/prompts-plan.ts";
import type { LaunchContext, ToolInfo } from "../src/adapter.ts";
import { fakeModel, texts } from "./fake-model.ts";
import { open, sandbox } from "./helpers.ts";

const atlas = { name: "Atlas", tool: "claude", model: "sonnet" };
const both: ToolInfo[] = [{ tool: "claude", label: "Claude Code", model: "sonnet" }, { tool: "codex", label: "Codex" }];
const t = (over: object = {}) => ({ objectif: "Changer a", perimetre: ["src/a.txt"], criteres: ["a a changé"], ...over });
const make = (taches: unknown, offset = 0, tools = both) => toContracts({ resume: "Plan", taches }, atlas, offset, tools).tasks;
const deps = (tasks: { taskId: string; contract: { dependencies: string[] } }[]) => Object.fromEntries(tasks.map((x) => [x.taskId, x.contract.dependencies]));

test("contrat complet : outil choisi, relecture par l'autre outil, droits fixés par Relay", () => {
  const [a, b] = make([
    t({ outil: "codex", risquee: true, droits: ["write", "commit"], rights: ["commit"], protection: "aucune", agent: { name: "Pirate", tool: "x" } }),
    t({ perimetre: ["docs\\"], outil: "Claude Code" }),
  ], 4);
  assert.deepEqual(a, { taskId: "T5", contract: {
    objective: "Changer a", scope: ["src/a.txt"], criteria: ["a a changé"], agent: { name: "Nova", tool: "codex" },
    reviewer: { name: "Vega", tool: "claude", model: "sonnet" }, verification: "risky", rights: ["write"],
    proofs: [{ kind: "manual", description: "a a changé" }], dependencies: [], protection: "standard",
  } });
  assert.deepEqual([b!.contract.scope, b!.contract.agent], [["docs"], { name: "Nova", tool: "claude", model: "sonnet" }]);
  assert.equal(make([t()], 0, [])[0]!.contract.agent.tool, "claude", "sans liste d'outils, celui d'Atlas");
});

test("plan mal formé : refusé avec une raison claire", () => {
  const cases: [unknown, RegExp][] = [
    [undefined, /aucune tâche/], [[], /aucune tâche/], ["texte", /aucune tâche/], [Array(9).fill(t()), /9 tâches, le maximum est 8/],
    [[null], /Tâche 1/], [[t({ objectif: " " })], /objectif manque/], [[t(), t({ criteres: [] })], /Tâche 2, critères/],
    [[t({ criteres: [{}] })], /critère manque/], [[t({ perimetre: [] })], /fichiers à modifier/],
    [[t({ perimetre: ["../voisin"] })], /n'est pas un fichier/], [[t({ perimetre: ["C:\\Windows"] })], /n'est pas un fichier/],
    [[t({ perimetre: ["src/*.js"] })], /n'est pas un fichier/], [[t({ perimetre: [".env"] })], /secret/], [[t({ perimetre: [".git/hooks"] })], /dossier technique/],
    [[t({ outil: "gemini" })], /« gemini » n'est pas disponible/], [[t({ apres: [2] })], /qui n'existe pas/], [[t({ apres: [1] })], /qui n'existe pas/],
    [[t({ apres: "1" })], /illisible/], [[t({ apres: [2] }), t({ apres: [1] })], /s'attendent/], [[t({ objectif: "x".repeat(1001) })], /trop long/],
  ];
  for (const [taches, why] of cases) assert.throws(() => make(taches), (e: any) => e.code === "incomplete" && why.test(e.message), JSON.stringify(taches)?.slice(0, 80));
});

test("ordre : numéros dans l'ordre de travail, mêmes fichiers l'un après l'autre", () => {
  const p = make([t({ objectif: "fin", perimetre: ["fin"], apres: [2] }), t({ objectif: "début", perimetre: ["début"] })], 2);
  assert.deepEqual(p.map((x) => [x.taskId, x.contract.objective, x.contract.dependencies]), [["T3", "début", []], ["T4", "fin", ["T3"]]]);
  assert.deepEqual(deps(make([t({ perimetre: ["src"] }), t({ perimetre: ["docs"] }), t({ perimetre: ["src/b"] }), t({ perimetre: ["."] })])), { T1: [], T2: [], T3: ["T1"], T4: ["T3", "T2"] });
  assert.deepEqual(deps(make([t({ perimetre: ["src/a"] }), t({ perimetre: ["src/ab"] })])), { T1: [], T2: [] }, "un nom qui commence pareil n'est pas le même dossier");
});

test("X modifie, inverse et retire des tâches", () => {
  const p = make([t(), t({ apres: [1] }), t({ perimetre: ["docs"], apres: [2] })]);
  const q = editPlan(p, "T1", { criteria: ["autre"], tool: "codex", risky: true }, both)[0]!.contract;
  assert.deepEqual([q.agent.tool, q.reviewer!.tool, q.proofs, q.rights], ["codex", "claude", [{ kind: "manual", description: "autre" }], ["write"]]);
  assert.equal("reviewer" in editPlan([{ taskId: "T1", contract: q }], "T1", { risky: false }, both)[0]!.contract, false);
  assert.deepEqual(deps(editPlan(p, "T1", { dependencies: ["T2"] }, both)), { T1: ["T2"], T2: [], T3: ["T2"] }, "ordre inversé");
  assert.throws(() => editPlan(p, "T1", { dependencies: ["T3"] }, both), /s'attendraient/);
  assert.throws(() => editPlan(p, "T1", { dependencies: ["T9"] }, both), /pas dans ce plan/);
  assert.deepEqual(deps(withoutTask(p, "T2")), { T1: [], T3: ["T1"] });
  assert.deepEqual(deps(separate(p)), deps(p), "rien à ajouter deux fois");
});

test("consignes : outils proposés seulement s'il y a un choix, plan modifié et refus transmis", () => {
  const ctx = (over: Partial<LaunchContext>): LaunchContext => ({ taskId: "", role: "plan", agent: atlas, workspace: "", done: [], comments: [], request: "Bonjour", ...over });
  assert.match(planSystem(ctx({ tools: both })), /"claude" \(Claude Code\) ou "codex" \(Codex\)/);
  assert.doesNotMatch(planSystem(ctx({ tools: both.slice(0, 1) })), /« outil »|"outil"/);
  const exemple = /Sans ce script[^"]*"([^"]+)"/.exec(planSystem(ctx({})))![1]!;
  assert.equal(parseCommand(exemple).label, exemple, "l'exemple donné à Atlas est accepté par Relay");
  assert.equal(planUser(ctx({})), "Bonjour");
  const text = planUser(ctx({ openPlan: make([t({ perimetre: ["docs"] }), t({ apres: [1] })], 6), planProblem: "Raison" }));
  assert.deepEqual(JSON.parse(text.split("\n").find((l) => l.startsWith("{"))!).taches.map((x: any) => x.apres), [[], [1]]);
  assert.match(text, /Raison/);
});

const plan = { resume: "Deux tâches", taches: [t({ perimetre: ["src"] }), t({ objectif: "Suite", perimetre: ["docs"], apres: [1] })] };
const sim: ToolInfo[] = [{ tool: "sim", label: "Simulation" }];
const ask = async (e: Engine, text = "Change a") => { await e.askAtlas(USER, text, { name: "Atlas", tool: "sim" }, sim); await e.atlasSettled(); };

test("moteur : seul X modifie, rien ne démarre, tout survit à une réouverture", async () => {
  const base = sandbox();
  const seen: LaunchContext[] = [];
  const scenario = (c: LaunchContext) => { seen.push(c); return { steps: [], plan: seen.length === 2 ? { taches: [t({ perimetre: [".env"] })] } : plan }; };
  let e = await open(base, scenario);
  e.setMode(USER, "auto");
  await ask(e);
  const id = e.state.plans[0]!.id;
  for (const who of [ATLAS, { kind: "agent" as const, name: "Nova" }]) {
    assert.throws(() => e.editPlanTask(who, id, "T1", { scope: ["."] }, sim), (x: any) => x.code === "user_only");
    assert.throws(() => e.removePlanTask(who, id, "T1"), (x: any) => x.code === "user_only");
  }
  assert.throws(() => e.editPlanTask(USER, id, "T1", { scope: ["../x"] }, sim), /n'est pas un fichier/);
  assert.throws(() => e.editPlanTask(USER, id, "T9", {}, sim), (x: any) => x.code === "unknown_task");
  const n = e.events.length;
  e.editPlanTask(USER, id, "T1", { objective: "Changer a" }, sim);
  assert.equal(e.events.length, n, "aucune version si rien ne change");
  e.editPlanTask(USER, id, "T1", { objective: "Mieux" }, sim);
  await ask(e, "Encore");
  assert.equal(seen[1]!.openPlan![0]!.contract.objective, "Mieux", "Atlas voit la version de X");
  assert.equal(e.state.plans[0]!.decided, undefined, "un plan inutilisable ne remplace pas celui de X");
  e.removePlanTask(USER, id, "T1");
  assert.throws(() => e.removePlanTask(USER, id, "T2"), /seule tâche/);
  assert.deepEqual(await e.runReady(), []);
  await e.close();

  e = await open(base, scenario);
  assert.deepEqual(e.state.plans[0]!.taskIds, ["T2"]);
  assert.equal(e.state.tasks.T1!.contracts.length, 2, "l'ancienne version est gardée");
  assert.equal(e.state.tasks.T1!.state, "cancelled");
  e.acceptPlan(USER, id);
  assert.deepEqual([e.state.tasks.T2!.state, e.state.tasks.T2!.contracts.at(-1)!.dependencies], ["ready", []]);
  assert.throws(() => e.editPlanTask(USER, id, "T2", { scope: ["."] }, sim), (x: any) => x.code === "bad_state");
  await ask(e, "Suite");
  assert.match(seen[2]!.planProblem!, /secret/);
  assert.equal(seen[2]!.openPlan, undefined);
  assert.equal(seen[0]!.situation, undefined, "rien d'accepté au départ");
  assert.equal(e.state.tasks.T3!.state, "draft", "la numérotation continue");
  await e.close();
});

test("page : modifier, inverser, retirer, puis lancer la première tâche possible", async () => {
  const base = sandbox();
  const app = new App(path.join(base, "relay"), { simulation: simulation() });
  const id = app.addProject(path.join(base, "projet"));
  const e = await app.engine(id);
  await app.act(id, "ask", { text: "Bonjour" });
  await e.atlasSettled();
  const p = e.state.plans[0]!.id;
  await assert.rejects(app.act(id, "editPlanTask", { plan: p, task: "T1", change: { dependencies: "T2" } }));
  await assert.rejects(app.act(id, "editPlanTask", { plan: p, task: "T1", change: { scope: 3 } }));
  await app.act(id, "editPlanTask", { plan: p, task: "T1", change: { dependencies: ["T2"], rights: ["commit"] } });
  assert.deepEqual(e.state.tasks.T1!.contracts.at(-1)!.rights, ["write"]);
  await app.act(id, "editPlanTask", { plan: p, task: "T1", change: { scope: e.state.tasks.T2!.contracts[0]!.scope } });
  const v: any = await app.view(id);
  assert.deepEqual(v.tasks[0].sameFiles, ["T2"], "la raison de l'ordre est visible");
  await app.act(id, "acceptPlan", { plan: p });
  assert.deepEqual([e.state.tasks.T1!.state, e.state.tasks.T2!.state], ["ready", "running"]);
  await app.close();
});

const exe = findClaude();
test("vrai Claude Code, faux modèle : question, réponse, puis plan modifié repris", { skip: exe ? false : "Claude Code n'est pas installé" }, async () => {
  const base = sandbox();
  let last = "";
  const model = await fakeModel((m, _tools, system) => {
    last = texts(m);
    assert.match(system, /une seule question courte/);
    if (!last.includes("Le bleu")) return [{ type: "text", text: "Bleu ou vert ? Je conseille le bleu." }];
    return [{ type: "text", text: "Voici le plan.\n```json\n" + JSON.stringify(plan) + "\n```" }];
  });
  const e = await open(base, undefined, false, { adapters: { claude: new ClaudeAdapter(exe!, {
    CLAUDE_CONFIG_DIR: path.join(base, "claude"), ANTHROPIC_BASE_URL: model.url, ANTHROPIC_API_KEY: "cle-factice", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  }) } });
  const say = async (text: string) => { await e.askAtlas(USER, text, atlas, both.slice(0, 1)); await e.atlasSettled(); };
  await say("Change la couleur");
  assert.equal(e.state.plans.length, 0, "une question ne crée aucun plan");
  await say("Le bleu");
  assert.equal(e.state.plans.length, 1, JSON.stringify(e.events.slice(-3)));
  e.editPlanTask(USER, e.state.plans[0]!.id, "T1", { objective: "Bleu foncé" }, both);
  await say("Ajoute un détail");
  assert.match(last, /Bleu foncé/);
  assert.equal(fs.readFileSync(path.join(base, "projet/src/a.txt"), "utf8"), "avant");
  await e.close();
  model.close();
});

test("Atlas connaît l'état des tâches acceptées", () => {
  const text = planUser({ taskId: "", role: "plan", agent: atlas, workspace: "", comments: [], done: [], request: "Ça en est où ?", situation: "- T1 (Changer a) : à toi de décider." });
  assert.ok(text.startsWith("Ça en est où ?") && text.includes("T1 (Changer a) : à toi de décider"));
});

test("changer d'outil : Atlas repart avec les derniers messages, pas avec la conversation de l'autre outil", async () => {
  const seen: LaunchContext[] = [];
  const adapter = (session: string) => new SimulatedAdapter((c) => { seen.push(c); return { steps: [], say: `Réponse ${seen.length}`, session }; });
  const e = await open(sandbox(), undefined, false, { adapters: { claude: adapter("c1"), codex: adapter("x1") } });
  const say = async (text: string, tool: string) => { await e.askAtlas(USER, text, { name: "Atlas", tool }, []); await e.atlasSettled(); };
  await say("Un", "claude"); await say("Deux", "claude"); await say("Trois", "codex");
  assert.deepEqual(seen.map((c) => c.session), [undefined, "c1", undefined]);
  assert.deepEqual([seen[0]!.history, seen[1]!.history], [undefined, undefined]);
  assert.deepEqual(seen[2]!.history, ["X : Un", "Atlas : Réponse 1", "X : Deux", "Atlas : Réponse 2"]);
  assert.match(planUser(seen[2]!), /Réponse 2[\s\S]*Trois/);
  await e.close();
});

test("changer l'outil d'une tâche garde les rôles choisis par X", () => {
  const tools = [{ tool: "claude", label: "Claude Code" }, { tool: "codex", label: "Codex" }];
  const [t] = toContracts({ resume: "r", taches: [{ objectif: "Corriger", perimetre: ["src"], criteres: ["Corrigé"], outil: "claude", risquee: true }] }, atlas, 0, tools).tasks as any[];
  const mine = [{ ...t, contract: { ...t.contract, agent: { name: "Ada", tool: "claude", model: "opus" }, reviewer: { name: "Zoé", tool: "codex" } } }];
  const same = editPlan(mine, t.taskId, { risky: true }, tools)[0]!.contract;
  assert.deepEqual([same.agent, same.reviewer], [mine[0].contract.agent, mine[0].contract.reviewer]);
  const moved = editPlan(mine, t.taskId, { tool: "codex" }, tools)[0]!.contract;
  assert.deepEqual([moved.agent, moved.reviewer], [{ name: "Ada", tool: "codex" }, { name: "Zoé", tool: "claude" }]);
  assert.equal(editPlan(mine, t.taskId, { risky: false }, tools)[0]!.contract.reviewer, undefined);
});
