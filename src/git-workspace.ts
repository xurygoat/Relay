import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { isSecret, normalizeRelative, realTarget, relativeInside } from "./paths.ts";
import { checkSize, fileHash, SKIP, TooBig, type Snapshot } from "./workspace.ts";

export { changedFiles, checkSize, fileHash, fingerprint, SKIP, TooBig, type Snapshot } from "./workspace.ts";

const repo = (dir: string) => path.resolve(dir) + ".relay-git";
const skip = (name: string) => SKIP.has(name.toLowerCase());
const pending = (dir: string) => path.join(repo(dir), "restauration.json");
const unavailable = "Les points de retour sont indisponibles pour cette copie. Vérifie Git et le PATH.";
class GitError extends Error {}

// Garder les liens et fichiers inattendus visibles pour les contrôles du moteur.
export function snapshot(root: string): Snapshot {
  const out: Snapshot = Object.create(null);
  function walk(dir: string, prefix: string) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (skip(e.name)) continue;
      const p = path.join(dir, e.name), rel = prefix + e.name;
      if (e.isSymbolicLink()) out[rel] = "lien:" + fs.readlinkSync(p);
      else if (e.isDirectory()) walk(p, rel + "/");
      else out[rel] = e.isFile() ? fileHash(p) ?? "absent" : "special";
    }
  }
  walk(root, "");
  return out;
}

// Git ne découvre ni dépôt ni configuration dans les dossiers accessibles à l'agent.
function runGit(dir: string, args: string[], input: string, limit: number) {
  const result = spawnSync("git", [
    "--no-pager", "--git-dir=.", "-c", "core.hooksPath=", "-c", "core.autocrlf=false",
    "-c", "core.longpaths=true", "-c", "commit.gpgSign=false", ...args,
  ], {
    cwd: repo(dir), windowsHide: true, input, maxBuffer: limit,
    env: {
      PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
      GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_ATTR_NOSYSTEM: "1",
      GIT_TERMINAL_PROMPT: "0", GIT_AUTHOR_NAME: "Relay", GIT_COMMITTER_NAME: "Relay",
      GIT_AUTHOR_EMAIL: "relay@localhost", GIT_COMMITTER_EMAIL: "relay@localhost",
    },
  });
  if ((result.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT")
    throw new GitError(unavailable);
  if (result.error || result.status !== 0)
    throw new GitError("Échec de Git : " + (result.error?.message ?? result.stderr.toString().trim()));
  return result.stdout;
}

function git(dir: string, args: string[], input = "") {
  return runGit(dir, args, input, 16 * 1024 * 1024).toString();
}

// Ne même pas ouvrir les secrets. Un lien peut masquer tout un sous-arbre à restaurer.
function inventory(root: string, restoring = false) {
  const names: string[] = [], folders: string[] = [];
  const protectedDirs = new Set<string>();
  let bytes = 0;
  if (!fs.lstatSync(root).isDirectory()) throw new Error("Copie de travail invalide.");
  function walk(prefix: string) {
    for (const e of fs.readdirSync(path.join(root, prefix), { withFileTypes: true })) {
      const p = prefix + e.name;
      if (skip(e.name) || isSecret(p)) {
        for (let d = path.posix.dirname(p); d !== "."; d = path.posix.dirname(d))
          protectedDirs.add(d.toLowerCase());
        continue;
      }
      if (e.isDirectory()) {
        folders.push(p);
        walk(p + "/");
      } else if (e.isFile()) {
        names.push(p);
        bytes += fs.lstatSync(path.join(root, p)).size;
        if (names.length > 20_000 || bytes > 500 * 1024 * 1024) throw new TooBig();
      } else if (restoring) throw new Error("Restauration refusée devant un lien ou fichier spécial : " + p);
    }
  }
  walk("");
  return { names, folders, protectedDirs };
}

function blobIds(dir: string, root: string, names: string[], store: boolean) {
  if (!names.length) return [];
  const paths = names.map(p => {
    if (normalizeRelative(p) !== p || /[\r\n]/.test(p)) throw new Error("Chemin Git invalide : " + p);
    return path.resolve(root, p).split(path.sep).join("/");
  });
  const args = ["hash-object", ...(store ? ["-w"] : []), "--no-filters", "--stdin-paths"];
  const ids = git(dir, args, paths.join("\n") + "\n").trim().split(/\r?\n/);
  if (ids.length !== names.length || ids.some(id => !/^[a-f0-9]{40}$/.test(id)))
    throw new GitError("La liste des fichiers Git est incomplète.");
  return ids;
}

function record(dir: string, root: string, files: ReturnType<typeof inventory>, message: string, parent?: string) {
  const { names, folders } = files;
  // Aucun passage par git add, même les attributs text, ident et encoding sont ignorés.
  const blobs = blobIds(dir, root, names, true);
  git(dir, ["read-tree", "--empty"]);
  if (names.length) {
    git(dir, ["update-index", "-z", "--index-info"], names.map((p, i) => `100644 ${blobs[i]}\t${p}\0`).join(""));
  }
  const tree = git(dir, ["write-tree"]).trim();
  const id = git(dir, ["commit-tree", tree, ...(parent ? ["-p", parent] : [])], message + "\n").trim();
  if (!/^[a-f0-9]{40}$/.test(id)) throw new GitError(unavailable);
  fs.writeFileSync(path.join(repo(dir), id + ".dirs"), JSON.stringify(folders), { flush: true });
  git(dir, ["update-ref", "HEAD", id, parent ?? ""]);
  return { id, blobs };
}

function archive(p: string) {
  let dest: string;
  do { dest = p + ".archive-" + randomUUID(); }
  while (fs.lstatSync(dest, { throwIfNoEntry: false }));
  fs.renameSync(p, dest);
}

export function prepareWorkspace(project: string, dest: string, baseFile?: string) {
  const db = repo(dest), tmp = path.join(db, "partiel");
  const marker = path.join(db, "relay-workspace");
  const preparing = path.join(db, "premiere-copie");
  for (const p of [dest, db, ...(baseFile ? [baseFile] : [])]) {
    if (fs.lstatSync(p, { throwIfNoEntry: false })?.isSymbolicLink() || relativeInside(project, realTarget(p)) !== null)
      throw new Error("Le dossier de données doit être hors du projet.");
  }
  if (fs.existsSync(dest)) return;
  checkSize(project);
  if (fs.existsSync(db)) {
    if (relativeInside(db, realTarget(project)) !== null)
      throw new Error("Ce dossier est déjà utilisé. Choisis un autre dossier de données.");
    // Ce marqueur n'existe que pendant la copie initiale, avant toute opération Git.
    if (fs.existsSync(marker) && fs.existsSync(preparing) &&
        !["base.json", "HEAD", "refs", "packed-refs", "objects"].some(p => fs.existsSync(path.join(db, p)))) {
      fs.rmSync(db, { recursive: true });
    } else archive(db);
  }
  fs.mkdirSync(db, { recursive: true });
  fs.writeFileSync(marker, "", { flag: "wx" });
  fs.writeFileSync(preparing, "", { flag: "wx" });
  fs.cpSync(project, tmp, {
    recursive: true,
    filter(src) {
      const rel = path.relative(project, src);
      if (!rel) return true;
      const stat = fs.lstatSync(src);
      return !skip(path.basename(src)) && !isSecret(rel) && (stat.isFile() || stat.isDirectory());
    },
  });
  const base = snapshot(tmp);
  fs.unlinkSync(preparing);
  // La copie simple et sa base restent utilisables même si Git échoue en cours de route.
  try {
    git(dest, ["init", "--bare", "--template=", "--initial-branch=relay"]);
    record(dest, tmp, inventory(tmp), "État de départ");
  } catch (e) {
    if (!(e instanceof GitError)) throw e;
    fs.writeFileSync(path.join(db, "sans-git"), "");
  }
  const data = JSON.stringify(base);
  fs.writeFileSync(path.join(db, "base.json"), data, { flush: true });
  if (baseFile) fs.writeFileSync(baseFile, data, { flush: true });
  fs.renameSync(tmp, dest);
}

export function readBase(dir: string, baseFile?: string): Snapshot | null {
  const file = baseFile ?? path.join(repo(dir), "base.json");
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

export function pointsAvailable(dir: string): boolean {
  return listPoints(dir).length > 0;
}

export function savePoint(dir: string, message: string): string {
  const head = listPoints(dir).at(-1);
  if (!head) throw new Error(unavailable);
  if (fs.existsSync(pending(dir))) throw new Error("Termine la restauration en cours avant de créer un point.");
  return record(dir, dir, inventory(dir), message, head.id).id;
}

export function listPoints(dir: string) {
  const db = repo(dir);
  const points: { id: string; message: string }[] = [];
  if (!fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() ||
      !fs.lstatSync(db, { throwIfNoEntry: false })?.isDirectory() ||
      fs.existsSync(path.join(db, "sans-git")) || !fs.existsSync(path.join(db, "relay-workspace")) ||
      !fs.existsSync(path.join(db, "base.json"))) return points;
  let fields: string[];
  try { fields = git(dir, ["log", "--reverse", "-z", "--format=%H%x00%s"]).split("\0"); }
  catch (e) { if (e instanceof GitError) return points; throw e; }
  for (let i = 0; i + 1 < fields.length; i += 2) points.push({ id: fields[i]!, message: fields[i + 1]! });
  return points;
}

function validPath(p: string) {
  if (normalizeRelative(p) !== p || p === "." || /[\\\r\n]/.test(p) ||
      p.split("/").some(s => skip(s) || isSecret(s)))
    throw new Error("Chemin interdit dans le point : " + p);
  return p;
}

// Lire les blobs bruts par lots. Un checkout appliquerait les attributs de la copie.
function extract(dir: string, id: string, stage: string) {
  const meta = path.join(repo(dir), id + ".dirs");
  const folders: string[] = fs.existsSync(meta) ? JSON.parse(fs.readFileSync(meta, "utf8")) : [];
  folders.forEach(validPath);
  const files = git(dir, ["ls-tree", "-rlz", id]).split("\0").filter(Boolean).map(line => {
    const m = /^100644 blob ([a-f0-9]{40}) +(\d+)\t(.+)$/.exec(line);
    if (!m) throw new Error("Entrée Git non prise en charge.");
    return { hash: m[1]!, size: Number(m[2]), name: validPath(m[3]!) };
  });
  for (let i = 0; i < files.length;) {
    let end = i, bytes = 0;
    while (end < files.length && bytes < 8 * 1024 * 1024) bytes += files[end++]!.size + 100;
    const input = files.slice(i, end).map(f => f.hash + "\n").join("");
    const data = runGit(dir, ["cat-file", "--batch"], input, bytes);
    let pos = 0;
    for (; i < end; i++) {
      const { hash, size, name } = files[i]!;
      const header = hash + " blob " + size + "\n";
      if (data.toString("ascii", pos, pos + header.length) !== header || data[pos + header.length + size] !== 10)
        throw new Error("Point de retour incomplet.");
      pos += header.length;
      const file = path.join(stage, name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, data.subarray(pos, pos + size), { flag: "wx" });
      pos += size + 1;
    }
  }
  for (const p of folders) fs.mkdirSync(path.join(stage, p), { recursive: true });
  return inventory(stage);
}

export function restorePoint(dir: string, id: string) {
  const points = listPoints(dir), head = points.at(-1);
  if (!head) throw new Error(unavailable);
  if (typeof id !== "string" || !/^[a-f0-9]{40}$/.test(id) || !points.some(p => p.id === id))
    throw new Error("Point de retour inconnu ou invalide.");
  const journal = pending(dir), stage = path.join(repo(dir), "cible"), old = path.join(repo(dir), "avant");
  const resume = fs.existsSync(journal) ? JSON.parse(fs.readFileSync(journal, "utf8")) : null;
  if (resume && resume.id !== id && resume.saved !== id)
    throw new Error("Termine la restauration en cours ou reviens au point de sauvegarde.");
  try {
    const current = inventory(dir, true);
    fs.rmSync(stage, { recursive: true, force: true });
    fs.mkdirSync(stage);
    const target = extract(dir, id, stage);
    if (target.names.some(p => current.protectedDirs.has(p.toLowerCase())))
      throw new Error("Un dossier contenant des fichiers protégés empêche la restauration.");
    const backup = record(dir, dir, current, resume ? "Avant reprise de la restauration" : "Avant restauration", head.id);
    if (!resume) {
      fs.writeFileSync(journal + ".tmp", JSON.stringify({ id, saved: backup.id }), { flush: true });
      fs.renameSync(journal + ".tmp", journal);
    }
    // Tester tous les déplacements avant d'installer la cible. Un verrou annule cette phase.
    // Après une coupure, le dossier peut contenir des octets absents du point.
    if (fs.existsSync(old)) archive(old);
    fs.mkdirSync(old);
    const moved: string[] = [];
    const manifest = path.join(old, "chemins.json");
    fs.writeFileSync(manifest, JSON.stringify(current.names), { flush: true });
    try {
      for (const p of current.names) {
        fs.renameSync(path.join(dir, p), path.join(old, String(moved.length)));
        moved.push(p);
      }
    } catch (e) {
      while (moved.length) {
        const p = moved.pop()!;
        fs.renameSync(path.join(old, String(moved.length)), path.join(dir, p));
      }
      if (!resume) fs.unlinkSync(journal);
      throw e;
    }
    for (const p of current.folders.reverse()) {
      const folder = path.join(dir, p);
      if (!fs.readdirSync(folder).length) fs.rmdirSync(folder);
    }
    for (const p of target.folders) fs.mkdirSync(path.join(dir, p), { recursive: true });
    for (const p of target.names) {
      const file = path.join(dir, p);
      if (fs.lstatSync(file, { throwIfNoEntry: false })) throw new Error("Chemin protégé : " + p);
      fs.renameSync(path.join(stage, p), file);
    }
    const numbers = moved.map((_, i) => String(i));
    const regular = numbers.every(n => fs.lstatSync(path.join(old, n), { throwIfNoEntry: false })?.isFile());
    if (regular && blobIds(dir, old, numbers, false).every((blob, i) => blob === backup.blobs[i])) {
      for (const n of numbers) fs.unlinkSync(path.join(old, n));
      if (fs.readdirSync(old).length === 1) {
        fs.unlinkSync(manifest);
        fs.rmdirSync(old);
      }
    }
    if (fs.existsSync(old)) archive(old);
    fs.rmSync(stage, { recursive: true });
    fs.unlinkSync(journal);
  } catch (e: any) {
    if (["EBUSY", "EPERM", "EACCES"].includes(e.code))
      throw new Error("Fichier verrouillé ou accès refusé. Ferme le fichier puis relance la restauration.", { cause: e });
    throw e;
  }
}
