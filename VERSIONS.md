# Versions

Chaque version reste dans [sa branche](https://github.com/xurygoat/Relay/branches/all?query=versions).

> **Versions 0.1.0 à 0.3.0 :** lance les tests seulement avec `npm test`. La commande `node --test` seule peut aussi lancer un essai avec un vrai modèle, qui utilise ton quota Claude. Corrigé dans la 0.3.1.

## v0.3.1 : Essai réel séparé des tests

Même code que la 0.3.0, qui passe 239 tests sur 239 sous Windows. Un seul fichier de contrôle change de place.

- L'essai avec un vrai modèle était dans le dossier `test`. La commande `node --test`, sans autre précision, pouvait donc le lancer et utiliser un peu de quota Claude. Il est maintenant dans `essais-reels` et refuse de démarrer sans `--avec-quota`.
- `npm test` ne le lançait pas, et ne le lance toujours pas.
- Avec les versions 0.1.0 à 0.3.0, utiliser seulement `npm test`.

## v0.3.0 : Des écrans complets, et les tests du projet

- Nouveaux onglets : Suivi, Fichiers, Journal, Mémoire, Équipe, Mesures et Terminal, plus les Réglages.
- Points de retour : la copie d'une tâche peut revenir à un état précédent.
- Relay lance les tests du projet après le travail d'un agent, seulement après un clic, et garde les preuves. Ces tests ne sont pas encore isolés du reste du PC.
- Messages à un rôle avec @nom, fichiers joints, et actions proposées par Atlas à confirmer.
- Chaque agent est enfermé dans un groupe de processus Windows : l'arrêter arrête tout ce qu'il a lancé.
- Testé sous Windows : 239 tests réussis sur 239, avec de faux modèles.

## v0.2.0 : Atlas gère Claude Code et Codex

- Atlas propose un plan modifiable, avec un outil pour chaque tâche.
- Il lance la suite, fait vérifier le travail, demande une correction et fait le point quand il a besoin d'une décision.
- Codex s'ajoute à Claude Code.
- Testé sous Windows : 69 tests réussis, avec de faux modèles.

## v0.1.0 : Première version utilisable

Première version de Relay qu'on peut ouvrir et utiliser.

- Page locale : choisir un projet, écrire à Atlas, accepter un plan et suivre l'agent.
- L'agent travaille sur une copie. Rien n'est écrit dans le projet sans accord, et le résultat peut être annulé.
- Un seul vrai outil : Claude Code. Une simulation permet d'essayer sans quota.
- Testé sous Windows : 35 tests réussis, avec un faux modèle.

Le code est celui de cette date. La licence et un paragraphe du README ont été ajoutés à la publication.

## v0.0.1 : Premier moteur, sans écran

Moteur jetable piloté par un agent simulé : contrats, permissions, journal et reprise après un arrêt brutal.

- Pas encore d'interface, ni de vrai outil d'IA.
- Testé sous Windows et Linux : 25 tests réussis.
- Pour l'essayer : `demo.cmd`, avec Node 22.18 ou plus récent.

Le code est celui de cette date. La licence et un paragraphe du README ont été ajoutés à la publication.

