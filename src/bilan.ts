import { TEXTS } from "./texts.ts";
import type { EventRecord, State } from "./types.ts";

const categories = ["input", "output", "cacheRead", "cacheWrite"] as const;
const connue = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0;

interface Decisions {
  approved: number;
  rejected: number;
}

interface Ligne extends Decisions {
  agent: string;
  tool: string;
  model: string | null;
  launches: number;
  failures: number;
  interruptions: number;
  corrections: number;
  messages: number;
  actionRefusals: number;
  workMs: number | null;
  workMsIsMinimum: boolean;
  tokens: { key: typeof categories[number]; value: number | null; reports: number }[];
}

interface Travail {
  dernier?: Ligne;
  auteur?: Ligne;
  termine?: boolean;
  ambigu?: boolean;
  actionsIncertaines: Set<string>;
}

/** Bilan du projet courant, lu à partir de l'état et du journal dans l'ordre d'enregistrement. */
export function bilan(state: State, events: readonly EventRecord[]) {
  const groupes = new Map<string, Ligne>();
  const parRun = new Map<string, Ligne>();
  const maintenant = Date.now();
  for (const run of Object.values(state.runs)) {
    if (!(Date.parse(run.startedAt) <= maintenant)) continue;
    const { name: agent, tool, model } = run.agent;
    const cle = JSON.stringify([agent, tool, model || null]);
    let ligne = groupes.get(cle);
    if (!ligne) {
      ligne = {
        agent, tool, model: model || null, launches: 0, approved: 0, rejected: 0,
        failures: 0, interruptions: 0, corrections: 0, messages: 0, actionRefusals: 0,
        workMs: null, workMsIsMinimum: false,
        tokens: categories.map((key) => ({ key, value: null, reports: 0 })),
      };
      groupes.set(cle, ligne);
    }
    parRun.set(run.id, ligne);
    ligne.launches++;
    const fin = run.ended;
    if (fin?.outcome === "failed" || fin?.outcome === "protocol") ligne.failures++;
    if (fin?.outcome === "crash" || fin?.outcome === "lost") ligne.interruptions++;
    if (connue(fin?.workMs)) ligne.workMs = (ligne.workMs ?? 0) + fin.workMs;
    ligne.workMsIsMinimum ||= !connue(fin?.workMs) || fin.workMsIsMinimum;
    const rapport = Object.hasOwn(state.tokens, run.id) ? state.tokens[run.id] : undefined;
    for (const categorie of ligne.tokens) {
      const valeur = rapport?.[categorie.key];
      if (!connue(valeur)) continue;
      categorie.value = (categorie.value ?? 0) + valeur;
      categorie.reports++;
    }
  }

  const indetermine = { approved: 0, rejected: 0, messages: 0, actionRefusals: 0 };
  const simulationIndeterminee = { approved: 0, rejected: 0 };
  const travaux = new Map<string, Travail>();
  const corrections = new Set<string>();
  const notes = new Map<string, string>();
  let demandeAtlas = false;

  for (const e of events) {
    const d = e.data;
    const ligne = parRun.get(d.runId);
    const run = ligne ? state.runs[d.runId] : undefined;
    const taskId = run?.taskId || d.taskId;
    let travail = travaux.get(taskId);
    if (taskId && !travail) {
      travail = { actionsIncertaines: new Set() };
      travaux.set(taskId, travail);
    }

    // Dans le parcours Atlas, chat.message précède immédiatement le lancement.
    if (demandeAtlas) {
      (e.type === "run.starting" && run?.role === "plan" ? ligne! : indetermine).messages++;
      demandeAtlas = false;
    }
    switch (e.type) {
      case "chat.message":
        demandeAtlas = e.actor.kind === "user";
        break;
      case "task.note":
        if (e.actor.kind !== "user") break;
        if (ligne) ligne.messages++;
        else if (d.noteId && taskId) notes.set(d.noteId, taskId);
        else indetermine.messages++;
        break;
      case "note.read":
        if (ligne && notes.get(d.noteId) === taskId && notes.delete(d.noteId)) ligne.messages++;
        break;
      case "action.answered":
        if (e.actor.kind === "user" && d.allow === false &&
            (d.reason === TEXTS.refused_by_user || d.reason === undefined)) {
          (ligne ?? indetermine).actionRefusals++;
        }
        break;
      case "workspace.reset":
        travaux.delete(taskId);
        break;
      case "workspace.restored":
      case "handover.accepted":
      case "contract.accepted":
        if (travail && (e.type !== "contract.accepted" || d.handover === true)) {
          travail.auteur = undefined;
          travail.ambigu = true;
        }
        break;
      case "run.starting":
        if (!ligne || run?.role !== "work" || !travail) break;
        if (corrections.delete(taskId)) ligne.corrections++;
        if (travail.dernier && travail.dernier !== ligne) {
          travail.auteur = undefined;
          travail.ambigu = true;
        }
        travail.dernier = ligne;
        travail.termine = false;
        break;
      case "run.ended":
        if (ligne && run?.role === "work" && travail && d.outcome === "done") {
          travail.termine = true;
          for (const id of run.notes ?? []) {
            if (notes.get(id) === taskId && notes.delete(id)) ligne.messages++;
          }
        }
        break;
      case "action.started":
      case "action.finished":
      case "action.reconciled": {
        if (!ligne || run?.role !== "work" || !travail) break;
        const action = Object.hasOwn(state.actions, d.actionId) ? state.actions[d.actionId] : undefined;
        if (action?.request.kind !== "write_file" && action?.request.kind !== "delete_file") break;
        if (e.type === "action.started" || d.status === "uncertain") travail.actionsIncertaines.add(d.actionId);
        else travail.actionsIncertaines.delete(d.actionId);
        if ((e.type === "action.finished" && d.ok === true || d.status === "done") && ligne === travail.dernier) {
          travail.auteur = ligne;
        }
        break;
      }
      case "result.approved":
      case "result.rejected": {
        const auteur = travail?.actionsIncertaines.size === 0 &&
          (travail.auteur ?? (!travail.ambigu && travail.termine ? travail.dernier : undefined));
        const compte = auteur || (travail?.dernier?.tool === "simulation" ? simulationIndeterminee : indetermine);
        if (e.type === "result.approved") compte.approved++;
        else {
          compte.rejected++;
          corrections.add(taskId);
        }
        break;
      }
    }
  }
  indetermine.messages += notes.size + Number(demandeAtlas);

  const lignes = [...groupes.values()];
  return {
    agents: lignes.filter((ligne) => ligne.tool !== "simulation"),
    simulations: lignes.filter((ligne) => ligne.tool === "simulation"),
    indetermine,
    simulationIndeterminee,
  };
}
