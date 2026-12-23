import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { App } from "../src/app.ts";
import { USER, type Engine } from "../src/engine.ts";
import { snapshot } from "../src/git-workspace.ts";
import { decide } from "../src/permissions.ts";
import type { Contract } from "../src/types.ts";

// Du travail d'un agent jusqu'à l'approbation de X, avec de vrais liens et de vrais noms courts de Windows.
const windows = { skip: process.platform !== "win32" && "Seulement sous Windows." };
const contract: Contract = {
  objective: "Modifier le texte", scope: ["."], rights: ["write"], criteria: ["Le texte est prêt"],
  proofs: [{ kind: "manual", description: "Lire le texte" }], agent: { name: "Nova", tool: "simulation" },
  verification: "normal", dependencies: [], protection: "standard",
};

async function open() {
  // Ces petits dossiers restent après le test.
  const place = path.join(import.meta.dirname, "..", ".tmp");
  fs.mkdirSync(place, { recursive: true });
  const root = fs.mkdtempSync(path.join(place, "evasion-"));
  const project = path.join(root, "projet"), outside = path.join(root, "dehors");
  fs.mkdirSync(path.join(project, ".git", "hooks"), { recursive: true });
  fs.mkdirSync(path.join(project, "sous"));
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(project, "a.txt"), "A");
  fs.writeFileSync(path.join(project, "sous", "b.txt"), "B");
  fs.writeFileSync(path.join(outside, "secret.txt"), "SECRET-TEMOIN");
  const app = new App(path.join(root, "Relay"), {});
  const id = app.addProject(project), engine = await app.engine(id);
  const task = engine.createTask(USER, contract);
  engine.acceptContract(USER, task, 1);
  return { app, id, engine, task, project, outside, copy: engine.workspace(task) };
}

/** Un travail terminé, sans lancer de programme : la copie contient ce que « work » y a mis. */
function finish(engine: Engine, task: string, work: () => void) {
  const copy = engine.workspace(task);
  fs.mkdirSync(path.join(copy, "sous"), { recursive: true });
  fs.writeFileSync(path.join(copy, "a.txt"), "A");
  fs.writeFileSync(path.join(copy, "sous", "b.txt"), "B");
  fs.writeFileSync(engine["baseFile"](task), JSON.stringify(snapshot(engine.state.projectDir)));
  work();
  engine["record"]("run.starting", USER, { runId: "R", taskId: task, role: "work", agent: contract.agent, contractVersion: 1, protectionVerified: false },
    { taskId: task, to: "running", reason: "Travail simulé" });
  engine["record"]("run.ended", USER, { runId: "R", taskId: task, outcome: "done", workMs: 0, workMsIsMinimum: false },
    { taskId: task, to: "to_verify", reason: "Travail simulé terminé" });
  engine.verify(task);
  assert.equal(engine.state.tasks[task]?.state, "awaiting_approval");
}

const preview = async (app: App, id: string, task: string) => await app.act(id, "diff", { task }) as { vu: string; files: { path: string; text: string }[] };

test("GIT~1 ne permet pas d'ajouter un programme dans le vrai .git du projet", windows, async (t) => {
  const { app, id, engine, task, project } = await open();
  try {
    if (!fs.existsSync(path.join(project, "GIT~1"))) return t.skip("Ce disque n'a pas de noms courts.");
    finish(engine, task, () => {
      fs.mkdirSync(path.join(engine.workspace(task), "GIT~1", "hooks"), { recursive: true });
      fs.writeFileSync(path.join(engine.workspace(task), "GIT~1", "hooks", "pre-commit"), "#!/bin/sh\necho agent\n");
    });
    const { vu } = await preview(app, id, task);
    await assert.rejects(async () => app.act(id, "approve", { task, vu }), { code: "not_applicable" });
    assert.deepEqual(fs.readdirSync(path.join(project, ".git", "hooks")), []);
  } finally { await app.close(); }
});

test("GIT~1 est refusé dès la demande de l'agent, même en automatique", windows, async () => {
  const { app, engine, task, copy } = await open();
  try {
    finish(engine, task, () => {});
    for (const target of ["GIT~1/hooks/pre-commit", "git~2/config", "sous/GIT~1/config", ".GIT/config"]) {
      const answer = decide({ kind: "write_file", target }, { contract, mode: "auto", role: "work", workspace: copy, protectionVerified: false });
      assert.equal(answer.verdict, "deny", target);
    }
    const plain = decide({ kind: "write_file", target: "notes~1.txt" }, { contract, mode: "auto", role: "work", workspace: copy, protectionVerified: false });
    assert.equal(plain.verdict, "allow", "un nom ordinaire avec ~ reste permis");
  } finally { await app.close(); }
});

test("une jonction de la copie vers dehors n'est ni suivie, ni approuvée, ni vidée", windows, async () => {
  const { app, id, engine, task, project, outside } = await open();
  try {
    finish(engine, task, () => fs.symlinkSync(outside, path.join(engine.workspace(task), "lien"), "junction"));
    const { vu, files } = await preview(app, id, task);
    assert.doesNotMatch(JSON.stringify(files), /SECRET-TEMOIN/);
    await assert.rejects(async () => app.act(id, "approve", { task, vu }), { code: "not_applicable" });
    await app.act(id, "restart", { task });
    assert.equal(fs.existsSync(path.join(project, "lien")), false);
    assert.equal(fs.readFileSync(path.join(outside, "secret.txt"), "utf8"), "SECRET-TEMOIN");
  } finally { await app.close(); }
});

test("un dossier de la copie remplacé par une jonction ne fait pas lire dehors", windows, async () => {
  const { app, id, engine, task, project, outside } = await open();
  try {
    finish(engine, task, () => {
      const dir = path.join(engine.workspace(task), "sous");
      fs.renameSync(dir, path.join(engine.workspace(task), "ancien"));
      fs.writeFileSync(path.join(outside, "b.txt"), "SECRET-TEMOIN");
      fs.symlinkSync(outside, dir, "junction");
    });
    const { vu, files } = await preview(app, id, task);
    assert.doesNotMatch(JSON.stringify(files), /SECRET-TEMOIN/);
    await assert.rejects(async () => app.act(id, "approve", { task, vu }), { code: "not_applicable" });
    assert.equal(fs.readFileSync(path.join(project, "sous", "b.txt"), "utf8"), "B");
  } finally { await app.close(); }
});

test("un dossier du projet remplacé par une jonction après l'aperçu bloque l'approbation", windows, async () => {
  const { app, id, engine, task, project, outside } = await open();
  try {
    finish(engine, task, () => fs.writeFileSync(path.join(engine.workspace(task), "sous", "b.txt"), "AGENT"));
    const { vu } = await preview(app, id, task);
    fs.renameSync(path.join(project, "sous"), path.join(project, "ancien"));
    fs.writeFileSync(path.join(outside, "b.txt"), "B");
    fs.symlinkSync(outside, path.join(project, "sous"), "junction");
    await assert.rejects(async () => app.act(id, "approve", { task, vu }), { code: "not_applicable" });
    assert.equal(fs.readFileSync(path.join(outside, "b.txt"), "utf8"), "B");
  } finally { await app.close(); }
});

test("après l'approbation, une jonction ne fait pas annuler ailleurs", windows, async () => {
  const { app, id, engine, task, project, outside } = await open();
  try {
    finish(engine, task, () => fs.writeFileSync(path.join(engine.workspace(task), "sous", "neuf.txt"), "AGENT"));
    const { vu } = await preview(app, id, task);
    await app.act(id, "approve", { task, vu });
    assert.equal(fs.readFileSync(path.join(project, "sous", "neuf.txt"), "utf8"), "AGENT");
    fs.renameSync(path.join(project, "sous"), path.join(project, "ancien"));
    fs.writeFileSync(path.join(outside, "neuf.txt"), "AGENT");
    fs.symlinkSync(outside, path.join(project, "sous"), "junction");
    await assert.rejects(async () => app.act(id, "undo", { task }), { code: "no_undo" });
    assert.equal(fs.existsSync(path.join(outside, "neuf.txt")), true, "le fichier extérieur reste là");
  } finally { await app.close(); }
});

test("un lien dur de la copie ne fait pas écrire dans le fichier extérieur", windows, async () => {
  const { app, id, engine, task, project, outside } = await open();
  try {
    fs.linkSync(path.join(outside, "secret.txt"), path.join(project, "partage.txt"));
    finish(engine, task, () => fs.writeFileSync(path.join(engine.workspace(task), "partage.txt"), "AGENT"));
    const { vu } = await preview(app, id, task);
    await app.act(id, "approve", { task, vu });
    assert.equal(fs.readFileSync(path.join(project, "partage.txt"), "utf8"), "AGENT");
    assert.equal(fs.readFileSync(path.join(outside, "secret.txt"), "utf8"), "SECRET-TEMOIN");
  } finally { await app.close(); }
});

test("un contenu changé après l'aperçu n'est pas approuvé", async () => {
  const { app, id, engine, task, project } = await open();
  try {
    finish(engine, task, () => fs.writeFileSync(path.join(engine.workspace(task), "a.txt"), "MONTRÉ À X"));
    const { vu } = await preview(app, id, task);
    fs.writeFileSync(path.join(engine.workspace(task), "a.txt"), "AUTRE CHOSE");
    await assert.rejects(async () => app.act(id, "approve", { task, vu }), { code: "stale" });
    assert.equal(fs.readFileSync(path.join(project, "a.txt"), "utf8"), "A");
  } finally { await app.close(); }
});
