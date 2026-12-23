import type { EntreeMemoire } from "./memory.ts";

import type { CommandProof } from "./evidence.ts";

export type TaskState =
  | "draft" | "ready" | "running" | "to_verify" | "awaiting_approval" | "validated"
  | "blocked" | "paused" | "interrupted" | "uncertain" | "failed" | "cancelled";

export type Mode = "manual" | "auto";
/** plan : Atlas lit le projet et propose un plan. Il n'agit jamais. */
export type Role = "work" | "review" | "plan";
export type Right = "write" | "test" | "commit";
export type Level = "small" | "normal" | "risky";
export type Protection = "standard" | "isolated";

export interface Actor { kind: "user" | "atlas" | "agent" | "engine"; name: string }
export interface AgentRef { name: string; tool: string; model?: string }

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
  /** Vide pour Atlas, qui ne travaille pas sur une tâche. */
  startedAt: string;
  lastEventAt: string;
  pid?: number;
  ended?: { outcome: string; workMs: number; workMsIsMinimum: boolean };
}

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
  /** Souvenirs proposés par les agents, en attente de X. */
  memory: EntreeMemoire[];
  atlasRun?: string;
  atlasSession?: { id: string; tool: string };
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
