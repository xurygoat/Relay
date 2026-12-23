// Fichiers joints par X à un message. Le journal ne garde que leur nom et leur empreinte : le texte est relu à l'envoi.
import { attach, MAX_READ, messageForAgent, type AttachedFile } from "./mentions.ts";
import { BAD_PLAN } from "./plan.ts";
import type { EventRecord } from "./types.ts";

export interface JoinedFile { path: string; sha256: string }

/** Au-delà, le fichier est seulement indiqué : l'agent le lit dans sa copie. */
export const MAX_TEXT = 40 * 1024;
/** Longueur des noms cités dans une note de Relay. */
const MAX_NAMES = 400;

/**
 * Le message suivi du texte des fichiers joints. Seule la version exacte choisie par X part, relue dans son projet.
 * Relay ne renvoie jamais l'agent vers une version que X n'a pas choisie.
 */
export function withAttachments(message: string, workspace: string, joined: JoinedFile[], project: string): string {
  if (!joined.length) return message;
  const texts: AttachedFile[] = [];
  const large: string[] = [], other: string[] = [], changed: string[] = [], gone: string[] = [], refused: string[] = [];
  const inProject = { left: MAX_READ }, inCopy = { left: MAX_READ };
  let left = MAX_TEXT;
  for (const j of new Map(joined.map((f) => [f.path, f])).values()) {
    let file: AttachedFile;
    try { file = attach(project, [j.path], inProject)[0]!; } catch (e: any) {
      (["ENOENT", "ENOTDIR"].includes(e.code) ? gone : refused).push(j.path);
      continue;
    }
    if (file.sha256 !== j.sha256) { changed.push(j.path); continue; }
    let same = false;
    try { same = attach(workspace, [j.path], inCopy)[0]!.sha256 === j.sha256; } catch { /* absent ou illisible dans la copie */ }
    // Le nom compte aussi : beaucoup de petits fichiers feraient sinon un long message.
    const size = file.size + Buffer.byteLength(j.path);
    if (size <= left) {
      left -= size;
      texts.push(file);
      if (!same) other.push(j.path);
    } else (same ? large : refused).push(j.path);
  }
  const again = "Si tu en as besoin, dis à X de les choisir à nouveau.";
  const note = (text: string, paths: string[]) => paths.length > 0 && `(Note de Relay : ${text} ${names(paths)})`;
  const notes = [
    note("X joint aussi ces fichiers, trop longs pour être recopiés ici. Lis-les dans ta copie :", large),
    note("ta copie n'a pas ces fichiers joints, ou en contient une autre version. Le texte ci-dessous est celui que X a choisi :", other),
    note(`ces fichiers ont été modifiés dans le projet depuis que X les a joints, ils ne sont donc pas envoyés. ${again}`, changed),
    note(`ces fichiers joints ont été supprimés du projet. ${again}`, gone),
    note(`ces fichiers joints n'ont pas pu être envoyés : trop longs, illisibles ou protégés. ${again}`, refused),
  ].filter(Boolean);
  return messageForAgent([message, ...notes].join("\n\n"), texts);
}

function names(paths: string[]): string {
  const shown: string[] = [];
  let left = MAX_NAMES;
  for (const p of paths) {
    const name = JSON.stringify(p);
    if (name.length > left) break;
    left -= name.length;
    shown.push(name);
  }
  const more = paths.length - shown.length;
  return shown.join(", ") + (!more ? "" : shown.length ? ` et ${more} autres` : `${more} au nom trop long`);
}

/**
 * Fichiers du message qui a donné le plan de cette tâche, et ceux du plan qu'il modifie.
 * Les messages d'avant comptent seulement si Atlas y a répondu par une question, ou par un plan inutilisable.
 */
export function filesForTask(events: EventRecord[], taskId: string): JoinedFile[] {
  const messages: JoinedFile[][] = [];
  let at = events.findLastIndex((e) => e.type === "plan.proposed" && e.data.tasks.some((t: { taskId: string }) => t.taskId === taskId));
  while (at >= 0) {
    messages.unshift(...filesBefore(events, at));
    const changed = events[at]!.data.changes;
    at = changed ? events.slice(0, at).findLastIndex((e) => e.type === "plan.proposed" && e.data.planId === changed) : -1;
  }
  const found = new Map<string, JoinedFile>();
  for (const f of messages.flat()) found.set(f.path, { path: f.path, sha256: f.sha256 });
  return [...found.values()];
}

/** En remontant depuis un plan : les fichiers de chaque message de la même demande. */
function filesBefore(events: EventRecord[], plan: number): JoinedFile[][] {
  const messages: JoinedFile[][] = [];
  // La première réponse d'Atlas rencontrée est la dernière qu'il a donnée au message.
  let answered = true, linked = true;
  for (let i = plan - 1; i >= 0; i--) {
    const e = events[i]!;
    if (e.type === "plan.proposed") break;
    if (e.type === "chat.message" && e.actor.kind === "user") {
      if (!linked) break;
      messages.unshift((e.data.files ?? []) as JoinedFile[]);
      answered = linked = false;
    } else if (answered) {
      // « question » peut être sur un message plus ancien de la même réponse.
      if (e.type === "agent.message" && e.data.taskId === "" && e.data.question && messages.length) linked = true;
    } else if (e.type === "run.ended" && e.data.taskId === "" && e.data.detail.startsWith(BAD_PLAN)) answered = linked = true;
    else if (e.type === "agent.message" && e.data.taskId === "") {
      answered = true;
      // Atlas peut oublier son signe : un point d'interrogation compte aussi.
      linked = !!e.data.question || /\?(\s|[»"*)]|$)/.test(e.data.text);
    }
  }
  return messages;
}
