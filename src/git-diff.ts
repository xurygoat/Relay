import fs from "node:fs";
import path from "node:path";
import { changedFiles, fileHash, readBase, snapshot } from "./git-workspace.ts";
import { isSecret, normalizeRelative } from "./paths.ts";

export { diffText } from "./diff.ts";

// Examiner seulement les chemins touchés, sans suivre un lien ajouté depuis la copie.
function current(project: string, rel: string): string | null {
  let p = project;
  try {
    for (const part of rel.split("/")) {
      p = path.join(p, part);
      const stat = fs.lstatSync(p, { throwIfNoEntry: false });
      if (!stat) return null;
      if (stat.isSymbolicLink()) return "lien";
      if (!stat.isDirectory()) return stat.isFile() && p === path.join(project, rel) ? fileHash(p) : "obstacle";
    }
    return "dossier";
  } catch { return "illisible"; }
}

export function conflicts(project: string, dir: string, baseFile?: string) {
  const base = readBase(dir, baseFile);
  if (!base) return null;
  const copy = snapshot(dir);
  const result: { path: string; base: string | null; copy: string | null; project: string | null }[] = [];
  for (const p of changedFiles(base, copy)) {
    if (isSecret(p) || normalizeRelative(p) !== p) continue;
    const before = Object.hasOwn(base, p) ? base[p]! : null;
    const after = copy[p] ?? null;
    const now = current(project, p);
    if (now !== before && now !== after)
      result.push({ path: p, base: before, copy: after, project: now });
  }
  return result;
}
