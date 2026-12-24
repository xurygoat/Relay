let panneau;

const formatDate = new Intl.DateTimeFormat("fr", {
  dateStyle: "medium",
  timeStyle: "short",
});

function formaterDate(iso) {
  const temps = Date.parse(iso);
  if (!Number.isFinite(temps)) return iso;
  return formatDate.format(new Date(temps));
}

function element(tag, texte) {
  const node = document.createElement(tag);
  if (texte !== undefined) node.textContent = texte;
  return node;
}

function bouton(texte, action, type = "button") {
  const node = element("button", texte);
  node.type = type;
  if (action) node.addEventListener("click", action);
  return node;
}

function champ(texte, controle) {
  const label = element("label", texte);
  label.append(controle);
  return label;
}

function correspond(e, recherche) {
  const terme = recherche.trim().normalize("NFC").toLocaleLowerCase("fr");
  return [e.id, e.type, e.texte, e.date, formaterDate(e.date), e.source]
    .some((valeur) => valeur.normalize("NFC").toLocaleLowerCase("fr").includes(terme));
}

function badgeType(type) {
  const estDecision = type === "décision";
  const badge = element("span", estDecision ? "Décision" : "Fait");
  badge.className = `memoire-type ${estDecision ? "memoire-type-decision" : "memoire-type-fait"}`;
  return badge;
}

function ligne(e) {
  const li = element("li");
  li.className = `memoire-entree ${e.type === "décision" ? "memoire-decision" : "memoire-fait"}`;
  const meta = element("div");
  meta.className = "memoire-meta";
  meta.title = `Identifiant : ${e.id}`;
  const source = element("span", e.source);
  source.className = "memoire-source";
  const date = element("time", formaterDate(e.date));
  date.className = "memoire-date";
  date.dateTime = e.date;
  date.title = e.date;
  meta.append(badgeType(e.type), source, date);
  if (e.epinglee) {
    const epingle = element("span", "Épinglée");
    epingle.className = "memoire-type";
    meta.append(epingle);
  }
  li.append(meta, element("p", e.texte));
  return li;
}

function ligneAnomalie(a) {
  const li = element("li");
  li.className = "memoire-anomalie";
  li.append(
    element("strong", `Ligne ${a.ligne} non utilisée par Relay`),
    element("small", "Écrite à la main ou mal formée : elle est gardée dans le fichier, mais Relay ne l’utilise pas."),
    element("code", a.texte),
  );
  return li;
}

function lireVue(vue) {
  const bloc = element("div");
  const liste = element("ul");
  for (const e of vue.entrees) liste.append(ligne(e));
  for (const a of vue.anomalies) liste.append(ligneAnomalie(a));
  bloc.append(liste.childElementCount ? liste : element("p", "Mémoire vide."));
  return bloc;
}

export function monter(racine, actions) {
  const section = element("section");
  section.className = "memoire";
  section.append(element("h2", "Mémoire du projet"));

  const blocPropositions = element("section");
  blocPropositions.className = "memoire-propositions";
  blocPropositions.hidden = true;
  const titrePropositions = element("h3", "Propositions des agents à décider");
  const aidePropositions = element(
    "p",
    "Un agent propose d’ajouter ces éléments : accepte-les pour les garder en mémoire ou refuse-les.",
  );
  aidePropositions.className = "memoire-aide";
  const propositions = element("ul");
  blocPropositions.append(titrePropositions, aidePropositions, propositions);

  const recherche = element("input");
  recherche.type = "search";
  const entrees = element("ul");
  const anomalies = element("ul");
  anomalies.hidden = true;
  const etat = element("p");
  etat.className = "memoire-etat";
  etat.setAttribute("role", "status");
  const conflit = element("div");
  conflit.className = "memoire-conflit";
  conflit.hidden = true;

  const formulaire = element("form");
  formulaire.className = "memoire-formulaire";
  const titre = element("h3", "Ajouter une entrée");
  const apercu = element("p");
  apercu.className = "memoire-apercu";
  apercu.hidden = true;
  const type = element("select");
  for (const valeur of ["décision", "fait"]) {
    const option = element("option", valeur === "décision" ? "Décision" : "Fait");
    option.value = valeur;
    type.append(option);
  }
  const texte = element("textarea");
  texte.required = true;
  texte.rows = 4;
  const actionsFormulaire = element("div");
  actionsFormulaire.className = "memoire-actions";
  const enregistrer = bouton("Ajouter", null, "submit");
  const voirEntree = bouton("Voir l’entrée", () => {
    if (!correction) return;
    const cible = entrees.querySelector('[aria-current="true"]');
    cible?.scrollIntoView({ block: "nearest" });
  });
  voirEntree.hidden = true;
  const annuler = bouton("Annuler la correction", reinitialiser);
  annuler.hidden = true;
  actionsFormulaire.append(enregistrer, voirEntree, annuler);
  formulaire.append(titre, apercu, champ("Type", type), champ("Texte", texte), actionsFormulaire);

  section.append(
    blocPropositions,
    formulaire,
    etat,
    conflit,
    champ("Rechercher dans la mémoire", recherche),
    entrees,
    anomalies,
  );
  racine.replaceChildren(section);

  let donnees;
  let correction;
  let enCours = false;

  function reinitialiser() {
    correction = undefined;
    formulaire.classList.remove("memoire-edition");
    formulaire.reset();
    titre.textContent = "Ajouter une entrée";
    apercu.hidden = true;
    apercu.textContent = "";
    enregistrer.textContent = "Ajouter";
    voirEntree.hidden = true;
    annuler.hidden = true;
    remplir();
  }

  function remplir() {
    entrees.replaceChildren();
    anomalies.replaceChildren();
    propositions.replaceChildren();
    enregistrer.disabled = enCours || !donnees;
    annuler.disabled = enCours;
    voirEntree.disabled = enCours;
    texte.readOnly = enCours;
    type.disabled = enCours;
    if (!donnees) {
      blocPropositions.hidden = true;
      anomalies.hidden = true;
      entrees.append(element("li", "Mémoire non disponible."));
      return;
    }
    const { vue } = donnees;
    blocPropositions.hidden = !donnees.propositions.length;
    if (donnees.propositions.length) {
      const n = donnees.propositions.length;
      titrePropositions.textContent = n > 1
        ? `${n} propositions d’agents à décider`
        : "1 proposition d’agent à décider";
    }
    for (const e of donnees.propositions) {
      const li = ligne(e);
      const barre = element("div");
      barre.className = "memoire-actions";
      const accepter = bouton("Accepter", () => void agir(vue, () => actions.accepter(vue.version, e.id)));
      accepter.className = "main-action";
      const refuser = bouton("Refuser", () => void agir(vue, () => actions.refuser(e.id)));
      refuser.className = "refuse";
      accepter.disabled = refuser.disabled = enCours;
      barre.append(accepter, refuser);
      li.append(barre);
      propositions.append(li);
    }

    for (const e of vue.entrees) {
      if (!correspond(e, recherche.value)) continue;
      const li = ligne(e);
      const enEdition = correction?.id === e.id;
      if (enEdition) {
        li.classList.add("memoire-en-edition");
        li.setAttribute("aria-current", "true");
      }
      const barre = element("div");
      barre.className = "memoire-actions";
      const corriger = bouton(enEdition ? "En cours de correction" : "Corriger", () => {
        titre.textContent = `Corriger : ${e.type} · ${e.source}`;
        apercu.textContent = `Entrée du ${formaterDate(e.date)} : « ${e.texte} »`;
        apercu.hidden = false;
        type.value = e.type;
        texte.value = e.texte;
        correction = { id: e.id, vue, texteInitial: e.texte, valeurInitiale: texte.value };
        formulaire.classList.add("memoire-edition");
        enregistrer.textContent = "Enregistrer";
        voirEntree.hidden = false;
        annuler.hidden = false;
        remplir();
        formulaire.scrollIntoView({ block: "nearest" });
        texte.focus();
      });
      const supprimer = bouton("Supprimer", () => {
        if (window.confirm(`Supprimer cette entrée (${e.type} · ${e.source}) de la mémoire ?`)) {
          void agir(vue, () => actions.supprimer(vue.version, e.id), () => {
            if (correction?.id === e.id) reinitialiser();
          });
        }
      });
      const epingle = bouton(e.epinglee ? "Désépingler" : "Épingler", () => {
        const saisie = { type: e.type, texte: e.texte, epinglee: !e.epinglee };
        void agir(vue, () => actions.corriger(vue.version, e.id, saisie));
      });
      epingle.setAttribute("aria-label", `${epingle.textContent} l’entrée du ${formaterDate(e.date)} (${e.type} · ${e.source})`);
      epingle.disabled = enCours || enEdition;
      corriger.disabled = enCours || enEdition;
      supprimer.disabled = enCours;
      barre.append(corriger, epingle, supprimer);
      li.append(barre);
      entrees.append(li);
    }
    if (!entrees.childElementCount) {
      entrees.append(element("li", vue.entrees.length ? "Aucune entrée trouvée." : "Mémoire vide."));
    }
    anomalies.hidden = !vue.anomalies.length;
    for (const a of vue.anomalies) anomalies.append(ligneAnomalie(a));
  }

  async function agir(avant, action, apres) {
    if (enCours) return;
    enCours = true;
    etat.textContent = "";
    conflit.hidden = true;
    conflit.replaceChildren();
    remplir();
    try {
      const resultat = await action();
      donnees = resultat.donnees;
      if (resultat.ok) {
        apres?.();
        etat.textContent = "Modification enregistrée.";
      } else {
        const actuelle = donnees.vue;
        etat.textContent = "Le fichier a changé depuis sa lecture.";
        conflit.append(element("h3", "Version lue"), lireVue(avant),
          element("h3", "Version actuelle"), lireVue(actuelle));
        if (correction?.vue === avant && actuelle.entrees.some((e) => e.id === correction.id)) {
          conflit.append(bouton("Garder ma saisie et reprendre sur la version actuelle", () => {
            correction.vue = actuelle;
            conflit.hidden = true;
            texte.focus();
          }));
        }
        conflit.hidden = false;
      }
    } catch (e) {
      etat.textContent = e instanceof Error ? e.message : "La modification a échoué.";
    } finally {
      enCours = false;
      remplir();
    }
  }

  recherche.addEventListener("input", remplir);
  formulaire.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!donnees || !texte.value.trim()) return;
    const edition = correction;
    const saisie = {
      type: type.value,
      texte: edition && texte.value === edition.valeurInitiale ? edition.texteInitial : texte.value,
    };
    const vue = edition?.vue ?? donnees.vue;
    void agir(vue, () => edition
      ? actions.corriger(vue.version, edition.id, saisie)
      : actions.ajouter(vue.version, saisie), reinitialiser);
  });
  panneau = (nouvellesDonnees) => {
    donnees = nouvellesDonnees;
    remplir();
  };
  remplir();
}

export function dessiner(donnees) {
  panneau?.(donnees);
}
