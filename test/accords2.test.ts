import assert from "node:assert/strict";
import { ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { PassThrough } from "node:stream";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { App } from "../src/app.ts";
import { ATLAS, USER, type Engine } from "../src/engine.ts";
import { snapshot } from "../src/git-workspace.ts";
import { assignDefaultRole, toContracts, type PlannedTask } from "../src/plan.ts";
import { readTeam, saveTeam, updateRole } from "../src/team.ts";
import type { Contract } from "../src/types.ts";

const racine = fileURLToPath(new URL("../", import.meta.url));
const outils = [
  { tool: "claude", label: "Claude Code", model: "sonnet" },
  { tool: "codex", label: "Codex" },
];
const atlas = { ...ATLAS, tool: "claude" };
const contrat: Contract = {
  objective: "Modifier le texte", scope: ["a.txt"], rights: ["write"],
  criteria: ["Le texte est prêt"], proofs: [{ kind: "manual", description: "Lire le texte" }],
  agent: { name: "Nova", tool: "simulation" }, verification: "normal", dependencies: [], protection: "standard",
};

function dossier(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(racine, "accords2-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function projet(t: TestContext) {
  const dir = dossier(t);
  const projetDir = path.join(dir, "Projet été");
  const fichier = path.join(projetDir, "a.txt");
  fs.mkdirSync(projetDir);
  fs.writeFileSync(fichier, "A\r\n");
  const app = new App(path.join(dir, "Relay"), {});
  const id = app.addProject(projetDir);
  const moteur = await app.engine(id);
  const task = moteur.createTask(USER, contrat);
  moteur.acceptContract(USER, task, 1);
  return { app, id, moteur, task, fichier };
}

// La copie et les événements reproduisent une fin de travail sans lancer de programme.
function resultat(moteur: Engine, task: string, runId: string) {
  fs.mkdirSync(moteur.workspace(task));
  fs.writeFileSync(moteur["baseFile"](task), JSON.stringify(snapshot(moteur.state.projectDir)));
  fs.writeFileSync(path.join(moteur.workspace(task), "a.txt"), "B\r\n");
  moteur["record"]("run.starting", USER, { runId, taskId: task, role: "work", agent: contrat.agent, contractVersion: 1, protectionVerified: false },
    { taskId: task, to: "running", reason: "Travail simulé" });
  moteur["record"]("run.ended", USER, { runId, taskId: task, outcome: "done", workMs: 0, workMsIsMinimum: false },
    { taskId: task, to: "to_verify", reason: "Travail simulé terminé" });
  moteur.verify(task);
  assert.equal(moteur.state.tasks[task]?.state, "awaiting_approval");
}

const aperçu = async (app: App, id: string, task: string) =>
  await app.act(id, "diff", { task }) as { vu: string; files: { text: string }[] };

test("la carte d’Atlas ouvre les changements avant toute écriture", async (t) => {
  const { app, id, moteur, task, fichier } = await projet(t);
  try {
    resultat(moteur, task, "travail");
    app["showCard"](id, moteur, { name: "approve", args: { task } }, ATLAS.name);
    const carte = app["card"](id, moteur);
    assert.ok(carte);
    const changements = await app.act(id, "confirmCard", { card: carte.id }) as Awaited<ReturnType<typeof aperçu>>;
    assert.equal(fs.readFileSync(fichier, "utf8"), "A\r\n");
    assert.equal(carte.name, "diff");
    assert.equal(moteur.state.tasks[task]?.state, "awaiting_approval");
    assert.match(changements.files[0]!.text, /\+B/);
    await app.act(id, "approve", { task, vu: changements.vu });
    assert.equal(fs.readFileSync(fichier, "utf8"), "B\r\n");
  } finally {
    await app.close();
  }
});

test("l’approbation directe exige l’accord de l’aperçu", async (t) => {
  const { app, id, moteur, task, fichier } = await projet(t);
  try {
    resultat(moteur, task, "travail");
    await assert.rejects(app.act(id, "approve", { task }), { code: "stale" });
    assert.equal(fs.readFileSync(fichier, "utf8"), "A\r\n");
    const { vu } = await aperçu(app, id, task);
    await app.act(id, "approve", { task, vu });
    assert.equal(fs.readFileSync(fichier, "utf8"), "B\r\n");
  } finally {
    await app.close();
  }
});

test("un aperçu A vers B ne permet pas d’approuver C vers B", async (t) => {
  const { app, id, moteur, task, fichier } = await projet(t);
  try {
    resultat(moteur, task, "premier");
    const ancien = await aperçu(app, id, task);
    assert.match(ancien.files[0]!.text, /-A/);
    fs.writeFileSync(fichier, "C\r\n");
    await app.act(id, "restart", { task });
    resultat(moteur, task, "second");
    const actuel = await aperçu(app, id, task);
    assert.match(actuel.files[0]!.text, /-C/);
    await assert.rejects(app.act(id, "approve", { task, vu: ancien.vu }), { code: "stale" });
    assert.equal(fs.readFileSync(fichier, "utf8"), "C\r\n");
    await app.act(id, "approve", { task, vu: actuel.vu });
    assert.equal(fs.readFileSync(fichier, "utf8"), "B\r\n");
  } finally {
    await app.close();
  }
});

function planifie(dir: string, outil?: string) {
  const { tasks } = toContracts({ taches: [
    { objectif: "Modifier le texte", perimetre: ["a.txt"], criteres: ["Relire le texte"], ...(outil ? { outil } : {}) },
  ] }, atlas, 0, outils);
  return assignDefaultRole(tasks, dir, atlas, outils)[0]!.contract.agent;
}

function regleNova(dir: string, tool: string | null, rights = contrat.rights) {
  const team = readTeam(dir, outils);
  const nova = team.roles.find((r) => r.id === "nova")!;
  saveTeam(dir, updateRole(team, nova.id, { ...nova, name: "Lou", tool, model: tool === "codex" ? "modele-codex" : "", rights }));
}

test("l’outil explicite d’Atlas gagne même si Atlas utilise déjà cet outil", (t) => {
  const dir = dossier(t);
  regleNova(dir, "codex");
  assert.deepEqual(planifie(dir, "Claude Code"), { name: "Lou", tool: "claude", model: "sonnet", teamRoleId: "nova" });
  assert.deepEqual(planifie(dir), { name: "Lou", tool: "codex", model: "modele-codex", teamRoleId: "nova" });
  assert.deepEqual(planifie(dir, "codex"), planifie(dir), "le même outil garde le modèle réglé par X");
});

test("un outil explicite disponible suffit quand Nova n’en a pas", (t) => {
  const dir = dossier(t);
  regleNova(dir, null);
  assert.deepEqual(planifie(dir, "codex"), { name: "Lou", tool: "codex", teamRoleId: "nova" });
  assert.throws(() => planifie(dir), { code: "team" });
  assert.throws(() => planifie(dir, "inconnu"), { code: "incomplete" });
  regleNova(dir, null, []);
  assert.throws(() => planifie(dir, "codex"), { code: "team", message: /modifier les fichiers/ });
});

function regle(dir: string, id: string, change: { name?: string; tool: string; model: string }) {
  const team = readTeam(dir, outils);
  saveTeam(dir, updateRole(team, id, { ...team.roles.find((r) => r.id === id)!, ...change }));
}

function risquee(dir: string, outil?: string): PlannedTask {
  const { tasks } = toContracts({ taches: [
    { objectif: "Modifier le texte", perimetre: ["a.txt"], criteres: ["Relire le texte"], risquee: true, ...(outil ? { outil } : {}) },
  ] }, atlas, 0, outils);
  return assignDefaultRole(tasks, dir, atlas, outils)[0]!;
}

test("le vérificateur ajouté par Atlas garde le nom et le modèle réglés par X", (t) => {
  const dir = dossier(t);
  regle(dir, "vega", { name: "Iris", tool: "codex", model: "modele-relecture" });
  assert.deepEqual(risquee(dir).contract.reviewer, { name: "Iris", tool: "codex", model: "modele-relecture", teamRoleId: "vega" });
  // La relecture reste faite par un autre outil que le travail. Le modèle réglé pour Codex ne vaut pas pour Claude Code.
  assert.deepEqual(risquee(dir, "codex").contract.reviewer, { name: "Iris", tool: "claude", model: "sonnet", teamRoleId: "vega" });
});

test("un rôle sans modèle prend celui que Relay affiche pour l’outil", (t) => {
  const dir = dossier(t);
  regle(dir, "nova", { tool: "claude", model: "" });
  assert.equal(risquee(dir).contract.agent.model, "sonnet");
  assert.equal(risquee(dir).contract.reviewer!.model, undefined, "Codex n’a pas de modèle affiché");
});

test("modifier le plan garde aussi les modèles réglés par X", async (t) => {
  const { app, id, moteur } = await projet(t);
  try {
    const dir = moteur["opt"].dataDir;
    regle(dir, "nova", { tool: "claude", model: "opus" });
    regle(dir, "vega", { tool: "codex", model: "modele-relecture" });
    moteur["atlasTools"] = outils;
    const run = { id: "R", taskId: "", role: "plan", agent: atlas } as unknown as Parameters<Engine["receivePlan"]>[0];
    moteur["receivePlan"](run, { taches: [{ objectif: "Modifier", perimetre: ["b.txt"], criteres: ["Relire"] }] });
    const plan = moteur.state.plans.at(-1)!, task = plan.taskIds[0]!;
    const dernier = () => moteur.state.tasks[task]!.contracts.at(-1)!;
    assert.equal(dernier().reviewer, undefined);
    moteur.editPlanTask(USER, plan.id, task, { risky: true }, outils);
    assert.deepEqual(dernier().reviewer, { name: "Vega", tool: "codex", model: "modele-relecture", teamRoleId: "vega" });
    moteur.editPlanTask(USER, plan.id, task, { tool: "codex" }, outils);
    assert.deepEqual([dernier().agent.tool, dernier().agent.model, dernier().reviewer!.tool, dernier().reviewer!.model], ["codex", undefined, "claude", "sonnet"]);
    moteur.editPlanTask(USER, plan.id, task, { tool: "claude" }, outils);
    assert.deepEqual([dernier().agent, dernier().reviewer], [
      { name: "Nova", tool: "claude", model: "opus", teamRoleId: "nova" },
      { name: "Vega", tool: "codex", model: "modele-relecture", teamRoleId: "vega" },
    ]);
  } finally {
    await app.close();
  }
});

test("le diagnostic d’un collègue est masqué dans sa réponse au demandeur", async (t) => {
  const { app, moteur, task } = await projet(t);
  const stdin = new PassThrough();
  const child = new ChildProcess();
  child.stdin = stdin;
  const trames: string[] = [];
  stdin.on("data", (part: Buffer) => trames.push(part.toString()));
  const live: Parameters<Engine["finishRun"]>[1] = {
    child, t0: performance.now(), stopping: false, waitedMs: 0,
    remembered: 0, unread: new Set(), finished: Promise.resolve(),
  };
  const demandeur = "demandeur", collegue = "collegue";
  try {
    moteur["record"]("run.starting", USER, { runId: demandeur, taskId: task, role: "work", agent: contrat.agent, contractVersion: 1, protectionVerified: false },
      { taskId: task, to: "running", reason: "Travail simulé" });
    moteur["record"]("exchange.opened", { kind: "agent", name: "Nova" }, {
      exchangeId: "question", runId: demandeur, taskId: task, kind: "question", to: "Lou", text: "Que faire ?", next: "colleague",
    });
    moteur["record"]("run.starting", USER, {
      runId: collegue, taskId: task, role: "reply", agent: { ...contrat.agent, name: "Lou" }, contractVersion: 1,
      protectionVerified: false, exchangeId: "question",
    });
    moteur["live"].set(demandeur, { ...live, talking: "appel", waitingSince: performance.now() });
    const marqueur = "marqueur-confidentiel-fictif";
    const detail = "Diagnostic de test\n-----BEGIN PRIVATE KEY-----\n" + marqueur + "\n-----END PRIVATE KEY-----";
    moteur["finishRun"](collegue, { ...live, result: { outcome: "failed", detail } });

    const journal = moteur.events.findLast((e) => e.type === "exchange.closed")?.data;
    assert.equal(journal?.outcome, "failed");
    assert.match(journal?.text, /Diagnostic de test/);
    assert.doesNotMatch(journal?.text, new RegExp(marqueur));
    assert.equal(trames.length, 1);
    const reponse = JSON.parse(trames[0]!);
    assert.equal(reponse.t, "exchange_answer");
    assert.equal(reponse.id, "appel");
    assert.match(reponse.text, /Diagnostic de test/);
    assert.doesNotMatch(reponse.text, new RegExp(marqueur));
    assert.ok(reponse.text.includes(journal?.text));
  } finally {
    moteur["live"].delete(demandeur);
    stdin.destroy();
    await app.close();
  }
});
