import type { AgentRef, Contract, Role } from "./types.ts";
import type { ReplyAs } from "./exchange.ts";
import type { PlannedTask } from "./plan.ts";
import type { CodexModel } from "./codex-models.ts";

/** Un outil prêt à travailler. */
export interface ToolInfo { tool: string; label: string; model?: string }

export interface LaunchContext {
  taskId: string;
  role: Role;
  agent: AgentRef;
  /** Absent pour le rôle « plan ». */
  contract?: Contract;
  workspace: string;
  /** Actions déjà faites pendant les lancements précédents. */
  done: { kind: string; target: string }[];
  comments: string[];
  /** Consigne courte prête à envoyer, pour les rôles « work » et « review ». */
  briefing?: string;
  /** Session à continuer, si l'outil en avait donné une. */
  session?: string;
  /** Résultats des tâches dont celle-ci dépend. */
  handoffs?: { taskId: string; objective: string; summary: string; files: string[] }[];
  /** Outils qu'Atlas peut choisir, pour le rôle « plan ». */
  tools?: ToolInfo[];
  /** Plan affiché et pas encore décidé, avec les modifications de X, pour le rôle « plan ». */
  openPlan?: PlannedTask[];
  /** Derniers messages, quand Atlas ne peut pas continuer sa conversation. */
  history?: string[];
  /** État des tâches acceptées, pour qu'Atlas réponde à « où ça en est ? ». */
  situation?: string;
  /** Raison pour laquelle le plan précédent d'Atlas a été refusé par Relay. */
  planProblem?: string;
  /** Mission du rôle et mémoire du projet, pour le rôle « plan ». Déjà dans « briefing » pour les autres. */
  notes?: string;
  /** Identifiants que les actions proposées par Atlas peuvent utiliser. */
  targets?: string;
  /** Demande de X, pour le rôle « plan ». */
  request?: string;
  /** Collègues à consulter, agents à qui confier la suite, et réponses encore permises. */
  colleagues?: { name: string; mission?: string }[];
  successors?: string[];
  talksLeft?: number;
  /** Pour le rôle « reply » : ce qui est attendu, et entre qui. */
  replyTo?: { as: ReplyAs; from: string; to: string };
  /** Changements à relire, pour le rôle « review ». */
  diff?: string;
}

/**
 * Lien avec un outil. Le programme parle en lignes JSON :
 *   agent vers moteur : message, delta, activity, session, request, finished, usage, quota,
 *                       propose_contract, plan, intent, verdict, exchange, reply, noted, done, failed
 *   moteur vers agent : start, answer, exchange_answer, note
 * Le moteur envoie « start » seulement après avoir noté le programme dans le journal.
 */
export interface Adapter {
  command(): { file: string; args: string[] };
  /** Variables de X nécessaires à l'outil, par exemple pour retrouver sa connexion. */
  env?: Record<string, string>;
  /** Données propres à l'outil, ajoutées au message « start ». */
  extra(ctx: LaunchContext): Record<string, unknown>;
  models?(): Promise<CodexModel[] | null>;
  /** Essaie réellement la protection. En cas de doute, « ok » est faux et « detail » dit pourquoi, pour X. */
  probeProtection(workspace: string): Promise<{ ok: boolean; detail: string }>;
}
