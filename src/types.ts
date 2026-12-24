import type { EntreeMemoire } from "./memory.ts";

import type { CommandProof } from "./evidence.ts";

export type TaskState =
  | "draft" | "ready" | "running" | "to_verify" | "awaiting_approval" | "validated"
  | "blocked" | "paused" | "interrupted" | "uncertain" | "failed" | "cancelled";

export type Mode = "manual" | "auto";
/** plan : Atlas lit le projet et propose un plan. Il n'agit jamais. reply : un agent répond à un autre, en lecture seule. */
export type Role = "work" | "review" | "plan" | "reply";
export type Right = "write" | "test" | "commit";
export type Level = "small" | "normal" | "risky";
export type Protection = "standard" | "isolated";

export interface Actor { kind: "user" | "atlas" | "agent" | "engine"; name: string }
export type Effort = "low" | "medium" | "high";
export interface AgentRef {
  name: string;
  tool: string;
  model?: string;
  effort?: Effort;
  routingReason?: string;
  automatic?: true;
  teamRoleId?: string;
}

/** Donnés par l'outil, dans ses propres catégories. */
export interface Tokens { input: number; output: number; cacheRead: number; cacheWrite: number }
export interface Quota { windows: { name: string; usedPercent: number; resetsAt: string }[]; at: string }

export interface Plan { id: string; request: string; summary: string; taskIds: string[]; decided?: "accepted" | "refused"; report?: { text: string; runs: number; complete: boolean } }
export interface FileChange { path: string; before: string | null; after: string | null }

/** "manual" ne peut pas être vérifiée par le moteur : elle reste affichée « non testé ». */
export type Proof =
  | CommandProof
  | { kind: "file_contains"; path: string; text: string }
  | { kind: "manual"; description: string };

export interface Contract {
  objective: string;
  /** Fichiers ou dossiers modifiables, relatifs au projet. */
  scope: string[];
  rights: Right[];
  criteria: string[];
  proofs: Proof[];
  agent: AgentRef;
  /** Second agent, obligatoire si la tâche est risquée. */
  reviewer?: AgentRef;
  verification: Level;
  dependencies: string[];
  protection: Protection;
}

export const ACTION_KINDS = [
  "read_file", "write_file", "delete_file", "run_check", "commit",
  "merge", "publish", "install", "use_secret", "spend", "change_rights",
] as const;
export type ActionKind = (typeof ACTION_KINDS)[number];

export interface ActionRequest {
  kind: ActionKind;
  /** Chemin, commande ou destination, selon le type. */
  target: string;
  /** Empreinte attendue après une écriture : elle sert de preuve après un crash. */
  sha256?: string;
  /** Aperçu lisible de la modification, pour décider. */
  preview?: string;
}

export type ActionStatus =
  | "waiting" | "denied" | "started" | "done" | "failed" | "not_done" | "uncertain" | "expired";

export interface Action {
  id: string;
  runId: string;
  taskId: string;
  request: ActionRequest;
  status: ActionStatus;
  reason: string;
  /** Empreinte du fichier avant l'action, null s'il n'existait pas. */
  before?: string | null;
}

export interface Run {
  id: string;
  taskId: string;
  role: Role;
  agent: AgentRef;
  contractVersion: number;
  protectionVerified: boolean;
  /** Pourquoi l'isolation n'est pas vérifiée. Absent des anciens journaux. */
  protectionDetail?: string;
  /** Vide pour Atlas, qui ne travaille pas sur une tâche. */
  startedAt: string;
  lastEventAt: string;
  pid?: number;
  /** Relecture dont le débat a donné raison à l'auteur : son avis favorable ne suffit plus. */
  contested?: boolean;
  /** Messages de X donnés dans la consigne de départ. */
  notes?: string[];
  /** Pour le rôle « reply ». */
  exchangeId?: string;
  ended?: { outcome: string; workMs: number; workMsIsMinimum: boolean };
}

/** Échange entre deux agents pendant une tâche. Un accord entre agents ne vaut jamais celui de X. */
export interface Exchange {
  id: string;
  taskId: string;
  /** Exécution de l'agent qui a ouvert l'échange. */
  runId: string;
  kind: "question" | "debate";
  from: string;
  to: string;
  text: string;
  /** Proposition de départ, pour un débat. */
  position?: string;
  turns: { by: string; text: string; accord?: boolean }[];
  /** Qui doit parler. « allow » : X accepte d'abord le lancement du collègue. */
  next: "allow" | "colleague" | "opener" | "arbiter" | "x" | "closed";
  /** X a laissé le collègue répondre. */
  allowed?: boolean;
  /** Pourquoi X doit choisir. */
  reason?: string;
  outcome?: "answered" | "agreed" | "conceded" | "atlas" | "x" | "stopped" | "failed" | "cut";
  /** Avis retenu à la fin d'un débat. */
  winner?: "opener" | "colleague";
  result?: string;
}

/** Un agent propose de confier la suite. Rien ne change sans un clic de X. */
/** « id » est celui de l'exécution qui l'a proposée. */
export interface Handover { id: string; from: string; to: string; text: string; status: "proposed" | "accepted" | "refused" }

export interface Evidence {
  by: string;
  kind: "check" | "review";
  /** null : non testé. */
  ok: boolean | null;
  detail: string;
  fingerprint: string;
  contractVersion: number;
  /** Place de la preuve dans le contrat. Absente des anciens journaux. */
  proofIndex?: number;
  at?: string;
  /** X a choisi de décider sans lancer ce test. */
  skipped?: boolean;
}

export interface Task {
  id: string;
  state: TaskState;
  reason: string;
  /** Toutes les versions, l'index 0 étant la version 1. */
  contracts: Contract[];
  /** 0 tant que X n'a rien accepté. */
  acceptedVersion: number;
  evidence: Evidence[];
  comments: string[];
  /** Messages de X que l'agent n'a pas encore reçus, dans l'ordre. */
  unread?: { id: string; text: string }[];
  activeRun?: string;
  /** Test du projet commencé et pas encore fini. */
  checking?: string;
  failures: number;
  lastRefusal?: string;
  approvedFingerprint?: string;
  /** Session de l'outil, par rôle, pour continuer la même conversation. */
  sessions: Partial<Record<Role, string>>;
  /** Fichiers écrits dans le projet de X. « done » manque si l'écriture a été coupée. */
  applied?: { files: FileChange[]; done?: boolean };
  undone?: boolean;
  handover?: Handover;
  /** Après un débat avec le vérificateur, seuls les avis donnés à partir de ce rang comptent. */
  reviewFrom?: number;
  /** Commit local créé par X pour cette tâche. Annuler la tâche ne l'efface pas. */
  commit?: { id: string; branch: string };
}

export interface State {
  projectDir: string;
  mode: Mode;
  paused: boolean;
  cap: { launches: number; workMs: number };
  tasks: Record<string, Task>;
  runs: Record<string, Run>;
  actions: Record<string, Action>;
  /** Tokens par exécution, seulement si l'outil les donne. */
  tokens: Record<string, Tokens>;
  quotas: Record<string, Quota>;
  plans: Plan[];
  exchanges: Exchange[];
  /** Réponses de collègues permises par tâche. */
  exchangeCap: number;
  /** Souvenirs proposés par les agents, en attente de X. */
  memory: EntreeMemoire[];
  atlasRun?: string;
  atlasSession?: { id: string; tool: string; model?: string; effort?: Effort; automatic?: true };
}

/** Un changement d'état voyage dans le même enregistrement que sa cause : il n'y a pas d'entre-deux. */
export interface StateChange { taskId: string; to: TaskState; reason: string }

export interface EventRecord {
  seq: number;
  time: string;
  type: string;
  actor: Actor;
  data: Record<string, any>;
  change?: StateChange;
  prev: string;
  sum: string;
}

export class Refused extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "Refused";
    this.code = code;
  }
}
