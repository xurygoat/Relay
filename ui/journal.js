const familles = ["demandes", "plans", "lancements", "autorisations", "changements", "preuves", "validations", "erreurs"];
const absent = "non disponible";

function element(nom, texte, classe) {
  const noeud = document.createElement(nom);
  if (texte !== undefined) noeud.textContent = texte;
  if (classe) noeud.className = classe;
  return noeud;
}

function bouton(texte, type = "button") {
  const noeud = element("button", texte);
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
  const carte = element("li", undefined, "journal-carte");
  const details = element("details");
  const resume = element("summary");
  const date = element("time", row.date);
  date.dateTime = row.date;
  resume.append(element("strong", row.action), date, element("span", row.auteur));
  const contenu = element("div", undefined, "journal-contenu");
  contenu.append(element("p", "Événement nº " + row.seq));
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
      message.textContent = "Causes non disponibles. Rouvre le détail pour réessayer.";
    }
  });
  contenu.append(origine);
  details.append(resume, contenu);
  carte.append(details);
  if (row.taches.length) {
    const taches = element("div", undefined, "journal-taches");
    for (const taskId of row.taches) {
      const lien = element("a", "Voir la tâche " + taskId);
      lien.href = "#tache-" + encodeURIComponent(taskId);
      taches.append(lien);
    }
    carte.append(taches);
  }
  return carte;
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
  formulaire.append(bouton("Filtrer", "submit"));
  const message = element("p");
  message.setAttribute("role", "status");
  const liste = element("ul", undefined, "journal-liste");
  const navigation = element("nav", undefined, "journal-pages");
  navigation.setAttribute("aria-label", "Pages du journal");
  const precedente = bouton("Page précédente");
  const suivante = bouton("Page suivante");
  const copier = bouton("Copier la page");
  precedente.disabled = suivante.disabled = copier.disabled = true;
  navigation.append(precedente, suivante, copier);
  const copie = element("textarea", undefined, "journal-copie");
  copie.readOnly = true;
  copie.hidden = true;
  copie.setAttribute("aria-label", "Texte du journal à copier");
  section.append(titre, formulaire, message, liste, navigation, copie);
  racine.replaceChildren(section);

  let filtres = {};
  let pages = [undefined];
  let page = { rows: [], nextBefore: null };
  let requete = 0;

  async function afficher(nouveauxFiltres, curseurs, focus = false) {
    const numero = ++requete;
    message.textContent = "Chargement du journal…";
    copie.hidden = true;
    precedente.disabled = suivante.disabled = copier.disabled = true;
    try {
      const resultat = await charger({ ...nouveauxFiltres, avant: curseurs.at(-1) });
      if (numero !== requete) return;
      liste.replaceChildren(...resultat.rows.map((row) => carte(row, charger)));
      filtres = nouveauxFiltres;
      pages = curseurs;
      page = resultat;
      message.textContent = page.rows.length ? page.rows.length + " événement(s)." : "Aucun événement.";
      if (focus) titre.focus();
    } catch {
      if (numero === requete) message.textContent = "Le journal n’a pas pu être chargé.";
    } finally {
      if (numero === requete) {
        precedente.disabled = pages.length < 2;
        suivante.disabled = page.nextBefore === null;
        copier.disabled = page.rows.length === 0;
      }
    }
  }

  formulaire.addEventListener("submit", (e) => {
    e.preventDefault();
    const nouveaux = Object.fromEntries(champs.map((champ) => [champ.name, champ.value.trim()]));
    void afficher(nouveaux, [undefined]);
  });
  precedente.addEventListener("click", () => void afficher(filtres, pages.slice(0, -1), true));
  suivante.addEventListener("click", () => void afficher(filtres, [...pages, page.nextBefore], true));
  copier.addEventListener("click", async () => {
    const numero = requete;
    copier.disabled = true;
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
      if (numero === requete) message.textContent = "Le texte à copier n’est pas disponible.";
    } finally {
      if (numero === requete) copier.disabled = false;
    }
  });
  void afficher(filtres, pages);
}
