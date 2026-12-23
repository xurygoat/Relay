import fs from "node:fs";
import path from "node:path";
import { Refused } from "./types.ts";

export interface ProjectEntry {
  id: string;
  dir: string;
  name: string;
  archived?: boolean;
  lastOpened?: string;
  [key: string]: unknown;
}

export function createProject(parent: string, name: string): string {
  const clean = String(name ?? "");
  if (!clean || clean !== clean.trim() || /[<>:"/\\|?*\x00-\x1f]/.test(clean) || /[. ]$/.test(clean) || /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\..*)?$/i.test(clean)) {
    throw new Refused("bad_name", "Nom de dossier invalide sous Windows");
  }
  const base = path.resolve(parent);
  const target = path.join(base, clean);
  if (target.length > 240) throw new Refused("bad_path", "Le chemin est trop long");
  if (!fs.existsSync(base) || !fs.statSync(base).isDirectory()) throw new Refused("bad_path", "Le dossier parent est introuvable");
  if (fs.existsSync(target)) throw new Refused("exists", "Ce dossier existe déjà");
  try { fs.mkdirSync(target); } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") throw new Refused("exists", "Ce dossier existe déjà");
    throw e;
  }
  return target;
}

function requireProject(projects: readonly ProjectEntry[], id: string) {
  if (!projects.some((p) => p.id === id)) throw new Refused("unknown_project", "Projet inconnu");
}

export function archiveProject<T extends ProjectEntry>(projects: T[], id: string, busy = false): ProjectEntry[] {
  requireProject(projects, id);
  if (busy) throw new Refused("busy", "Arrête le travail en cours avant d'archiver ce projet");
  return projects.map((p) => p.id === id ? { ...p, archived: true } : p);
}

export function restoreProject<T extends ProjectEntry>(projects: T[], id: string): ProjectEntry[] {
  requireProject(projects, id);
  return projects.map((p) => p.id === id ? { ...p, archived: false } : p);
}

export function renameProject<T extends ProjectEntry>(projects: T[], id: string, name: string): T[] {
  requireProject(projects, id);
  if (!name.trim() || [...name].length > 100) {
    throw new Refused("bad_name", "Le nom doit contenir de 1 à 100 caractères");
  }
  return projects.map((p) => p.id === id ? { ...p, name } : p);
}

function realDirectory(dir: string): string | undefined {
  try {
    const real = fs.realpathSync.native(dir);
    if (fs.statSync(real).isDirectory()) return real;
  } catch { /* Le dossier peut avoir disparu ou ne pas être accessible. */ }
}

export function relocateProject<T extends ProjectEntry>(projects: T[], id: string, newDir: string): T[] {
  requireProject(projects, id);
  const dir = newDir.trim() ? realDirectory(newDir) : undefined;
  if (!dir) throw new Refused("bad_path", "Choisis un dossier existant et accessible");
  const key = (value: string) => process.platform === "win32" ? value.toLowerCase() : value;
  if (projects.some((p) => {
    if (p.id === id) return false;
    const other = realDirectory(p.dir);
    return other !== undefined && key(other) === key(dir);
  })) throw new Refused("duplicate_project", "Ce dossier est déjà utilisé par un autre projet");
  return projects.map((p) => p.id === id ? { ...p, dir } : p);
}

export function sortProjects<T extends ProjectEntry>(projects: T[]): T[] {
  return [...projects].sort((a, b) => (Date.parse(b.lastOpened ?? "") || 0) - (Date.parse(a.lastOpened ?? "") || 0));
}

export function searchProjects<T extends ProjectEntry>(projects: T[], query: string): T[] {
  const normalize = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("fr");
  const q = normalize(query.trim());
  return projects.filter((p) => !q || normalize(`${p.name} ${p.dir}`).includes(q));
}

export function projectStatus(project: ProjectEntry): "available" | "missing" {
  try { return fs.statSync(project.dir).isDirectory() ? "available" : "missing"; } catch { return "missing"; }
}
