# Versions

Chaque version reste dans [sa branche](https://github.com/xurygoat/Relay/branches/all?query=versions).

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

