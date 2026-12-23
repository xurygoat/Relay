// Seul endroit où Relay écrit dans le projet de X, après son accord.
import fs from "node:fs";
import path from "node:path";
import type { FileChange } from "./types.ts";
import { fileHash } from "./workspace.ts";
import { normalizeRelative, realTarget, relativeInside } from "./paths.ts";
import { diffText } from "./diff.ts";

export interface FileDiff { path: string; kind: "nouveau" | "modifié" | "supprimé"; text: string; added: number; removed: number }

/** null si tout peut être écrit. Un fichier déjà à jour est accepté : c'est la suite d'une écriture coupée. */
export function checkTargets(project: string, files: FileChange[]): { code: "conflict" | "not_applicable"; paths: string[] } | null {
  const odd = files.filter((f) => {
    if (f.after !== null && !/^[0-9a-f]{64}$/.test(f.after)) return true;
    if (normalizeRelative(f.path) !== f.path) return true;
    try {
      const target = path.join(project, f.path);
      if (fs.lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink()) return true;
      return relativeInside(project, realTarget(target)) === null;
    } catch { return true; }
  });
  if (odd.length) return { code: "not_applicable", paths: odd.map((f) => f.path) };
  const moved = files.filter((f) => {
    const now = safeHash(path.join(project, f.path));
    return now !== f.before && now !== f.after;
  });
  return moved.length ? { code: "conflict", paths: moved.map((f) => f.path) } : null;
}

const safeHash = (p: string) => { try { return fileHash(p); } catch { return "illisible"; } };

function put(from: string, to: string) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  const tmp = `${to}.relay-tmp`;
  fs.copyFileSync(from, tmp);
  const fd = fs.openSync(tmp, "r+");
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, to);
}

export function applyFiles(project: string, workspace: string, backup: string, files: FileChange[]) {
  // D'abord tout sauvegarder, ensuite écrire.
  for (const f of files) {
    const target = path.join(project, f.path), saved = path.join(backup, f.path);
    if (f.before !== null && fileHash(target) === f.before && fileHash(saved) !== f.before) put(target, saved);
  }
  for (const f of files) {
    const target = path.join(project, f.path);
    if (fileHash(target) === f.after) continue;
    if (f.after === null) fs.rmSync(target);
    else put(path.join(workspace, f.path), target);
  }
}

/** Renvoie les fichiers qui empêchent l'annulation. Dans ce cas, rien n'est touché. */
export function undoFiles(project: string, backup: string, files: FileChange[]): string[] {
  const blocked = files.filter((f) => {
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
    const old = f.before === null ? Buffer.alloc(0) : olds.map((d) => path.join(d, f.path)).filter((p) => safeHash(p) === f.before).map((p) => fs.readFileSync(p))[0];
    if (!old) return none("Ce fichier a changé dans ton projet depuis : l'ancienne version n'est plus disponible.");
    const now = f.after === null ? Buffer.alloc(0) : fs.readFileSync(path.join(workspace, f.path));
    if (old.includes(0) || now.includes(0)) return none("Fichier binaire : aperçu impossible.");
    if (old.length + now.length > 2_000_000) return none("Fichier trop gros pour l'aperçu.");
    return { path: f.path, kind, ...diffText(old.toString("utf8"), now.toString("utf8")) };
  });
}
