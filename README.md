# Squelette du moteur de Relay

Petit moteur jetable, piloté par un **agent simulé**. Il ne contacte aucun modèle et n'utilise aucun quota.

Il est écrit en TypeScript pour Node, sans dépendance à l'exécution. **Ce choix ne décide pas la technologie de Relay** : elle sera choisie après la V0.

## L'essayer

Il faut Node 22.18 ou plus récent. Sous Windows, double-cliquer sur `demo.cmd`. Ailleurs : `node src/demo.ts`.

La démo travaille dans un dossier temporaire. Elle joue tout le parcours : plan, accord, permission refusée, Relay tué pour de vrai, reprise, correction, validation.

Tests : `node --test test/*.test.ts`. Contrôle des types : `npm install`, puis `npm run types`.

## Où est quoi

| Fichier | Rôle |
|---|---|
| `src/engine.ts` | Seule autorité sur l'état : contrats, lancements, réponses, reprise, preuves |
| `src/states.ts` | États d'une tâche et passages permis |
| `src/permissions.ts` | Autorisé, à demander ou refusé |
| `src/journal.ts` | Journal en ajout seul, écrit sur le disque à chaque événement |
| `src/state.ts` | État recalculé à partir du journal |
| `src/lock.ts` | Un seul moteur par dossier |
| `src/workspace.ts` | Copie de travail et empreintes des fichiers |
| `src/adapter.ts` | Contrat à respecter pour brancher un outil |
| `src/simulated.ts`, `src/simulated-agent.ts` | Agent simulé, dans un vrai processus séparé |
| `src/texts.ts` | Raisons et états affichés |

## La règle de reprise

« Action commencée » est écrit sur le disque avant que l'agent reçoive l'accord. Après un crash, une action commencée sans fin connue est comparée aux fichiers. Si cela suffit, l'état est corrigé. Sinon la tâche est **incertaine** : seul X peut dire ce qui s'est passé, et rien n'est relancé avant.

## Limites

- **Une permission n'est pas une barrière.** L'agent simulé attend l'accord parce qu'il respecte le protocole. Un programme malhonnête pourrait agir sans demander. Le moteur voit ensuite les fichiers changés hors du périmètre, mais seulement dans la copie de travail. Il faut une vraie isolation (test S02).
- **La vérification de la protection est simulée.** Le refus de lancer est réel, l'essai ne l'est pas.
- **Pas de Job Object complet.** L'arrêt passe par `taskkill`. Si Relay est tué, Windows ferme l'agent lui-même, mais pas les programmes qu'un vrai outil aurait lancés.
- **Pas de Git.** La copie de travail est une simple copie du dossier. Il n'y a ni diff, ni fusion, ni commit réel.
- Les preuves automatiques vérifient seulement qu'un fichier contient un texte. Aucun test ni aucune compilation n'est lancé.
- Le masquage des secrets reconnaît des formes connues, pas toutes.
- Pas d'interface, pas d'Atlas réel, pas de Claude Code ni de Codex.

## Licence et statut

- Première version, encore en développement.
- Le code est public et gratuit pour un usage **non commercial**, selon la licence [PolyForm Noncommercial 1.0.0](LICENSE).
- Un usage commercial demande un accord avec [xurygoat](https://github.com/xurygoat) avant de commencer.
- Relay est indépendant, sans lien avec Anthropic, OpenAI ou Google. Il utilise les outils officiels déjà installés et connectés par chaque personne, sans toucher à leurs identifiants.
