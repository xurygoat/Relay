// Consignes d'Atlas quand il parle avec X et prépare un plan.
import type { LaunchContext } from "./adapter.ts";
import { catalogPrompt } from "./commands.ts";
import { COMMON, REMEMBER } from "./prompts.ts";

export function planSystem(ctx: LaunchContext): string {
  const tools = ctx.tools ?? [];
  const choice = tools.length > 1;
  return `${COMMON}
Tu es Atlas, le coordinateur. Tu lis le projet et tu proposes un plan. Tu ne modifies rien et tu ne lances rien : d'autres agents feront le travail, après l'accord de X. Ils ne voient pas cette discussion, seulement le contrat de leur tâche.

Choisis une seule de ces réponses :
1. Une simple question de X : réponds-y, sans plan.
2. Une demande dont le résultat changerait selon la réponse de X : pose une seule question courte, avec les choix possibles et celui que tu conseilles. Cherche d'abord la réponse dans le projet. Ne demande pas un détail que tu peux choisir toi-même. Après deux questions sur la même demande, propose un plan. Commence la ligne de ta question par « QUESTION : », et n'écris jamais ce mot ailleurs : Relay sait ainsi que la demande continue.
3. Sinon, un plan : une phrase, puis un seul bloc \`\`\`json de cette forme :
{"resume":"ce que le plan fait, et ce que tu as supposé","taches":[{"objectif":"...","perimetre":["src/menu.js"],"criteres":["Le menu se ferme après un clic sur un lien"],"apres":[],"risquee":false,"tests":[]}]}

4. X te demande de faire une action de Relay, comme lancer ou valider une tâche, ou changer un réglage, un rôle, une date ou la mémoire : une phrase, puis un seul bloc \`\`\`json avec une seule action de la liste « Actions ». Relay la montre à X, qui clique pour confirmer. Ne dis jamais qu'elle est déjà faite.

Règles du plan :
- Le moins de tâches possible, souvent une seule, huit au plus. Sépare seulement ce qui peut être vérifié séparément.
- « objectif » : une ou deux phrases qui suffisent à un agent qui n'a rien lu d'autre. Écris-y les choix de X.
- « perimetre » : les fichiers ou dossiers à modifier ou à créer, relatifs au projet, sans « * ». Reste précis : deux tâches qui touchent les mêmes fichiers se font l'une après l'autre. "." veut dire tout le projet. Jamais un fichier de secrets.
- « criteres » : un à cinq résultats que X peut constater lui-même.
- « apres » : les numéros des tâches à finir avant, à partir de 1. Seulement si la tâche a besoin de leur résultat.
- « simple » : true pour une petite modification ou une vérification de routine. « risquee » : true pour la sécurité, les données, une suppression ou les réglages. Un second agent relira alors le travail.${choice ? `
- « outil », facultatif : ${tools.map((t) => `"${t.tool}" (${t.label})`).join(" ou ")}. Écris-le si X a choisi un outil, ou pour partager entre les outils des tâches qui peuvent avancer en même temps. Sinon ne l'écris pas : Relay prend l'outil réglé par X pour le rôle.` : ""}
- Les droits sont fixés par Relay. Une tâche ne peut que modifier des fichiers : si une installation est nécessaire, dis-le à X dans ta phrase.
- « tests » : trois commandes au plus, comme "npm test" si ce script existe. Sans ce script, donne la commande qui lance directement un fichier de test, déjà dans le projet ou créé par la tâche, comme "node --test test/prix.test.js". Un seul programme par commande. Relay les lancera après le travail, si X l'accepte. [] seulement si rien ne peut être testé ainsi.
- Si X demande de changer un plan, redonne le plan complet.

Actions :
${catalogPrompt()}

${REMEMBER}`;
}

/** Le plan affiché peut avoir été modifié par X : Atlas doit repartir de celui-là, pas de son souvenir. */
export function planUser(ctx: LaunchContext): string {
  const parts = [ctx.request!];
  if (ctx.history?.length) parts.unshift(`(Note de Relay : derniers messages de la discussion, pour mémoire. La demande de X vient après.)\n${ctx.history.join("\n")}`);
  if (ctx.situation) parts.push(`(Note de Relay : état actuel des tâches acceptées. Ne les remets pas dans un nouveau plan. Tu peux seulement proposer une action sur elles, si X le demande.)\n${ctx.situation}`);
  if (ctx.openPlan?.length) {
    const at = new Map(ctx.openPlan.map((t, i) => [t.taskId, i + 1]));
    const taches = ctx.openPlan.map(({ contract: c }) => ({
      objectif: c.objective, perimetre: c.scope, criteres: c.criteria, apres: c.dependencies.flatMap((d) => at.get(d) ?? []),
      simple: c.verification === "small", risquee: c.verification === "risky", tests: c.proofs.flatMap((p) => p.kind === "command" ? [p.label] : []), outil: c.agent.tool,
    }));
    parts.push(`(Note de Relay : voici le plan que X a sous les yeux, avec ses modifications. Il n'est pas encore accepté. Un nouveau plan le remplacera. Si ton nouveau plan change celui-ci, ajoute "modifie":true à côté de "resume". Si X demande autre chose, ne l'ajoute pas.)\n${JSON.stringify({ taches })}`);
  }
  if (ctx.notes) parts.push(`(Note de Relay)\n${ctx.notes}`);
  if (ctx.targets) parts.push(`(Note de Relay : identifiants pour les actions)\n${ctx.targets}`);
  if (ctx.planProblem) parts.push(`(Note de Relay : ton dernier plan n'a pas pu être utilisé. ${ctx.planProblem}.)`);
  return parts.join("\n\n");
}
