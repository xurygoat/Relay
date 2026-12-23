// Onglet et tâche ouverts dans chaque projet. Gardé par le moteur : l'adresse de la page change à chaque démarrage.
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

export interface ProjectDisplay { tab?: string; task?: string }
export interface Display { last?: string; projects: Record<string, ProjectDisplay> }

const object = (v: unknown): Record<string, unknown> => (v !== null && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {});

function clean(v: unknown): ProjectDisplay {
  const { tab, task } = object(v);
  return {
    ...(typeof tab === "string" && /^[a-z]{1,30}$/.test(tab) ? { tab } : {}),
    ...(typeof task === "string" && /^T\d{1,6}$/.test(task) ? { task } : {}),
  };
}

/** Un fichier absent ou abîmé ne bloque rien : Relay s'ouvre alors sur la discussion. */
export function readDisplay(dir: string): Display {
  let raw: Record<string, unknown>;
  try { raw = object(JSON.parse(fs.readFileSync(path.join(dir, "affichage.json"), "utf8"))); } catch { return { projects: {} }; }
  return {
    ...(typeof raw.last === "string" ? { last: raw.last } : {}),
    projects: Object.fromEntries(Object.entries(object(raw.projects)).map(([id, v]) => [id, clean(v)])),
  };
}

/** Ce projet devient le dernier ouvert. Ce que « change » ne dit pas reste comme avant. */
export function saveDisplay(dir: string, project: string, change: unknown): void {
  const before = readDisplay(dir);
  const old = Object.hasOwn(before.projects, project) ? before.projects[project] : {};
  const next: Display = { last: project, projects: { ...before.projects, [project]: { ...old, ...clean(change) } } };
  if (JSON.stringify(next) === JSON.stringify(before)) return;
  const file = path.join(dir, "affichage.json"), temp = path.join(dir, `affichage-${randomUUID()}.tmp`);
  try {
    fs.writeFileSync(temp, JSON.stringify(next));
    fs.renameSync(temp, file);
  } catch (e) {
    fs.rmSync(temp, { force: true });
    throw e;
  }
}
