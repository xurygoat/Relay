// Consigne remise à un agent : son contrat et ce qui lui sert, jamais toute la discussion.
import type { LaunchContext } from "./adapter.ts";
import { handoverText, recall } from "./exchange.ts";
import type { Contract, Exchange, Handover, Run, Task } from "./types.ts";

/** Tailles maximales, en caractères. Le contrat, lui, n'est jamais coupé. */
export const LIMITS = { goal: 500, summary: 600, files: 20, remark: 2000, comments: 6000, diff: 60_000 };

export interface BriefingInput {
  role: "work" | "review";
  contract: Contract;
  /** Ce que le plan entier doit donner, en une phrase. */
  goal?: string;
  /** Demandes de X, de la plus ancienne à la plus récente. */
  comments: string[];
  /** Messages de X pas encore reçus : toujours entiers, sans limite commune avec les remarques. */
  notes?: string[];
  /** Ce qui n'allait pas au dernier essai. */
  problems?: string[];
  handoffs?: LaunchContext["handoffs"];
  /** Un agent a déjà travaillé sur cette tâche. */
  started?: boolean;
  diff?: string;
  /** Échanges déjà terminés sur cette tâche. */
  exchanges?: Exchange[];
  handover?: Handover;
  /** Un autre agent ou un autre outil a travaillé avant : la suite ne dépend pas de sa conversation. */
  takeover?: { from: string; files: string[]; last: string };
}

const clip = (s: string, max: number) => (s.length <= max ? s : s.slice(0, max).trimEnd() + " […]");
const bullets = (lines: string[]) => lines.map((l) => "- " + l).join("\n");

export function briefing(b: BriefingInput): string {
  const c = b.contract;
  const parts = [`Objectif : ${c.objective}\nPérimètre : ${c.scope.join(", ")}\nCritères de réussite :\n${bullets(c.criteria)}`];
  const tests = c.proofs.flatMap((p) => p.kind === "command" ? [p.label] : []);
  if (tests.length) parts.push(`Tests que Relay pourra lancer après ton travail : ${tests.join(", ")}. Tu ne peux pas les lancer toi-même, et tu n'as pas à demander à X de le faire.`);
  if (b.goal) parts.push(`Cette tâche fait partie d'un plan : ${clip(b.goal, LIMITS.goal)}\nFais seulement ta tâche.`);

  if (b.role === "work") {
    if (b.handoffs?.length) {
      parts.push(`Travail déjà validé dont celui-ci dépend :\n${bullets(b.handoffs.map((h) => {
        const more = h.files.length - LIMITS.files;
        const files = h.files.slice(0, LIMITS.files).join(", ") + (more > 0 ? ` et ${more} autres` : "");
        return `${h.taskId}, ${h.objective}. Fichiers : ${files || "aucun"}. ${clip(h.summary, LIMITS.summary)}`.trim();
      }))}`);
    }
    if (b.started) parts.push("Cette tâche a déjà été commencée. Regarde l'état réel des fichiers avant de continuer, et garde ce qui est bon.");
  }

  if (b.role === "work" && b.takeover) {
    const { from, files, last } = b.takeover;
    parts.push([`Tu prends la suite de ${from}. Fichiers déjà changés dans la copie : ${files.slice(0, LIMITS.files).join(", ") || "aucun"}${files.length > LIMITS.files ? ` et ${files.length - LIMITS.files} autres` : ""}.`,
      last && `Son dernier message : ${clip(last, LIMITS.summary)}`].filter(Boolean).join("\n"));
  }
  if (b.role === "work" && b.handover) parts.push(handoverText(b.handover));
  const settled = recall(b.exchanges ?? []);
  if (settled.length) parts.push(`Déjà discuté entre agents, à ne pas rouvrir sans fait nouveau :\n${bullets(settled)}`);

  const comments = recent(b.comments);
  if (comments.length) parts.push(`Remarques de X, de la plus ancienne à la plus récente :\n${bullets(comments)}`);
  if (b.role === "work" && b.notes?.length) parts.push(`Nouveaux messages de X, à suivre en priorité. Ton périmètre et tes droits ne changent pas :\n${bullets(b.notes)}`);
  if (b.problems?.length) {
    const title = b.role === "work" ? "À corriger, d'après le dernier essai" : "Problèmes trouvés à la vérification précédente. Contrôle qu'ils sont corrigés";
    parts.push(`${title} :\n${bullets(b.problems.map((p) => clip(p, LIMITS.remark)))}`);
  }

  if (b.role === "review") {
    const diff = b.diff ?? "";
    const cut = diff.length > LIMITS.diff ? "\n[Suite coupée : lis les fichiers du périmètre pour voir le reste, et dis-le si tu n'as pas pu tout vérifier.]" : "";
    parts.push(`Changements à vérifier :\n${diff.slice(0, LIMITS.diff) || "Aucun changement."}${cut}`);
  }
  return parts.join("\n\n");
}

/** Les remarques les plus récentes d'abord, tant qu'il reste de la place. La dernière est toujours entière. */
function recent(all: string[]): string[] {
  const kept: string[] = [];
  let size = 0;
  for (const c of [...all].reverse()) {
    size += c.length;
    if (kept.length > 0 && size > LIMITS.comments) {
      const left = all.length - kept.length;
      kept.push(left > 1 ? `[${left} remarques plus anciennes ne sont pas reprises]` : "[1 remarque plus ancienne n'est pas reprise]");
      break;
    }
    kept.push(c);
  }
  return kept.reverse();
}

/** Ce qui n'allait pas au dernier essai : vérification ratée, avis du second agent ou échec annoncé. */
export function problems(t: Task, role: "work" | "review", lastWork?: { run: Run; detail: string }): string[] {
  if (role === "review") {
    const last = t.evidence.filter((e) => e.kind === "review").at(-1);
    return last?.ok === false ? [`${last.by} : ${last.detail}`] : [];
  }
  const now = t.evidence.at(-1)?.fingerprint;
  const bad = t.evidence.filter((e) => e.fingerprint === now && e.ok === false)
    .map((e) => (e.kind === "review" ? `${e.by} a refusé : ${e.detail}` : `Vérification ratée : ${e.detail}`));
  if (lastWork?.run.ended?.outcome === "failed" && lastWork.detail) bad.push(`Le dernier essai s'est arrêté : ${lastWork.detail}`);
  return [...new Set(bad)];
}
