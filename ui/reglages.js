const page = document.documentElement;
const etroit = window.matchMedia("(max-width: 1000px)");
const noms = { projets: "Projets", taches: "Tâches" };
const visibles = { projets: !etroit.matches, taches: !etroit.matches };
const commandes = new Map();

function afficherPanneaux() {
  for (const [nom, { panneau, bouton }] of commandes) {
    if (!visibles[nom] && panneau.contains(document.activeElement)) bouton.focus();
    panneau.hidden = !visibles[nom];
    bouton.setAttribute("aria-expanded", String(visibles[nom]));
    bouton.title = `${visibles[nom] ? "Masquer" : "Afficher"} le panneau ${noms[nom]}`;
  }
  page.dataset.panneaux = Object.keys(noms).filter((nom) => visibles[nom]).join(" ");
}

/** Montre un panneau caché, par exemple pour suivre un lien vers une tâche. */
export function ouvrirPanneau(nom) {
  if (etroit.matches) for (const autre of Object.keys(noms)) visibles[autre] = false;
  visibles[nom] = true;
  afficherPanneaux();
}

let affichage = {};
export function appliquer(preferences) {
  const { theme, densite, projets, taches } = preferences ?? {};
  page.dataset.theme = theme === "clair" || theme === "sombre" ? theme : "windows";
  page.dataset.densite = densite === "compacte" ? "compacte" : "confortable";
  const panneaux = { projets: projets !== false, taches: taches !== false };
  for (const nom of Object.keys(noms)) {
    if (panneaux[nom] !== affichage[nom]) visibles[nom] = !etroit.matches && panneaux[nom];
  }
  affichage = panneaux;
  afficherPanneaux();
}

etroit.addEventListener("change", () => {
  for (const nom of Object.keys(noms)) visibles[nom] = !etroit.matches && affichage[nom] !== false;
  afficherPanneaux();
});

function element(tag, texte) {
  const n = document.createElement(tag);
  if (texte !== undefined) n.textContent = texte;
  return n;
}

function bouton(texte, branche) {
  const b = element("button", texte);
  b.type = "button";
  b.addEventListener("click", branche);
  return b;
}

const champs = [
  ["theme", "Thème", [["windows", "Comme Windows"], ["clair", "Clair"], ["sombre", "Sombre"]]],
  ["densite", "Densité", [["confortable", "Confortable"], ["compacte", "Compacte"]]],
  ["projets", "Panneau Projets", [[true, "Afficher"], [false, "Masquer"]]],
  ["taches", "Panneau Tâches", [[true, "Afficher"], [false, "Masquer"]]],
];

export function monter(racine, { lire, enregistrer }) {
  const barre = element("div");
  barre.className = "commandes-reglages";
  racine.querySelector("header").append(barre);
  for (const [nom, selecteur] of [["projets", "nav"], ["taches", "aside"]]) {
    const panneau = racine.querySelector(`.columns > ${selecteur}`);
    panneau.id ||= `panneau-${nom}`;
    const commande = bouton(noms[nom], () => {
      const ouvrir = !visibles[nom];
      if (ouvrir) ouvrirPanneau(nom);
      else { visibles[nom] = false; afficherPanneaux(); }
      if (ouvrir) {
        panneau.tabIndex = -1;
        panneau.focus();
      }
    });
    commande.className = "bouton-panneau";
    commande.setAttribute("aria-controls", panneau.id);
    panneau.addEventListener("keydown", (e) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault();
      visibles[nom] = false;
      afficherPanneaux();
      commande.focus();
    });
    commandes.set(nom, { panneau, bouton: commande });
    barre.append(commande);
  }

  const dialogue = element("dialog");
  dialogue.id = "d-reglages";
  dialogue.setAttribute("aria-labelledby", "titre-reglages");
  const titre = element("h2", "Réglages");
  titre.id = "titre-reglages";
  const formulaire = element("form");
  const portee = element("select");
  portee.autofocus = true;
  const aidePortee = element("p", "« Tous les projets » s’applique par défaut. « Ce projet » remplace ces valeurs pour le projet ouvert.");
  aidePortee.id = "aide-portee";
  aidePortee.className = "muted";
  portee.setAttribute("aria-describedby", aidePortee.id);
  const labelPortee = element("label", "Réglages pour");
  labelPortee.append(portee);
  const choix = element("fieldset");
  choix.append(element("legend", "Apparence"));
  const erreur = element("p");
  erreur.className = "error";
  erreur.setAttribute("role", "alert");
  const actions = element("div");
  actions.className = "row end";
  const annuler = bouton("Annuler", () => dialogue.close());
  const sauver = element("button", "Enregistrer");
  sauver.className = "main-action";
  const ouvrir = bouton("Réglages", () => {
    erreur.textContent = "";
    dialogue.showModal();
    void charger();
  });
  ouvrir.setAttribute("aria-haspopup", "dialog");
  barre.append(ouvrir);
  const confirmation = element("p");
  confirmation.className = "confirmation-reglages";
  confirmation.setAttribute("role", "status");
  confirmation.setAttribute("aria-live", "polite");
  let chronoConfirmation;
  function confirmer(message) {
    clearTimeout(chronoConfirmation);
    confirmation.textContent = message;
    chronoConfirmation = setTimeout(() => { confirmation.textContent = ""; }, 3500);
  }
  actions.append(annuler, sauver);
  formulaire.append(labelPortee, aidePortee, choix, erreur, actions);
  dialogue.append(titre, formulaire);
  racine.append(dialogue, confirmation);
  afficherPanneaux();

  const adresse = element("input");
  adresse.name = "adresse";
  adresse.spellcheck = false;
  const isolation = element("fieldset");
  const labelAdresse = element("label", "Adresse contactée");
  labelAdresse.append(adresse);
  isolation.append(element("legend", "Vérifier l’isolation"), labelAdresse,
    element("p", "Avant de lancer Codex, Relay ouvre cette page depuis la zone protégée pour vérifier qu’elle est bloquée, puis sans protection pour vérifier qu’elle existe. Aucun fichier ni message n’est envoyé."));
  isolation.lastChild.className = "muted";
  formulaire.insertBefore(isolation, erreur);

  let lecture, enCours = false;
  function occuper(occupe) {
    enCours = occupe;
    portee.disabled = choix.disabled = isolation.disabled = sauver.disabled = annuler.disabled = occupe;
  }
  dialogue.addEventListener("cancel", (e) => { if (enCours) e.preventDefault(); });
  dialogue.addEventListener("close", () => ouvrir.focus());

  function option(valeur, texte) {
    const n = element("option", texte);
    n.value = valeur;
    return n;
  }

  function dessiner() {
    const local = portee.value === "projet";
    const { preferences, projet } = lecture;
    const actuel = local
      ? (Object.hasOwn(preferences.projets, projet) ? preferences.projets[projet] : {})
      : preferences.general;
    isolation.hidden = local;
    adresse.value = lecture.adresse ?? "";
    choix.replaceChildren(element("legend", "Apparence"));
    for (const [cle, texte, options] of champs) {
      const label = element("label", texte);
      const select = element("select");
      select.name = cle;
      if (local) select.append(option("", "Comme les réglages généraux"));
      for (const [valeur, nom] of options) select.append(option(valeur, nom));
      if (Object.hasOwn(actuel, cle)) select.value = String(actuel[cle]);
      label.append(select);
      choix.append(label);
    }
  }

  async function charger() {
    occuper(true);
    try {
      lecture = await lire();
      portee.replaceChildren(option("general", "Tous les projets"));
      if (lecture.projet) portee.append(option("projet", "Ce projet"));
      dessiner();
    } catch (e) {
      lecture = undefined;
      erreur.textContent = e?.message || "Impossible de lire les réglages.";
    } finally {
      occuper(false);
      portee.disabled = choix.disabled = sauver.disabled = !lecture;
      (lecture ? portee : annuler).focus();
    }
  }

  portee.addEventListener("change", dessiner);
  formulaire.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (enCours || !lecture) return;
    const projet = portee.value === "projet" ? lecture.projet : undefined;
    const valeurs = new FormData(formulaire);
    const saisie = {};
    for (const [cle, , options] of champs) {
      const trouve = options.find(([valeur]) => String(valeur) === valeurs.get(cle));
      if (trouve) saisie[cle] = trouve[0];
    }
    if (!projet) saisie.adresse = adresse.value.trim();
    erreur.textContent = "";
    occuper(true);
    try {
      await enregistrer(saisie, projet);
      dialogue.close();
      confirmer("Réglages enregistrés.");
    } catch (e) {
      erreur.textContent = e?.message || "Impossible d’enregistrer les réglages.";
    } finally {
      occuper(false);
      if (dialogue.open) sauver.focus();
    }
  });
}
