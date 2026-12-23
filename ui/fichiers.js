function element(balise, texte, classe) {
  const noeud = document.createElement(balise);
  if (texte !== undefined) noeud.textContent = texte;
  if (classe) noeud.className = classe;
  return noeud;
}

export function monter(racine, { lister, chercher, lire }) {
  const vue = element("section", undefined, "relay-fichiers");
  const formulaire = element("form", undefined, "fichiers-recherche");
  formulaire.setAttribute("role", "search");
  const requete = element("input");
  requete.type = "search";
  requete.required = true;
  requete.setAttribute("aria-label", "Texte à rechercher");
  const mode = element("select");
  mode.setAttribute("aria-label", "Type de recherche");
  for (const [valeur, texte] of [["texte", "Dans le contenu"], ["nom", "Par nom de fichier"]]) {
    const option = element("option", texte);
    option.value = valeur;
    mode.append(option);
  }
  const casse = element("input");
  casse.type = "checkbox";
  const etiquette = element("label", " Respecter la casse");
  etiquette.prepend(casse);
  mode.addEventListener("change", () => { casse.disabled = mode.value === "nom"; });
  const lancer = element("button", "Chercher");
  const annuler = element("button", "Annuler");
  annuler.type = "button";
  annuler.disabled = true;
  formulaire.append(requete, mode, etiquette, lancer, annuler);

  const etat = element("p", undefined, "fichiers-etat");
  etat.setAttribute("role", "status");
  const resultats = element("ul", undefined, "fichiers-resultats");
  resultats.hidden = true;
  resultats.setAttribute("aria-label", "Résultats de recherche");
  const panneaux = element("div", undefined, "fichiers-panneaux");
  const navigation = element("div", undefined, "fichiers-navigation");
  const arbre = element("ul");
  arbre.setAttribute("role", "tree");
  arbre.setAttribute("aria-label", "Fichiers du projet");
  const etatArbre = element("p");
  etatArbre.setAttribute("role", "status");
  navigation.append(arbre, etatArbre);
  const lecture = element("div", "Choisis un fichier à lire.", "fichiers-lecture");
  panneaux.append(navigation, lecture);
  vue.append(formulaire, etat, resultats, panneaux);
  racine.append(vue);

  let recherche;
  let demande = 0;
  let actif;
  let selection;
  const noeuds = new WeakMap();

  function pointer(item, focus) {
    if (actif) actif.tabIndex = -1;
    actif = item;
    actif.tabIndex = 0;
    if (focus) actif.focus();
  }

  async function ouvrir(chemin, ligne) {
    const id = ++demande;
    const titre = element("h3", chemin);
    const message = element("p", "Chargement…");
    message.setAttribute("role", "status");
    lecture.replaceChildren(titre, message);
    try {
      const fichier = await lire(chemin);
      if (id !== demande) return;
      if (fichier.message !== undefined) {
        message.textContent = fichier.message;
        return;
      }
      const lignes = fichier.texte.split(/\r\n|\r|\n/);
      const taillePage = 500;
      let page = Math.floor(((ligne ?? 1) - 1) / taillePage);
      message.textContent = fichier.coupe ? "Affichage limité à 1 Mo." : "";
      const pagination = element("div", undefined, "fichiers-pages");
      const avant = element("button", "Lignes précédentes");
      const apres = element("button", "Lignes suivantes");
      const position = element("span");
      position.setAttribute("role", "status");
      pagination.append(avant, position, apres);
      const bloc = element("div", undefined, "fichiers-texte");
      lecture.append(pagination, bloc);

      function afficher(saut) {
        const debut = page * taillePage;
        const fin = Math.min(lignes.length, debut + taillePage);
        avant.disabled = debut === 0;
        apres.disabled = fin === lignes.length;
        position.textContent = `${debut + 1}–${fin} sur ${lignes.length}`;
        pagination.hidden = lignes.length <= taillePage;
        const fragment = document.createDocumentFragment();
        let visee;
        for (let i = debut; i < fin; i++) {
          const rangee = element("div", undefined, "fichiers-rangee");
          rangee.append(element("span", String(i + 1)), element("code", lignes[i]));
          if (i + 1 === ligne) {
            rangee.classList.add("fichiers-visee");
            rangee.tabIndex = -1;
            visee = rangee;
          }
          fragment.append(rangee);
        }
        bloc.replaceChildren(fragment);
        bloc.scrollTop = 0;
        if (saut && visee) {
          visee.focus({ preventScroll: true });
          visee.scrollIntoView({ block: "nearest" });
        }
      }

      if (ligne > lignes.length) {
        page = 0;
        message.append(" Le résultat dépasse la partie affichée.");
      }
      avant.addEventListener("click", () => { page--; afficher(false); });
      apres.addEventListener("click", () => { page++; afficher(false); });
      afficher(true);
    } catch {
      if (id === demande) message.textContent = "Fichier inaccessible ou modifié pendant la lecture.";
    }
  }

  function activer(item) {
    const dossier = noeuds.get(item);
    const { entree, enfants } = dossier;
    if (enfants) {
      const ouvert = item.getAttribute("aria-expanded") === "true";
      item.setAttribute("aria-expanded", String(!ouvert));
      enfants.hidden = ouvert;
      if (!ouvert && !dossier.charge && !enfants.hasAttribute("aria-busy")) {
        void remplir(enfants, entree.chemin, item);
      }
      return;
    }
    selection?.setAttribute("aria-selected", "false");
    item.setAttribute("aria-selected", "true");
    selection = item;
    if (entree.secret) {
      demande++;
      lecture.replaceChildren(element("h3", entree.chemin), element("p", "contenu caché"));
    } else {
      void ouvrir(entree.chemin);
    }
  }

  async function remplir(groupe, chemin, parent) {
    groupe.setAttribute("aria-busy", "true");
    etatArbre.textContent = "Chargement…";
    try {
      const entrees = await lister(chemin);
      const fragment = document.createDocumentFragment();
      for (const entree of entrees) {
        const item = element("li");
        item.setAttribute("role", "treeitem");
        item.setAttribute("aria-selected", "false");
        item.tabIndex = -1;
        const libelle = entree.nom + (entree.secret ? " (contenu caché)" : "");
        item.setAttribute("aria-label", libelle);
        const rang = element("span", libelle, "fichiers-libelle");
        rang.addEventListener("click", () => { pointer(item, true); activer(item); });
        item.append(rang);
        let enfants;
        if (entree.dossier && !entree.secret) {
          enfants = element("ul");
          enfants.setAttribute("role", "group");
          enfants.hidden = true;
          item.setAttribute("aria-expanded", "false");
          item.append(enfants);
        }
        noeuds.set(item, { entree, enfants });
        fragment.append(item);
      }
      groupe.append(fragment);
      if (parent) noeuds.get(parent).charge = true;
      if (!parent && groupe.firstElementChild) pointer(groupe.firstElementChild, false);
      etatArbre.textContent = entrees.length ? "" : "Dossier vide.";
    } catch {
      etatArbre.textContent = "Dossier inaccessible.";
    } finally {
      groupe.removeAttribute("aria-busy");
    }
  }

  arbre.addEventListener("keydown", (event) => {
    const item = event.target.closest('[role="treeitem"]');
    if (!noeuds.has(item)) return;
    const visibles = [...arbre.querySelectorAll('[role="treeitem"]')].filter((ligne) => !ligne.closest("[hidden]"));
    const index = visibles.indexOf(item);
    const ouvert = item.getAttribute("aria-expanded");
    let suivant;
    switch (event.key) {
      case "ArrowDown": suivant = visibles[index + 1]; break;
      case "ArrowUp": suivant = visibles[index - 1]; break;
      case "Home": suivant = visibles[0]; break;
      case "End": suivant = visibles.at(-1); break;
      case "ArrowRight":
        if (ouvert === "false") activer(item);
        if (ouvert === "true") suivant = noeuds.get(item).enfants.firstElementChild;
        break;
      case "ArrowLeft":
        if (ouvert === "true") activer(item);
        else suivant = item.parentElement.closest('[role="treeitem"]');
        break;
      case "Enter":
      case " ": activer(item); break;
      default: return;
    }
    event.preventDefault();
    if (suivant) pointer(suivant, true);
  });
  void remplir(arbre, ".");

  annuler.addEventListener("click", () => recherche?.abort());
  formulaire.addEventListener("submit", async (event) => {
    event.preventDefault();
    recherche?.abort();
    const controle = new AbortController();
    recherche = controle;
    annuler.disabled = false;
    resultats.replaceChildren();
    resultats.hidden = true;
    etat.textContent = "Recherche en cours…";
    try {
      const reponse = await chercher(requete.value, {
        mode: mode.value, majuscules: casse.checked, signal: controle.signal,
      });
      if (recherche !== controle) return;
      controle.signal.throwIfAborted();
      for (const resultat of reponse.resultats) {
        const ligne = element("li");
        const chemin = resultat.fichier ?? resultat.chemin;
        const position = resultat.ligne ? ` · Ligne ${resultat.ligne}, colonne ${resultat.colonne}` : "";
        const cache = resultat.secret ? " (contenu caché)" : "";
        const bouton = element("button", chemin + position + cache);
        bouton.addEventListener("click", () => { void ouvrir(chemin, resultat.ligne); });
        ligne.append(bouton);
        if (resultat.extrait !== undefined) ligne.append(element("code", resultat.extrait));
        resultats.append(ligne);
      }
      resultats.hidden = !reponse.resultats.length;
      etat.textContent = reponse.limiteAtteinte ? "500 résultats affichés." :
        `${reponse.resultats.length} résultat(s).`;
      if (reponse.ignores) {
        const { binaires, tropGrands, illisibles } = reponse.ignores;
        etat.append(` Ignorés pendant la recherche · Binaires ou encodage inconnu ${binaires}, plus de 2 Mo ${tropGrands}, illisibles ${illisibles}.`);
      }
    } catch {
      if (recherche === controle) {
        etat.textContent = controle.signal.aborted ? "Recherche annulée." : "Recherche impossible.";
      }
    } finally {
      if (recherche === controle) {
        recherche = undefined;
        annuler.disabled = true;
      }
    }
  });

  return () => {
    demande++;
    const controle = recherche;
    recherche = undefined;
    controle?.abort();
    vue.remove();
  };
}
