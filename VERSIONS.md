# Versions

Chaque version reste dans [sa branche](https://github.com/xurygoat/Relay/branches/all?query=versions).

> **Utilise la 0.6.2 ou une version plus récente.** Les versions d'avant ont deux défauts de sécurité graves : un agent pouvait écrire dans le dossier `.git`, et « Annuler » pouvait supprimer un fichier hors du projet. Elles restent ici pour l'historique.
>
> **Versions 0.1.0 à 0.3.0 :** lance les tests seulement avec `npm test`. La commande `node --test` seule peut aussi lancer un essai avec un vrai modèle, qui utilise ton quota Claude.

## v0.8.0 : Modèle automatique, Replay, bilan des agents et mémoire enrichie

- « Automatique » choisit le modèle et l'effort selon la tâche et les quotas connus. Le plan montre ce choix et sa raison avant l'accord. Un modèle choisi à la main passe toujours avant, et rien ne change tant que « Automatique » n'est pas sélectionné.
- Après un échec, Relay peut proposer un nouvel essai avec un cran de plus. Il attend un clic.
- Replay : chaque étape du projet dans l'ordre, avec l'état des tâches, les fichiers cités et les causes.
- Bilan : pour chaque agent, les validations, refus, corrections, temps et tokens depuis le début du projet.
- Mémoire : une entrée peut être épinglée, et chaque agent reçoit d'abord ce qui concerne sa tâche.
- Corrigé : contour du champ « Demander une correction », pied de page à 150 %, hauteur du terminal.
- Testé sous Windows, isolation réelle comprise : 668 tests, 667 réussis, aucun échec, 1 ignoré (liens symboliques). Seule la feuille de style du terminal a changé ensuite, essayée dans Relay.exe.

Limites connues :

- Le choix automatique n'a été essayé qu'avec des agents simulés. L'effort transmis aux vrais programmes n'a pas été contrôlé avec un vrai modèle.
- Studio 3D, navigateur, images et planification, visibles sur les maquettes, n'existent pas encore.
- Un test relancé sans isolation a tous les droits de l'utilisateur sur le PC.
- Un secret écrit dans un fichier au nom ordinaire est lu par les modèles.
- Un projet placé dans AppData avec un dossier `node_modules` n'a pas d'isolation prouvée.
- Une version plus ancienne que la 0.8 peut ne pas relire les données créées par celle-ci : garder une copie du dossier de données avant de changer de version.

## v0.7.0 : Nouveau design d'après les maquettes

- Les écrans sont dans la colonne de gauche, avec des icônes. Dans une petite fenêtre, il ne reste que les icônes.
- La discussion montre l'équipe, un avatar par agent, et l'outil d'Atlas sous la zone de message.
- À droite, « Plan du projet » montre les tâches validées, les tâches ouvertes et les agents au travail.
- En bas, les quotas ont une barre. Sous Windows, la mémoire utilisée par Relay, les agents et le PC est affichée.
- « Refuser » est à côté de « Voir et décider ». Ctrl+K place le curseur dans le message pour Atlas.
- Thèmes sombre et clair.
- Testé sous Windows, isolation réelle comprise : 642 tests, 641 réussis, aucun échec, 1 ignoré (liens symboliques).

Limites connues :

- Studio 3D, navigateur, images et planification, visibles sur les maquettes, n'existent pas encore.
- Un test relancé sans isolation a tous les droits de l'utilisateur sur le PC.
- Un secret écrit dans un fichier au nom ordinaire est lu par les modèles.
- Un projet placé dans AppData avec un dossier `node_modules` n'a pas d'isolation prouvée.
- Une version plus ancienne que la 0.6 ne peut pas relire les données créées par celle-ci : garder une copie du dossier de données avant de changer de version.

## v0.6.5 : Corrections après les essais avec de vrais agents

- Codex développeur ne renonce plus en se croyant en lecture seule : sa consigne dit qu'il peut écrire avec les outils de Relay.
- Une tâche en attente de décision a un bouton « Abandonner ». Il est utile quand une écriture coupée ne peut plus être terminée.
- Un refus s'affiche dans la fenêtre ouverte, et non derrière elle.
- L'agent développeur ne demande plus de lancer un test que Relay lance déjà.
- Sans script `npm test`, Atlas peut proposer de lancer directement un fichier de test.
- Pour développer Relay : un test raté ne peut plus bloquer la fin de `npm run hook`.
- Testé sous Windows, isolation réelle comprise : 642 tests, 641 réussis, aucun échec, 1 ignoré (liens symboliques).

Avec de vrais modèles, sur la 0.6.4 : un parcours complet a réussi une fois, puis un débat, une passation et une question entre Claude et Codex ont marché une fois. Les nouvelles consignes de la 0.6.5 n'ont pas encore été essayées avec de vrais modèles.

Limites connues :

- Un test relancé sans isolation a tous les droits de l'utilisateur sur le PC.
- Un secret écrit dans un fichier au nom ordinaire est lu par les modèles.
- Un projet placé dans AppData avec un dossier `node_modules` n'a pas d'isolation prouvée.
- Une version plus ancienne que la 0.6 ne peut pas relire les données créées par celle-ci : garder une copie du dossier de données avant de changer de version.

## v0.6.4 : Première version vérifiée avec de vrais agents

- Un parcours complet a réussi avec les vrais Claude Code et Codex, sur un petit projet : plan, correction, tests isolés, relecture, refus, reprise, puis accord. Un seul passage.
- Après une écriture coupée au milieu, « Refuser », « Annuler » et « Reprendre » ne laissent plus le projet à moitié changé sans le dire.
- Seul le contenu approuvé peut entrer dans le projet, même si la copie de travail change au dernier moment. L'accord d'un commit ne vaut plus si Git enregistrerait autre chose que l'aperçu.
- Un message envoyé à Claude ou à Codex pendant son travail n'est plus marqué comme lu par erreur, ni perdu quand Codex refuse de s'arrêter.
- Une entrée de mémoire trop longue ne cache plus les suivantes. Un gros fichier secret, jamais copié, ne bloque plus un projet à cause de sa taille.
- Chaque projet retrouve son onglet et sa tâche après une fermeture. La mesure du budget et le terminal ont aussi été contrôlés.
- Pour développer Relay : `npm run hook` lance les types et les tests à chaque commit. `npm run relecture:oui` ajoute une relecture par Codex, éteinte par défaut car elle utilise le forfait Codex.
- Testé sous Windows, isolation réelle comprise : 640 tests, 639 réussis, aucun échec, 1 ignoré (liens symboliques).

Limites connues :

- Les questions, les débats et les passations entre agents n'ont été essayés qu'en simulation.
- Atlas ne propose pas de commande de test si le projet n'a pas de script `npm test`.
- Un test relancé sans isolation a tous les droits de l'utilisateur sur le PC.
- Un secret écrit dans un fichier au nom ordinaire est lu par les modèles.
- Un projet placé dans AppData avec un dossier `node_modules` n'a pas d'isolation prouvée.
- Une version plus ancienne que la 0.6 ne peut pas relire les données créées par celle-ci : garder une copie du dossier de données avant de changer de version.

## v0.6.2 : Sécurité renforcée, et modèle réglé pour chaque rôle

- Sécurité, grave : un autre nom de Windows pour le dossier `.git` (`GIT~1`) permettait à un agent d'écrire dans ce dossier. C'est refusé, dans la copie comme dans le projet.
- Sécurité, grave : « Annuler » ne peut plus supprimer un fichier hors du projet quand un dossier est devenu une jonction.
- « Lancer les tests » ne lance plus rien sans isolation prouvée. Relay dit pourquoi et propose « Relancer sans isolation », avec une confirmation.
- Un agent ne peut plus demander à écrire dans les données de Relay. Si un fichier change entre l'aperçu et l'accord, l'écriture est refusée.
- Le modèle réglé pour chaque rôle est utilisé partout, y compris pour le vérificateur choisi par un plan.
- « Voir les changements » est disponible avant un test et après une coupure. Une réécriture normale n'est plus annoncée comme « peut-être déjà faite ».
- Testé sous Windows, isolation réelle comprise : 627 tests, 626 réussis, aucun échec, 1 ignoré (liens symboliques). Les agents y sont simulés ou utilisent de faux modèles.

Limites connues :

- La collaboration n'a pas été essayée avec de vrais modèles.
- Un test relancé sans isolation a tous les droits de l'utilisateur sur le PC.
- Un projet placé dans AppData, ou un dossier `node_modules` vide, n'a pas d'isolation prouvée.
- Une ligne de code comme `connectionString = config.database` est masquée à l'affichage, même sans secret.
- Une version plus ancienne que la 0.6 ne peut pas relire les données créées par celle-ci : garder une copie du dossier de données avant de changer de version.

## v0.6.1 : Cinq petits défauts corrigés

- Un `node_modules` qui est un lien vers un autre dossier n'est plus ouvert aux tests isolés. Relay explique pourquoi, et demande avant de lancer le test sans isolation.
- Mémoire : si Windows refuse de ranger une modification faite au même moment, Relay annonce un conflit au lieu d'un succès. La modification est gardée.
- « Recommencer » fonctionne après une approbation coupée. Les fichiers déplacés sont gardés, et Relay dit où.
- Le texte en direct d'une réponse continue après 20 000 caractères.
- Les copies temporaires des tests isolés ont leur propre dossier, retiré après chaque test.
- Testé sous Windows, isolation réelle comprise : 522 tests, 521 réussis, aucun échec, 1 ignoré (liens symboliques). Les agents y sont simulés ou utilisent de faux modèles.

Limites connues :

- La collaboration n'a pas été essayée avec de vrais modèles.
- Une ligne de code comme `connectionString = config.database` est masquée à l'affichage, même sans secret.
- Un projet placé dans AppData, ou un dossier `node_modules` vide, n'a pas d'isolation prouvée : Relay demande avant de lancer le test.
- Une version plus ancienne que la 0.6 ne peut pas relire les données créées par celle-ci : garder une copie du dossier de données avant de changer de version.

## v0.6.0 : Les tests du projet isolés du reste du PC

- Sous Windows, avec Codex installé, Relay isole les tests du projet : pas d'Internet, pas de lecture ni d'écriture hors de leur copie, sauf la lecture des dépendances. Il vérifie cette isolation avant chaque lancement.
- En automatique, un test part seul seulement si l'isolation vient d'être prouvée. Sinon Relay demande, et dit pourquoi. En manuel, chaque lancement demande un clic.
- Corrections après une seconde relecture par Codex : Relay n'approuve rien sans que les changements actuels aient été ouverts, même depuis une carte d'Atlas. Les messages d'erreur entre agents sont masqués. L'annulation ne recrée plus un fichier supprimé entre-temps.
- Plus de formes de secrets sont masquées. Une forme inconnue peut encore passer.
- Le terminal accepte les accents composés, comme « ê ».
- Atlas utilise l'outil réglé pour le rôle, sauf s'il en choisit un autre dans le plan.
- Testé sous Windows, isolation réelle comprise : 511 tests, 510 réussis, aucun échec, 1 ignoré (liens symboliques). Les agents y sont simulés ou utilisent de faux modèles.

Limites connues :

- La collaboration n'a pas été essayée avec de vrais modèles.
- Un projet placé dans AppData, ou un dossier `node_modules` vide, n'a pas d'isolation prouvée : Relay demande avant de lancer le test.
- Un `node_modules` qui est un lien vers un autre projet reste lisible par un test isolé.
- Après 20 000 caractères, le texte en direct d'une réponse s'arrête. Le message complet arrive à la fin.
- Une version plus ancienne de Relay ne peut pas relire les données créées par celle-ci : garder une copie du dossier de données avant de changer de version.

## v0.5.0 : Un modèle par rôle, et des droits vérifiés à chaque lancement

- Chaque rôle qui utilise Codex peut avoir son modèle, choisi dans la liste donnée par Codex. Sans liste, seul le modèle par défaut est accepté.
- Relay relit les droits du rôle avant chaque lancement. Si le rôle a disparu ou perdu un droit, la tâche ne part pas et la raison est affichée.
- Après un échec ou une coupure, Relay relance une seule fois, puis attend une décision.
- Les Mesures séparent Atlas et les agents, par outil et par modèle.
- Le lanceur qui isolera les tests du projet est présent, mais pas encore utilisé.
- Testé sous Windows : 458 tests, 456 réussis, aucun échec, 2 ignorés (liens symboliques, et essais réels d'isolement). Les agents y sont simulés ou utilisent de faux modèles.

Limites : les tests du projet ne sont pas encore isolés du reste du PC, et la collaboration n'a pas été essayée avec de vrais modèles. Une version plus ancienne de Relay ne peut pas relire les données créées par celle-ci : garder une copie du dossier de données avant de changer de version.

## v0.4.0 : Des agents qui collaborent, et un commit local

- Un agent peut poser une question à un collègue, débattre avec lui ou lui passer la main. En mode manuel, chaque échange demande un accord. Un accord entre agents ne valide rien et ne donne aucun droit.
- On peut écrire à un agent pendant son travail.
- Après la validation d'une tâche, Relay peut préparer un commit Git local, limité aux fichiers de la tâche. Rien n'est envoyé sur Internet.
- Plus d'actions par phrase, contenu des fichiers texte joints transmis aux agents, plan complet visible avant l'accord, et tests du projet trouvés et proposés.
- Utilisation au clavier et zoom de 150 % contrôlés dans Chrome.
- Sécurité : corrections faites après une relecture par Codex. L'accord porte sur les changements réellement affichés, l'accès à la page ne passe plus par un cookie, et les secrets sont mieux masqués. Codex n'a pas encore confirmé que ces corrections suffisent.
- Testé sous Windows : 414 tests, 413 réussis, aucun échec, 1 ignoré (les liens symboliques, que le compte de test ne peut pas créer). Tous les agents y sont simulés ou utilisent de faux modèles.

Limites : les tests du projet ne sont pas encore isolés du reste du PC. La collaboration n'a pas été essayée avec de vrais modèles. Une version plus ancienne de Relay ne peut pas relire les données créées par celle-ci : garder une copie du dossier de données avant de changer de version.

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

