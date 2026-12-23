import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { archiveProject, createProject, projectStatus, relocateProject, renameProject, restoreProject, searchProjects, sortProjects, type ProjectEntry } from "../src/projects.ts";

test("createProject validates Windows names and never reuses a folder", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "relay-projets-"));
  try {
    for (const name of ["CON", "nul.txt", "fin.", "fin ", "bad/name", "?", ""]) {
      assert.throws(() => createProject(root, name), { code: "bad_name" });
    }
    assert.throws(() => createProject(root, "a".repeat(250)), /long/i);
    const existing = path.join(root, "existant"); fs.mkdirSync(existing); fs.writeFileSync(path.join(existing, "keep.txt"), "ok");
    assert.throws(() => createProject(root, "existant"));
    assert.equal(fs.readFileSync(path.join(existing, "keep.txt"), "utf8"), "ok");
    const created = createProject(root, "nouveau"); assert.equal(fs.readdirSync(created).length, 0);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("project list operations preserve legacy fields and archive without deleting", () => {
  const p: ProjectEntry[] = [{ id: "a", dir: "gone", name: "Ancien", legacy: { keep: true } }];
  assert.throws(() => archiveProject(p, "a", true), /travail en cours/);
  const archived = archiveProject(p, "a");
  assert.deepEqual(p[0], { id: "a", dir: "gone", name: "Ancien", legacy: { keep: true } });
  assert.equal(archived[0]?.archived, true);
  assert.deepEqual(renameProject(archived, "a", "Nouveau")[0]?.legacy, { keep: true });
  assert.equal(restoreProject(archived, "a")[0]?.archived, false);
  assert.equal(projectStatus(p[0]!), "missing");
});

test("projects sort by last opening and search name or path", () => {
  const ps = [{ id: "a", dir: "C:\\a", name: "Alpha", lastOpened: "2026-01-01" }, { id: "b", dir: "C:\\b", name: "Bêta", lastOpened: "2026-02-01" }];
  assert.deepEqual(sortProjects(ps).map((p) => p.id), ["b", "a"]);
  assert.deepEqual(searchProjects(ps, " BET ").map((p) => p.id), ["b"]);
  assert.deepEqual(searchProjects(ps, "C:\\a").map((p) => p.id), ["a"]);
});

test("ancien relay.json conservé après archivage, rétablissement et renommage", () => {
  const legacy = { tool: "claude", model: "sonnet", extra: [1], projects: [
    { id: "T1", dir: "C:\\projets\\école", name: "École", extra: { keep: true } },
  ] };
  const config = JSON.parse(JSON.stringify(legacy));
  const archived = archiveProject(config.projects, "T1");
  assert.deepEqual(archived, [{ ...legacy.projects[0], archived: true }]);
  const projects = renameProject(restoreProject(archived, "T1"), "T1", "Projet école");
  assert.deepEqual(JSON.parse(JSON.stringify({ ...config, projects })), {
    ...legacy, projects: [{ ...legacy.projects[0], archived: false, name: "Projet école" }],
  });
  assert.deepEqual(config, legacy);
});

test("les actions refusent les identifiants inconnus et les noms invalides", () => {
  const list = [{ id: "a", dir: "d", name: "Avant" }];
  for (const change of [archiveProject, restoreProject]) {
    assert.throws(() => change(list, "inconnu"), { code: "unknown_project" });
  }
  assert.throws(() => renameProject(list, "inconnu", "Nom"), { code: "unknown_project" });
  for (const name of ["", "   ", "a".repeat(101)]) {
    assert.throws(() => renameProject(list, "a", name), { code: "bad_name" });
  }
  assert.equal(renameProject(list, "a", "é".repeat(100))[0]?.name.length, 100);
});

test("retrouve un dossier déplacé et conserve le projet d'origine", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "relay-projets-"));
  try {
    const old = createProject(root, "Ancien");
    const occupied = createProject(root, "Occupé");
    const file = path.join(root, "fichier.txt");
    fs.writeFileSync(file, "test");
    const list = [{ id: "stable", dir: old, name: "Projet", history: ["T1"] },
      { id: "autre", dir: occupied, name: "Autre", history: [] }];
    const moved = path.join(root, "Déplacé");
    fs.renameSync(old, moved);
    assert.equal(projectStatus(list[0]!), "missing");
    for (const invalid of ["", old, file]) {
      assert.throws(() => relocateProject(list, "stable", invalid), { code: "bad_path" });
    }
    const updated = relocateProject(list, "stable", moved);
    assert.deepEqual(updated[0], { ...list[0], dir: fs.realpathSync.native(moved) });
    assert.equal(projectStatus(updated[0]!), "available");
    assert.equal(list[0]?.dir, old);
    assert.throws(() => relocateProject(list, "stable", occupied), { code: "duplicate_project" });
    if (process.platform === "win32") {
      assert.throws(() => relocateProject(list, "stable", occupied.toUpperCase()), { code: "duplicate_project" });
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("résout les liens vers les dossiers et refuse les doublons", () => {
  const root = fs.mkdtempSync(path.resolve("test", "relay-liens-"));
  try {
    const dir = createProject(root, "Projet");
    const alias = path.join(root, "alias");
    fs.symlinkSync(dir, alias, process.platform === "win32" ? "junction" : "dir");
    const project = { id: "a", dir: path.join(root, "absent"), name: "Projet" };
    assert.equal(relocateProject([project], "a", alias)[0]?.dir, fs.realpathSync.native(dir));
    const other = { id: "b", dir: alias, name: "Autre" };
    assert.throws(() => relocateProject([project, other], "a", dir), { code: "duplicate_project" });
    assert.throws(() => createProject(root, "alias"), { code: "exists" });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

class Element {
  tag: string;
  children: Element[] = [];
  attrs: Record<string, string> = {};
  dataset: Record<string, string> = {};
  listeners: Record<string, () => void> = {};
  parentNode?: Element;
  textContent = "";
  value = "";
  open = false;
  disabled = false;

  constructor(tag: string) { this.tag = tag; }
  set innerHTML(_value: string) { assert.fail("Le texte doit passer par textContent"); }
  setAttribute(key: string, value: string) { this.attrs[key] = value; }
  addEventListener(type: string, listener: () => void) { this.listeners[type] = listener; }
  append(...children: Element[]) {
    for (const child of children) child.parentNode = this;
    this.children.push(...children);
  }
  replaceChildren() {
    for (const child of this.children) child.parentNode = undefined;
    this.children = [];
  }
  descendants(): Element[] { return this.children.flatMap((child) => [child, ...child.descendants()]); }
  querySelector(selector: string) {
    assert.equal(selector, "[data-project-list]");
    return this.descendants().find((child) => Object.hasOwn(child.dataset, "projectList"));
  }
}
