# Relay, première base

> Première version, encore en développement. Relay est un projet indépendant, sans lien avec Anthropic, OpenAI ou Google. Il utilise les outils officiels déjà installés et connectés par chaque personne, sans toucher à leurs identifiants.

Relay fait travailler des agents IA sur un projet, sur ton PC. Atlas lit la demande et propose un plan. Un agent travaille sur une **copie** du projet. Rien n'arrive dans le vrai dossier sans ton accord, et ces changements peuvent être annulés.

## L'ouvrir

Double-clique sur `relay.cmd`. Il faut Node 22.18 ou plus récent. La fenêtre noire doit rester ouverte : la fermer arrête Relay.

1. **Ajouter un projet** : choisis son dossier.
2. Choisis en bas à gauche l'outil d'Atlas. **Simulation** montre le parcours sans quota. Avec **Claude Code** ou **Codex**, Atlas répartit les tâches entre les outils connectés, ce qui utilise leurs quotas. Pour un seul outil, dis-le dans ta demande.
3. Écris ta demande, puis lis le plan et accepte-le.
4. Accepte ou refuse chaque modification dans la copie. Le menu en haut permet de les rendre automatiques.
5. Ouvre **Voir et décider**, puis approuve ou demande une correction.

## Les écrans

| Onglet | Ce qu'il montre |
|---|---|
| Discussion | Atlas, les plans et tout ce qui attend ta décision |
| Suivi | Les étapes de chaque plan, et une date que tu peux choisir |
| Fichiers | Lecture et recherche dans le projet. Les secrets restent cachés |
| Journal | Tout ce qui s'est passé, et pourquoi |
| Mémoire | Décisions et faits donnés à chaque agent. Un agent peut proposer, toi seul acceptes |
| Équipe | Les rôles, leur mission et leur outil |
| Mesures | Lancements, tokens, quotas et mémoire du PC, sans conversion entre eux |
| Terminal | Ton terminal, dans ton vrai projet. Aucun agent n'y a accès |

Écris `@Nova` au début d'un message pour confier le travail à un rôle, et **Joindre** pour montrer un fichier. Atlas peut aussi proposer une action de Relay, comme lancer ou valider : rien ne se fait avant ton clic sur **Confirmer**. Le bouton **…** d'un projet permet de le renommer, de l'archiver ou d'indiquer son nouveau dossier.

**Points de retour**, sur la carte d'une tâche, remet la copie de l'agent à un moment précédent. **Réglages** change le thème, la densité et les panneaux.

Relay garde ses données dans `%LOCALAPPDATA%\Relay`.

## Sécurité

- Claude Code est lancé en mode restreint, sans terminal ni accès au Web. Il ne peut donc lancer ni commande, ni test.
- Codex n'a ni terminal ni accès direct aux fichiers. Il passe par les outils de Relay, et ses réglages ne sont pas modifiés.
- Les fichiers qui ressemblent à des secrets (`.env`, clés) ne sont pas copiés. Un nom inhabituel peut passer.
- Relay lance le programme officiel, déjà connecté par toi. Il ne lit pas tes identifiants et ne transmet aucune clé API.
- Sous Windows, chaque agent est placé dans un groupe fermé avec Relay : l'arrêter arrête aussi tout ce qu'il a lancé, même si Relay est tué. Sans ce groupe, l'agent n'est pas lancé.
- La page est visible seulement depuis ce PC, avec une clé qui change à chaque démarrage.
- Avant d'écrire, Relay vérifie que tes fichiers n'ont pas changé. Sinon il refuse au lieu d'écraser.

## Limites

- Relay peut lancer les tests prévus dans le plan, un accord à chaque fois. Ils tournent dans une copie jetable, mais ne sont pas isolés du reste du PC. Un dossier `node_modules` est relié à celui de ton projet, les autres dépendances ne le sont pas.
- Les points de retour demandent Git. Sans lui, le reste fonctionne. Le terminal demande Windows.
- Projet limité à 20 000 fichiers et 500 Mo, sans compter `.git` et `node_modules`.
- Technologie provisoire : TypeScript sur Node et une page web locale. Le choix final reste ouvert.

## Développement

`node --test test/*.test.ts` lance les tests. Ceux de Claude Code et de Codex utilisent les vrais programmes avec un faux modèle, sans quota. `npm install`, puis `npm run types`, contrôle les types.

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
| `src/app.ts`, `src/server.ts`, `ui/` | Page locale. `ui/panneaux.js` tient les onglets |

## Licence et statut

- Première version, encore en développement.
- Le code est public et gratuit pour un usage **non commercial**, selon la licence [PolyForm Noncommercial 1.0.0](LICENSE).
- Un usage commercial demande un accord avec [xurygoat](https://github.com/xurygoat) avant de commencer.
- Relay est indépendant, sans lien avec Anthropic, OpenAI ou Google. Il utilise les outils officiels déjà installés et connectés par chaque personne, sans toucher à leurs identifiants.
- Toutes les versions, avec leurs changements : [VERSIONS.md](VERSIONS.md).
