// Suivi d'un plan accepté : quoi lancer ensuite, et quoi dire à X. Lecture seule : le moteur décide et écrit.
import type { Contract, Plan, State, Task } from "./types.ts";
import { overlap } from "./plan.ts";
import { normalizeRelative } from "./paths.ts";
import { STATES, TEXTS } from "./texts.ts";

export interface Launch { taskId: string; role: "work" | "review"; retry?: true }
export interface Report { text: string; runs: number; complete: boolean }
/** Ce que seul le moteur sait. */
export interface Live {
  /** Tâches dont le lancement est en préparation. */
  launching: ReadonlySet<string>;
  /** Le second agent doit-il encore vérifier cette version ? */
  needsReview: (t: Task) => boolean;
  /** Des tests du projet attendent la décision de X. */
  needsChecks?: (t: Task) => boolean;
}

/** Nouveaux essais permis sans X, après un échec du travail ou de la relecture. */
export const RETRIES = 1;

const accepted = (t: Task): Contract => t.contracts[(t.acceptedVersion || t.contracts.length) - 1]!;
const over = (t: Task) => t.state === "validated" || t.state === "cancelled";
/** Les réponses entre collègues ne sont ni du travail ni une relecture. */
const runsOf = (s: State, id: string) => Object.values(s.runs).filter((r) => r.taskId === id && r.role !== "reply");

const touches = (a: Contract, b: Contract) => {
  const clean = (c: Contract) => c.scope.map((p) => normalizeRelative(p) ?? p);
  return overlap(clean(a), clean(b));
};

function dependsOn(s: State, from: Task, id: string, seen = new Set<string>()): boolean {
  return accepted(from).dependencies.some((d) => {
    if (d === id) return true;
    if (seen.has(d) || !s.tasks[d]) return false;
    seen.add(d);
    return dependsOn(s, s.tasks[d]!, id, seen);
  });
}

/**
 * Tâche commencée sur les mêmes fichiers, à finir d'abord. Sinon les deux copies partiraient du même point
 * et la seconde ne pourrait plus être enregistrée. Entre deux tâches commencées, la plus ancienne passe.
 */
export function heldBy(s: State, t: Task, launching: ReadonlySet<string>): string | undefined {
  const all = Object.values(s.tasks);
  const begun = (x: Task) => runsOf(s, x.id).some((r) => r.role === "work");
  const mine = begun(t), rank = all.indexOf(t);
  return all.find((o, i) => {
    if (o === t || over(o) || !touches(accepted(t), accepted(o))) return false;
    if (o.activeRun || launching.has(o.id)) return true;
    return begun(o) && (!mine || i < rank) && !dependsOn(s, o, t.id);
  })?.id;
}

/** Relectures lancées pour le travail actuel et la version acceptée. */
function reviewTries(s: State, t: Task) {
  const runs = runsOf(s, t.id);
  const since = runs.slice(runs.findLastIndex((r) => r.role === "work") + 1).filter((r) => r.role === "review" && r.contractVersion === t.acceptedVersion);
  return { count: since.length, stopped: since.at(-1)?.ended?.outcome === "stopped" };
}

/** Ce qu'Atlas peut lancer sans X, dans l'ordre : finir ce qui est commencé, puis le reste. */
export function nextLaunches(s: State, live: Live): Launch[] {
  const reviews: Launch[] = [], retries: Launch[] = [], fresh: Launch[] = [];
  for (const t of Object.values(s.tasks)) {
    if (t.activeRun || live.launching.has(t.id)) continue;
    if (t.state === "to_verify") {
      const tries = reviewTries(s, t);
      if (live.needsReview(t) && !tries.stopped && tries.count <= RETRIES) reviews.push({ taskId: t.id, role: "review", ...(tries.count > 0 ? { retry: true } : {}) });
      continue;
    }
    // X vient de dire ce qui s'est passé : la tâche repart, sauf si son second essai a déjà servi.
    const settled = t.state === "interrupted" && t.reason === TEXTS.resolved && t.failures <= RETRIES;
    const retry = settled || (!t.correctionDemandee && t.failures === RETRIES && (t.state === "failed" || (t.state === "interrupted" && t.reason !== TEXTS.resolved)));
    if (!retry && t.state !== "ready") continue;
    if (accepted(t).dependencies.some((d) => s.tasks[d]?.state !== "validated") || heldBy(s, t, live.launching)) continue;
    (retry ? retries : fresh).push({ taskId: t.id, role: "work", ...(retry ? { retry: true } : {}) });
  }
  return [...reviews, ...retries, ...fresh];
}

// --- Compte rendu -----------------------------------------------------------

const MAX_LINES = 6;
const short = (text: string, max: number) => {
  const one = text.replace(/\s+/g, " ").trim();
  return (one.length > max ? one.slice(0, max).trimEnd() + "…" : one).replace(/\.$/, "");
};
const count = (n: number, one: string, many: string) => `${n} ${n > 1 ? many : one}`;

/** Une ligne par tâche qui n'est pas finie. « urgent » : la suite dépend de X. */
function line(s: State, t: Task, live: Live): { urgent: boolean; text: string } {
  const c = accepted(t);
  const say = (text: string, urgent = true) => ({ urgent, text: `${t.id} (${short(c.objective, 80)}) : ${text}.` });
  if (t.activeRun) {
    const run = s.runs[t.activeRun]!;
    const x = s.exchanges.find((o) => o.runId === run.id && o.next !== "closed" && o.next !== "opener");
    if (x) return x.next === "x" || x.next === "allow" ? say(`${x.from} et ${x.to} attendent ta réponse`) : say(`${x.from} attend la réponse de ${x.to}`, false);
    return say(`${run.agent.name} ${run.role === "review" ? "vérifie" : "travaille"}`, false);
  }
  switch (t.state) {
    case "awaiting_approval": {
      const last = t.evidence.filter((e) => e.kind === "review").at(-1);
      const fresh = last?.ok && last.fingerprint === t.evidence.at(-1)?.fingerprint;
      const untested = new Set(t.evidence.filter((e) => e.ok === null && e.fingerprint === t.evidence.at(-1)?.fingerprint).map((e) => e.detail)).size;
      return say(["à toi de décider", fresh && `${last.by} l'a vérifiée`, untested > 0 && `${count(untested, "critère non testé", "critères non testés")}`].filter(Boolean).join(", "));
    }
    case "to_verify":
      return say(live.needsChecks?.(t) ? "tests du projet à lancer ou à écarter" : !live.needsReview(t) ? "vérification à relancer"
        : reviewTries(s, t).count > 0 ? `${c.reviewer!.name} n'a pas donné d'avis, relance la vérification`
        : `${c.reviewer!.name} doit la vérifier`);
    case "failed":
      return say(`${short(t.reason, 200)}${t.failures > RETRIES ? ", même après un nouvel essai" : ""}. Relance-la ou annule-la`);
    case "ready": {
      const dead = c.dependencies.find((d) => s.tasks[d]?.state === "cancelled");
      if (dead) return say(`ne peut pas partir, car ${dead} est annulée`);
      const waits = c.dependencies.filter((d) => s.tasks[d]?.state !== "validated");
      if (waits.length) return say(`attend ${waits.join(", ")}`, false);
      const held = heldBy(s, t, live.launching);
      if (held) return say(`attend ${held}, qui touche aux mêmes fichiers`, false);
      if (refusedForNow(t)) return say(TEXTS[t.lastRefusal as keyof typeof TEXTS]);
      return say(s.mode === "manual" ? "prête à lancer" : "prête", s.mode === "manual");
    }
    default:
      return say(`${STATES[t.state]}, ${short(t.reason, 200)}`);
  }
}

const refusedForNow = (t: Task) => ["cap", "no_adapter", "protection"].includes(t.lastRefusal ?? "");

function lines(s: State, tasks: Task[], live: Live): string[] {
  const all = tasks.filter((t) => !over(t)).map((t) => line(s, t, live));
  const sorted = [...all.filter((l) => l.urgent), ...all.filter((l) => !l.urgent)].map((l) => "- " + l.text);
  return sorted.length <= MAX_LINES ? sorted : [...sorted.slice(0, MAX_LINES - 1), `- Et ${sorted.length - MAX_LINES + 1} autres tâches.`];
}

/**
 * Bilan d'un plan accepté, ou null s'il n'y a rien de nouveau à dire à X.
 * Atlas parle seulement quand rien n'avance plus sans X. Aucun modèle n'est appelé.
 */
export function report(s: State, plan: Plan, live: Live): Report | null {
  if (plan.decided !== "accepted" || s.paused || plan.report?.complete) return null;
  const tasks = plan.taskIds.map((id) => s.tasks[id]!);
  if (tasks.some((t) => t.activeRun || live.launching.has(t.id))) return null;
  if (s.mode === "auto" && nextLaunches(s, live).some((n) => plan.taskIds.includes(n.taskId) && !refusedForNow(s.tasks[n.taskId]!))) return null;

  const runs = tasks.reduce((n, t) => n + runsOf(s, t.id).filter((r) => r.ended).length, 0);
  const complete = tasks.every(over);
  if (!complete && runs <= (plan.report?.runs ?? 0)) return null;

  const saved = tasks.filter((t) => t.state === "validated").length;
  const dropped = tasks.filter((t) => t.state === "cancelled").length;
  const head = complete
    ? `Plan terminé : ${[saved > 0 && count(saved, "tâche enregistrée dans ton projet", "tâches enregistrées dans ton projet"), dropped > 0 && count(dropped, "tâche annulée", "tâches annulées")].filter(Boolean).join(", ")}.`
    : `Où en est le plan : ${saved} sur ${tasks.length} dans ton projet.`;
  return { text: [head, ...lines(s, tasks, live)].join("\n"), runs, complete };
}

/** Quelques lignes pour qu'Atlas sache où en est le travail, sans relire l'historique. */
export function situation(s: State, live: Live = { launching: new Set(), needsReview: (t) => !!accepted(t).reviewer }): string {
  const tasks = Object.values(s.tasks).filter((t) => t.acceptedVersion > 0);
  if (tasks.length === 0) return "Aucune tâche acceptée.";
  const saved = tasks.filter((t) => t.state === "validated");
  return [
    saved.length > 0 && `Déjà dans le projet : ${saved.slice(-8).map((t) => `${t.id} (${short(accepted(t).objective, 80)})`).join(", ")}.`,
    ...lines(s, tasks, live),
  ].filter(Boolean).join("\n");
}
