# Interfaces de relay-base

Règles à suivre pour ajouter un module à Relay.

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
- `probeProtection()` renvoie `{ ok, detail }`. `ok` est vrai seulement si l'isolation a été réellement essayée, et `detail` dit à X ce qui manque.
- Un contrat peut contenir des preuves « command » (`checks.ts`) : Relay les lance dans une copie jetable (`checksDir`). `probeCheckIsolation()` essaie d'abord l'isolation (`isolated-launch.ts`) et rend un lanceur seulement si elle est prouvée. En automatique, rien ne part sans cette preuve. En manuel, X clique toujours, et sans preuve il doit encore accepter de se passer de l'isolation (`checksWithoutIsolation`). Un contrat `isolated` ne lance rien sans preuve. L'événement `check.isolation` garde le résultat et sa raison.

## Modules et onglets

- Un écran est un module `ui/<nom>.js` avec `monter(boite, actions)`, branché dans `ui/panneaux.js`, et servi par la liste `SCREENS` de `src/server.ts`. Les noms de fonctions exportées ne changent pas.
- Toutes les actions passent par `App.act`. Celles qui changent quelque chose appellent le moteur avec `USER`, sauf l'équipe et l'apparence, qui sont des fichiers de réglages.
- Nouveaux événements : `workspace.restored`, `memory.proposed`, `memory.accepted`, `memory.refused`, `task.due`, `task.due_signalled`. Tout nouvel événement doit aussi être ajouté dans `state.ts` et `history.ts`.
- Mémoire : un agent écrit une ligne « MEMOIRE fait : … » ou « MEMOIRE décision : … ». Le moteur la retire du message et la propose à X, trois au plus par lancement.
- La mission d'un rôle et la mémoire vont dans la consigne (`briefing`, ou `notes` pour Atlas). Elles ne changent aucun droit.
- Tant qu'une restauration coupée n'est pas finie, la tâche ne peut être ni lancée, ni vérifiée, ni approuvée. Un fichier hors du périmètre bloque aussi l'approbation.
- Terminal : le serveur annonce seulement qu'il y a du nouveau, la page lit la suite avec `terminalRead`. La sortie n'entre jamais dans le journal.
- Action proposée par Atlas : message `intent` de l'agent, contrôlé par `commands.ts`. La carte reste côté serveur, la page n'envoie que son numéro, et elle périme dès que l'état change. Ajouter une action au catalogue augmente la consigne d'Atlas (2 500 caractères au plus).
- `chat.message` peut contenir `to` (rôle nommé) et `files` (chemin et empreinte, jamais le contenu). `project.relocated` : X a indiqué le nouveau dossier.

## Collaboration entre agents
Fichiers : `src/exchange.ts` (règles, consignes, textes), `test/exchange.test.ts`. Le moteur décide, `exchange.ts` lit et formule.
- Outils d'un agent au travail : `ask_colleague`, `open_debate`, `answer_debate`, `pass_on`. Un vérificateur a les trois premiers. Un agent consulté (rôle `reply`) et Atlas n'en ont aucun : pas de chaîne d'échanges.
- Agent vers moteur : `{t:"exchange", id, tool, args}` et `{t:"reply", text}`. Moteur vers agent : `{t:"exchange_answer", id, text}`. L'appel attend la réponse.
- Le rôle `reply` lit la copie de la tâche, sans écrire. Toute demande d'action l'arrête. Il ne prend jamais `activeRun`, compte dans le plafond de lancements et dans `exchangeCap` (4 par tâche, réglable en bas de page, 0 pour couper), et s'arrête après 5 minutes.
- Mode manuel : X autorise chaque échange avant le lancement du collègue. Mode automatique : il part seul.
- Débat : deux réponses du collègue au plus, puis Atlas tranche sur les faits. X tranche si Atlas doute, si la tâche est risquée ou si un plafond est atteint. X peut répondre ou couper à tout moment.
- Un accord entre agents ne valide rien. Si l'auteur gagne un débat contre le vérificateur, quel que soit celui qui l'a ouvert, `reviewFrom` écarte l'ancien avis et une nouvelle relecture est obligatoire.
- Passation : `pass_on` met la tâche en pause avec `t.handover`. Seul X la confie (`acceptHandover`) : même périmètre, mêmes droits, mêmes preuves, nouvel agent. L'agent suivant part sans session, avec `takeover` (fichiers changés, dernier message) et la note. `takeover` sert aussi quand X change lui-même d'agent ou d'outil.
- Une carte de passation porte `handover.id`, exigé pour accepter ou refuser. L'accord est dans `contract.accepted` (`handover: true`), en un seul événement. Changer d'agent ou d'outil efface la session de travail.
- Après `pass_on`, toute action et tout échange sont refusés. L'agent est arrêté après une minute (`passMs`) s'il n'a pas fini. Une modification en attente doit d'abord avoir sa réponse.
- Le rappel d'un échange donne l'argument de l'avis retenu, et à part la phrase de X ou la raison d'Atlas.
- Si Codex a été arrêté pendant une attente, le résultat lui revient par `lateResult` : un bloc entre deux marques tirées au hasard, présenté comme une donnée. `thread/inject_items` pourrait le rendre comme un vrai résultat d'outil, mais son effet avec un vrai modèle n'est pas vérifié.
- Une simulation ne consulte que des agents simulés, et un vrai agent que de vrais agents. Sans arbitre du même genre, X tranche.
- `speak()` revérifie tout avant chaque lancement : arrêt demandé, mode, plafonds. L'essai de protection ne vaut que pour l'agent, l'outil et le modèle exacts qui l'ont passé. Un passage en manuel remet l'échange en attente de X (`exchange.held`).
- Un collègue encore actif après une coupure retient la tâche (`program_alive`) jusqu'à sa fermeture.
- Un agent reçoit la version masquée d'une réponse ou d'un message, celle du journal.
- Options du moteur : `colleagues(contrat, agent)`, `arbiter(agent)`, `replyMs`. Sans elles, les agents travaillent seuls.
- X écrit à un agent : `tellAgent` (réservé à X, action `tell`), pendant son travail ou avant un lancement. Moteur vers agent : `{t:"note", id, text}`. Agent vers moteur, quand le modèle a reçu le texte : `{t:"noted", id}`. Le message rejoint les remarques de X, donc le vérificateur et l'agent suivant le lisent aussi. Il ne change ni contrat ni droit.
- Un message en attente reste dans `t.unread`, entier, et passe au début du prochain lancement. Il rejoint les remarques une fois reçu. Tant qu'il en reste un, `conclude` renvoie la tâche à « prête » : rien n'arrive à la validation. Au plus 5 000 caractères par message, refusé au-delà.
- `tellAgent` reçoit le nom de l'agent et la version acceptée affichés à X (`tellable`), et refuse si l'un a changé.
- Un agent qui finit sans avoir lu un message met la tâche en pause : le travail ne part pas en vérification sans lui.
- Claude lit le message entre deux actions, ou dans un nouveau tour s'il finissait. Codex le reçoit par `turn/steer`, jamais pendant une demande en attente, car Relay peut alors arrêter le tour.
- Au plus trois échanges terminés sont rappelés à l'agent suivant, en court.
