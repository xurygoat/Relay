import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { isSecret } from "./paths.ts";

export type Snapshot = Record<string, string>;
const SKIP = new Set([".git", "node_modules"]);

export function fileHash(p: string): string | null {
  try {
    return createHash("sha256").update(fs.readFileSync(p)).digest("hex");
  } catch (e: any) {
    if (e.code === "ENOENT") return null;
    throw e;
  }
}

/**
 * Copie du projet pour une tâche. Provisoire : la V1 utilisera une copie de travail Git.
 * Les secrets et les liens ne sont pas copiés. Le dossier d'origine n'est jamais modifié.
 */
export function prepareWorkspace(project: string, dest: string) {
  if (fs.existsSync(dest)) return;
  const tmp = dest + ".partiel";
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.cpSync(project, tmp, {
    recursive: true,
    filter: (src) => src === project ||
      (!SKIP.has(path.basename(src)) && !isSecret(path.relative(project, src)) && !fs.lstatSync(src).isSymbolicLink()),
  });
  fs.renameSync(tmp, dest);
}

export function snapshot(root: string): Snapshot {
  const out: Snapshot = {};
  const walk = (dir: string, rel: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (SKIP.has(e.name)) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      const full = path.join(dir, e.name);
      if (e.isSymbolicLink()) out[r] = "lien:" + fs.readlinkSync(full);
      else if (e.isDirectory()) walk(full, r);
      else if (e.isFile()) out[r] = fileHash(full) ?? "absent";
      else out[r] = "special";
    }
  };
  walk(root, "");
  return out;
}

export function fingerprint(s: Snapshot): string {
  const h = createHash("sha256");
  for (const k of Object.keys(s).sort()) h.update(JSON.stringify([k, s[k]]));
  return h.digest("hex");
}

export const changedFiles = (a: Snapshot, b: Snapshot) =>
  [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => a[k] !== b[k]).sort();
