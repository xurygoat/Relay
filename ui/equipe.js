const droits = [["write", "Modifier"], ["test", "Tester"], ["commit", "Créer un commit"]];
const types = { plan: "Planification", work: "Développement", review: "Vérification" };
const depart = ["atlas", "nova", "vega"];
let vue;

function element(tag, texte, parent) {
  const n = document.createElement(tag);
  if (texte !== undefined) n.textContent = texte;
  parent?.append(n);
  return n;
}

function bouton(parent, texte, action) {
  const b = element("button", texte, parent);
  b.type = "button";
  b.addEventListener("click", action);
  return b;
}

function champ(parent, texte, tag, longueur) {
  const label = element("label", texte, parent);
  const n = element(tag, undefined, label);
  if (longueur) n.maxLength = longueur;
  return n;
}

function options(select, choix) {
  select.replaceChildren();
  for (const [valeur, texte] of choix) {
    const option = element("option", texte, select);
    option.value = valeur;
  }
}

export function monter(racine, actions) {
  racine.replaceChildren();
  racine.classList.add("equipe");
  element("h2", "Équipe", racine);
  const message = element("p", "", racine);
  message.setAttribute("role", "status");
  const cadre = element("fieldset", undefined, racine);
  const liste = element("ul", undefined, cadre);
  const formulaire = element("form", undefined, cadre);
  const titre = element("h3", "Créer un rôle", formulaire);
  const nom = champ(formulaire, "Nom", "input", 60);
  const mission = champ(formulaire, "Mission", "textarea", 500);
  const genre = champ(formulaire, "Type", "select");
  options(genre, [["work", types.work], ["review", types.review], ["plan", types.plan]]);
  const outil = champ(formulaire, "Outil", "select");
  const modele = champ(formulaire, "Modèle", "input", 120);
  nom.required = mission.required = true;
  const maximum = element("fieldset", undefined, formulaire);
  element("legend", "Droits maximum", maximum);
  const lecture = element("p", "Lecture seule", formulaire);
  const cases = droits.map(([valeur, texte]) => {
    const entree = champ(maximum, texte, "input");
    entree.type = "checkbox";
    entree.value = valeur;
    return entree;
  });
  const enregistrer = element("button", "Créer", formulaire);
  enregistrer.type = "submit";
  const annuler = bouton(formulaire, "Annuler la modification", () => editer());

  const affectation = element("form", undefined, cadre);
  element("h3", "Proposer une affectation", affectation);
  const tache = champ(affectation, "Tâche", "select");
  const affecte = champ(affectation, "Rôle", "select");
  const proposer = element("button", "Proposer", affectation);
  proposer.type = "submit";
  tache.required = affecte.required = true;
  let donnees = { roles: [], tools: [], tasks: [] };
  let edition;
  let premierDessin = true;
  let occupe = false;

  async function lancer(action, apres) {
    if (occupe) return;
    occupe = cadre.disabled = true;
    message.textContent = "";
    try {
      await action();
      apres?.();
    } catch (erreur) {
      message.textContent = erreur?.message || "L’action a échoué.";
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
    if (valeur && !choix.some(([id]) => id === valeur)) choix.push([valeur, valeur + " (outil non installé ou indisponible)"]);
    options(outil, [["", "non disponible"], ...choix]);
    outil.value = valeur;
  }

  function editer(role) {
    edition = role?.id;
    titre.textContent = role ? "Modifier " + role.name : "Créer un rôle";
    enregistrer.textContent = role ? "Enregistrer" : "Créer";
    annuler.hidden = !role;
    nom.value = role?.name ?? "";
    mission.value = role?.mission ?? "";
    genre.value = role?.kind ?? "work";
    genre.disabled = Boolean(role && depart.includes(role.id));
    outils(role ? role.tool ?? "" : donnees.tools[0]?.tool ?? "");
    modele.value = role?.model ?? "";
    for (const entree of cases) entree.checked = role?.rights.includes(entree.value) ?? false;
    montrerDroits();
    if (role) nom.focus();
  }

  genre.addEventListener("change", montrerDroits);
  formulaire.addEventListener("submit", (event) => {
    event.preventDefault();
    const role = {
      name: nom.value, mission: mission.value, kind: genre.value, tool: outil.value || null,
      model: modele.value.trim(), rights: genre.value === "work" ? cases.filter((c) => c.checked).map((c) => c.value) : [],
    };
    void lancer(() => edition ? actions.update(edition, role) : actions.create(role), () => editer());
  });
  affectation.addEventListener("submit", (event) => {
    event.preventDefault();
    if (tache.value && affecte.value) void lancer(() => actions.assign(tache.value, affecte.value));
  });

  editer();
  vue = (prochaines) => {
    donnees = prochaines;
    outils(premierDessin ? donnees.tools[0]?.tool ?? "" : outil.value);

    premierDessin = false;
    liste.replaceChildren();
    for (const role of donnees.roles) {
      const ligne = element("li", undefined, liste);
      element("h3", role.name, ligne);
      const info = donnees.tools.find((t) => t.tool === role.tool);
      element("p", types[role.kind] + " · " + (info?.label ?? (role.tool || "non disponible")), ligne);
      if (!info) element("p", role.tool ? "Outil non installé ou indisponible" : "Outil non disponible", ligne);
      element("p", "Modèle : " + (role.model || info?.model || "non disponible"), ligne);
      const permis = droits.filter(([id]) => role.rights.includes(id)).map(([, texte]) => texte);
      element("p", permis.length ? "Droits maximum : " + permis.join(", ") : "Lecture seule", ligne);
      element("p", role.mission, ligne).classList.add("equipe-mission");
      const commandes = element("div", undefined, ligne);
      commandes.classList.add("equipe-commandes");
      bouton(commandes, "Modifier", () => editer(role));
      bouton(commandes, "Dupliquer", () => void lancer(() => actions.duplicate(role.id)));

      if (!depart.includes(role.id)) {
        bouton(commandes, "Supprimer", () => void lancer(() => actions.remove(role.id), () => {
          if (edition === role.id) editer();
        }));
      }
    }
    const ancienneTache = tache.value;
    const ancienRole = affecte.value;
    const taches = donnees.tasks ?? [];
    const roles = donnees.roles.filter((role) => role.kind !== "plan" && donnees.tools.some((t) => t.tool === role.tool));
    options(tache, [["", "Choisir une tâche"], ...taches.map(({ id, objective }) => [id, id + " · " + objective])]);
    options(affecte, [["", "Choisir un rôle"], ...roles.map(({ id, name }) => [id, name])]);
    if (taches.some(({ id }) => id === ancienneTache)) tache.value = ancienneTache;
    if (roles.some(({ id }) => id === ancienRole)) affecte.value = ancienRole;
    affectation.hidden = !taches.length;
    proposer.disabled = !roles.length;
  };
}

export function dessiner(donnees) {
  vue?.(donnees);
}
