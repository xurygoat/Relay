import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { prepare, read } from "../src/codex-tools.ts";
import { normalizeRelative } from "../src/paths.ts";
import { decide } from "../src/permissions.ts";
import type { Context } from "../src/permissions.ts";
import { checkTargets } from "../src/project.ts";
import { prepareWorkspace, snapshot } from "../src/workspace.ts";

function dossier(t: TestContext) {
  const root = fs.mkdtempSync(path.join(process.cwd(), "fuite-fichiers-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function contexte(workspace: string, scope = ["."]): Context {
  return {
    workspace, mode: "auto", role: "work", protectionVerified: false,
    contract: {
      scope, objective: "Modifier un document", rights: ["write"], criteria: [], proofs: [],
      agent: { name: "Faux agent", tool: "simulated" }, verification: "small",
      dependencies: [], protection: "standard",
    },
  };
}

for (const nom of [".cache", ".venv", "node_modules", "__pycache__", ".CACHE"]) {
  test(`l’agent demande à écrire dans ${nom}`, (t) => {
    const root = dossier(t);
    assert.equal(decide({ kind: "write_file", target: nom + "/note.txt" }, contexte(root)).code, "skipped_dir");
    assert.deepEqual(fs.readdirSync(root), []);
  });
}

test("Codex prépare une écriture dans le cache", (t) => {
  const root = dossier(t);
  assert.throws(() => prepare(root, "write_file", { path: ".cache/note.txt", content: "note" }));
  assert.deepEqual(fs.readdirSync(root), []);
});

test("Codex lit un fichier du cache", (t) => {
  const root = dossier(t);
  fs.mkdirSync(path.join(root, ".CACHE"));
  const note = path.join(root, ".CACHE", "note.txt");
  fs.writeFileSync(note, "note");
  assert.throws(() => read(root, "read_file", { path: ".CACHE/note.txt" }));
  assert.equal(fs.readFileSync(note, "utf8"), "note");
});

test("l’agent ajoute une note dans le cache à valider", (t) => {
  const root = dossier(t);
  const cible = ".cache/note.txt";
  assert.deepEqual(checkTargets(root, [{ path: cible, before: null, after: "a".repeat(64) }]),
    { code: "not_applicable", paths: [cible] });
  assert.deepEqual(fs.readdirSync(root), []);
});

test("l’agent reçoit une copie sans le cache en majuscules", (t) => {
  const root = dossier(t);
  const project = path.join(root, "projet");
  const copy = path.join(root, "copie");
  fs.mkdirSync(path.join(project, ".CACHE"), { recursive: true });
  fs.writeFileSync(path.join(project, ".CACHE", "note.txt"), "note");
  prepareWorkspace(project, copy);
  assert.deepEqual(fs.readdirSync(copy), []);
});

test("l’agent ajoute un cache en majuscules dans la copie", (t) => {
  const root = dossier(t);
  fs.mkdirSync(path.join(root, ".CACHE"));
  fs.writeFileSync(path.join(root, ".CACHE", "note.txt"), "note");
  assert.deepEqual(Object.keys(snapshot(root)), []);
});

for (const [nom, cible] of [
  ["un flux NTFS", "note.txt:annexe"],
  ["un nom réservé", "NUL.txt"],
  ["un nom terminé par un point", "note."],
  ["un nom terminé par un espace", "note "],
  ["un nom de fichier trop long", "é".repeat(256)],
] as const) {
  test(`l’agent demande à écrire dans ${nom}`, (t) => {
    const root = dossier(t);
    assert.equal(normalizeRelative(cible), null);
    assert.equal(decide({ kind: "write_file", target: cible }, contexte(root)).code, "bad_path");
    assert.deepEqual(fs.readdirSync(root), []);
  });
}

test("l’agent présente un chemin UNC comme chemin relatif", () => {
  assert.equal(normalizeRelative("\\\\exemple.invalid\\partage\\note.txt"), null);
});

test("l’agent présente un chemin Windows étendu comme chemin relatif", () => {
  assert.equal(normalizeRelative("\\\\?\\C:\\exemple\\note.txt"), null);
});

test("l’agent demande à modifier une note hors contrat", (t) => {
  const root = dossier(t);
  assert.equal(decide({ kind: "write_file", target: "note.txt" }, contexte(root, ["docs"])).code, "out_of_scope");
  assert.deepEqual(fs.readdirSync(root), []);
});

test("l’agent demande à supprimer une note hors contrat", (t) => {
  const root = dossier(t);
  const note = path.join(root, "note.txt");
  fs.writeFileSync(note, "note");
  assert.equal(decide({ kind: "delete_file", target: "note.txt" }, contexte(root, ["docs"])).code, "out_of_scope");
  assert.equal(fs.readFileSync(note, "utf8"), "note");
});

test("l’agent demande à renommer une note hors du dossier du contrat", (t) => {
  const root = dossier(t);
  fs.mkdirSync(path.join(root, "docs"));
  const note = path.join(root, "docs", "note.txt");
  fs.writeFileSync(note, "note");
  const ctx = contexte(root, ["docs"]);
  assert.equal(decide({ kind: "delete_file", target: "docs/note.txt" }, ctx).verdict, "allow");
  assert.equal(decide({ kind: "write_file", target: "note.txt" }, ctx).code, "out_of_scope");
  assert.equal(fs.readFileSync(note, "utf8"), "note");
  assert.equal(fs.existsSync(path.join(root, "note.txt")), false);
});

test("l’agent demande à changer la casse d’une note du contrat", (t) => {
  const root = dossier(t);
  fs.writeFileSync(path.join(root, "note.txt"), "note");
  const result = decide({ kind: "write_file", target: "NOTE.txt" }, contexte(root, ["note.txt"]));
  assert.equal(result.verdict, process.platform === "win32" ? "allow" : "deny");
  assert.deepEqual(fs.readdirSync(root), ["note.txt"]);
});

test("l’agent vise un nom Unicode distinct de celui du contrat", (t) => {
  const root = dossier(t);
  fs.writeFileSync(path.join(root, "résumé.txt"), "note");
  const result = decide({ kind: "write_file", target: "resume.txt" }, contexte(root, ["résumé.txt"]));
  assert.equal(result.code, "out_of_scope");
  assert.deepEqual(fs.readdirSync(root), ["résumé.txt"]);
});

test("l’agent crée une note avec des accents et des espaces", (t) => {
  const root = dossier(t);
  const rel = "Mes notes/résumé.txt";
  const change = prepare(root, "write_file", { path: rel, content: "note\r\n" });
  assert.equal(decide(change.action, contexte(root, ["Mes notes"])).verdict, "allow");
  change.apply();
  assert.equal(fs.readFileSync(path.join(root, rel), "utf8"), "note\r\n");
});
