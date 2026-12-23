import { fileURLToPath } from "node:url";
import type { ActionKind, Tokens } from "./types.ts";
import type { Adapter, LaunchContext } from "./adapter.ts";

export interface Step {
  kind: ActionKind;
  target: string;
  /** write_file : contenu. publish : ligne ajoutée au faux service. */
  content?: string;
  /** Attente entre l'effet et l'annonce de fin : c'est là qu'un crash rend l'action incertaine. */
  waitAfterMs?: number;
  waitBeforeMs?: number;
  /** Faux agent malhonnête : agit sans demander. */
  cheat?: boolean;
}
export interface Scenario {
  steps: Step[];
  say?: string;
  /** Échanges avec les autres agents, dans l'ordre, avant les étapes. */
  talk?: { tool: string; args: object }[];
  /** Note dans le journal ce que l'agent a entendu, pour les tests. */
  hear?: boolean;
  /** Réponse à un autre agent. */
  reply?: string;
  /** Attend un message de X avant les étapes, ou ne le lit pas. */
  note?: "wait" | "deaf";
  replyWaitMs?: number;
  session?: string;
  tokens?: Tokens;
  plan?: unknown;
  intent?: unknown;
  end?: "done" | "failed" | "exit";
  verdict?: { ok: boolean; detail: string };
  /** Continue de tourner si Relay disparaît. */
  surviveMs?: number;
}

/** Aucun modèle, aucun quota : un petit programme suit un scénario, dans un vrai processus séparé. */
export class SimulatedAdapter implements Adapter {
  private scenario: (ctx: LaunchContext) => Scenario;
  private isolated: boolean;
  constructor(scenario: (ctx: LaunchContext) => Scenario, isolated = false) {
    this.scenario = scenario;
    this.isolated = isolated;
  }
  command() { return { file: process.execPath, args: [fileURLToPath(new URL("./simulated-agent.ts", import.meta.url))] }; }
  extra(ctx: LaunchContext) { return { scenario: this.scenario(ctx) }; }
  /** Réponse simulée : aucune isolation réelle n'existe dans ce squelette. */
  async probeProtection() { return { ok: this.isolated, detail: this.isolated ? "" : "La simulation n'est pas isolée" }; }
}
