// Seul endroit où Relay écrit dans le projet de X, après son accord.
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { FileChange } from "./types.ts";
import { fileHash, isSkippedPath } from "./workspace.ts";
import { normalizeRelative, realTarget, relativeInside } from "./paths.ts";
import { diffText } from "./diff.ts";

export interface FileDiff { path: string; kind: "nouveau" | "modifié" | "supprimé"; text: string; added: number; removed: number }

/** Un lien mène ailleurs, ou un autre nom de Windows (GIT~1) désigne un dossier que Relay ne touche jamais. */
function leaves(project: string, file: string): boolean {
  try {
    const target = path.join(project, file);
    if (fs.lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink()) return true;
    const rel = relativeInside(project, realTarget(target));
    return rel === null || isSkippedPath(rel);
  } catch { return true; }
}

/** null si tout peut être écrit. Un fichier déjà à jour est accepté : c'est la suite d'une écriture coupée. */
export function checkTargets(project: string, files: FileChange[]): { code: "conflict" | "not_applicable"; paths: string[] } | null {
  const odd = files.filter((f) => {
    if (f.after !== null && !/^[0-9a-f]{64}$/.test(f.after)) return true;
    if (normalizeRelative(f.path) !== f.path || isSkippedPath(f.path)) return true;
    return leaves(project, f.path);
  });
  if (odd.length) return { code: "not_applicable", paths: odd.map((f) => f.path) };
  const moved = files.filter((f) => {
    const now = safeHash(path.join(project, f.path));
    return now !== f.before && now !== f.after;
  });
  return moved.length ? { code: "conflict", paths: moved.map((f) => f.path) } : null;
}

const safeHash = (p: string) => { try { return fileHash(p); } catch { return "illisible"; } };

function temporary(to: string) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  const tmp = path.join(path.dirname(to), `.relay-${randomUUID()}.tmp`);
  fs.closeSync(fs.openSync(tmp, "wx"));
  return tmp;
}

function put(from: string | Buffer, to: string, prepare?: (tmp: string) => boolean) {
  const tmp = temporary(to);
  let renamed = false;
  try {
    if (typeof from === "string") fs.copyFileSync(from, tmp);
    const fd = fs.openSync(tmp, "r+");
    try {
      if (typeof from !== "string") fs.writeFileSync(fd, from);
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    if (prepare && !prepare(tmp)) return false;
    fs.renameSync(tmp, to);
    renamed = true;
    return true;
  } finally { if (!renamed) fs.rmSync(tmp, { force: true }); }
}

function identity(file: string) {
  const stat = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
  return stat?.isFile() ? `${stat.dev}:${stat.ino}` : null;
}

interface WriteReceipt extends FileChange { identity: string; removed?: string; done?: boolean }

const receiptPath = (backup: string, file: string) => path.join(`${backup}.écritures`, file);

function receiptAt(file: string, change: FileChange): WriteReceipt | undefined {
  if (!fs.existsSync(file)) return;
  const receipt: WriteReceipt = JSON.parse(fs.readFileSync(file, "utf8"));
  if (receipt?.path === change.path && receipt.before === change.before && receipt.after === change.after &&
      typeof receipt.identity === "string" && (!receipt.removed || /^\.relay-[a-f0-9-]{36}\.tmp$/.test(receipt.removed))) return receipt;
}

function finishRemoval(receiptFile: string, receipt: WriteReceipt, target: string) {
  if (!receipt.removed) return true;
  const tmp = path.join(path.dirname(target), receipt.removed);
  if (identity(tmp) !== receipt.identity) return receipt.done === true;
  if (fileHash(tmp) !== receipt.before) throw new Error(`Le fichier déplacé a changé : ${tmp}`);
  if (!receipt.done) put(Buffer.from(JSON.stringify({ ...receipt, done: true })), receiptFile);
  fs.rmSync(tmp, { force: true });
  return true;
}

export function clearWriteReceipts(project: string, backup: string, files: FileChange[]) {
  const kept: string[] = [];
  for (const f of files) {
    const receiptFile = receiptPath(backup, f.path);
    const receipt = receiptAt(receiptFile, f);
    if (receipt?.removed) {
      const target = path.join(project, f.path);
      if (relativeInside(project, realTarget(path.dirname(target))) === null) {
        throw new Error("Le dossier du fichier est sorti du projet : " + f.path);
      }
      const tmp = path.join(path.dirname(target), receipt.removed);
      const archive = path.join(`${backup}.fichiers-retrouvés`, receipt.removed);
      if (fs.lstatSync(tmp, { throwIfNoEntry: false })?.isFile() && !fs.existsSync(archive)) {
        fs.mkdirSync(path.dirname(archive), { recursive: true });
        try {
          // Un éditeur peut encore écrire dans ce fichier. Le déplacer conserve son contenu.
          fs.renameSync(tmp, archive);
        } catch (e) {
          const code = (e as NodeJS.ErrnoException).code;
          if (!["EBUSY", "EPERM", "EACCES", "EXDEV", "ENOENT"].includes(code ?? "")) throw e;
        }
      }
      if (fs.existsSync(archive)) kept.push(archive);
      if (fs.lstatSync(tmp, { throwIfNoEntry: false })) kept.push(tmp);
    }
    fs.rmSync(receiptFile, { force: true });
  }
  return kept;
}

export function applyFiles(project: string, workspace: string, backup: string, files: FileChange[]) {
  // D'abord tout sauvegarder, ensuite écrire.
  for (const f of files) {
    const target = path.join(project, f.path), saved = path.join(backup, f.path);
    if (f.before !== null && fileHash(target) === f.before && fileHash(saved) !== f.before) put(target, saved);
  }
  const written: FileChange[] = [];
  for (const f of files) {
    const target = path.join(project, f.path);
    const receiptFile = receiptPath(backup, f.path);
    const now = fileHash(target);
    if (now === f.after) {
      const receipt = receiptAt(receiptFile, f);
      if (receipt && (f.after === null ? finishRemoval(receiptFile, receipt, target) : receipt.identity === identity(target))) {
        written.push(f);
      }
      continue;
    }
    if (now !== f.before || (f.before !== null && fileHash(path.join(backup, f.path)) !== f.before)) {
      throw new Error(`Le fichier ou sa sauvegarde a changé : ${f.path}`);
    }
    if (f.after === null) {
      const previous = receiptAt(receiptFile, f);
      if (previous) {
        // Le fichier recréé peut cacher un déplacement encore en attente.
        finishRemoval(receiptFile, previous, target);
        fs.rmSync(receiptFile, { force: true });
      }
      // Le déplacement laisse une preuve de la suppression même avant sa confirmation.
      const original = identity(target);
      if (!original) throw new Error(`Le fichier a changé : ${f.path}`);
      const tmp = temporary(target);
      const receipt = { ...f, identity: original, removed: path.basename(tmp) };
      try {
        put(Buffer.from(JSON.stringify(receipt)), receiptFile);
        if (fileHash(target) !== f.before) throw new Error(`Le fichier a changé : ${f.path}`);
        fs.renameSync(target, tmp);
      } finally {
        if (identity(tmp) !== receipt.identity) fs.rmSync(tmp, { force: true });
      }
      finishRemoval(receiptFile, receipt, target);
    } else if (!put(path.join(workspace, f.path), target, (tmp) => {
      // Seuls les octets approuvés entrent dans le projet.
      if (fileHash(tmp) !== f.after) throw new Error(`Le fichier a changé : ${f.path}`);
      // L'identité du temporaire reste la même après le renommage.
      put(Buffer.from(JSON.stringify({ ...f, identity: identity(tmp) })), receiptFile);
      const current = fileHash(target);
      if (current === f.after) return false;
      if (current !== f.before) throw new Error(`Le fichier a changé : ${f.path}`);
      return true;
    })) continue;
    written.push(f);
  }
  return written;
}

/** Renvoie les fichiers qui empêchent l'annulation. Dans ce cas, rien n'est touché. */
export function undoFiles(project: string, backup: string, files: FileChange[]): string[] {
  const blocked = files.filter((f) => {
    if (leaves(project, f.path)) return true;
    const now = safeHash(path.join(project, f.path));
    return (now !== f.after && now !== f.before) || (f.before !== null && safeHash(path.join(backup, f.path)) !== f.before);
  });
  if (blocked.length) return blocked.map((f) => f.path);
  for (const f of files) {
    const target = path.join(project, f.path);
    if (fileHash(target) === f.before) continue;
    if (f.before === null) fs.rmSync(target);
    else put(path.join(backup, f.path), target);
  }
  return [];
}

export function filesDiff(olds: string[], workspace: string, files: FileChange[]): FileDiff[] {
  return files.map((f) => {
    const kind = f.before === null ? "nouveau" : f.after === null ? "supprimé" : "modifié";
    const none = (text: string): FileDiff => ({ path: f.path, kind, text, added: 0, removed: 0 });
    // Suivre un lien montrerait un fichier extérieur. L'approbation refuse aussi ces fichiers.
    if (f.after !== null && !/^[0-9a-f]{64}$/.test(f.after)) return none("Lien ou fichier spécial : Relay ne l'ouvre pas et ne l'écrira pas dans ton projet.");
    const old = f.before === null ? Buffer.alloc(0) : olds.map((d) => path.join(d, f.path)).filter((p) => safeHash(p) === f.before).map((p) => fs.readFileSync(p))[0];
    if (!old) return none("Ce fichier a changé dans ton projet depuis : l'ancienne version n'est plus disponible.");
    const now = f.after === null ? Buffer.alloc(0) : fs.readFileSync(path.join(workspace, f.path));
    if (old.includes(0) || now.includes(0)) return none("Fichier binaire : aperçu impossible.");
    if (old.length + now.length > 2_000_000) return none("Fichier trop gros pour l'aperçu.");
    return { path: f.path, kind, ...diffText(old.toString("utf8"), now.toString("utf8")) };
  });
}
