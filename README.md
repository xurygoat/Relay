# Relay, première base

> Première version, encore en développement. Relay est un projet indépendant, sans lien avec Anthropic, OpenAI ou Google. Il utilise les outils officiels déjà installés et connectés par chaque personne, sans toucher à leurs identifiants.

Relay fait travailler des agents IA sur un projet, sur ton PC. Atlas lit la demande et propose un plan. Un agent travaille sur une **copie** du projet. Rien n'arrive dans le vrai dossier sans ton accord, et ces changements peuvent être annulés.

## L'ouvrir

Double-clique sur `relay.cmd`. Il faut Node 22.18 ou plus récent. La fenêtre noire doit rester ouverte : la fermer arrête Relay.

1. **Ajouter un projet** : choisis son dossier.
2. Choisis l'outil d'Atlas sous la zone de message. **Simulation** montre le parcours sans quota. Avec **Claude Code** ou **Codex**, Atlas répartit les tâches entre les outils connectés, ce qui utilise leurs quotas. Pour un seul outil, dis-le dans ta demande.
3. Écris ta demande, puis lis le plan et accepte-le.
4. Accepte ou refuse chaque modification dans la copie. Le **mode automatique**, en haut de la discussion, les accepte pour toi.
5. Ouvre **Voir et décider**, puis approuve ou demande une correction.

## Les écrans

| Onglet | Ce qu'il montre |
|---|---|
| Discussion | Atlas, les plans et tout ce qui attend ta décision |
| Suivi | Les étapes de chaque plan, et une date que tu peux choisir |
| Fichiers | Lecture et recherche dans le projet. Les secrets restent cachés |
| Journal | Tout ce qui s'est passé, et pourquoi |
| Replay | Chaque étape du projet rejouée dans l'ordre, avec l'état des tâches et les fichiers cités |
| Mémoire | Décisions et faits donnés à chaque agent. Un agent peut proposer, toi seul acceptes |
| Équipe | Les rôles, leur mission, leur outil et leur modèle |
| Mesures | Lancements d'Atlas et des agents, tokens, quotas et mémoire du PC, sans conversion entre eux |
| Bilan | Pour chaque agent : validations, refus, corrections, temps et tokens depuis le début du projet |
| Terminal | Ton terminal, dans ton vrai projet. Aucun agent n'y a accès |

Dans Équipe et le réglage d'Atlas, « Automatique » adapte le modèle et l'effort à la tâche et aux quotas connus. Le plan montre ces choix avant ton accord. Après un échec, Relay peut te proposer un nouvel essai avec un cran de plus. Le modèle que tu choisis passe toujours avant.

Écris `@Nova` au début d'un message pour confier le travail à un rôle, et **Joindre** pour donner un fichier texte du projet. Un fichier qui semble contenir un secret est refusé. Atlas peut aussi proposer une action de Relay, comme lancer ou valider : rien ne se fait avant ton clic sur **Confirmer**. En pause ou au plafond, Relay comprend encore seul quelques phrases, comme « reprends ». Le bouton **…** d'un projet permet de le renommer, de l'archiver ou d'indiquer son nouveau dossier.

**Points de retour**, sur la carte d'une tâche, remet la copie de l'agent à un moment précédent. **Réglages** change le thème, la densité et les panneaux.

## Les agents entre eux

- Un agent peut poser une question à un collègue, débattre avec lui, ou proposer de lui passer la main. En mode manuel, chaque échange attend ton accord. Au plus quatre réponses par tâche, réglable en bas de page.
- Un accord entre agents ne valide rien et ne donne aucun droit. Si le débat ne se règle pas, Atlas tranche, ou toi pour une tâche risquée.
- **Écrire à Nova**, sur une tâche, envoie un message à l'agent pendant son travail.

## Git

Après ta validation, **Enregistrer dans Git** prépare un commit limité aux fichiers de la tâche. Tu vois d'abord la branche, les fichiers et le message. Rien n'est envoyé sur Internet. Relay refuse dès qu'un cas est douteux, par exemple si tu as déjà préparé les mêmes fichiers.

Relay garde ses données dans `%LOCALAPPDATA%\Relay`.

## Sécurité

- Chaque carte de tâche dit si la protection est **isolée et vérifiée**, ou **standard et partielle**. Dans le plan, tu peux exiger l'isolation : sans preuve, Relay refuse le lancement. Avant de lancer Codex, Relay contacte une adresse extérieure (`example.com`, à changer dans **Réglages**) pour vérifier qu'Internet est bloqué. Il n'envoie aucun fichier.

- Claude Code est lancé en mode restreint, sans terminal ni accès au Web. Il ne peut donc lancer ni commande, ni test.
- Codex n'a ni terminal ni accès direct aux fichiers. Il passe par les outils de Relay, et ses réglages ne sont pas modifiés.
- Les fichiers qui ressemblent à des secrets (`.env`, clés) ne sont pas copiés. Un nom inhabituel peut passer.
- Relay lance le programme officiel, déjà connecté par toi. Il ne lit pas tes identifiants et ne transmet aucune clé API.
- Sous Windows, chaque agent est placé dans un groupe fermé avec Relay : l'arrêter arrête aussi tout ce qu'il a lancé, même si Relay est tué. Sans ce groupe, l'agent n'est pas lancé.
- La page est visible seulement depuis ce PC, avec une clé qui change à chaque démarrage.
- Avant d'écrire, Relay vérifie que tes fichiers n'ont pas changé. Sinon il refuse au lieu d'écraser.

## Limites

- Relay peut lancer les tests prévus dans le plan, dans une copie jetable. Sous Windows, avec Codex installé, il essaie d'abord de les isoler : pas d'Internet, pas de lecture ni d'écriture hors de la copie. En automatique, un test part seul seulement si cet essai vient de réussir. Un projet placé dans AppData avec un dossier `node_modules` ne peut pas être isolé : Relay le dit, et il suffit de le déplacer. Sans preuve d'isolation, même après un clic sur « Lancer les tests », Relay ne lance rien, dit pourquoi et propose « Relancer sans isolation ». Sans isolation, le code écrit par l'agent a tous tes droits sur le PC.
- Pendant un test, sa copie peut se trouver dans le dossier `.relay-essais` de ton profil Windows. Relay la retire ensuite. Un dossier `node_modules` est relié à celui de ton projet, les autres dépendances ne le sont pas.
- Les échanges entre agents et les demandes en phrases libres sont testés avec de faux modèles seulement.
- Les points de retour demandent Git. Sans lui, le reste fonctionne. Le terminal demande Windows.
- Projet limité à 20 000 fichiers et 500 Mo, sans compter `.git` et `node_modules`.
- Technologie provisoire : TypeScript sur Node et une page web locale. Le choix final reste ouvert.

## Développement

`node --test test/*.test.ts` lance les tests. Ceux de Claude Code et de Codex utilisent les vrais programmes avec un faux modèle, sans quota. Ne lance pas `node --test` sans liste de fichiers. Les scripts de `essais-reels/` utilisent ton quota et exigent `--avec-quota`. `npm install`, puis `npm run types`, contrôle les types.

Dans un dépôt Git, `npm run hook` active une vérification pour ce dépôt seulement : à chaque commit qui change du code, les types et tous les tests sont contrôlés dans une copie de ce qui va être enregistré. Un échec arrête le commit. Compter de une à sept minutes. Aucun quota n'est utilisé. `npm run relecture:oui` ajoute, après chaque commit, une relecture des changements par Codex. Elle est éteinte par défaut, car elle utilise ton forfait Codex. Elle est en lecture seule, avertit sans bloquer, et se saute à 70 % de la semaine. `npm run relecture:non` l'éteint.

| Fichier | Rôle |
|---|---|
| `src/engine.ts` | Seule autorité sur l'état |
| `src/permissions.ts`, `src/states.ts` | Règles d'accord et états |
| `src/job.ts`, `src/job-host.ps1` | Groupes de processus Windows |
| `src/project.ts` | Seul endroit qui écrit dans le projet |
| `src/claude-agent.ts` | Traducteur entre le moteur et Claude Code |
| `src/codex-agent.ts`, `src/codex-tools.ts` | Traducteur entre le moteur et Codex, et outils que Relay lui donne |
| `src/plan.ts`, `src/follow.ts`, `src/briefing.ts` | Plan d'Atlas, suite des tâches, consigne remise à un agent |
| `src/git-workspace.ts` | Copie d'une tâche et points de retour |
| `src/checks.ts`, `src/check-runner.ts`, `src/evidence.ts` | Tests du projet et preuves |
| `src/memory.ts`, `src/team.ts`, `src/timeline.ts` | Mémoire, équipe, étapes et dates |
| `src/history.ts`, `src/measures.ts`, `src/files.ts` | Journal, mesures, lecture du projet |
| `src/terminal.ts`, `src/terminal-host.ps1` | Terminal de X |
| `src/exchange.ts` | Questions, débats et passation entre agents |
| `src/commands.ts` | Demandes en phrases libres |
| `src/git-commit.ts` | Commit local d'une tâche validée |
| `src/attachments.ts`, `src/redact.ts` | Fichiers joints, secrets masqués |
| `src/application.ts`, `src/aide.ts` | Lien avec une future fenêtre Windows en Rust |
| `src/app.ts`, `src/server.ts`, `ui/` | Page locale. `ui/panneaux.js` tient les onglets |

## Licence et statut

- Première version, encore en développement.
- Le code est public et gratuit pour un usage **non commercial**, selon la licence [PolyForm Noncommercial 1.0.0](LICENSE).
- Un usage commercial demande un accord avec [xurygoat](https://github.com/xurygoat) avant de commencer.
- Relay est indépendant, sans lien avec Anthropic, OpenAI ou Google. Il utilise les outils officiels déjà installés et connectés par chaque personne, sans toucher à leurs identifiants.
- Toutes les versions, avec leurs changements : [VERSIONS.md](VERSIONS.md).
