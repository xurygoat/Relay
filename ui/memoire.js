let panneau;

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
  return [e.id, e.type, e.texte, e.date, e.source]
    .some((valeur) => valeur.normalize("NFC").toLocaleLowerCase("fr").includes(terme));
}

function ligne(e) {
  const li = element("li");
  const meta = element("small", `${e.type} · ${e.source} · ${e.date} · ${e.id}`);
  li.append(meta, element("p", e.texte));
  return li;
}

function lireVue(vue) {
  const bloc = element("div");
  const liste = element("ul");
  for (const e of vue.entrees) liste.append(ligne(e));
  for (const a of vue.anomalies) liste.append(element("li", `Ligne ${a.ligne} mal formée · ${a.texte}`));
  bloc.append(liste.childElementCount ? liste : element("p", "Mémoire vide."));
  return bloc;
}

export function monter(racine, actions) {
  const section = element("section");
  section.className = "memoire";
  section.append(element("h2", "Mémoire du projet"));

  const recherche = element("input");
  recherche.type = "search";
  const entrees = element("ul");
  const anomalies = element("ul");
  const propositions = element("ul");
  const etat = element("p");
  etat.setAttribute("role", "status");
  const conflit = element("div");
  conflit.className = "memoire-conflit";
  conflit.hidden = true;

  const formulaire = element("form");
  const titre = element("h3", "Ajouter une entrée");
  const type = element("select");
  for (const valeur of ["décision", "fait"]) {
    const option = element("option", valeur);
    option.value = valeur;
    type.append(option);
  }
  const texte = element("textarea");
  texte.required = true;
  texte.rows = 4;
  const enregistrer = bouton("Ajouter", null, "submit");
  const annuler = bouton("Annuler la correction", reinitialiser);
  annuler.hidden = true;
  formulaire.append(titre, champ("Type", type), champ("Texte", texte), enregistrer, annuler);
  section.append(champ("Rechercher dans la mémoire", recherche), entrees, anomalies,
    element("h3", "Propositions"), propositions, formulaire, etat, conflit);
  racine.replaceChildren(section);

  let donnees;
  let correction;
  let enCours = false;

  function reinitialiser() {
    correction = undefined;
    formulaire.reset();
    titre.textContent = "Ajouter une entrée";
    enregistrer.textContent = "Ajouter";
    annuler.hidden = true;
  }

  function remplir() {
    entrees.replaceChildren();
    anomalies.replaceChildren();
    propositions.replaceChildren();
    enregistrer.disabled = enCours || !donnees;
    annuler.disabled = enCours;
    texte.readOnly = enCours;
    type.disabled = enCours;
    if (!donnees) {
      entrees.append(element("li", "Mémoire non disponible."));
      return;
    }
    const { vue } = donnees;
    for (const e of vue.entrees) {
      if (!correspond(e, recherche.value)) continue;
      const li = ligne(e);
      const corriger = bouton("Corriger", () => {
        titre.textContent = `Corriger l’entrée ${e.id}`;
        type.value = e.type;
        texte.value = e.texte;
        correction = { id: e.id, vue, texteInitial: e.texte, valeurInitiale: texte.value };
        enregistrer.textContent = "Enregistrer";
        annuler.hidden = false;
        texte.focus();
      });
      const supprimer = bouton("Supprimer", () => {
        if (window.confirm(`Supprimer l’entrée ${e.id} de la mémoire ?`)) {
          void agir(vue, () => actions.supprimer(vue.version, e.id), () => {
            if (correction?.id === e.id) reinitialiser();
          });
        }
      });
      corriger.disabled = supprimer.disabled = enCours;
      li.append(corriger, supprimer);
      entrees.append(li);
    }
    if (!entrees.childElementCount) {
      entrees.append(element("li", vue.entrees.length ? "Aucune entrée trouvée." : "Mémoire vide."));
    }
    for (const a of vue.anomalies) anomalies.append(element("li", `Ligne ${a.ligne} mal formée · ${a.texte}`));
    for (const e of donnees.propositions) {
      const li = ligne(e);
      const accepter = bouton("Accepter", () => void agir(vue, () => actions.accepter(vue.version, e.id)));
      const refuser = bouton("Refuser", () => void agir(vue, () => actions.refuser(e.id)));
      accepter.disabled = refuser.disabled = enCours;
      li.append(accepter, refuser);
      propositions.append(li);
    }
    if (!propositions.childElementCount) propositions.append(element("li", "Aucune proposition."));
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
