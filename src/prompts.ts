// Consignes données aux agents. Les mêmes pour tous les outils.
import type { LaunchContext } from "./adapter.ts";
import { briefing } from "./briefing.ts";
import { planSystem, planUser } from "./prompts-plan.ts";

export const COMMON = "Tu travailles dans Relay, une application locale. Réponds en français simple et court. Tu n'as pas de terminal : tu ne peux lancer ni commande, ni test, et tu dois le dire si un test est nécessaire. Reste dans le dossier courant, qui est une copie du projet.";

export const REMEMBER = "Si tu apprends une chose durable, utile aux prochaines tâches de ce projet, ajoute une ligne « MEMOIRE fait : … » ou, si X a tranché, « MEMOIRE décision : … ». C'est rare. X accepte ou refuse.";

const SYSTEM = {
  work: `${COMMON}
Tu es Nova, le développeur. Modifie seulement les fichiers du périmètre. Une modification refusée ne doit pas être retentée autrement. Finis par deux phrases au plus : ce que tu as changé et ce que X doit vérifier.
${REMEMBER}`,
  review: `${COMMON}
Tu es Vega, le vérificateur. Tu relis le travail d'un autre agent. Tu ne modifies rien. Finis par un seul bloc \`\`\`json : {"ok":true ou false,"detail":"raison courte"}.`,
};

export const systemPrompt = (ctx: LaunchContext): string => (ctx.role === "plan" ? planSystem(ctx) : SYSTEM[ctx.role]);

export function userPrompt(m: LaunchContext): string {
  if (m.role === "plan") return planUser(m);
  return m.briefing ?? briefing({
    role: m.role, contract: m.contract!, comments: m.comments, started: !!m.session || m.done.length > 0,
    ...(m.handoffs ? { handoffs: m.handoffs } : {}), ...(m.diff !== undefined ? { diff: m.diff } : {}),
  });
}

/** Dernier bloc JSON du texte. */
export function lastJson(text: string): any {
  for (const m of [...text.matchAll(/```(?:json)?\s*\n([\s\S]*?)```/g)].reverse()) {
    try { return JSON.parse(m[1]!); } catch { /* bloc suivant */ }
  }
  try { return JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)); } catch { return undefined; }
}
