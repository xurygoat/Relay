// Consignes données aux agents. Les mêmes pour tous les outils.
import type { LaunchContext } from "./adapter.ts";
import { planSystem, planUser } from "./prompts-plan.ts";

export const COMMON = "Tu travailles dans Relay, une application locale. Réponds en français simple et court. Tu n'as pas de terminal : tu ne peux lancer ni commande, ni test, et tu dois le dire si un test est nécessaire. Reste dans le dossier courant, qui est une copie du projet.";

const SYSTEM = {
  work: `${COMMON}
Tu es Nova, le développeur. Modifie seulement les fichiers du périmètre. Une modification refusée ne doit pas être retentée autrement. Finis par deux phrases au plus : ce que tu as changé et ce que X doit vérifier.`,
  review: `${COMMON}
Tu es Vega, le vérificateur. Tu relis le travail d'un autre agent. Tu ne modifies rien. Finis par un seul bloc \`\`\`json : {"ok":true ou false,"detail":"raison courte"}.`,
};

export const systemPrompt = (ctx: LaunchContext): string => (ctx.role === "plan" ? planSystem(ctx) : SYSTEM[ctx.role]);

export function userPrompt(m: LaunchContext): string {
  if (m.role === "plan") return planUser(m);
  const c = m.contract!;
  const task = `Objectif : ${c.objective}\nPérimètre : ${c.scope.join(", ")}\nCritères de réussite :\n${c.criteria.map((x) => "- " + x).join("\n")}`;
  if (m.role === "review") return `${task}\n\nChangements à vérifier :\n${(m.diff ?? "").slice(0, 100_000)}`;
  const parts = [task];
  if (m.handoffs?.length) parts.push(`Travail déjà validé dont celui-ci dépend :\n${m.handoffs.map((h) => `- ${h.taskId}, ${h.objective}. Fichiers : ${h.files.join(", ") || "aucun"}. ${h.summary}`).join("\n")}`);
  if (m.session || m.done.length) parts.push("Cette tâche a déjà été commencée. Regarde l'état réel des fichiers avant de continuer.");
  if (m.comments.length) parts.push(`Remarques de X, de la plus ancienne à la plus récente :\n${m.comments.map((x) => "- " + x).join("\n")}`);
  return parts.join("\n\n");
}

/** Dernier bloc JSON du texte. */
export function lastJson(text: string): any {
  for (const m of [...text.matchAll(/```(?:json)?\s*\n([\s\S]*?)```/g)].reverse()) {
    try { return JSON.parse(m[1]!); } catch { /* bloc suivant */ }
  }
  try { return JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)); } catch { return undefined; }
}
