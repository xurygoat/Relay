import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { ecrirePreferences, lirePreferences, preferencesPourProjet } from "../src/preferences.ts";

const defaut = { theme: "windows", densite: "confortable", projets: true, taches: true };

function dossierDeTest(t: TestContext) {
  const dossier = fs.mkdtempSync(path.join(import.meta.dirname, "Réglages test "));
  t.after(() => fs.rmSync(dossier, { recursive: true, force: true }));
  return dossier;
}

test("utilise les valeurs par défaut pour les choix inconnus", (t) => {
  const dossier = dossierDeTest(t);
  const fichier = path.join(dossier, "preferences.json");
  assert.deepEqual(lirePreferences(dossier), { general: defaut, projets: {} });
  const texte = JSON.stringify({
    general: { theme: "bleu", densite: "compacte", projets: 0, taches: false },
    projets: { a: { theme: null, densite: "large", projets: false, taches: "oui" } },
  });
  fs.writeFileSync(fichier, texte);
  const preferences = lirePreferences(dossier);
  assert.deepEqual(preferences.general, { ...defaut, densite: "compacte", taches: false });
  assert.deepEqual(preferences.projets, { a: { projets: false } });
  assert.equal(fs.readFileSync(fichier, "utf8"), texte);
  assert.deepEqual(ecrirePreferences(dossier, { theme: true }).general, defaut);
});

test("garde les fichiers abîmés à côté avant de repartir avec les valeurs par défaut", (t) => {
  const dossier = dossierDeTest(t);
  const fichier = path.join(dossier, "preferences.json");
  const coupe = Buffer.from('{"general":{"theme":"som');
  fs.writeFileSync(fichier, coupe);
  assert.deepEqual(lirePreferences(dossier), { general: defaut, projets: {} });
  assert.equal(fs.existsSync(fichier), false);
  fs.writeFileSync(fichier, "[]");
  ecrirePreferences(dossier, { theme: "clair" });
  const sauvegardes = fs.readdirSync(dossier).filter((nom) => /^preferences\.abime-.+\.json$/.test(nom));
  assert.equal(sauvegardes.length, 2);
  assert.deepEqual(sauvegardes.map((nom) => fs.readFileSync(path.join(dossier, nom), "utf8")).sort(),
    [coupe.toString(), "[]"].sort());
  assert.deepEqual(lirePreferences(dossier).general, { ...defaut, theme: "clair" });
});

test("garde le dernier fichier complet si le remplacement échoue ou laisse un temporaire", (t) => {
  const dossier = dossierDeTest(t);
  const fichier = path.join(dossier, "preferences.json");
  const attendu = ecrirePreferences(dossier, { theme: "sombre" });
  const avant = fs.readFileSync(fichier);
  const verrou = Object.assign(new Error("Fichier verrouillé"), { code: "EPERM" });
  const renommer = t.mock.method(fs, "renameSync", (source: string, destination: string) => {
    assert.equal(destination, fichier);
    assert.equal(path.dirname(source), dossier);
    assert.equal(JSON.parse(fs.readFileSync(source, "utf8")).general.theme, "clair");
    assert.deepEqual(fs.readFileSync(fichier), avant);
    throw verrou;
  });
  assert.throws(() => ecrirePreferences(dossier, { theme: "clair" }), verrou);
  assert.equal(renommer.mock.callCount(), 1);
  renommer.mock.restore();
  assert.deepEqual(fs.readdirSync(dossier), ["preferences.json"]);
  fs.writeFileSync(path.join(dossier, "preferences-coupee.tmp"), '{"general":');
  assert.deepEqual(lirePreferences(dossier), attendu);
  assert.deepEqual(fs.readFileSync(fichier), avant);
  assert.equal(ecrirePreferences(dossier, { theme: "clair" }).general.theme, "clair");
  assert.equal(lirePreferences(dossier).general.theme, "clair");
});

test("conserve les choix de chaque projet et hérite des réglages généraux champ par champ", (t) => {
  const dossier = dossierDeTest(t);
  ecrirePreferences(dossier, { densite: "compacte", projets: false }, "calendrier");
  ecrirePreferences(dossier, { theme: "clair", taches: false }, "été");
  ecrirePreferences(dossier, { theme: "sombre", taches: true });
  const preferences = lirePreferences(dossier);
  assert.deepEqual(preferencesPourProjet(preferences), { ...defaut, theme: "sombre" });
  assert.deepEqual(preferencesPourProjet(preferences, "inconnu"), preferences.general);
  assert.deepEqual(preferencesPourProjet(preferences, "calendrier"),
    { ...defaut, theme: "sombre", densite: "compacte", projets: false });
  assert.deepEqual(preferencesPourProjet(preferences, "été"), { ...defaut, theme: "clair", taches: false });
  assert.deepEqual(preferencesPourProjet(ecrirePreferences(dossier, {}, "été"), "été"), preferences.general);
  assert.deepEqual(lirePreferences(dossier).projets, { calendrier: { densite: "compacte", projets: false } });
});

type RVB = [number, number, number];

function luminance([r, v, b]: RVB) {
  function lineaire(n: number) {
    const canal = n / 255;
    return canal <= 0.04045 ? canal / 12.92 : ((canal + 0.055) / 1.055) ** 2.4;
  }
  return 0.2126 * lineaire(r) + 0.7152 * lineaire(v) + 0.0722 * lineaire(b);
}

test("respecte les contrastes AA des textes, du focus et des bordures dans les deux thèmes", () => {
  const css = fs.readFileSync(new URL("../ui/reglages.css", import.meta.url), "utf8");
  const declarations = [...css.matchAll(/--([\w-]+): light-dark\(#([\dA-F]{6}), #([\dA-F]{6})\);/gi)];
  for (const [indice, theme] of ["clair", "sombre"].entries()) {
    const couleurs: Record<string, RVB> = Object.fromEntries(declarations.map(([, nom, clair, sombre]) => {
      const hex = indice === 0 ? clair : sombre;
      assert.ok(nom && hex);
      const canal = (i: number) => Number.parseInt(hex.slice(i, i + 2), 16);
      return [nom, [canal(0), canal(2), canal(4)]];
    }));
    function verifier(avant: string, fond: string, seuil: number) {
      assert.ok(couleurs[avant] && couleurs[fond], `Couleur manquante : ${avant} ou ${fond}`);
      const a = luminance(couleurs[avant]);
      const b = luminance(couleurs[fond]);
      const rapport = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      assert.ok(rapport >= seuil, `${theme}, ${avant} sur ${fond} : ${rapport.toFixed(2)} < ${seuil}`);
    }
    for (const fond of ["bg", "bar", "up", "hover"]) {
      for (const texte of ["text", "soft", "accent-text", "bad", "warn"]) verifier(texte, fond, 4.5);
      for (const bord of ["line", "accent"]) verifier(bord, fond, 3);
    }
    verifier("on", "accent", 4.5);
    verifier("on", "accent-text", 4.5);
    for (const [nom, teinte] of [["add", "accent"], ["del", "bad"]] as const) {
      const fond = couleurs.bg;
      const surbrillance = couleurs[teinte];
      assert.ok(fond && surbrillance);
      const canal = (i: 0 | 1 | 2) => fond[i] * 0.82 + surbrillance[i] * 0.18;
      couleurs[nom] = [canal(0), canal(1), canal(2)];
      verifier("text", nom, 4.5);
    }
  }
});

test("adresse d'essai de l'isolation : une seule forme, gardée après réouverture", async () => {
  const { App } = await import("../src/app.ts");
  const { simulation } = await import("../src/simulation.ts");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "relay-adresse-"));
  const app = new App(root, { simulation: simulation() });
  assert.equal(app.readPreferences().adresse, "example.com:443");
  for (const bad of ["example.com", "http://a:80", "a&calc:80", "a:0", "a:70000", 3]) assert.throws(() => app.savePreferences({ adresse: bad }), /forme/, String(bad));
  app.savePreferences({ adresse: "example.org:443" });
  await app.close();
  const again = new App(root, { simulation: simulation() });
  assert.equal(again.readPreferences().adresse, "example.org:443");
  await again.close();
});
