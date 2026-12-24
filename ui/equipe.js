import { agentChoice, INHERIT, modelLabel } from "./choix-modele.js";

const AUTRE = "__autre__", CLAUDE = [["haiku", "Haiku"], ["sonnet", "Sonnet"], ["opus", "Opus"]];
const droits = [
  ["write", "Modifier les fichiers", "modifier les fichiers"],
  ["test", "Lancer les tests", "lancer les tests"],
  ["commit", "Enregistrer des commits", "enregistrer des commits"],
];
const types = { plan: "Planification", work: "Développement", review: "Vérification" };
const depart = ["atlas", "nova", "vega"];
let vue;

function element(tag, texte, parent) {
  const n = document.createElement(tag);
  if (texte !== undefined) n.textContent = texte;
  parent?.append(n);
  return n;
}

function bouton(parent, texte, action, classe) {
  const b = element("button", texte, parent);
  b.type = "button";
  if (classe) b.classList.add(classe);
  b.addEventListener("click", action);
  return b;
}

function champ(parent, texte, tag, longueur) {
  const label = element("label", texte, parent);
  const n = element(tag, undefined, label);
  if (longueur) n.maxLength = longueur;
  return n;
}

function caseACocher(parent, valeur, texte) {
  const label = element("label", undefined, parent);
  label.classList.add("equipe-case");
  const entree = element("input", undefined, label);
  entree.type = "checkbox";
  entree.value = valeur;
  element("span", texte, label);
  return entree;
}

function options(select, choix) {
  select.replaceChildren();
  for (const [valeur, texte] of choix) {
    const option = element("option", texte, select);
    option.value = valeur;
  }
}

function decrireDroits(role) {
  const permis = droits.filter(([id]) => role.rights.includes(id)).map(([, , phrase]) => phrase);
  if (!permis.length) return "Peut lire le projet, sans rien modifier.";
  if (permis.length === 1) return "Peut " + permis[0] + ".";
  return "Peut " + permis.slice(0, -1).join(", ") + " et " + permis.at(-1) + ".";
}

function meta(parent, etiquette, valeur, classe) {
  const ligne = element("div", undefined, parent);
  ligne.classList.add("equipe-meta-item");
  if (classe) ligne.classList.add(classe);
  element("span", etiquette, ligne).classList.add("equipe-meta-cle");
  element("span", valeur, ligne);
  return ligne;
}

export function monter(racine, actions) {
  racine.replaceChildren();
  racine.classList.add("equipe");

  const entete = element("div", undefined, racine);
  entete.classList.add("equipe-entete");
  element("h2", "Équipe", entete);
  const message = element("p", "", racine);
  message.classList.add("equipe-message");
  message.setAttribute("role", "status");
  message.setAttribute("aria-live", "polite");
  message.hidden = true;

  const cadre = element("fieldset", undefined, racine);
  cadre.classList.add("equipe-cadre");
  const liste = element("ul", undefined, cadre);
  liste.classList.add("equipe-liste");

  const formulaire = element("form", undefined, cadre);
  formulaire.classList.add("equipe-form");
  const titre = element("h3", "Créer un rôle", formulaire);

  const ligneIdentite = element("div", undefined, formulaire);
  ligneIdentite.classList.add("equipe-grille");
  const nom = champ(ligneIdentite, "Nom", "input", 60);
  const genre = champ(ligneIdentite, "Type", "select");
  options(genre, [["work", types.work], ["review", types.review], ["plan", types.plan]]);

  const ligneOutil = element("div", undefined, formulaire);
  ligneOutil.classList.add("equipe-grille");
  const outil = champ(ligneOutil, "Outil", "select");
  const choixModele = champ(ligneOutil, "Modèle", "select");
  const modele = champ(ligneOutil, "Nom du modèle", "input", 120);
  const etatModeles = element("p", "Liste des modèles Codex non disponible.", ligneOutil);

  const mission = champ(formulaire, "Mission", "textarea", 500);
  mission.rows = 3;
  mission.placeholder = "Décris en quelques mots ce que ce rôle doit faire.";
  nom.required = mission.required = true;

  const maximum = element("fieldset", undefined, formulaire);
  maximum.classList.add("equipe-droits");
  element("legend", "Ce que le rôle peut faire au maximum", maximum);
  const groupeCases = element("div", undefined, maximum);
  groupeCases.classList.add("equipe-cases");
  const lecture = element("p", "Ce rôle peut seulement lire le projet, sans rien modifier.", formulaire);
  lecture.classList.add("equipe-lecture");
  const cases = droits.map(([valeur, texte]) => caseACocher(groupeCases, valeur, texte));

  const actionsForm = element("div", undefined, formulaire);
  actionsForm.classList.add("equipe-actions-form");
  const enregistrer = element("button", "Créer", actionsForm);
  enregistrer.type = "submit";
  const annuler = bouton(actionsForm, "Annuler la modification", () => editer());

  const blocAffectation = element("div", undefined, cadre);
  blocAffectation.classList.add("equipe-bloc-affectation");
  const affectation = element("form", undefined, blocAffectation);
  affectation.classList.add("equipe-form");
  element("h3", "Proposer une affectation", affectation);
  const ligneAffectation = element("div", undefined, affectation);
  ligneAffectation.classList.add("equipe-grille");
  const tache = champ(ligneAffectation, "Tâche", "select");
  const affecte = champ(ligneAffectation, "Rôle", "select");
  const noteAffectation = element("p", "", affectation);
  noteAffectation.classList.add("equipe-note");
  noteAffectation.hidden = true;
  const choixAffectation = element("p", "", affectation);
  choixAffectation.classList.add("equipe-note");
  const actionsAffectation = element("div", undefined, affectation);
  actionsAffectation.classList.add("equipe-actions-form");
  const proposer = element("button", "Proposer l’affectation", actionsAffectation);
  proposer.type = "submit";
  tache.required = affecte.required = true;
  const confirmer = bouton(actionsAffectation, "Confirmer l’affectation", () => {
    const p = proposition;
    if (!p || p.task !== tache.value || p.id !== affecte.value) return;
    effacer();
    void lancer(() => actions.assign(p.task, p.id, p.token), "Affectation enregistrée pour la tâche " + p.task + ".");
  });
  let proposition;
  function effacer() {
    proposition = undefined;
    confirmer.hidden = choixAffectation.hidden = true;
    proposer.hidden = false;
  }
  effacer();
  tache.addEventListener("change", effacer);
  affecte.addEventListener("change", effacer);
  const videAffectation = element("p", "Aucune tâche modifiable pour proposer une affectation.", blocAffectation);
  videAffectation.classList.add("equipe-note");

  let donnees = { roles: [], tools: [], tasks: [] };
  let edition;
  let confirmation;
  let premierDessin = true;
  let occupe = false;

  function afficherMessage(texte, erreur = false) {
    message.textContent = texte;
    message.hidden = !texte;
    message.setAttribute("role", erreur ? "alert" : "status");
    message.setAttribute("aria-live", erreur ? "assertive" : "polite");
    message.classList.toggle("equipe-message-erreur", erreur);
    message.classList.toggle("equipe-message-ok", Boolean(texte) && !erreur);
    if (texte && erreur) message.scrollIntoView?.({ block: "nearest" });
  }

  async function lancer(action, succes, apres) {
    if (occupe) return;
    occupe = cadre.disabled = true;
    afficherMessage("");
    try {
      await action();
      apres?.();
      if (succes) afficherMessage(succes, false);
    } catch (erreur) {
      afficherMessage(erreur?.message || "L’action a échoué.", true);
    } finally {
      occupe = cadre.disabled = false;
    }
  }

  function montrerDroits() {
    maximum.disabled = maximum.hidden = genre.value !== "work";
    lecture.hidden = !maximum.hidden;
  }

  function outils(valeur) {
    const choix = donnees.tools.map(({ tool, label }) => [tool, label]);
    if (valeur && !choix.some(([id]) => id === valeur)) {
      choix.push([valeur, valeur + " (outil non installé ou indisponible)"]);
    }
    options(outil, [["", "non disponible"], ...choix]);
    outil.value = valeur;
  }

  /** Ce que donne un rôle sans modèle choisi : le réglage général de son outil. */
  function general(tool) {
    const m = donnees.tools.find((t) => t.tool === tool)?.model;
    return m ? modelLabel(m) : "";
  }

  function choisi() {
    return choixModele.value === AUTRE ? modele.value.trim() : choixModele.value;
  }

  function saisirModele() {
    modele.parentElement.hidden = modele.disabled = choixModele.disabled || choixModele.value !== AUTRE;
    modele.required = !modele.disabled;
  }

  function modeles(valeur) {
    const codex = outil.value === "codex", defaut = general(outil.value);
    choixModele.parentElement.hidden = choixModele.disabled = !codex && outil.value !== "claude";
    etatModeles.hidden = !codex || Boolean(donnees.codexModels?.length);
    const connus = codex ? (donnees.codexModels ?? []).map(({ model, label }) => [model, label]) : CLAUDE;
    const choix = [[INHERIT, "Réglage général" + (defaut ? " (" + defaut + ")" : "")], ["auto", modelLabel("auto")],
      ["__default__", modelLabel("")], ...connus, ...(codex ? [] : [[AUTRE, "Autre modèle…"]])];
    const manque = valeur && valeur !== AUTRE && !choix.some(([id]) => id === valeur);
    if (manque && codex) choix.push([valeur, valeur + " (non disponible)"]);
    options(choixModele, choix);
    if (manque && codex) choixModele.lastElementChild.disabled = true;
    if (manque && !codex) modele.value = valeur;
    choixModele.value = manque && !codex ? AUTRE : valeur;
    saisirModele();
  }

  function editer(role, focus = false) {
    edition = role?.id;
    if (role) confirmation = undefined;
    titre.textContent = role ? "Modifier " + role.name : "Créer un rôle";
    enregistrer.textContent = role ? "Enregistrer" : "Créer";
    annuler.hidden = !role;
    nom.value = role?.name ?? "";
    mission.value = role?.mission ?? "";
    genre.value = role?.kind ?? "work";
    genre.disabled = Boolean(role && depart.includes(role.id));
    outils(role ? role.tool ?? "" : donnees.tools[0]?.tool ?? "");
    modele.value = "";
    modeles(role?.model || INHERIT);
    // Un nouveau rôle de développement peut modifier les fichiers, comme quand on le demande par une phrase.
    for (const entree of cases) entree.checked = role?.rights.includes(entree.value) ?? entree.value === "write";
    montrerDroits();
    if (role && focus) {
      formulaire.scrollIntoView?.({ block: "nearest" });
      nom.focus();
    }
  }

  function rendreListe(focusCible) {
    liste.replaceChildren();
    let boutonAFocus;
    for (const role of donnees.roles) {
      const ligne = element("li", undefined, liste);
      ligne.classList.add("equipe-carte");

      const haut = element("div", undefined, ligne);
      haut.classList.add("equipe-carte-haut");
      const identite = element("div", undefined, haut);
      identite.classList.add("equipe-carte-identite");
      element("h3", role.name, identite);
      element("span", types[role.kind], identite).classList.add("equipe-badge");

      const commandes = element("div", undefined, haut);
      commandes.classList.add("equipe-commandes");
      if (confirmation === role.id) {
        const demande = element("span", "Supprimer « " + role.name + " » ?", commandes);
        demande.classList.add("equipe-confirm-texte");
        bouton(commandes, "Confirmer", () => {
          const id = role.id;
          confirmation = undefined;
          void lancer(() => actions.remove(id), "Rôle « " + role.name + " » supprimé.", () => {
            if (edition === id) editer();
          });
        }, "equipe-danger");
        const bAnnuler = bouton(commandes, "Annuler", () => {
          confirmation = undefined;
          rendreListe({ id: role.id, action: "supprimer" });
        });
        if (focusCible?.id === role.id && focusCible.action === "annuler") boutonAFocus = bAnnuler;
      } else {
        bouton(commandes, "Modifier", () => {
          editer(role, true);
          rendreListe();
        });
        bouton(commandes, "Dupliquer", () => void lancer(
          () => actions.duplicate(role.id),
          "Rôle « " + role.name + " » dupliqué.",
        ));
        if (!depart.includes(role.id)) {
          const bSupprimer = bouton(commandes, "Supprimer", () => {
            confirmation = role.id;
            rendreListe({ id: role.id, action: "annuler" });
          }, "equipe-danger");
          if (focusCible?.id === role.id && focusCible.action === "supprimer") boutonAFocus = bSupprimer;
        }
      }

      const info = donnees.tools.find((t) => t.tool === role.tool);
      const metas = element("div", undefined, ligne);
      metas.classList.add("equipe-metas");
      const texteOutil = info
        ? info.label
        : role.tool || "non disponible";
      const ligneOutil = meta(metas, "Outil :", texteOutil, info ? undefined : "equipe-alerte");
      if (!info && role.tool) element("span", "Outil non installé ou indisponible", ligneOutil);
      const modeleChoisi = !role.model ? general(role.tool)
        : role.model === "auto" ? modelLabel("auto")
        : role.model === "__default__" ? modelLabel("")
        : role.tool === "codex" ? donnees.codexModels?.find(({ model }) => model === role.model)?.label ?? role.model + " (non disponible)"
        : modelLabel(role.model);
      meta(metas, "Modèle :", modeleChoisi || "celui habituel de l’outil");
      element("p", decrireDroits(role), ligne).classList.add("equipe-droits-texte");

      const texteMission = element("p", role.mission, ligne);
      texteMission.classList.add("equipe-mission");
      if (role.mission.length > 160 || role.mission.includes("\n")) {
        texteMission.tabIndex = 0;
        texteMission.setAttribute("aria-label", "Mission de " + role.name);
      }
    }
    boutonAFocus?.focus();
  }

  liste.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && confirmation) {
      event.preventDefault();
      const id = confirmation;
      confirmation = undefined;
      rendreListe({ id, action: "supprimer" });
    }
  });

  genre.addEventListener("change", montrerDroits);
  outil.addEventListener("change", () => modeles(["auto", "__default__"].includes(choixModele.value) ? choixModele.value : INHERIT));
  choixModele.addEventListener("change", saisirModele);
  formulaire.addEventListener("submit", (event) => {
    event.preventDefault();
    const selection = choixModele.disabled ? INHERIT : choisi();
    const role = {
      name: nom.value,
      mission: mission.value,
      kind: genre.value,
      tool: outil.value || null,
      ...(selection === INHERIT ? {} : { model: selection }),
      rights: genre.value === "work" ? cases.filter((c) => c.checked).map((c) => c.value) : [],
    };
    const estEdition = Boolean(edition);
    const id = edition;
    const nomAffiche = nom.value.trim();
    void lancer(
      () => estEdition ? actions.update(id, role) : actions.create(role),
      estEdition ? "Rôle « " + nomAffiche + " » enregistré." : "Rôle « " + nomAffiche + " » créé.",
      () => editer(),
    );
  });
  affectation.addEventListener("submit", (event) => {
    event.preventDefault();
    const task = tache.value, id = affecte.value;
    if (!task || !id) return;
    effacer();
    void lancer(async () => {
      const p = await actions.previewAssign(task, id);
      if (task !== tache.value || id !== affecte.value) return;
      // Un modèle choisi par X n'a pas à être confirmé : seul le choix de Relay l'est.
      if (!p.agent.automatic) {
        await actions.assign(task, id, p.token);
        afficherMessage("Affectation enregistrée pour la tâche " + task + ".");
        return;
      }
      proposition = { task, id, token: p.token };
      const noms = Object.fromEntries(donnees.tools.map((t) => [t.tool, t.label]));
      choixAffectation.textContent = p.agent.name + ", avec " + [agentChoice(p.agent, noms), p.agent.routingReason].filter(Boolean).join(". ");
      confirmer.hidden = choixAffectation.hidden = false;
      proposer.hidden = true;
    }, "");
  });

  editer();
  vue = (prochaines) => {
    donnees = prochaines;
    if (edition && !donnees.roles.some((r) => r.id === edition)) editer();
    if (confirmation && !donnees.roles.some((r) => r.id === confirmation)) confirmation = undefined;
    outils(premierDessin ? donnees.tools[0]?.tool ?? "" : outil.value);
    modeles(choixModele.disabled ? INHERIT : choixModele.value);
    premierDessin = false;
    rendreListe();

    const ancienneTache = tache.value;
    const ancienRole = affecte.value;
    const taches = donnees.tasks ?? [];
    const roles = donnees.roles.filter((role) => role.kind !== "plan" && donnees.tools.some((t) => t.tool === role.tool));
    options(tache, [["", "Choisir une tâche"], ...taches.map(({ id, objective }) => [id, id + " · " + objective])]);
    options(affecte, [["", "Choisir un rôle"], ...roles.map(({ id, name, kind }) => [id, name + " (" + types[kind] + ")"])]);
    if (taches.some(({ id }) => id === ancienneTache)) tache.value = ancienneTache;
    if (roles.some(({ id }) => id === ancienRole)) affecte.value = ancienRole;
    affectation.hidden = !taches.length;
    videAffectation.hidden = Boolean(taches.length);
    proposer.disabled = !roles.length;
    noteAffectation.hidden = !taches.length || Boolean(roles.length);
    noteAffectation.textContent = "Aucun rôle de développement ou de vérification n’a d’outil disponible.";
  };
}

export function dessiner(donnees) {
  vue?.(donnees);
}
