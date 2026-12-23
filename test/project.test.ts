import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { Engine, USER } from "../src/engine.ts";
import { applyFiles, undoFiles } from "../src/project.ts";
import { fileHash } from "../src/workspace.ts";

function ouvrir(t: TestContext) {
  const racine = fs.mkdtempSync(path.resolve("test/projet essai-"));
  t.after(() => fs.rmSync(racine, { recursive: true, force: true }));
  const projet = path.join(racine, "Projet de X");
  const copie = path.join(racine, "Copie Relay");
  const sauvegarde = path.join(racine, "Sauvegarde");
  fs.mkdirSync(projet);
  fs.mkdirSync(copie);
  function changement(nom: string, avant: string | null, apres: string | null) {
    const cible = path.join(projet, nom), source = path.join(copie, nom);
    if (avant !== null) fs.writeFileSync(cible, avant);
    if (apres !== null) fs.writeFileSync(source, apres);
    return { path: nom, before: fileHash(cible), after: fileHash(source) };
  }
  return { projet, copie, sauvegarde, changement };
}

test("l’écriture préserve le fichier de X qui porte l’ancien nom temporaire", (t) => {
  const { projet, copie, sauvegarde, changement } = ouvrir(t);
  const f = changement("été.txt", null, "Résultat\r\n");
  const voisin = path.join(projet, "été.txt.relay-tmp");
  fs.writeFileSync(voisin, "Fichier de X");
  applyFiles(projet, copie, sauvegarde, [f]);
  assert.equal(fs.readFileSync(voisin, "utf8"), "Fichier de X");
  assert.equal(fs.readFileSync(path.join(projet, f.path), "utf8"), "Résultat\r\n");
});

test("un renommage refusé laisse le projet sans résidu temporaire", (t) => {
  const { projet, copie, sauvegarde, changement } = ouvrir(t);
  const f = changement("été.txt", "Ancien", "Résultat");
  const cible = path.join(projet, f.path);
  const renommer = fs.renameSync;
  t.mock.method(fs, "renameSync", (de: string, vers: string) => {
    if (vers === cible) throw Object.assign(new Error("Fichier verrouillé"), { code: "EPERM" });
    renommer(de, vers);
  });
  assert.throws(() => applyFiles(projet, copie, sauvegarde, [f]), { code: "EPERM" });
  assert.deepEqual(fs.readdirSync(projet), [f.path]);
  assert.equal(fs.readFileSync(cible, "utf8"), "Ancien");
});

test("l’annulation laisse à X son résultat identique et annule les écritures de Relay", (t) => {
  const { projet, copie, sauvegarde, changement } = ouvrir(t);
  const fournit = changement("X.txt", null, "Même texte");
  const modifie = changement("Relay.txt", "Avant", "Après");
  const cible = path.join(projet, fournit.path);
  fs.writeFileSync(cible, "Même texte");
  const fichiers = [fournit, modifie];
  const ecrits = applyFiles(projet, copie, sauvegarde, fichiers);
  assert.deepEqual(undoFiles(projet, sauvegarde, ecrits), []);
  assert.equal(fs.readFileSync(cible, "utf8"), "Même texte");
  assert.equal(fs.readFileSync(path.join(projet, modifie.path), "utf8"), "Avant");
});

test("la reprise annule aussi ce que Relay a écrit juste avant la coupure", (t) => {
  const { projet, copie, sauvegarde, changement } = ouvrir(t);
  const cree = changement("créé.txt", null, "Nouveau");
  const modifie = changement("modifié.txt", "Avant", "Après");
  const supprime = changement("supprimé.txt", "À restaurer", null);
  const fourniPendantLaCoupure = changement("X.txt", null, "Même texte");
  const fichiers = [cree, modifie, supprime, fourniPendantLaCoupure];
  const renommer = fs.renameSync;
  const coupure = t.mock.method(fs, "renameSync", (de: string, vers: string) => {
    renommer(de, vers);
    if (vers === path.join(projet, cree.path)) throw new Error("Coupure après l’écriture");
  });
  assert.throws(() => applyFiles(projet, copie, sauvegarde, fichiers), /Coupure/);
  coupure.mock.restore();
  const cibleX = path.join(projet, fourniPendantLaCoupure.path);
  fs.writeFileSync(cibleX, "Même texte");
  const ecrits = applyFiles(projet, copie, sauvegarde, fichiers);
  assert.deepEqual(undoFiles(projet, sauvegarde, ecrits), []);
  assert.equal(fs.existsSync(path.join(projet, cree.path)), false);
  assert.equal(fs.readFileSync(path.join(projet, modifie.path), "utf8"), "Avant");
  assert.equal(fs.readFileSync(path.join(projet, supprime.path), "utf8"), "À restaurer");
  assert.equal(fs.readFileSync(cibleX, "utf8"), "Même texte");
});

test("une suppression coupée après le déplacement reste annulable", (t) => {
  const { projet, copie, sauvegarde, changement } = ouvrir(t);
  const fichier = changement("été.txt", "À restaurer", null);
  const cible = path.join(projet, fichier.path);
  const renommer = fs.renameSync;
  const coupure = t.mock.method(fs, "renameSync", (de: string, vers: string) => {
    renommer(de, vers);
    if (de === cible) throw new Error("Coupure après le déplacement");
  });
  assert.throws(() => applyFiles(projet, copie, sauvegarde, [fichier]), /Coupure/);
  coupure.mock.restore();
  const ecrits = applyFiles(projet, copie, sauvegarde, [fichier]);
  assert.deepEqual(ecrits, [fichier]);
  assert.deepEqual(fs.readdirSync(projet), []);
  assert.deepEqual(undoFiles(projet, sauvegarde, ecrits), []);
  assert.equal(fs.readFileSync(cible, "utf8"), "À restaurer");
});

test("le journal rouvert conserve les fichiers écrits et lit une ancienne approbation", async (t) => {
  const { projet, sauvegarde } = ouvrir(t);
  const opt = { projectDir: projet, dataDir: sauvegarde, adapters: {} };
  let moteur = await Engine.open(opt);
  t.after(() => moteur.close());
  const preparer = (nom: string) => {
    const tache = moteur.createTask(USER, {
      objective: "Écrire le résultat", scope: [nom], rights: ["write"],
      criteria: ["Le fichier contient le résultat"], proofs: [{ kind: "file_contains", path: nom, text: "Résultat" }],
      agent: { name: "Agent", tool: "simulé" }, dependencies: [], protection: "standard", verification: "small",
    });
    moteur.acceptContract(USER, tache, 1);
    for (const to of ["running", "to_verify"] as const) {
      moteur["record"]("task.changed", USER, { taskId: tache }, { taskId: tache, to, reason: "Essai sans agent" });
    }
    fs.mkdirSync(moteur.workspace(tache));
    fs.writeFileSync(path.join(moteur.workspace(tache), nom), "Résultat");
    fs.writeFileSync(path.join(sauvegarde, "bases", tache + ".json"), "{}");
    moteur.verify(tache);
    return tache;
  };
  const ancienne = preparer("ancien.txt");
  const anciensFichiers = moteur.changes(ancienne);
  fs.writeFileSync(path.join(projet, "ancien.txt"), "Résultat");
  moteur["record"]("apply.started", USER, { taskId: ancienne, files: anciensFichiers });
  moteur["record"]("result.approved", USER, { taskId: ancienne, contractVersion: 1, fingerprint: "ancien" },
    { taskId: ancienne, to: "validated", reason: "Approbation avant la correction" });

  const actuelle = preparer("X.txt");
  fs.writeFileSync(path.join(projet, "X.txt"), "Résultat");
  moteur.approve(USER, actuelle);
  await moteur.close();
  moteur = await Engine.open(opt);
  assert.deepEqual(moteur.state.tasks[ancienne]?.applied, { done: true, files: anciensFichiers });
  assert.deepEqual(moteur.state.tasks[actuelle]?.applied, { done: true, files: [] });
  moteur.undo(USER, actuelle);
  assert.equal(fs.readFileSync(path.join(projet, "X.txt"), "utf8"), "Résultat");
});
