# Relay, première base

Relay fait travailler des agents IA sur un projet, sur ton PC. Atlas lit la demande et propose un plan. Un agent travaille sur une **copie** du projet. Rien n'arrive dans le vrai dossier sans ton accord, et ces changements peuvent être annulés.

## L'ouvrir

Double-clique sur `relay.cmd`. Il faut Node 22.18 ou plus récent. La fenêtre noire doit rester ouverte : la fermer arrête Relay.

1. **Ajouter un projet** : choisis son dossier.
2. Choisis en bas à gauche l'outil d'Atlas. **Simulation** montre le parcours sans quota. Avec **Claude Code** ou **Codex**, Atlas répartit les tâches entre les outils connectés, ce qui utilise leurs quotas. Pour un seul outil, dis-le dans ta demande.
3. Écris ta demande, puis lis le plan et accepte-le.
4. Accepte ou refuse chaque modification dans la copie. Le menu en haut permet de les rendre automatiques.
5. Ouvre **Voir et décider**, puis approuve ou demande une correction.

Relay garde ses données dans `%LOCALAPPDATA%\Relay`.

## Sécurité

- Claude Code est lancé en mode restreint, sans terminal ni accès au Web. Il ne peut donc lancer ni commande, ni test.
- Codex n'a ni terminal ni accès direct aux fichiers. Il passe par les outils de Relay, et ses réglages ne sont pas modifiés.
- Les fichiers qui ressemblent à des secrets (`.env`, clés) ne sont pas copiés. Un nom inhabituel peut passer.
- Relay lance le programme officiel, déjà connecté par toi. Il ne lit pas tes identifiants et ne transmet aucune clé API.
- La page est visible seulement depuis ce PC, avec une clé qui change à chaque démarrage.
- Avant d'écrire, Relay vérifie que tes fichiers n'ont pas changé. Sinon il refuse au lieu d'écraser.

## Limites

- Pas de terminal intégré, de Git, de tests automatiques ni de Job Object Windows.
- Projet limité à 20 000 fichiers et 500 Mo, sans compter `.git` et `node_modules`.
- Technologie provisoire : TypeScript sur Node et une page web locale. Le choix final reste ouvert.

## Développement

`node --test test/*.test.ts` lance les tests. Ceux de Claude Code et de Codex utilisent les vrais programmes avec un faux modèle, sans quota. `npm install`, puis `npm run types`, contrôle les types.

| Fichier | Rôle |
|---|---|
| `src/engine.ts` | Seule autorité sur l'état |
| `src/permissions.ts`, `src/states.ts` | Règles d'accord et états |
| `src/project.ts` | Seul endroit qui écrit dans le projet |
| `src/claude-agent.ts` | Traducteur entre le moteur et Claude Code |
| `src/codex-agent.ts`, `src/codex-tools.ts` | Traducteur entre le moteur et Codex, et outils que Relay lui donne |
| `src/plan.ts`, `src/follow.ts`, `src/briefing.ts` | Plan d'Atlas, suite des tâches, consigne remise à un agent |
| `src/app.ts`, `src/server.ts`, `ui/` | Page locale |

## Licence et statut

- Première version, encore en développement.
- Le code est public et gratuit pour un usage **non commercial**, selon la licence [PolyForm Noncommercial 1.0.0](LICENSE).
- Un usage commercial demande un accord avec [xurygoat](https://github.com/xurygoat) avant de commencer.
- Relay est indépendant, sans lien avec Anthropic, OpenAI ou Google. Il utilise les outils officiels déjà installés et connectés par chaque personne, sans toucher à leurs identifiants.
- Toutes les versions, avec leurs changements : [VERSIONS.md](VERSIONS.md).
