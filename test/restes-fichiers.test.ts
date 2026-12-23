import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { Engine, USER } from "../src/engine.ts";
import { Memoire } from "../src/memory.ts";
import { applyFiles } from "../src/project.ts";
import { fileHash } from "../src/workspace.ts";

function dossiers(t: TestContext) {
  const racine = fs.mkdtempSync(path.resolve("restes-fichiers-"));
  t.after(() => fs.rmSync(racine, { recursive: true, force: true }));
  const projectDir = path.join(racine, "Projet été");
  const dataDir = path.join(racine, "Données");
  fs.mkdirSync(projectDir);
  fs.mkdirSync(dataDir);
  return { projectDir, dataDir };
}

for (const lienSimule of [true, false]) test(`un verrou sur la reprise signale le conflit (lien ${lienSimule ? "simulé" : "réel"})`, (t) => {
  const { dataDir, projectDir } = dossiers(t);
  const memoire = new Memoire(dataDir, projectDir);
  fs.writeFileSync(memoire.file, '- 01234567 | fait | 2026-12-23T00:00:00.000Z | "X" | "Version initiale"\r\n');
  const initial = memoire.lire();
  const temporaire = memoire.file + ".tmp";
  const reprise = memoire.file + ".reprise";
  const edition = "Édité par X\r\n";
  const editeur = fs.openSync(memoire.file, "r+");
  const link = fs.linkSync;
  const rename = fs.renameSync;
  let refus = 0;
  // Le bac à sable Windows interdit les liens. On simule aussi l'identité partagée des deux noms.
  if (lienSimule) {
    const lstat = fs.lstatSync;
    t.mock.method(fs, "lstatSync", (fichier: fs.PathLike, options?: fs.StatOptions) =>
      Reflect.apply(lstat, fs, [fichier === temporaire && fs.existsSync(temporaire) &&
        fs.existsSync(memoire.file) ? memoire.file : fichier, options]));
  }
  let resultat;
  try {
    const installer = t.mock.method(fs, "linkSync", (source: fs.PathLike, cible: fs.PathLike) => {
      if (lienSimule) fs.copyFileSync(source, cible, fs.constants.COPYFILE_EXCL);
      else link(source, cible);
      if (source === temporaire && cible === memoire.file) {
        fs.writeSync(editeur, edition, fs.fstatSync(editeur).size, "utf8");
      }
    });
    const verrouiller = t.mock.method(fs, "renameSync", (source: fs.PathLike, cible: fs.PathLike) => {
      if (source === reprise) {
        refus++;
        throw Object.assign(new Error("Éditeur ouvert"), { code: "EPERM" });
      }
      rename(source, cible);
    });
    try {
      resultat = memoire.ajouter(initial.version, { type: "fait", texte: "Ajout de Relay" });
    } finally {
      installer.mock.restore();
      verrouiller.mock.restore();
    }
  } finally {
    fs.closeSync(editeur);
  }
  assert.equal(refus, 1);
  const capture = fs.readFileSync(reprise, "utf8");
  assert.ok(capture.endsWith(edition));
  const rouverte = new Memoire(dataDir, projectDir);
  rouverte.lire();
  assert.equal(fs.existsSync(reprise), false);
  assert.ok(fs.readdirSync(dataDir).filter((nom) => nom.startsWith("memoire.md.bak"))
    .some((nom) => fs.readFileSync(path.join(dataDir, nom), "utf8") === capture));
  assert.equal(resultat.ok, false);
});

for (const verrouille of [false, true]) test(`Recommencer conserve le fichier édité (${verrouille ? "verrouillé" : "déplaçable"})`, async (t) => {
  const opt = { ...dossiers(t), adapters: {} };
  const moteur = await Engine.open(opt);
  try {
    const taskId = "T1";
    const copie = moteur.workspace(taskId);
    fs.mkdirSync(copie);
    const cible = path.join(opt.projectDir, "a.txt");
    fs.writeFileSync(cible, "Avant\r\n");
    const sauvegarde = path.join(opt.dataDir, "sauvegardes", taskId);
    const fichiers = [{ path: "a.txt", before: fileHash(cible), after: null }];
    let deplace = "";
    const rename = fs.renameSync;
    const couper = t.mock.method(fs, "renameSync", (source: fs.PathLike, destination: fs.PathLike) => {
      rename(source, destination);
      if (source === cible) {
        deplace = String(destination);
        throw new Error("Coupure simulée");
      }
    });
    try {
      assert.throws(() => applyFiles(opt.projectDir, copie, sauvegarde, fichiers), /Coupure simulée/);
    } finally {
      couper.mock.restore();
    }
    assert.equal(fs.existsSync(cible), false);
    fs.writeFileSync(cible, "Avant\r\n");
    fs.writeFileSync(deplace, "Édition de X\r\n");
    moteur.state.tasks[taskId] = {
      id: taskId, state: "awaiting_approval", reason: "", contracts: [], acceptedVersion: 1,
      evidence: [], comments: [], failures: 0, sessions: {}, applied: { files: fichiers },
    };

    const verrouiller = t.mock.method(fs, "renameSync", (source: fs.PathLike, destination: fs.PathLike) => {
      if (verrouille && source === deplace) throw Object.assign(new Error("Éditeur ouvert"), { code: "EPERM" });
      rename(source, destination);
    });
    try {
      moteur.restart(USER, taskId);
    } finally {
      verrouiller.mock.restore();
    }
    assert.equal(moteur.state.tasks[taskId]?.state, "ready");
    assert.equal(moteur.state.tasks[taskId]?.applied, undefined);
    const message = moteur.events.at(-1)?.change?.reason;
    const retrouve = verrouille ? deplace : path.join(sauvegarde + ".fichiers-retrouvés", path.basename(deplace));
    assert.ok(message?.includes(retrouve));
    assert.equal(fs.existsSync(deplace), verrouille);
    assert.equal(fs.readFileSync(cible, "utf8"), "Avant\r\n");
    assert.deepEqual(applyFiles(opt.projectDir, copie, sauvegarde, fichiers), fichiers);
    assert.equal(fs.readFileSync(retrouve, "utf8"), "Édition de X\r\n");
  } finally {
    await moteur.close();
  }
});
