import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { Engine, USER } from "../src/engine.ts";
import { Memoire } from "../src/memory.ts";
import { applyFiles, undoFiles } from "../src/project.ts";
import { fileHash } from "../src/workspace.ts";

function ouvrir(t: TestContext) {
  const racine = fs.mkdtempSync(path.resolve("test/fichiers essai-"));
  t.after(() => fs.rmSync(racine, { recursive: true, force: true }));
  const projet = path.join(racine, "Projet de X");
  const donnees = path.join(racine, "Données Relay");
  const copie = path.join(racine, "Copie Relay");
  for (const dir of [projet, donnees, copie]) fs.mkdirSync(dir);
  return { projet, donnees, copie };
}

test("recommencer rend périmé le reçu de la première suppression", async (t) => {
  const { projet, donnees } = ouvrir(t);
  const a = path.join(projet, "a.txt");
  const b = path.join(projet, "b.txt");
  fs.writeFileSync(a, "Fichier A");
  fs.writeFileSync(b, "Ancien B");
  const opt = { projectDir: projet, dataDir: donnees, adapters: {} };
  let moteur = await Engine.open(opt);
  t.after(() => moteur.close());
  const tache = moteur.createTask(USER, {
    objective: "Supprimer A et modifier B", scope: ["a.txt", "b.txt"], rights: ["write"],
    criteria: ["B contient le résultat"], proofs: [{ kind: "file_contains", path: "b.txt", text: "Nouveau B" }],
    agent: { name: "Agent", tool: "simulé" }, dependencies: [], protection: "standard", verification: "small",
  });
  moteur.acceptContract(USER, tache, 1);
  function preparer() {
    fs.mkdirSync(moteur.workspace(tache));
    fs.writeFileSync(path.join(moteur.workspace(tache), "b.txt"), "Nouveau B");
    fs.writeFileSync(path.join(donnees, "bases", tache + ".json"),
      JSON.stringify({ "a.txt": fileHash(a), "b.txt": fileHash(b) }));
    for (const to of ["running", "to_verify"] as const) {
      moteur["record"]("task.changed", USER, { taskId: tache }, { taskId: tache, to, reason: "Essai sans agent" });
    }
    moteur.verify(tache);
  }

  preparer();
  const renommer = fs.renameSync;
  const verrou = t.mock.method(fs, "renameSync", (de: string, vers: string) => {
    if (vers === b) throw Object.assign(new Error("B est verrouillé"), { code: "EPERM" });
    renommer(de, vers);
  });
  assert.throws(() => moteur.approve(USER, tache), { code: "not_applicable", message: /B est verrouillé/ });
  assert.equal(fs.existsSync(a), false);
  assert.equal(fs.readFileSync(b, "utf8"), "Ancien B");
  verrou.mock.restore();

  fs.writeFileSync(a, "Fichier A");
  moteur.restart(USER, tache);
  await moteur.close();
  moteur = await Engine.open(opt);
  preparer();
  fs.unlinkSync(a);
  moteur.approve(USER, tache);
  moteur.undo(USER, tache);
  assert.equal(fs.readFileSync(b, "utf8"), "Ancien B");
  assert.equal(fs.existsSync(a), false);
});

for (const modifie of [false, true]) {
  test(modifie ? "la reprise préserve un temporaire modifié par X"
    : "réapprouver après une coupure retire les deux temporaires et permet l’annulation", (t) => {
    const { projet, donnees, copie } = ouvrir(t);
    const cible = path.join(projet, "été.txt");
    fs.writeFileSync(cible, "Texte de X\r\n");
    const fichiers = [{ path: "été.txt", before: fileHash(cible), after: null }];
    const renommer = fs.renameSync;
    const coupure = t.mock.method(fs, "renameSync", (de: string, vers: string) => {
      renommer(de, vers);
      if (de === cible) throw new Error("Coupure après déplacement");
    });
    assert.throws(() => applyFiles(projet, copie, donnees, fichiers), /Coupure après déplacement/);
    const residus = fs.readdirSync(projet);
    assert.equal(residus.length, 1);
    assert.match(residus[0]!, /^\.relay-.*\.tmp$/);
    coupure.mock.restore();

    fs.writeFileSync(cible, "Texte de X\r\n");
    if (modifie) {
      const ancien = path.join(projet, residus[0]!);
      fs.writeFileSync(ancien, "Édition de X après le déplacement");
      assert.throws(() => applyFiles(projet, copie, donnees, fichiers), /Le fichier déplacé a changé/);
      assert.equal(fs.readFileSync(ancien, "utf8"), "Édition de X après le déplacement");
      assert.equal(fs.readFileSync(cible, "utf8"), "Texte de X\r\n");
      return;
    }
    const ecrits = applyFiles(projet, copie, donnees, fichiers);
    assert.deepEqual(ecrits, fichiers);
    assert.deepEqual(undoFiles(projet, donnees, ecrits), []);
    assert.equal(fs.readFileSync(cible, "utf8"), "Texte de X\r\n");
    assert.deepEqual(fs.readdirSync(projet), ["été.txt"]);
  });
}

test("une édition sur le descripteur déplacé pendant l’installation signale un conflit", (t) => {
  const { projet, donnees } = ouvrir(t);
  const memoire = new Memoire(donnees, projet);
  const ligne = '- abcdef01 | fait | 2026-12-22T00:00:00.000Z | "X" | ';
  const initial = ligne + '"Texte initial"';
  const externe = ligne + '"Édition de X"';
  fs.writeFileSync(memoire.file, initial);
  const avant = memoire.lire();
  const fd = fs.openSync(memoire.file, "r+");
  const temporaire = memoire.file + ".tmp";
  const stat = fs.lstatSync;
  const lier = fs.linkSync;
  let lienSimule = false;
  t.mock.method(fs, "lstatSync", ((nom: fs.PathLike, options?: fs.StatOptions) =>
    (lienSimule && nom === memoire.file ? stat(temporaire, { ...options, throwIfNoEntry: false }) : undefined)
    ?? stat(nom, options)) as typeof fs.lstatSync);
  t.mock.method(fs, "linkSync", (de: string, vers: string) => {
    assert.equal(de, temporaire);
    fs.ftruncateSync(fd, 0);
    fs.writeFileSync(fd, externe);
    try {
      lier(de, vers);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EPERM") throw e;
      fs.copyFileSync(de, vers, fs.constants.COPYFILE_EXCL);
      lienSimule = true;
      t.diagnostic("Lien d’installation simulé après EPERM du bac à sable.");
    }
  });
  let resultat;
  try {
    resultat = memoire.corriger(avant.version, "abcdef01", { type: "fait", texte: "Version Relay" });
  } finally {
    fs.closeSync(fd);
    t.mock.restoreAll();
  }
  const versions = fs.readdirSync(donnees).map((nom) => fs.readFileSync(path.join(donnees, nom), "utf8"));
  assert.ok(versions.includes(externe));
  assert.equal(resultat.ok, false);
  assert.deepEqual(resultat.vue, new Memoire(donnees, projet).lire());
});

test("les anomalies masquent deux blocs PEM et gardent leurs numéros de ligne", (t) => {
  const { projet, donnees } = ouvrir(t);
  const memoire = new Memoire(donnees, projet);
  const contenu = "\ufeff" + [
    "anomalie avant",
    "-----BEGIN PRIVATE KEY-----",
    "corps-factice-premier",
    "-----END PRIVATE KEY-----",
    "",
    "anomalie entre",
    "-----BEGIN RSA PRIVATE KEY-----",
    "corps-factice-second",
    "-----END RSA PRIVATE KEY-----",
    "anomalie après",
  ].join("\r\n");
  fs.writeFileSync(memoire.file, contenu);
  const vue = memoire.lire();
  assert.doesNotMatch(JSON.stringify(vue), /corps-factice|PRIVATE KEY/);
  assert.deepEqual(vue.anomalies, [
    { ligne: 1, texte: "anomalie avant" },
    { ligne: 2, texte: "[masqué]" },
    { ligne: 6, texte: "anomalie entre" },
    { ligne: 7, texte: "[masqué]" },
    { ligne: 10, texte: "anomalie après" },
  ]);
  assert.equal(fs.readFileSync(memoire.file, "utf8"), contenu);
});
