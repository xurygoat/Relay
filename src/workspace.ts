import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { isSecret } from "./paths.ts";

export type Snapshot = Record<string, string>;
/** Dossiers ni copiés, ni suivis. */
export const SKIP = new Set([".git", "node_modules", ".next", ".venv", "__pycache__", ".cache"]);
export const isSkippedPath = (p: string) => p.split(/[\\/]/).some((s) => SKIP.has(s.toLowerCase()));
const MAX_FILES = 20_000;
const MAX_BYTES = 500 * 1024 * 1024;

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
export function prepareWorkspace(project: string, dest: string, baseFile?: string) {
  if (fs.existsSync(dest)) return;
  checkSize(project);
  const tmp = dest + ".partiel";
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.cpSync(project, tmp, {
    recursive: true,
    filter: (src) => src === project ||
      (!isSkippedPath(path.basename(src)) && !isSecret(path.relative(project, src)) && !fs.lstatSync(src).isSymbolicLink()),
  });
  if (baseFile) fs.writeFileSync(baseFile, JSON.stringify(snapshot(tmp)), { flush: true });
  fs.renameSync(tmp, dest);
}

/** Évite de copier tout un disque si X choisit le mauvais dossier. */
export function checkSize(project: string) {
  let files = 0, bytes = 0;
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (isSkippedPath(e.name) || e.isSymbolicLink()) continue;
      const full = path.join(dir, e.name);
      if (isSecret(path.relative(project, full))) continue;
      if (e.isDirectory()) walk(full);
      else if (e.isFile()) { files++; bytes += fs.statSync(full).size; }
      if (files > MAX_FILES || bytes > MAX_BYTES) throw new TooBig();
    }
  };
  walk(project);
}
export class TooBig extends Error {
  constructor() { super("Ce dossier est trop gros pour cette première version (20 000 fichiers ou 500 Mo au maximum). Choisis le dossier du projet lui-même."); }
}

export function snapshot(root: string): Snapshot {
  const out: [string, string][] = [];
  const walk = (dir: string, rel: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (isSkippedPath(e.name)) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      const full = path.join(dir, e.name);
      if (e.isSymbolicLink()) out.push([r, "lien:" + fs.readlinkSync(full)]);
      else if (e.isDirectory()) walk(full, r);
      else if (e.isFile()) out.push([r, fileHash(full) ?? "absent"]);
      else out.push([r, "special"]);
    }
  };
  walk(root, "");
  return Object.fromEntries(out);
}

export function fingerprint(s: Snapshot): string {
  const h = createHash("sha256");
  for (const k of Object.keys(s).sort()) h.update(JSON.stringify([k, s[k]]));
  return h.digest("hex");
}

export const changedFiles = (a: Snapshot, b: Snapshot) =>
  [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => a[k] !== b[k]).sort();
