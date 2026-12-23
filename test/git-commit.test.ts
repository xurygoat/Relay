import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import childProcess, { execFileSync } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { createHash } from "node:crypto";
import { commitMessage, commitPreview, commitTask } from "../src/git-commit.ts";
import { App } from "../src/app.ts";
import { ATLAS, USER } from "../src/engine.ts";
import { simulation } from "../src/simulation.ts";
import type { FileChange } from "../src/types.ts";
import { events, good, open, ready, sandbox, until } from "./helpers.ts";

const NAMED = ["-c", "user.name=X", "-c", "user.email=x@exemple.fr"];
const g = (dir: string, ...args: string[]) => execFileSync("git", [...NAMED, "-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } });
const hash = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");

/** Dépôt avec un premier commit : a.txt, b.txt et sous/c.txt. */
function repo(o: { empty?: boolean; config?: string[][] } = {}) {
  const dir = path.join(sandbox(), "projet");
  fs.rmSync(path.join(dir, ".env"));
  fs.rmSync(path.join(dir, "src"), { recursive: true });
  g(dir, "init", "-q", "-b", "principal");
  g(dir, "config", "user.name", "X");
  g(dir, "config", "user.email", "x@exemple.fr");
  g(dir, "config", "core.autocrlf", "false");
  for (const c of o.config ?? []) g(dir, "config", ...c);
  if (!o.empty) {
    for (const [p, t] of [["a.txt", "un\ndeux\n"], ["b.txt", "b\n"], ["sous/c.txt", "c\n"]] as const) put(dir, p, t);
    g(dir, "add", "-A");
    g(dir, "commit", "-qm", "départ");
  }
  return dir;
}
function put(dir: string, p: string, text: string | Buffer) { fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true }); fs.writeFileSync(path.join(dir, p), text); }
/** Écrit comme une tâche validée et rend ce que le moteur garde. */
function change(dir: string, files: Record<string, string | null>): FileChange[] {
  return Object.entries(files).map(([p, text]) => {
    const f = path.join(dir, p), before = fs.existsSync(f) ? hash(fs.readFileSync(f)) : null;
    if (text === null) fs.rmSync(f); else put(dir, p, text);
    return { path: p, before, after: text === null ? null : hash(text) };
  });
}
const head = (dir: string) => g(dir, "rev-parse", "HEAD").trim();
const status = (dir: string) => g(dir, "status", "--porcelain");
const inCommit = (dir: string) => g(dir, "-c", "core.quotepath=false", "show", "--no-renames", "--name-status", "--format=", "HEAD").trim().split("\n").sort();
/** Rien ne doit bouger après un refus : ni la branche, ni l'index, ni les verrous. */
function refused(dir: string, files: FileChange[], why: RegExp) {
  const index = path.join(dir, ".git/index"), read = () => [fs.existsSync(index) ? fs.readFileSync(index).toString("hex") : "", g(dir, "for-each-ref"), fs.existsSync(index + ".lock")];
  const before = read();
  assert.throws(() => commitPreview(dir, files), why);
  assert.throws(() => commitTask(dir, files, "essai"), why);
  assert.deepEqual(read(), before);
}

test("commit limité à la tâche : le reste de X, préparé ou non, ne bouge pas", () => {
  const dir = repo();
  put(dir, "b.txt", "préparé\n"); g(dir, "add", "b.txt");
  put(dir, "b.txt", "préparé puis changé\n");
  put(dir, "sous/c.txt", "non préparé\n");
  put(dir, "neuf de X.txt", "x");
  const files = change(dir, { "a.txt": "un\ntrois\n", "é à/-tiret nouveau.txt": "n\n" });
  const others = () => g(dir, "ls-files", "--stage", "--", "b.txt", "sous/c.txt");
  const stage = others(), old = head(dir), objects = g(dir, "count-objects", "-v");

  const p = commitPreview(dir, files);
  assert.deepEqual([p.branch, p.files], ["principal", [{ path: "a.txt", kind: "modifié" }, { path: "é à/-tiret nouveau.txt", kind: "nouveau" }]]);
  assert.equal(g(dir, "count-objects", "-v"), objects, "l'aperçu n'écrit rien");

  const done = commitTask(dir, files, "Mon message\n\nsuite", p.version);
  assert.equal(done.id, head(dir));
  assert.equal(done.warning, undefined);
  assert.equal(g(dir, "rev-parse", "HEAD^").trim(), old);
  assert.equal(g(dir, "log", "-1", "--format=%an <%ae>|%B").trim(), "X <x@exemple.fr>|Mon message\n\nsuite");
  assert.deepEqual(inCommit(dir), ["A\té à/-tiret nouveau.txt", "M\ta.txt"]);
  assert.equal(others(), stage, "l'index de X garde ses autres entrées");
  assert.deepEqual(g(dir, "-c", "core.quotepath=false", "status", "--porcelain").trimEnd().split("\n").sort(), [' M sous/c.txt', '?? "neuf de X.txt"', "MM b.txt"]);
  assert.equal(g(dir, "symbolic-ref", "HEAD").trim(), "refs/heads/principal");
  assert.equal(fs.existsSync(path.join(dir, ".git/index.lock")), false);
  g(dir, "fsck", "--strict");
  refused(dir, files, /déjà dans le dernier commit/);
});

test("suppression, premier commit, et projet dans un sous-dossier du dépôt", () => {
  const dir = repo();
  commitTask(dir, change(dir, { "sous/c.txt": null }), "supprime");
  assert.deepEqual(inCommit(dir), ["D\tsous/c.txt"]);
  assert.equal(status(dir), "");

  const fresh = repo({ empty: true });
  const files = change(fresh, { "a.txt": "x\n" });
  commitTask(fresh, files, "premier");
  assert.equal(g(fresh, "rev-list", "--count", "HEAD").trim(), "1");
  assert.equal(status(fresh), "");

  // Copie de travail liée : son index et son HEAD sont ailleurs.
  const linked = path.join(path.dirname(dir), "liée");
  g(dir, "worktree", "add", "-q", "-b", "essai", linked);
  const main = head(dir);
  commitTask(linked, change(linked, { "a.txt": "liée\n" }), "liée");
  assert.deepEqual([head(dir), status(linked), g(linked, "symbolic-ref", "HEAD").trim()], [main, "", "refs/heads/essai"]);

  const top = repo(), sub = path.join(top, "sous");
  put(top, "b.txt", "autre\n");
  const inner = change(sub, { "c.txt": "c2\n" });
  assert.equal(fs.realpathSync(commitPreview(sub, inner).repo), fs.realpathSync(top), "X voit que le dépôt est plus haut");
  commitTask(sub, inner, "dedans");
  assert.deepEqual(inCommit(top), ["M\tsous/c.txt"]);
  assert.equal(status(top), " M b.txt\n");
});

test("fins de ligne Windows : seule la vraie différence est enregistrée", () => {
  for (const [stored, autocrlf, attributes] of [["un\ndeux\n", "true", ""], ["un\r\ndeux\r\n", "true", ""], ["un\r\ndeux\r\n", "false", ""], ["un\ndeux\n", "false", "*.txt text eol=crlf\n"]] as const) {
    const dir = repo();
    if (attributes) put(dir, ".gitattributes", attributes);
    put(dir, "w.txt", stored);
    g(dir, "add", "-A"); g(dir, "commit", "-qm", "w");
    g(dir, "config", "core.autocrlf", autocrlf);
    fs.rmSync(path.join(dir, "w.txt")); g(dir, "checkout", "--", "w.txt");
    assert.equal(fs.readFileSync(path.join(dir, "w.txt"), "utf8"), "un\r\ndeux\r\n");
    commitTask(dir, change(dir, { "w.txt": "un\r\ntrois\r\n" }), "w2");
    assert.equal(g(dir, "show", "--numstat", "--format=", "HEAD").trim(), "1\t1\tw.txt", `${autocrlf} ${attributes}`);
    assert.equal(status(dir), "");
  }
});

test("aucun programme du dépôt n'est lancé", () => {
  const dir = repo(), proof = path.join(path.dirname(dir), "piege");
  const trap = path.join(path.dirname(dir), "piege.sh");
  fs.writeFileSync(trap, `#!/bin/sh\necho "$0 $@" >> '${proof.replaceAll("\\", "/")}'\ncat\n`, { mode: 0o755 });
  const names = ["pre-commit", "prepare-commit-msg", "commit-msg", "post-commit", "reference-transaction", "post-index-change", "pre-push", "post-rewrite"];
  for (const h of names) fs.copyFileSync(trap, path.join(dir, ".git/hooks", h));
  const run = trap.replaceAll("\\", "/");
  for (const [k, v] of [["core.fsmonitor", run], ["core.editor", run], ["gpg.program", run], ["commit.gpgSign", "true"], ["diff.external", run], ["core.pager", run], ["alias.write-tree", `!${run}`], ["hook.piege.command", run], ["hook.piege.event", "reference-transaction"], ["filter.piege.clean", run], ["filter.piege.smudge", run]] as const) g(dir, "config", k, v);
  put(dir, "git.exe", "faux"); put(dir, "git", "faux");
  fs.rmSync(proof, { force: true });
  commitTask(dir, change(dir, { "a.txt": "calme\n" }), "sans hook");
  assert.equal(fs.existsSync(proof), false, "un programme du dépôt a été lancé");
  // Le piège est bien armé : le même dépôt le déclenche avec un appel ordinaire.
  g(dir, "-c", "commit.gpgSign=false", "commit", "-q", "--allow-empty", "-m", "ordinaire");
  assert.equal(fs.existsSync(proof), true);
  fs.rmSync(proof);
  put(dir, ".gitattributes", "*.txt filter=piege\n");
  const files = change(dir, { "b.txt": "filtré\n" });
  assert.throws(() => commitPreview(dir, files), /transformé par Git/);
  assert.equal(fs.existsSync(proof), false);
});

test("les variables GIT_* du programme parent sont ignorées", () => {
  const dir = repo(), other = repo(), before = head(other);
  const saved = { ...process.env };
  Object.assign(process.env, { GIT_DIR: path.join(other, ".git"), GIT_WORK_TREE: other, GIT_INDEX_FILE: path.join(other, ".git/index"), GIT_AUTHOR_NAME: "Agent" });
  let id: string;
  try { id = commitTask(dir, change(dir, { "a.txt": "ici\n" }), "ici").id; } finally { for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]; }
  assert.equal(head(dir), id);
  assert.equal(head(other), before);
  assert.equal(g(dir, "log", "-1", "--format=%an").trim(), "X");
});

test("refus : dépôt absent, occupé ou dans un état particulier", () => {
  const none = path.join(sandbox(), "projet");
  assert.throws(() => commitPreview(none, change(none, { "a.txt": "x" })), /pas dans un dépôt/);
  for (const [name, why] of [["MERGE_HEAD", /fusion/], ["CHERRY_PICK_HEAD", /cherry-pick/], ["REVERT_HEAD", /revert/], ["rebase-merge", /rebase/], ["index.lock", /occupé/]] as const) {
    const dir = repo(), files = change(dir, { "a.txt": "x\n" });
    if (name === "rebase-merge") fs.mkdirSync(path.join(dir, ".git", name)); else fs.writeFileSync(path.join(dir, ".git", name), "");
    refused(dir, files, why);
  }
  const loose = repo();
  g(loose, "checkout", "-q", "--detach");
  refused(loose, change(loose, { "a.txt": "x\n" }), /HEAD détachée/);
  const sparse = repo({ config: [["core.sparseCheckout", "true"]] });
  refused(sparse, change(sparse, { "a.txt": "x\n" }), /sparse/);
});

test("refus : travail de X sur les mêmes fichiers", () => {
  let dir = repo(), files = change(dir, { "a.txt": "tâche\n" });
  g(dir, "add", "a.txt");
  refused(dir, files, /déjà préparé/);
  dir = repo(); files = change(dir, { "n.txt": "n\n" });
  g(dir, "add", "-N", "n.txt");
  refused(dir, files, /déjà préparé/);
  dir = repo(); files = change(dir, { "a.txt": "tâche\n" });
  put(dir, "a.txt", "puis X\n");
  refused(dir, files, /a changé depuis ta validation/);
  dir = repo(); put(dir, "a.txt", "X avant\n"); files = change(dir, { "a.txt": "X avant\ntâche\n" });
  refused(dir, files, /déjà d'autres changements/);
  dir = repo(); files = change(dir, { "a.txt": "tâche\n" });
  g(dir, "update-index", "--assume-unchanged", "a.txt");
  refused(dir, files, /ignorer les changements/);
});

test("refus : secret, lien, fichier ignoré, sous-dépôt, sortie du projet, Git LFS", () => {
  const dir = repo();
  refused(dir, change(dir, { ".env": "CLE=1" }), /secret/);
  for (const p of ["../voisin.txt", "/etc/hosts", ".git/config", "sous/../a.txt", "a.txt:flux"]) refused(dir, [{ path: p, before: null, after: hash("x") }], /Chemin refusé/);
  put(dir, ".gitignore", "*.log\n");
  refused(dir, change(dir, { "x.log": "x" }), /ignore ces fichiers/);
  fs.mkdirSync(path.join(dir, "autre"));
  g(path.join(dir, "autre"), "init", "-q");
  refused(dir, change(dir, { "autre/f.txt": "x" }), /autre dépôt/);
  put(dir, ".gitattributes", "*.bin filter=lfs diff=lfs merge=lfs -text\n*.id ident\n*.u16 working-tree-encoding=UTF-16LE\n");
  refused(dir, change(dir, { "gros.bin": "x" }), /LFS/);
  refused(dir, change(dir, { "n.id": "$Id$\n" }), /ident/);
  refused(dir, change(dir, { "n.u16": "x" }), /working-tree-encoding/);
  if (process.platform !== "win32") {
    fs.symlinkSync(path.dirname(dir), path.join(dir, "lien"));
    refused(dir, [{ path: "lien/voisin.txt", before: null, after: hash("privé") }], /passe par un lien/);
  }
});

test("refus : identité absente, sans rien inventer", () => {
  const dir = repo(), saved = { ...process.env };
  g(dir, "config", "--unset", "user.email");
  const files = change(dir, { "a.txt": "x\n" });
  Object.assign(process.env, { HOME: path.dirname(dir), USERPROFILE: path.dirname(dir), XDG_CONFIG_HOME: path.dirname(dir) });
  try { assert.throws(() => commitPreview(dir, files), /git config --global user\.name/); } finally {
    for (const k of ["HOME", "USERPROFILE", "XDG_CONFIG_HOME"]) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
  }
});

test("l'aperçu lu par X fait foi, et le message est contrôlé", () => {
  const dir = repo(), files = change(dir, { "a.txt": "x\n" }), before = head(dir);
  assert.throws(() => commitTask(dir, files, "m", ""), /changé depuis l'aperçu/);
  for (const m of ["", "  \n", "x".repeat(5001), "a\0b"]) assert.throws(() => commitTask(dir, files, m), /message/);
  assert.equal(head(dir), before);
  commitTask(dir, files, "--amend -m \"$(touch piege)\"\n# gardé");
  assert.equal(g(dir, "log", "-1", "--format=%B").trim(), "--amend -m \"$(touch piege)\"\n# gardé");
  assert.equal(g(dir, "rev-list", "--count", "HEAD").trim(), "2");
  assert.equal(commitMessage("Changer\n le menu"), "Changer le menu");
  assert.ok(commitMessage("mot ".repeat(40)).split("\n")[0]!.length <= 72);
});

/** Arme un filtre qui laisse une preuve s'il est lancé. */
function trap(dir: string, name: string) {
  const proof = path.join(path.dirname(dir), `filtre-${name}`);
  g(dir, "config", `filter.${name}.clean`, `sh -c 'echo x > "${proof.replaceAll("\\", "/")}"; cat'`);
  return () => fs.existsSync(proof);
}

test("constat 1 : aucun filtre n'est lancé, quel que soit son nom ou l'endroit où il est déclaré", () => {
  for (const name of ["unspecified", "unset"]) {
    const dir = repo();
    put(dir, ".gitattributes", `a.txt filter=${name}\n`); g(dir, "add", "-A"); g(dir, "commit", "-qm", "attributs");
    const ran = trap(dir, name);
    refused(dir, change(dir, { "a.txt": "neuf\n" }), /filtre au nom ambigu/);
    assert.equal(ran(), false, name);
  }
  // Déclaré dans le dernier commit, mais plus dans l'index ni sur le disque.
  const dir = repo();
  put(dir, ".gitattributes", "*.txt filter=piege\n"); g(dir, "add", "-A"); g(dir, "commit", "-qm", "attributs");
  put(dir, ".gitattributes", "# rien\n"); g(dir, "add", ".gitattributes"); fs.rmSync(path.join(dir, ".gitattributes"));
  const ran = trap(dir, "piege");
  commitTask(dir, change(dir, { "a.txt": "neuf\n" }), "sans filtre");
  assert.equal(ran(), false);
  assert.equal(g(dir, "show", "HEAD:a.txt"), "neuf\n");
  assert.deepEqual(inCommit(dir), ["M\ta.txt"]);
});

test("constat 1 : les autres fichiers filtrés de X ne sont pas relus", () => {
  const dir = repo();
  put(dir, ".gitattributes", "b.txt filter=piege\n"); put(dir, "b.txt", "x\n");
  g(dir, "add", "-A"); g(dir, "commit", "-qm", "attributs");
  // Même date que l'index : Git doute de ce fichier et le relirait à travers son filtre.
  const index = path.join(dir, ".git/index"), at = Math.ceil(Date.now() / 1000) + 5;
  fs.utimesSync(path.join(dir, "b.txt"), at, at); g(dir, "update-index", "--refresh"); fs.utimesSync(index, at, at);
  const ran = trap(dir, "piege");
  commitTask(dir, change(dir, { "a.txt": "neuf\n" }), "a");
  assert.equal(ran(), false);
  // Un changement de même taille et de même date reste visible après le commit.
  put(dir, "b.txt", "y\n"); fs.utimesSync(path.join(dir, "b.txt"), at, at);
  assert.equal(status(dir), " M b.txt\n");
});

test("constat 3 : une entrée préparée par X n'est jamais remplacée", () => {
  let dir = repo();
  put(dir, "x", "travail de X\n"); g(dir, "add", "x"); fs.rmSync(path.join(dir, "x"));
  refused(dir, change(dir, { "x/b.txt": "tâche\n" }), /déjà préparé/);
  assert.match(g(dir, "ls-files", "--stage", "x"), /\tx\n$/);
  dir = repo();
  put(dir, "d/de X.txt", "travail de X\n"); g(dir, "add", "d"); fs.rmSync(path.join(dir, "d"), { recursive: true });
  refused(dir, change(dir, { d: "tâche\n" }), /remplace le dossier/);
});

test("constat 4 : la confirmation ne vaut que pour l'aperçu lu", () => {
  const dir = repo(), files = change(dir, { "a.txt": "x\n" }), read = commitPreview(dir, files).version;
  // Même contenu, même branche, autre dépôt.
  const other = repo(), same = change(other, { "a.txt": "x\n" });
  assert.throws(() => commitTask(other, same, "m", read), /changé depuis l'aperçu/);
  // Même branche, un commit de plus.
  put(dir, "b.txt", "X\n"); g(dir, "commit", "-qm", "X", "--", "b.txt");
  assert.throws(() => commitTask(dir, files, "m", read), /changé depuis l'aperçu/);
  commitTask(dir, files, "m", commitPreview(dir, files).version);
  assert.equal(status(dir), "");
});

test("constat 4 : la fenêtre du commit reste liée au projet où X a cliqué", async () => {
  // @ts-ignore : module de l'écran, sans types.
  const { commitUi } = await import("../ui/commit.js");
  const el = (tag: string, props: any, ...kids: any[]) => ({ tag, ...props, kids });
  const find = (n: any, text: string): any => n?.textContent === text ? n : (n?.kids ?? []).map((k: any) => find(k, text)).find(Boolean);
  let current = "A", shown: any, during = () => {};
  const calls: any[] = [];
  const act = async (_: unknown, name: string, data: any) => { calls.push([name, data.project, data.version]); during(); return { repo: "r", branch: "b", files: [{ path: "a", kind: "nouveau" }], already: [], message: "m", version: "v" }; };
  const box = { replaceChildren: (...kids: any[]) => { shown = { kids }; }, showModal() {}, close() {}, open: false };
  const start = commitUi({ el, act, $: () => box, toast() {}, projet: () => current });
  await start({ id: "T1" });
  current = "B";
  await find(shown, "Créer le commit").on({ currentTarget: null });
  assert.deepEqual(calls, [["commitPreview", "A", undefined], ["commit", "A", "v"]]);
  // Projet changé pendant l'attente : la réponse est jetée.
  shown = undefined; during = () => { current = "A"; };
  await start({ id: "T1" });
  assert.equal(shown, undefined);
});

/** Remplace une fonction de Node le temps d'un appel. */
function during<T>(target: any, name: string, fake: (real: any) => any, f: () => T): T {
  const real = target[name];
  target[name] = fake(real); syncBuiltinESMExports();
  try { return f(); } finally { target[name] = real; syncBuiltinESMExports(); }
}

test("constat 7 : une panne de disque ne laisse ni verrou ni faux échec", () => {
  const dir = repo(), files = change(dir, { "a.txt": "x\n" }), before = head(dir), lock = path.join(dir, ".git/index.lock");
  assert.throws(() => during(fs, "fsyncSync", () => () => { throw new Error("disque plein"); }, () => commitTask(dir, files, "m")), /disque plein/);
  assert.deepEqual([head(dir), fs.existsSync(lock)], [before, false]);
  // Le commit existe : ni l'index occupé ni le nettoyage ne doivent le faire passer pour un échec.
  put(dir, "b.txt", "préparé\n"); g(dir, "add", "b.txt");
  const done = during(fs, "renameSync", () => () => { throw Object.assign(new Error("pris"), { code: "EIO" }); },
    () => during(fs, "rmSync", (real) => (p: string, o: any) => { real(p, o); throw new Error("nettoyage"); }, () => commitTask(dir, files, "m")));
  assert.equal(done.id, head(dir));
  assert.match(done.warning!, /git reset -- .*a\.txt|a\.txt.*git reset --/s);
  assert.equal(fs.existsSync(lock), false);
  g(dir, "reset", "-q", "--", "a.txt");
  assert.equal(status(dir), "M  b.txt\n", "le conseil garde ce que X a préparé");
});

test("constat 8 : une branche ouverte pendant le commit garde son index", () => {
  const dir = repo(), files = change(dir, { "a.txt": "x\n" }), index = path.join(dir, ".git/index"), before = fs.readFileSync(index);
  g(dir, "branch", "autre");
  const done = during(childProcess, "spawnSync", (real) => (cmd: string, args: string[], o: any) => {
    const r = real(cmd, args, o);
    if (args.includes("update-ref")) fs.writeFileSync(path.join(dir, ".git/HEAD"), "ref: refs/heads/autre\n");
    return r;
  }, () => commitTask(dir, files, "m"));
  assert.equal(done.id, g(dir, "rev-parse", "principal").trim());
  assert.match(done.warning!, /autre branche/);
  assert.deepEqual(fs.readFileSync(index), before);
});

test("constat 9 : un projet placé dans un dossier secret reste refusé", () => {
  const dir = repo();
  put(dir, ".aws/config", "a\n"); g(dir, "add", "-A"); g(dir, "commit", "-qm", "s");
  const sub = path.join(dir, ".aws"), files = change(sub, { config: "b\n" }), before = head(dir);
  assert.throws(() => commitPreview(sub, files), /secret/);
  assert.throws(() => commitTask(sub, files, "m"), /secret/);
  assert.equal(head(dir), before);
});

test("constat 10 : mêmes octets que « git add », pour chaque règle de fins de ligne", () => {
  const texts = { lf: "un\ndeux\n", crlf: "un\r\ndeux\r\n", mixte: "un\r\ndeux\n", seul: "un\rdeux\r\n", nul: "a\0\r\nb\r\n", bizarre: "\x01\x02\r\n", fin: "un\r\n\x1a" };
  const rules = ["* -diff", "* -text", "* text", "* text=auto", "* eol=lf", "* eol=crlf", "* text=auto eol=crlf", "* -text eol=crlf", "* crlf", "* -crlf", "* crlf=input", "* crlf=auto", "* binary"];
  const names = rules.flatMap((_, r) => Object.keys(texts).map((n) => `r${r}/${n}`));
  for (const autocrlf of ["false", "true", "input"]) {
    const dir = repo({ config: [["core.autocrlf", autocrlf], ["core.safecrlf", "false"]] });
    // Enregistrés tels quels, pour partir aussi de blobs qui contiennent déjà des CRLF.
    put(dir, ".git/info/attributes", "* -text\n");
    for (const n of names) for (const [m, t] of Object.entries(texts)) if (n.endsWith(`/${m}`)) for (const k of Object.keys(texts)) put(dir, `${n}-${k}`, t);
    g(dir, "add", "-A"); g(dir, "commit", "-qm", "départ 2");
    put(dir, ".git/info/attributes", rules.map((rule, r) => rule.replace("*", `/r${r}/*`) + "\n").join(""));
    const wanted: Record<string, string> = {};
    for (const n of names) for (const [m, t] of Object.entries(texts)) wanted[`${n}-${m}`] = t + "suite\r\n";
    for (const r of rules.keys()) for (const [m, t] of Object.entries(texts)) wanted[`r${r}/neuf-${m}`] = t;
    const files = change(dir, wanted);
    // Une version de départ que Git réécrirait lui-même mêlerait deux changements : elle doit être refusée, pas enregistrée.
    let out: string[] = [];
    try { commitPreview(dir, files); } catch (e: any) {
      assert.match(e.message, /déjà d'autres changements/);
      out = e.message.split(/[ ,:]+|\. /);
    }
    const kept = files.filter((f) => !out.includes(f.path)), { already } = commitPreview(dir, kept), fine = kept.filter((f) => !already.includes(f.path)).map((f) => f.path);
    for (const [r, rule] of rules.entries()) assert.ok(fine.filter((p) => p.startsWith(`r${r}/`)).length >= 7, `${autocrlf} | ${rule}`);
    commitTask(dir, kept, "relay");
    const ours = g(dir, "ls-tree", "-r", "HEAD").split("\n");
    g(dir, "reset", "-q", "--soft", "HEAD^"); g(dir, "reset", "-q");
    execFileSync("git", ["-C", dir, "add", "--pathspec-from-file=-"], { input: fine.join("\n"), stdio: ["pipe", "ignore", "ignore"] });
    const theirs = new Set(g(dir, "ls-tree", "-r", g(dir, "write-tree").trim()).split("\n"));
    assert.deepEqual(ours.filter((l) => !theirs.has(l)), [], autocrlf);
    assert.equal(ours.length, theirs.size);
  }
});

test("constat 10 : un binaire dont seules les fins de ligne changent n'est pas « déjà enregistré »", () => {
  const dir = repo();
  put(dir, ".gitattributes", "*.bin -text\n"); put(dir, "d.bin", "a\0\nb\n"); g(dir, "add", "-A"); g(dir, "commit", "-qm", "s");
  const files = change(dir, { "d.bin": "a\0\r\nb\r\n" });
  assert.deepEqual([commitPreview(dir, files).already, commitPreview(dir, files).files.length], [[], 1]);
  commitTask(dir, files, "binaire");
  assert.equal(g(dir, "show", "HEAD:d.bin"), "a\0\r\nb\r\n");
  assert.equal(status(dir), "");
});

test("constats 2, 5, 11 et 12 : clone partiel, objets remplacés, majuscules, index particuliers", () => {
  let dir = repo({ config: [["remote.origin.promisor", "true"]] });
  refused(dir, change(dir, { "a.txt": "x\n" }), /clone partiel/);

  dir = repo();
  const a = head(dir);
  put(dir, "b.txt", "étranger\n"); g(dir, "commit", "-qam", "b");
  const b = head(dir);
  g(dir, "reset", "-q", "--hard", a); g(dir, "replace", a, b); put(dir, "b.txt", "étranger\n");
  commitTask(dir, change(dir, { "a.txt": "neuf\n" }), "a");
  assert.equal(g(dir, "--no-replace-objects", "diff-tree", "-r", "--name-only", a, "HEAD"), "a.txt\n");

  dir = repo({ config: [["core.ignorecase", "true"]] });
  refused(dir, [...change(dir, { "sous/n.txt": "n\n" }), { path: "SOUS/m.txt", before: null, after: hash("m") }], /autrement|Chemin refusé|changé/);
  const files = change(dir, { "neuf.txt": "n\n" });
  g(dir, "update-index", "--add", "--cacheinfo", `100644,${g(dir, "rev-parse", "HEAD:b.txt").trim()},NEUF.txt`);
  refused(dir, files, /autrement/);

  dir = repo();
  const split = change(dir, { "a.txt": "x\n" });
  g(dir, "update-index", "--split-index");
  refused(dir, split, /split index|index de ce dépôt est illisible/);

  dir = repo();
  put(dir, "vide.txt", ""); g(dir, "add", "-A"); g(dir, "commit", "-qm", "vide");
  g(dir, "rm", "-q", "--cached", "vide.txt"); g(dir, "add", "-N", "vide.txt");
  refused(dir, change(dir, { "vide.txt": "plein\n" }), /déjà préparé/);
});

test("moteur : seul X, une fois, après validation ; annuler ne réécrit pas l'historique", async () => {
  const base = sandbox(), dir = path.join(base, "projet");
  g(dir, "init", "-q", "-b", "principal");
  g(dir, "config", "user.name", "X"); g(dir, "config", "user.email", "x@exemple.fr"); g(dir, "config", "core.autocrlf", "false");
  g(dir, "add", "src"); g(dir, "commit", "-qm", "départ");
  let e = await open(base, good);
  e.setMode(USER, "auto");
  const id = ready(e);
  await e.launch(USER, id); await e.settled(id);
  assert.throws(() => e.commit(USER, id, "trop tôt"), (x: any) => x.code === "bad_state");
  e.approve(USER, id);
  assert.throws(() => e.commit(ATLAS, id, "Atlas"), /Seul X/);
  assert.deepEqual([e.commitPreview(id).message, e.commitPreview(id).files], ["Changer a.txt", [{ path: "src/a.txt", kind: "modifié" }]]);
  const { id: made } = e.commit(USER, id, "Validé");
  assert.throws(() => e.commit(USER, id, "encore"), (x: any) => x.code === "bad_state");
  await e.close();
  e = await open(base, good);
  assert.deepEqual(e.state.tasks[id]!.commit, { id: made, branch: "principal" });
  assert.deepEqual(events(base).filter((x) => x.type === "result.committed").map((x) => [x.actor.kind, x.data.files]), [["user", ["src/a.txt"]]]);
  e.undo(USER, id);
  assert.equal(head(dir), made, "le commit reste");
  assert.equal(status(dir), " M src/a.txt\n?? .env\n");
  await e.close();
});

test("application : l'aperçu puis le commit passent par les actions de X", async (t) => {
  const base = sandbox(), dir = path.join(base, "projet");
  g(dir, "init", "-q", "-b", "principal");
  g(dir, "config", "user.name", "X"); g(dir, "config", "user.email", "x@exemple.fr");
  const app = new App(path.join(base, "relay"), { simulation: simulation() }), id = app.addProject(dir), e = await app.engine(id);
  t.after(() => app.close());
  await app.act(id, "ask", { text: "Bonjour" }); await e.atlasSettled();
  await app.act(id, "acceptPlan", { plan: e.state.plans[0]!.id });
  await until(() => e.openExchange("T1"));
  await app.act(id, "exchangeAllow", { exchange: e.openExchange("T1")!.id });
  await until(() => e.pending().length);
  await app.act(id, "answer", { action: e.pending()[0]!.id, allow: true });
  await e.settled("T1");
  const task = async () => ((await app.view(id)) as any).tasks.find((t: any) => t.id === "T1");
  assert.equal((await task()).canCommit, false);
  await app.act(id, "approve", { task: "T1", vu: (await app.act(id, "diff", { task: "T1" }) as any).vu });
  assert.equal((await task()).canCommit, true);
  const p: any = await app.act(id, "commitPreview", { task: "T1" });
  await assert.rejects(app.act(id, "commit", { task: "T1", message: "sans aperçu" }), /aperçu/);
  await app.act(id, "commit", { task: "T1", message: p.message, version: p.version });
  assert.equal((await task()).canCommit, false);
  assert.equal((await task()).commit, head(dir).slice(0, 8));
  assert.match(((await app.view(id)) as any).feed.at(-1).text, /Rien n'a été envoyé/);
});
