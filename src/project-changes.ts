import fs from "node:fs/promises";
import path from "node:path";
import { isSecret } from "./paths.ts";
import { SKIP } from "./workspace.ts";

const MAX_FILES = 20_000;
const MAX_STATS = 32;
const SKIP_LOWER = new Set([...SKIP].map((s) => s.toLowerCase()));
const DENIED = new Set(["EPERM", "EACCES", "EBUSY"]);

export interface Scan {
  files: Map<string, string>;
  complete: boolean;
}

export interface ProjectChanges {
  added: string[];
  modified: string[];
  deleted: string[];
  complete: boolean;
}

function errCode(e: unknown): string | undefined {
  return typeof e === "object" && e !== null && "code" in e ? String((e as { code?: unknown }).code) : undefined;
}

/** Relève les fichiers du projet (chemin relatif, taille et date) sans jamais lire leur contenu. */
export async function scanProject(root: string, signal?: AbortSignal): Promise<Scan> {
  signal?.throwIfAborted();

  let rootStat;
  try {
    rootStat = await fs.lstat(root);
  } catch (e) {
    if (errCode(e) === "ENOENT") {
      throw new Error(`Ce dossier est introuvable : ${root}`);
    }
    throw e;
  }
  if (!rootStat.isDirectory()) {
    throw new Error(`Ce chemin n'est pas un dossier : ${root}`);
  }

  const files = new Map<string, string>();
  let complete = true;
  let active = 0;
  const waiters: (() => void)[] = [];

  async function runStat(full: string, rel: string): Promise<void> {
    if (active >= MAX_STATS) await new Promise<void>((r) => waiters.push(r));
    active++;
    try {
      if (files.size >= MAX_FILES) {
        complete = false;
        return;
      }
      const st = await fs.lstat(full, { bigint: true });
      if (st.isSymbolicLink() || !st.isFile()) return;
      if (files.size >= MAX_FILES) {
        complete = false;
        return;
      }
      files.set(rel, `${st.size}:${st.mtimeNs}`);
    } catch (e) {
      // Jamais d'exception ici : d'autres relevés sont en cours, elle ne serait attrapée par personne.
      if (errCode(e) !== "ENOENT") complete = false;
    } finally {
      active--;
      waiters.shift()?.();
    }
  }

  async function walk(dir: string, rel: string): Promise<void> {
    signal?.throwIfAborted();
    if (!complete && files.size >= MAX_FILES) return;

    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch (e) {
      const code = errCode(e);
      if (code === "ENOENT") return;
      if (code && DENIED.has(code)) {
        complete = false;
        return;
      }
      throw e;
    }

    const fileTasks: Promise<void>[] = [];
    for (const entry of entries) {
      if (files.size >= MAX_FILES) {
        complete = false;
        break;
      }
      if (entry.isSymbolicLink()) continue;
      const r = rel ? `${rel}/${entry.name}` : entry.name;
      if (isSecret(r)) continue;
      const full = path.join(dir, entry.name);

      if (entry.isDirectory()) {
        if (SKIP_LOWER.has(entry.name.toLowerCase())) continue;
        await walk(full, r);
      } else if (entry.isFile()) {
        fileTasks.push(runStat(full, r));
      }
    }
    if (fileTasks.length > 0) await Promise.all(fileTasks);
  }

  await walk(root, "");
  return { files, complete };
}

/** Compare deux relevés sans affirmer les ajouts ou suppressions d'un relevé incomplet. */
export function compareScans(before: Scan, after: Scan): ProjectChanges {
  const added: string[] = [];
  const modified: string[] = [];
  const deleted: string[] = [];

  for (const [key, val] of after.files) {
    const prev = before.files.get(key);
    if (prev === undefined) {
      if (before.complete) added.push(key);
    } else if (prev !== val) {
      modified.push(key);
    }
  }

  if (after.complete) {
    for (const key of before.files.keys()) {
      if (!after.files.has(key)) deleted.push(key);
    }
  }

  added.sort();
  modified.sort();
  deleted.sort();

  return {
    added,
    modified,
    deleted,
    complete: before.complete && after.complete,
  };
}
