const familles = ["demandes", "plans", "lancements", "autorisations", "changements", "preuves", "validations", "erreurs"];
const absent = "non disponible";
const formatDateLocale = new Intl.DateTimeFormat("fr", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

function dateLocale(iso) {
  if (!iso || iso === absent) return absent;
  const parsed = new Date(iso);
  return Number.isNaN(parsed.getTime()) ? iso : formatDateLocale.format(parsed);
}

function element(nom, texte, classe) {
  const noeud = document.createElement(nom);
  if (texte !== undefined) noeud.textContent = texte;
  if (classe) noeud.className = classe;
  return noeud;
}

function bouton(texte, type = "button", classe) {
  const noeud = element("button", texte, classe);
  noeud.type = type;
  return noeud;
}

function filtre(formulaire, titre, nom, type) {
  const etiquette = element("label", titre);
  const champ = element(type === "select" ? "select" : "input");
  champ.name = nom;
  if (type === "select") {
    for (const famille of ["", ...familles]) {
      const option = element("option", famille || "Toutes");
      option.value = famille;
      champ.append(option);
    }
  } else champ.type = type;
  etiquette.append(champ);
  formulaire.append(etiquette);
  return champ;
}

function carte(row, charger) {
  const estErreur = row.famille === "erreurs";
  const carte = element("li", undefined, estErreur ? "journal-carte journal-erreur" : "journal-carte");
  const details = element("details");
  const resume = element("summary", undefined, "journal-resume");
  const date = element("time", dateLocale(row.date), "journal-date");
  date.dateTime = row.date;
  date.title = row.date;
  const action = element("strong", row.action, "journal-action");
  const auteur = element("span", row.auteur, "journal-auteur");
  if (estErreur) {
    resume.append(element("span", "Erreur", "journal-badge-erreur"), action, date, auteur);
  } else {
    resume.append(action, date, auteur);
  }
  const contenu = element("div", undefined, "journal-contenu");
  contenu.append(element("p", "Événement nº " + row.seq + " · " + dateLocale(row.date) + " (" + row.date + ")"));
  contenu.append(element("p", "Raison : " + row.raison));
  contenu.append(element("p", "Détail : " + row.detail));
  const origine = element("details");
  const liens = element("dl");
  origine.append(element("summary", "Causes"), liens);
  const message = element("p");
  message.setAttribute("role", "status");
  origine.append(message);
  let charge = false;
  origine.addEventListener("toggle", async () => {
    if (!origine.open || charge) return;
    charge = true;
    message.className = "";
    message.textContent = "Chargement des causes…";
    try {
      const causes = await charger({ seq: row.seq });
      for (const [cle, titre] of Object.entries({
        demande: "Demande", plan: "Plan", decisionPlan: "Décision sur le plan",
        contrat: "Contrat", acceptation: "Contrat accepté",
        lancement: "Lancement", demandeAction: "Demande d’autorisation", accord: "Accord",
      })) {
        const cause = causes?.[cle];
        liens.append(element("dt", titre), element("dd", typeof cause === "string" ? cause
          : cause ? "#" + cause.seq + " · " + cause.action + " · " + cause.auteur
          : absent));
      }
      message.textContent = "";
    } catch {
      charge = false;
      message.className = "journal-statut-erreur";
      message.textContent = "Causes non disponibles. Rouvre le détail pour réessayer.";
    }
  });
  contenu.append(origine);
  details.append(resume, contenu);
  carte.append(details);
  if (row.taches.length) {
    const taches = element("div", undefined, "journal-taches");
    for (const taskId of row.taches) {
      const lien = element("a", taskId, "journal-tache");
      lien.href = "#tache-" + encodeURIComponent(taskId);
      lien.title = "Voir la tâche " + taskId;
      lien.setAttribute("aria-label", "Voir la tâche " + taskId);
      taches.append(lien);
    }
    carte.append(taches);
  }
  return carte;
}

function creerNavigation(label) {
  const nav = element("nav", undefined, "journal-pages");
  nav.setAttribute("aria-label", label);
  const indicateur = element("span", "Page 1", "journal-page-info");
  const precedente = bouton("Page précédente");
  const suivante = bouton("Page suivante");
  const copier = bouton("Copier la page");
  precedente.disabled = suivante.disabled = copier.disabled = true;
  nav.append(precedente, suivante, indicateur, copier);
  return { nav, indicateur, precedente, suivante, copier };
}

function resumePage(page, numeroPage, aDesFiltres) {
  if (!page.rows.length) {
    return aDesFiltres ? "Aucun événement pour ces filtres." : "Aucun événement.";
  }
  const debut = "Page " + numeroPage + " : " + page.rows.length + (page.rows.length > 1 ? " événements affichés" : " événement affiché");
  if (page.nextBefore !== null) return debut + ". Il y en a d’autres à la page suivante.";
  return debut + ". Fin du journal.";
}

export function monter(racine, { charger }) {
  const section = element("section", undefined, "journal");
  const titre = element("h2", "Journal");
  titre.tabIndex = -1;
  const formulaire = element("form", undefined, "journal-filtres");
  const champs = [
    filtre(formulaire, "Tâche", "taskId", "search"),
    filtre(formulaire, "Auteur", "auteur", "search"),
    filtre(formulaire, "Famille", "famille", "select"),
    filtre(formulaire, "Du (UTC)", "du", "date"),
    filtre(formulaire, "Au (UTC)", "au", "date"),
    filtre(formulaire, "Texte", "texte", "search"),
  ];
  const actionsFiltres = element("div", undefined, "journal-filtres-actions");
  const effacer = bouton("Effacer");
  actionsFiltres.append(bouton("Filtrer", "submit"), effacer);
  formulaire.append(actionsFiltres);
  const noteDates = element(
    "p",
    "Les dates affichées sont à l’heure de ton ordinateur. Les filtres Du et Au suivent l’heure universelle (UTC), avec quelques heures de décalage.",
    "journal-note"
  );
  const message = element("p", undefined, "journal-statut");
  message.setAttribute("role", "status");
  const navHaut = creerNavigation("Pages du journal (haut)");
  const navBas = creerNavigation("Pages du journal (bas)");
  const navigations = [navHaut, navBas];
  const liste = element("ul", undefined, "journal-liste");
  const copie = element("textarea", undefined, "journal-copie");
  copie.readOnly = true;
  copie.hidden = true;
  copie.setAttribute("aria-label", "Texte du journal à copier");
  section.append(titre, formulaire, noteDates, message, navHaut.nav, liste, navBas.nav, copie);
  racine.replaceChildren(section);

  let filtres = {};
  let pages = [undefined];
  let page = { rows: [], nextBefore: null };
  let requete = 0;

  function majNavigation({ desactive = false, copieActive = !desactive && page.rows.length > 0 } = {}) {
    const labelPage = "Page " + pages.length;
    for (const n of navigations) {
      n.indicateur.textContent = labelPage;
      n.precedente.disabled = desactive || pages.length < 2;
      n.suivante.disabled = desactive || page.nextBefore === null;
      n.copier.disabled = !copieActive;
    }
  }

  function lireChamps() {
    return Object.fromEntries(champs.map((champ) => [champ.name, champ.value.trim()]));
  }

  async function afficher(nouveauxFiltres, curseurs, focus = false) {
    const numero = ++requete;
    message.className = "journal-statut";
    message.textContent = "Chargement du journal…";
    copie.hidden = true;
    majNavigation({ desactive: true });
    try {
      const resultat = await charger({ ...nouveauxFiltres, avant: curseurs.at(-1) });
      if (numero !== requete) return;
      liste.replaceChildren(...resultat.rows.map((row) => carte(row, charger)));
      filtres = nouveauxFiltres;
      pages = curseurs;
      page = resultat;
      const aDesFiltres = Object.values(filtres).some(Boolean);
      message.textContent = resumePage(page, pages.length, aDesFiltres);
      if (focus) titre.focus();
    } catch {
      if (numero === requete) {
        message.className = "journal-statut journal-statut-erreur";
        message.textContent = "Le journal n’a pas pu être chargé.";
      }
    } finally {
      if (numero === requete) majNavigation();
    }
  }

  formulaire.addEventListener("submit", (e) => {
    e.preventDefault();
    void afficher(lireChamps(), [undefined]);
  });
  effacer.addEventListener("click", () => {
    for (const champ of champs) champ.value = "";
    void afficher({}, [undefined]);
    champs[0].focus();
  });
  for (const n of navigations) {
    n.precedente.addEventListener("click", () => void afficher(filtres, pages.slice(0, -1), true));
    n.suivante.addEventListener("click", () => void afficher(filtres, [...pages, page.nextBefore], true));
    n.copier.addEventListener("click", async () => {
      const numero = requete;
      for (const nav of navigations) nav.copier.disabled = true;
      message.className = "journal-statut";
      try {
        const texte = await charger({ ...filtres, avant: page.rows[0].seq + 1, export: true });
        if (numero !== requete) return;
        try {
          await navigator.clipboard.writeText(texte);
          if (numero === requete) message.textContent = "Page copiée.";
        } catch {
          if (numero !== requete) return;
          copie.value = texte;
          copie.hidden = false;
          copie.select();
          message.textContent = "Le texte est sélectionné. Appuie sur Ctrl+C pour le copier.";
        }
      } catch {
        if (numero === requete) {
          message.className = "journal-statut journal-statut-erreur";
          message.textContent = "Le texte à copier n’est pas disponible.";
        }
      } finally {
        if (numero === requete) {
          for (const nav of navigations) nav.copier.disabled = page.rows.length === 0;
        }
      }
    });
  }
  void afficher(filtres, pages);
}
