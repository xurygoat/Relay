import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { changedFiles, fileHash, listPoints, pointsAvailable, prepareWorkspace, readBase, restorePoint, savePoint, snapshot } from "../src/git-workspace.ts";
import { conflicts, diffText } from "../src/git-diff.ts";

function fixture(t: TestContext) {
  const root = fs.mkdtempSync(path.resolve("test", "git été "));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  const project = path.join(root, "projet");
  fs.mkdirSync(project);
  return { root, project, dir: path.join(root, "T1"), base: path.join(root, "base.json") };
}

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", args, { cwd, windowsHide: true, env: {
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
    GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1",
  } });
}

function contents(root: string) {
  return fs.readdirSync(root, { recursive: true, encoding: "utf8" }).sort().map(p => {
    const full = path.join(root, p);
    return [p, fs.statSync(full).isFile() ? fs.readFileSync(full) : null];
  });
}

test("index de X intact, octets exacts, attributs, filtres et hooks ignorés", t => {
  const { root, project, dir, base } = fixture(t);
  const name = "déjà là.txt", bin = Buffer.from([0, 255, 13, 10, 128]);
  const raw = Buffer.from("été\r\n$Id: test $\r\n");
  git(project, "init", "--template=", "--initial-branch=travail");
  fs.writeFileSync(path.join(project, name), "version indexée");
  git(project, "add", "--", name);
  fs.writeFileSync(path.join(project, name), raw);
  fs.writeFileSync(path.join(project, "image.bin"), bin);
  fs.writeFileSync(path.join(project, ".gitattributes"), "* text eol=lf ident filter=piege diff=piege\n");
  fs.writeFileSync(path.join(project, ".gitmodules"), "[submodule \"x\"]\n path = x\n url = ./interdit\n");
  const marker = path.join(root, "exécuté").replaceAll("\\", "/");
  const trap = `echo danger > '${marker}'; exit 1`;
  const hooks = path.join(project, "hooks");
  fs.mkdirSync(hooks);
  for (const hook of ["pre-commit", "post-commit", "reference-transaction", "post-index-change"])
    fs.writeFileSync(path.join(hooks, hook), "#!/bin/sh\n" + trap + "\n", { mode: 0o755 });
  git(project, "config", "core.hooksPath", hooks);
  git(project, "config", "filter.piege.clean", trap);
  git(project, "config", "filter.piege.required", "true");
  git(project, "config", "diff.piege.command", trap);
  const before = contents(project);
  const old = process.env.GIT_CONFIG_GLOBAL;
  process.env.GIT_CONFIG_GLOBAL = path.join(project, ".git", "config");
  t.after(() => {
    if (old === undefined) delete process.env.GIT_CONFIG_GLOBAL;
    else process.env.GIT_CONFIG_GLOBAL = old;
  });
  prepareWorkspace(project, dir, base);
  assert.ok(!fs.existsSync(path.join(dir, ".git")));
  assert.deepEqual(fs.readFileSync(path.join(dir, name)), raw);
  assert.deepEqual(fs.readFileSync(path.join(dir, "image.bin")), bin);
  const db = dir + ".relay-git";
  assert.deepEqual(git(db, "cat-file", "blob", "HEAD:" + name), raw);
  assert.deepEqual(git(db, "cat-file", "blob", "HEAD:image.bin"), bin);
  fs.renameSync(path.join(dir, name), path.join(dir, "après.txt"));
  fs.unlinkSync(path.join(dir, "image.bin"));
  fs.mkdirSync(path.join(dir, ".git"));
  fs.copyFileSync(process.env.GIT_CONFIG_GLOBAL, path.join(dir, ".git", "config"));
  fs.writeFileSync(path.join(dir, ".env"), "privé");
  const id = savePoint(dir, "Après renommage");
  assert.deepEqual(listPoints(dir)[1], { id, message: "Après renommage" });
  assert.deepEqual(git(db, "cat-file", "blob", "HEAD:après.txt"), raw);
  assert.deepEqual(git(db, "cat-file", "blob", "HEAD^:image.bin"), bin);
  const names = git(db, "ls-tree", "-rz", "--name-only", "HEAD").toString().split("\0");
  for (const p of [name, "image.bin", ".env", ".git/config"]) assert.ok(!names.includes(p));
  assert.deepEqual(changedFiles(JSON.parse(fs.readFileSync(base, "utf8")), snapshot(dir)),
    [".env", "après.txt", name, "image.bin"]);
  assert.deepEqual(conflicts(project, dir), []);
  assert.ok(!fs.existsSync(marker));
  assert.deepEqual(contents(project), before);
});

test("une jonction vers un dossier secret est exclue", t => {
  const { project, dir } = fixture(t);
  fs.mkdirSync(path.join(project, ".aws"));
  fs.writeFileSync(path.join(project, ".aws", "x"), "x");
  fs.symlinkSync(path.join(project, ".aws"), path.join(project, "lien"), "junction");
  prepareWorkspace(project, dir);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test("sans dépôt, exclusions et conflit à trois côtés sans écriture", t => {
  const { project, dir, root } = fixture(t);
  for (const folder of ["node_modules", ".aws", ".cache"]) {
    fs.mkdirSync(path.join(project, folder));
    fs.writeFileSync(path.join(project, folder, "x"), "x");
  }
  fs.writeFileSync(path.join(project, ".env.local"), "secret");
  const p = path.join(project, "a"), c = path.join(dir, "a");
  fs.writeFileSync(p, "départ");
  const base = fileHash(p);
  prepareWorkspace(project, dir);
  assert.deepEqual(fs.readdirSync(dir), ["a"]);
  fs.writeFileSync(c, "copie");
  fs.writeFileSync(p, "manuel");
  const before = contents(root);
  assert.deepEqual(conflicts(project, dir), [{ path: "a", base, copy: fileHash(c), project: fileHash(p) }]);
  assert.deepEqual(contents(root), before);
  fs.unlinkSync(c);
  assert.deepEqual(conflicts(project, dir), [{ path: "a", base, copy: null, project: fileHash(p) }]);
  fs.unlinkSync(p);
  assert.deepEqual(conflicts(project, dir), []);
  const added = path.join(project, "ajout");
  fs.writeFileSync(added, "manuel");
  assert.deepEqual(conflicts(project, dir), []);
  fs.writeFileSync(path.join(dir, "ajout"), "copie");
  assert.deepEqual(conflicts(project, dir), [{
    path: "ajout", base: null, copy: fileHash(path.join(dir, "ajout")), project: fileHash(added),
  }]);
  fs.writeFileSync(added, "copie");
  assert.deepEqual(conflicts(project, dir), []);
  assert.equal(diffText("a\r\n", "b\r\n").added, 1);
});

test("Git absent du PATH, copie simple et base utilisable", t => {
  const { project, dir, root, base } = fixture(t);
  fs.writeFileSync(path.join(project, "a"), "initial");
  fs.writeFileSync(path.join(project, ".env"), "secret");
  const old = process.env.PATH;
  try {
    process.env.PATH = root;
    prepareWorkspace(project, dir, base);
  } finally { process.env.PATH = old; }
  assert.deepEqual(fs.readdirSync(dir), ["a"]);
  assert.equal(pointsAvailable(dir), false);
  assert.deepEqual(listPoints(dir), []);
  assert.throws(() => savePoint(dir, "a"), /indisponibles/);
  assert.throws(() => restorePoint(dir, "x"), /indisponibles/);
  assert.deepEqual(readBase(dir, base), { a: fileHash(path.join(dir, "a")) });
  fs.writeFileSync(path.join(project, "a"), "manuel");
  fs.unlinkSync(path.join(dir, "a"));
  assert.equal(conflicts(project, dir, base)?.[0]?.path, "a");
});

test("échec de Git pendant la préparation, la copie simple reste utilisable", t => {
  const { project, dir, base } = fixture(t);
  fs.writeFileSync(path.join(project, "a"), "travail\r\n");
  const copy = fs.cpSync;
  const failure = t.mock.method(fs, "cpSync", (src: string, dest: string, options: fs.CopySyncOptions) => {
    copy(src, dest, options);
    fs.writeFileSync(path.join(dir + ".relay-git", "config"), "[section invalide");
  });
  prepareWorkspace(project, dir, base);
  failure.mock.restore();
  assert.deepEqual(contents(dir), contents(project));
  assert.equal(pointsAvailable(dir), false);
  assert.deepEqual(listPoints(dir), []);
  assert.deepEqual(readBase(dir, base), { a: fileHash(path.join(dir, "a")) });
  assert.deepEqual(conflicts(project, dir, base), []);
});

test("ancienne copie protégée et comparaison avec la base du moteur", t => {
  const { project, dir, base, root } = fixture(t);
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, "a"), "travail");
  fs.writeFileSync(path.join(project, "a"), "manuel");
  fs.writeFileSync(base, "{}");
  const before = contents(root);
  prepareWorkspace(project, dir, base);
  assert.equal(pointsAvailable(dir), false);
  assert.deepEqual(listPoints(dir), []);
  assert.throws(() => savePoint(dir, "a"), /indisponibles/);
  assert.throws(() => restorePoint(dir, "x"), /indisponibles/);
  assert.equal(readBase(dir), null);
  assert.equal(conflicts(project, dir), null);
  assert.deepEqual(readBase(dir, base), {});
  assert.equal(conflicts(project, dir, base)?.[0]?.path, "a");
  assert.deepEqual(contents(root), before);
});

test("retour puis retour en avant, octets, dossiers vides et exclusions", t => {
  const { project, dir } = fixture(t);
  fs.mkdirSync(path.join(project, "vide", "été"), { recursive: true });
  fs.writeFileSync(path.join(project, "é à.txt"), "avant\r\nfin\r\n");
  fs.writeFileSync(path.join(project, "b"), Buffer.from([0, 255, 13, 10, 1]));
  fs.writeFileSync(path.join(project, ".gitattributes"), "* text eol=lf\n");
  prepareWorkspace(project, dir);
  assert.equal(pointsAvailable(dir), true);
  const id = listPoints(dir)[0]!.id;
  for (const p of ["node_modules", ".git", ".aws"]) {
    fs.mkdirSync(path.join(dir, p));
    fs.writeFileSync(path.join(dir, p, "x"), "intact");
  }
  fs.writeFileSync(path.join(dir, ".env"), "intact");
  const initial = contents(dir);
  fs.rmSync(path.join(dir, "vide"), { recursive: true });
  fs.unlinkSync(path.join(dir, "b"));
  fs.writeFileSync(path.join(dir, "é à.txt"), "après\r\n");
  fs.writeFileSync(path.join(dir, "ajout"), Buffer.from([9, 0, 255]));
  fs.mkdirSync(path.join(dir, "nouveau"));
  const next = contents(dir);
  restorePoint(dir, id);
  assert.deepEqual(contents(dir), initial);
  const points = listPoints(dir);
  assert.equal(points.length, 2);
  restorePoint(dir, points[1]!.id);
  assert.deepEqual(contents(dir), next);
  assert.equal(listPoints(dir).length, 3);
});

test("identifiant inconnu ou mal formé, aucun changement", t => {
  const { project, dir, root } = fixture(t);
  prepareWorkspace(project, dir);
  fs.writeFileSync(path.join(dir, "a"), "travail");
  const before = contents(root);
  for (const id of ["HEAD", "--all", "a".repeat(40), "../x", ""])
    assert.throws(() => restorePoint(dir, id), /inconnu ou invalide/);
  assert.deepEqual(contents(root), before);
});

test("verrou puis coupure après la première installation, reprise avec sauvegarde de la copie", t => {
  const { project, dir } = fixture(t);
  for (const p of ["a", "b"]) fs.writeFileSync(path.join(project, p), "initial");
  prepareWorkspace(project, dir);
  const id = listPoints(dir)[0]!.id;
  fs.writeFileSync(path.join(dir, "a"), "travail");
  const before = contents(dir);
  const rename = fs.renameSync;
  const lock = t.mock.method(fs, "renameSync", (from: string, to: string) => {
    if (from === path.join(dir, "b")) throw Object.assign(new Error(), { code: "EBUSY" });
    rename(from, to);
  });
  assert.throws(() => restorePoint(dir, id), /verrouillé/);
  lock.mock.restore();
  assert.deepEqual(contents(dir), before);
  assert.equal(listPoints(dir).length, 2);
  fs.writeFileSync(path.join(dir, "a"), "travail après déverrouillage");
  const unlocked = contents(dir);
  const stop = t.mock.method(fs, "renameSync", (from: string, to: string) => {
    if (to === path.join(dir, "b")) throw new Error("coupure");
    rename(from, to);
  });
  assert.throws(() => restorePoint(dir, id), /coupure/);
  stop.mock.restore();
  assert.equal(fs.readFileSync(path.join(dir, "a"), "utf8"), "initial");
  assert.ok(!fs.existsSync(path.join(dir, "b")));
  const interrupted = listPoints(dir);
  assert.equal(interrupted.length, 3);
  assert.throws(() => savePoint(dir, "incomplet"), /restauration en cours/);
  restorePoint(dir, id);
  assert.deepEqual(contents(dir), contents(project));
  const resumed = listPoints(dir);
  assert.deepEqual(resumed.slice(0, -1), interrupted);
  assert.equal(resumed.at(-1)?.message, "Avant reprise de la restauration");
  restorePoint(dir, interrupted[2]!.id);
  assert.deepEqual(contents(dir), unlocked);
  restorePoint(dir, listPoints(dir)[1]!.id);
  assert.deepEqual(contents(dir), before);
});

test("refus avant écriture si un lien est signalé ou un secret occupe la cible", t => {
  const { project, dir } = fixture(t);
  fs.writeFileSync(path.join(project, "a"), "initial");
  prepareWorkspace(project, dir);
  const id = listPoints(dir)[0]!.id;
  fs.unlinkSync(path.join(dir, "a"));
  fs.mkdirSync(path.join(dir, "a"));
  fs.writeFileSync(path.join(dir, "a", ".env"), "secret");
  const before = contents(dir);
  const read = fs.readdirSync;
  const link = t.mock.method(fs, "readdirSync", (p: string, options: { withFileTypes: true }) => {
    const entries = read(p, options);
    if (p === dir) {
      entries[0]!.isDirectory = () => false;
      entries[0]!.isSymbolicLink = () => true;
    }
    return entries;
  });
  assert.throws(() => restorePoint(dir, id), /lien/);
  link.mock.restore();
  assert.throws(() => restorePoint(dir, id), /protégés/);
  assert.deepEqual(contents(dir), before);
  assert.equal(listPoints(dir).length, 1);
});

test("reprise après coupure, les modifications manuelles et le premier point restent récupérables", t => {
  const { project, dir } = fixture(t);
  for (const p of ["a", "b"]) fs.writeFileSync(path.join(project, p), "initial");
  prepareWorkspace(project, dir);
  const id = listPoints(dir)[0]!.id;
  fs.writeFileSync(path.join(dir, "a"), "travail avant restauration");
  const rename = fs.renameSync;
  const stop = t.mock.method(fs, "renameSync", (from: string, to: string) => {
    if (to === path.join(dir, "b")) throw new Error("coupure");
    rename(from, to);
  });
  assert.throws(() => restorePoint(dir, id), /coupure/);
  stop.mock.restore();
  const db = dir + ".relay-git";
  const journal = path.join(db, "restauration.json");
  const { saved } = JSON.parse(fs.readFileSync(journal, "utf8"));
  fs.writeFileSync(path.join(dir, "a"), "modifié entre les deux");
  fs.writeFileSync(path.join(dir, "nouveau"), "ajouté entre les deux");
  fs.writeFileSync(path.join(db, "avant", "reste"), "hors des points");
  const manuel = contents(dir);
  const lateWrite = t.mock.method(fs, "renameSync", (from: string, to: string) => {
    rename(from, to);
    if (from === path.join(dir, "a") && path.dirname(to) === path.join(db, "avant"))
      fs.writeFileSync(to, "modifié après le point");
  });
  restorePoint(dir, saved);
  lateWrite.mock.restore();
  assert.equal(fs.readFileSync(path.join(dir, "a"), "utf8"), "travail avant restauration");
  assert.equal(listPoints(dir).find(p => p.id === saved)?.message, "Avant restauration");
  const reprise = listPoints(dir).at(-1)!;
  restorePoint(dir, reprise.id);
  assert.deepEqual(contents(dir), manuel);
  const archived = contents(db).filter(([name]) => String(name).startsWith("avant.archive-"));
  for (const value of ["hors des points", "modifié après le point"])
    assert.ok(archived.some(([, data]) => Buffer.isBuffer(data) && data.toString() === value));
});

test("copie disparue, le dépôt et les points précédents sont archivés intacts", t => {
  const { project, dir, root, base } = fixture(t);
  fs.writeFileSync(path.join(project, "a"), "initial");
  prepareWorkspace(project, dir, base);
  fs.writeFileSync(path.join(dir, "a"), "travail unique");
  const point = savePoint(dir, "À conserver");
  const db = dir + ".relay-git";
  const before = contents(db);
  fs.renameSync(dir, dir + ".ancienne");
  fs.writeFileSync(path.join(project, "a"), "nouveau départ");
  prepareWorkspace(project, dir, base);
  const archives = fs.readdirSync(root).filter(p => p.startsWith(path.basename(db) + ".archive-"));
  assert.equal(archives.length, 1);
  const archive = path.join(root, archives[0]!);
  assert.deepEqual(contents(archive), before);
  assert.equal(git(archive, "show", point + ":a").toString(), "travail unique");
  assert.equal(listPoints(dir).length, 1);
  assert.equal(fs.readFileSync(path.join(dir, "a"), "utf8"), "nouveau départ");
});

test("jonction posée par l'agent devant un dossier à restaurer", t => {
  const { project, dir } = fixture(t);
  fs.mkdirSync(path.join(project, "d"));
  fs.writeFileSync(path.join(project, "d", "a"), "initial");
  prepareWorkspace(project, dir);
  fs.rmSync(path.join(dir, "d"), { recursive: true });
  fs.symlinkSync(project, path.join(dir, "d"), "junction");
  const before = contents(project);
  assert.throws(() => restorePoint(dir, listPoints(dir)[0]!.id), /lien/);
  assert.deepEqual(contents(project), before);
  assert.ok(fs.lstatSync(path.join(dir, "d")).isSymbolicLink());
  assert.equal(listPoints(dir).length, 1);
});

test("deux tâches en parallèle sur le même projet", async t => {
  const { project, dir, root } = fixture(t);
  const other = path.join(root, "T2");
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  await Promise.all([dir, other].map(d => promisify(execFile)(process.execPath, ["--input-type=module", "-e", `
    import { prepareWorkspace, savePoint } from './src/git-workspace.ts';
    import fs from 'node:fs';
    const [project, dir] = process.argv.slice(1);
    prepareWorkspace(project, dir);
    fs.writeFileSync(dir + '/a', dir);
    savePoint(dir, dir);
  `, project, d], { windowsHide: true })));
  for (const d of [dir, other]) {
    assert.equal(listPoints(d)[1]?.message, d);
    assert.equal(git(d + ".relay-git", "show", "HEAD:a").toString(), d);
  }
  assert.deepEqual(fs.readdirSync(project), []);
});

test("préparation interrompue avant publication, reprise puis réouverture", t => {
  const { project, dir, base } = fixture(t);
  fs.mkdirSync(base);
  assert.throws(() => prepareWorkspace(project, dir, base), /EISDIR|EPERM|EACCES/);
  assert.ok(!fs.existsSync(dir));
  fs.rmdirSync(base);
  fs.writeFileSync(path.join(project, "a"), "nouveau départ");
  prepareWorkspace(project, dir, base);
  assert.equal(listPoints(dir).length, 1);
  assert.equal(JSON.parse(fs.readFileSync(base, "utf8")).a, fileHash(path.join(project, "a")));
  fs.writeFileSync(path.join(dir, "a"), "travail");
  prepareWorkspace(project, dir, base);
  assert.equal(fs.readFileSync(path.join(dir, "a"), "utf8"), "travail");
  savePoint(dir, "Avant redémarrage");
  fs.renameSync(dir, dir + ".ancienne");
  prepareWorkspace(project, dir, base);
  assert.equal(listPoints(dir).length, 1);
  assert.equal(fs.readFileSync(path.join(dir, "a"), "utf8"), "nouveau départ");
  assert.equal(fs.readFileSync(path.join(dir + ".ancienne", "a"), "utf8"), "travail");
  assert.throws(() => prepareWorkspace(project, path.join(project, "T2")), /hors du projet/);
});
