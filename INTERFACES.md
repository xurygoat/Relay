# Interfaces de relay-base

Seul le fil « Développer le squelette de Relay » écrit dans ce dossier. Les autres travaillent dans une copie, puis donnent leurs fichiers et leurs tests. Version du 23 décembre 2026.

## Règles communes
- Node 22.18+, TypeScript sans compilation : pas d'`enum`, pas de propriétés dans les constructeurs, imports en `.ts`. Aucune dépendance à l'exécution.
- `npx tsc --noEmit` et `node --test test/*.test.ts` doivent passer. Windows d'abord : pas de shell, chemins et fins de ligne CRLF compris.
- Le moteur (`engine.ts`) est la seule autorité. Rien d'autre ne change un état. L'état est recalculé depuis le journal (`state.ts`) : tout nouvel événement doit y être ajouté, et une nouvelle donnée doit survivre à une réouverture.
- Un agent ne peut ni accepter, ni augmenter ses droits. `ATLAS` n'a pas les pouvoirs de `USER`.
- Pas de terminal ni de commande pour les agents dans cette version. Droits d'un contrat : `write` seulement.
- Tests sans quota : agent simulé (`simulated.ts`) ou faux modèle (`test/fake-model.ts`).

## Déroulement
1. X écrit : `engine.askAtlas(USER, texte, agent, tools)` lance le rôle `plan` sur une copie en lecture.
2. L'agent répond par `message`, et s'il a un plan, par `plan` (JSON libre). `toContracts()` le transforme, puis l'événement `plan.proposed` crée des tâches en brouillon.
3. `acceptPlan(USER)`, puis `launch(acteur, tâche, "work" | "review")`. Le moteur contrôle états, dépendances, plafond, mode et pause.
4. Fin de l'agent : `to_verify`, puis `awaiting_approval`. X approuve (`approve`, écrit dans le projet) ou refuse (`reject`, avec un commentaire repris dans `ctx.comments`).
5. En mode `auto`, `engine.runReady()` lance ce qui est prêt, 2 agents au maximum. `app.ts` l'appelle après chaque événement utile.

## Plan d'Atlas
Fichiers : `src/plan.ts`, `src/prompts-plan.ts`, `test/plan.test.ts`.
- `planSystem(ctx)` et `planUser(ctx)` : `ctx.request`, `ctx.tools` (outils installés), `ctx.session` (suite de la conversation), `ctx.openPlan`, `ctx.planProblem`, `ctx.situation`, `ctx.history` (derniers messages quand la conversation ne peut pas continuer, par exemple après un changement d'outil).
- `toContracts(plan, atlas, offset, tools)` renvoie `{ summary, tasks: [{ taskId: "T" + (offset + n), contract }] }` ou lance `Refused("incomplete", raison en français)`. Atlas choisit l'outil par tâche parmi `tools` ; les droits sont fixés par ce code, jamais par Atlas.
- Ne pas changer la signature. `plan` est la donnée non fiable d'un modèle.

## Suivi des tâches
Fichiers : `src/follow.ts` (lecture seule : quoi lancer, quoi dire), `src/briefing.ts` (consigne remise à l'agent), `test/follow.test.ts`.
- Le code décide de la suite, pas un modèle : le suivi ne consomme aucun quota.
- `runReady()` lance d'abord les vérifications, puis les corrections, puis le reste. Un seul nouvel essai chacun.
- Une tâche commencée retient les autres sur les mêmes fichiers (refus `overlap`) jusqu'à ce que X l'approuve ou l'annule.
- Un vérificateur nommé est obligatoire et différent de l'agent.
- Une correction part dans une nouvelle conversation, avec `ctx.briefing`. `ctx.session` n'est donnée qu'après une pause ou une coupure.
- `reportPlans()` écrit `atlas.report` quand un plan n'avance plus sans X. `ctx.situation` donne cet état à Atlas quand X lui écrit.

## Codex
Fichiers : `src/codex.ts`, `src/codex-agent.ts`, `test/codex.test.ts`. Modèle à suivre : `claude.ts` et `claude-agent.ts`.
- `class CodexAdapter implements Adapter` (`adapter.ts`), `findCodex()`, `codexLoggedIn(exe)`. Nom de l'outil : `"codex"`.
- `codex-agent.ts` est un programme séparé qui parle en lignes JSON sur stdin et stdout. Il se ferme, avec Codex, quand stdin se ferme.
- Moteur vers agent : `{t:"start", ...LaunchContext, ...extra()}`, `{t:"answer", id, allow, reason?}`.
- Agent vers moteur :
  - `{t:"message", text}` message complet ; `{t:"delta", text}` texte en direct ; `{t:"activity", text}` « Lit src/a.txt »
  - `{t:"session", session}` pour `ctx.session` ; `{t:"usage", tokens:{input,output,cacheRead,cacheWrite}}`
  - `{t:"quota", windows:[{name:"5 heures", usedPercent, resetsAt: ISO}]}`
  - `{t:"request", id, action:{kind:"write_file"|"delete_file", target, sha256?, preview?}}`, puis attendre `answer` ; `{t:"finished", id, ok, detail}` seulement après un accord, une fois l'effet connu
  - `{t:"plan", plan}` rôle plan ; `{t:"verdict", ok, detail}` rôle review ; enfin `{t:"done", detail}` ou `{t:"failed", detail}`
- Une demande par fichier. `sha256` est l'empreinte du contenu attendu : sans elle, une écriture coupée devient incertaine. Tout message inconnu, ou un `finished` sans accord, arrête l'agent.
- Rôles `plan` et `review` : lecture seule. Une demande d'action y est une faute. Consignes : `systemPrompt(ctx)`, `userPrompt(ctx)` et `lastJson(texte)` dans `prompts.ts`.
- `probeProtection()` renvoie `true` seulement si l'isolation a été réellement essayée.
