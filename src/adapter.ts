import type { AgentRef, Contract, Role } from "./types.ts";

export interface LaunchContext {
  taskId: string;
  role: Role;
  agent: AgentRef;
  contract: Contract;
  workspace: string;
  /** Actions déjà faites pendant les lancements précédents. */
  done: { kind: string; target: string }[];
  comments: string[];
}

/**
 * Lien avec un outil. Le programme parle en lignes JSON :
 *   agent vers moteur : message, request, finished, usage, propose_contract, verdict, done, failed
 *   moteur vers agent : start, answer
 * Le moteur envoie « start » seulement après avoir noté le programme dans le journal.
 */
export interface Adapter {
  command(): { file: string; args: string[] };
  /** Données propres à l'outil, ajoutées au message « start ». */
  extra(ctx: LaunchContext): Record<string, unknown>;
  /** Essaie réellement la protection. En cas de doute, répondre false. */
  probeProtection(workspace: string): Promise<boolean>;
}
