const formatDate = new Intl.DateTimeFormat("fr", { dateStyle: "short", timeStyle: "medium" });
const titresCauses = {
  demande: "Demande", plan: "Plan", decisionPlan: "Décision sur le plan",
  contrat: "Contrat", acceptation: "Contrat accepté", lancement: "Lancement",
  demandeAction: "Demande d’autorisation", accord: "Accord",
};

function element(nom, texte, classe) {
  const noeud = document.createElement(nom);
  if (texte !== undefined) noeud.textContent = texte;
  if (classe) noeud.className = classe;
  return noeud;
}

function liste(titre, valeurs, vide) {
  const section = element("section");
  section.append(element("h3", titre));
  if (valeurs.length) {
    const ul = element("ul");
    for (const valeur of valeurs) ul.append(element("li", valeur));
    section.append(ul);
  } else section.append(element("p", vide, "journal-note"));
  return section;
}

function carte(etape, libelles, chargerCauses) {
  const article = element("article", undefined, "card");
  const date = new Date(etape.date);
  const meta = element("p", undefined, "journal-resume");
  const heure = element("time", Number.isNaN(date.getTime()) ? etape.date : formatDate.format(date), "journal-date");
  heure.dateTime = etape.date;
  meta.append(heure, element("span", etape.auteur, "journal-auteur"));
  article.append(element("h3", etape.titre), meta);
  const raison = element("p", etape.raison, "journal-contenu");
  article.append(raison);
  article.append(
    liste("État des tâches", Object.entries(etape.etats).map(([id, etat]) =>
      id + " · " + (Object.hasOwn(libelles, etat) ? libelles[etat] : etat)), "Aucune tâche à cette étape."),
    liste("Fichiers mentionnés", etape.fichiers, "Aucun fichier mentionné à cette étape."),
  );
  const details = element("details");
  const message = element("p", undefined, "journal-statut");
  message.setAttribute("role", "status");
  details.append(element("summary", "Causes"), message);
  article.append(details);

  let demande = false;
  details.addEventListener("toggle", async () => {
    if (!details.open || demande) return;
    demande = true;
    message.textContent = "Chargement des causes…";
    try {
      const causes = await chargerCauses(etape.seq);
      const liens = element("dl", undefined, "journal-contenu");
      for (const [cle, titre] of Object.entries(titresCauses)) {
        const cause = causes?.[cle];
        if (!cause || cause === "non disponible") continue;
        liens.append(element("dt", titre), element("dd", typeof cause === "string"
          ? cause : "#" + cause.seq + " · " + cause.titre + " · " + cause.auteur));
      }
      if (liens.childElementCount) details.append(liens);
      message.textContent = liens.childElementCount ? "" : "Aucune cause disponible.";
    } catch {
      demande = false;
      message.textContent = "Causes indisponibles. Rouvre le détail pour réessayer.";
    }
  });
  return article;
}

export function monter(boite, { charger, chargerCauses }) {
  const section = element("section", undefined, "journal");
  const filtres = element("div", undefined, "journal-filtres");
  const etiquette = element("label", "Tâche");
  const tache = element("select");
  etiquette.append(tache);
  filtres.append(etiquette);

  const nav = element("nav", undefined, "journal-pages");
  nav.setAttribute("aria-label", "Navigation du Replay");
  const precedent = element("button", "Précédent");
  const suivant = element("button", "Suivant");
  precedent.type = suivant.type = "button";
  const curseur = element("input");
  curseur.type = "range";
  curseur.min = "1";
  curseur.setAttribute("aria-label", "Étape dans la page");
  nav.append(precedent, curseur, suivant);
  const statut = element("p", undefined, "journal-statut");
  statut.setAttribute("role", "status");
  const contenu = element("div");
  section.append(element("h2", "Replay"), filtres, nav, statut, contenu);
  boite.replaceChildren(section);

  let page, enCours = false, position = 0, requete = 0;
  let filtre = "", bornes = [undefined];

  function commandes() {
    const total = page?.etapes.length ?? 0;
    nav.hidden = total === 0;
    curseur.disabled = enCours || total < 2;
    curseur.max = String(Math.max(1, total));
    curseur.value = String(position + 1);
    for (const [bouton, indisponible] of [
      [precedent, !total || (position === 0 && page.nextBefore === null)],
      [suivant, !total || (position === total - 1 && bornes.length === 1)],
    ]) bouton.setAttribute("aria-disabled", String(enCours || indisponible));
  }

  function afficher() {
    commandes();
    const etape = page.etapes[position];
    contenu.replaceChildren(...(etape ? [carte(etape, page.libelles, chargerCauses)] : []));
    statut.className = "journal-statut";
    const annonce = etape ? `Étape ${position + 1} sur ${page.etapes.length} dans cette page · événement nº ${etape.seq}`
      : "Aucune étape à afficher.";
    statut.textContent = annonce;
    curseur.setAttribute("aria-valuetext", annonce);
  }

  async function chargerPage(taskId, nouvellesBornes, derniere) {
    const numero = ++requete;
    enCours = true;
    statut.className = "journal-statut";
    statut.textContent = "Chargement du Replay…";
    commandes();
    try {
      const resultat = await charger({ taskId, avant: nouvellesBornes.at(-1) });
      if (numero !== requete) return;
      page = resultat;
      filtre = taskId;
      bornes = nouvellesBornes;
      // En remontant puis en revenant, les événements arrivés entre-temps ne déplacent pas la page.
      if (bornes.length === 1 && bornes[0] === undefined && page.etapes.length) {
        bornes = [page.etapes.at(-1).seq + 1];
      }
      const tout = element("option", "Tout le projet");
      tout.value = "";
      tache.replaceChildren(tout, ...page.taches.map((id) => {
        const option = element("option", id);
        option.value = id;
        return option;
      }));
      tache.value = filtre;
      position = derniere ? Math.max(0, page.etapes.length - 1) : 0;
      afficher();
    } catch {
      if (numero !== requete) return;
      tache.value = filtre;
      statut.className = "journal-statut journal-statut-erreur";
      statut.textContent = "Le Replay n’a pas pu être chargé.";
    } finally {
      if (numero === requete) {
        enCours = false;
        commandes();
      }
    }
  }

  tache.addEventListener("change", () => void chargerPage(tache.value, [undefined], true));
  curseur.addEventListener("input", () => {
    position = Number(curseur.value) - 1;
    afficher();
  });
  precedent.addEventListener("click", () => {
    if (precedent.getAttribute("aria-disabled") === "true") return;
    if (position === 0) void chargerPage(filtre, [...bornes, page.nextBefore], true);
    else { position--; afficher(); }
  });
  suivant.addEventListener("click", () => {
    if (suivant.getAttribute("aria-disabled") === "true") return;
    if (position === page.etapes.length - 1) void chargerPage(filtre, bornes.slice(0, -1), false);
    else { position++; afficher(); }
  });
  void chargerPage("", [undefined], true);
}
