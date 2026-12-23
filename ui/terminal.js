
import { Ecran, texteLigne, touche, texteColle } from "./terminal-ecran.js";

const PALETTE = [
  "#181818", "#d85c5c", "#82c76d", "#e2c36c", "#739ce3", "#c38bd7", "#69c4c8", "#dedede",
  "#777777", "#ff8585", "#a7e98d", "#ffe495", "#a1bcff", "#e6aef7", "#92e6e9", "#ffffff",
];
const ETATS = { actif: "Actif", fini: "Fini", erreur: "Erreur" };
const ORIGINES = { toi: "Toi", relay: "Relay" };
let numero = 0;

function el(tag, classe, texte = "") {
  const n = document.createElement(tag);
  n.className = classe;
  n.textContent = texte;
  return n;
}

function bouton(texte, clic) {
  const n = el("button", "", texte);
  n.type = "button";
  n.addEventListener("click", clic);
  return n;
}

function couleur(n, fond) {
  if (n === null) return fond ? "var(--terminal-fond)" : "var(--terminal-texte)";
  if (typeof n === "string") return n;
  if (n < 16) return PALETTE[n];
  if (n >= 232) {
    const gris = 8 + 10 * (n - 232);
    return "rgb(" + gris + " " + gris + " " + gris + ")";
  }
  const cube = [0, 95, 135, 175, 215, 255];
  n -= 16;
  return "rgb(" + cube[Math.floor(n / 36)] + " " + cube[Math.floor(n / 6) % 6] + " " + cube[n % 6] + ")";
}

function styles(prefixe) {
  const feuille = new CSSStyleSheet();
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, feuille];
  const actifs = new Map(), libres = [];
  return {
    prendre(style) {
      const cle = JSON.stringify([style.fg, style.bg, style.flags]);
      let entree = actifs.get(cle);
      if (!entree) {
        const i = libres.pop() ?? feuille.cssRules.length;
        const classe = prefixe + "-" + i;
        const { fg, bg, flags } = style, inverse = flags & 8;
        const texte = inverse ? couleur(bg, true) : couleur(fg, false);
        const fond = inverse ? couleur(fg, false) : couleur(bg, true);
        const regle = "." + classe + "{color:" + texte + ";background-color:" + fond +
          ";font-weight:" + (flags & 1 ? "bold" : "normal") +
          ";font-style:" + (flags & 2 ? "italic" : "normal") +
          ";text-decoration:" + (flags & 4 ? "underline" : "none") + "}";
        if (i < feuille.cssRules.length) feuille.deleteRule(i);
        feuille.insertRule(regle, i);
        entree = { classe, i, cle, usages: 0 };
        actifs.set(cle, entree);
      }
      entree.usages++;
      return entree;
    },
    rendre(entrees) {
      for (const entree of entrees) {
        if (--entree.usages) continue;
        actifs.delete(entree.cle);
        libres.push(entree.i);
      }
    },
    retirer() {
      document.adoptedStyleSheets = document.adoptedStyleSheets.filter((n) => n !== feuille);
    },
  };
}

function dessinerLigne(r, cases, curseur, montre) {
  const morceaux = [], couleurs = [];
  let texte = "", style = null, fin = cases.length;
  while (fin > curseur + 1 && cases[fin - 1] === " ") fin--;
  function ajouter(contenu, s, large, actif) {
    if (!s && !large && !actif) {
      const n = document.createTextNode("");
      n.textContent = contenu;
      morceaux.push(n);
      return;
    }
    const n = el("span", "", contenu);
    if (s && (s.fg !== null || s.bg !== null || s.flags)) {
      const entree = montre.prendre(s);
      n.classList.add(entree.classe);
      couleurs.push(entree);
    }
    if (large) n.classList.add("terminal-large");
    if (actif) n.classList.add("terminal-curseur");
    morceaux.push(n);
  }
  for (let x = 0; x < fin; x++) {
    const c = cases[x];
    if (c === null) continue;
    const s = c?.style ?? null, double = c?.large ?? false;
    const actif = x === curseur || (double && x + 1 === curseur);
    const caractere = typeof c === "string" ? c : c.texte;
    if (texte && (s !== style || double || actif)) {
      ajouter(texte, style, false, false);
      texte = "";
    }
    style = s;
    if (double || actif) ajouter(caractere, s, double, actif);
    else texte += caractere;
  }
  if (texte) ajouter(texte, style, false, false);
  r.noeud.replaceChildren(...morceaux);
  montre.rendre(r.couleurs);
  r.couleurs = couleurs;
  r.version = cases.version;
  r.curseur = curseur;
}

// Le pont fournit les métadonnées et transmet les fragments dans l'ordre reçu du moteur.
export function monter(racine, { ouvrir, envoyer, redimensionner, fermer, changements, lister }) {
  const prefixe = "relay-terminal-" + ++numero;
  const palette = styles(prefixe);
  const sessions = new Map(), dessinees = new Map();
  const fermes = new Set();
  let active = null, cadre = 0, detruit = false, listeEnCours = 0, revision = 0, ongletNumero = 0;
  let selection = "", trouve = null, cherche = 0, suivre = true;
  let taille = { cols: 80, rows: 24 };
  const bloc = el("section", "terminal");
  bloc.setAttribute("aria-label", "Terminaux");
  const barre = el("div", "terminal-barre");
  const onglets = el("div", "terminal-onglets");
  onglets.setAttribute("role", "tablist");
  onglets.setAttribute("aria-label", "Terminaux ouverts");
  const outils = el("div", "terminal-barre");
  const recherche = el("input", "terminal-recherche");
  recherche.type = "search";
  recherche.placeholder = "Chercher dans l’historique";
  recherche.setAttribute("aria-label", recherche.placeholder);
  const infos = el("p", "terminal-infos");
  infos.setAttribute("role", "status");
  const resultat = el("span", "terminal-resultat");
  resultat.setAttribute("role", "status");
  const erreur = el("p", "terminal-erreur");
  erreur.setAttribute("role", "alert");
  erreur.hidden = true;
  const panneau = el("div", "terminal-panneau");
  panneau.id = prefixe + "-panneau";
  const aide = el("p", "terminal-aide", "Échap puis Tab (ou Maj+Tab) pour sortir du terminal.");
  aide.id = prefixe + "-aide";
  const manuel = el("p", "terminal-aide", "Ouvert dans ton vrai projet : tes commandes le modifient tout de suite.");
  manuel.title = "Ce terminal est ouvert dans ton vrai projet, pas dans une copie. Tes commandes le modifient tout de suite.";
  manuel.hidden = true;
  const pied = el("div", "terminal-pied");
  const fenetre = el("div", "terminal-fenetre");
  fenetre.tabIndex = 0;
  fenetre.setAttribute("aria-label", "Sortie et saisie du terminal");
  fenetre.setAttribute("aria-describedby", aide.id);
  fenetre.setAttribute("role", "region");
  const lignes = el("div", "terminal-lignes");
  const mesure = el("span", "terminal-mesure", "0000000000");
  mesure.setAttribute("aria-hidden", "true");
  fenetre.append(lignes, mesure);
  const nouveau = bouton("Nouveau terminal", async () => {
    nouveau.disabled = true;
    erreur.hidden = true;
    const depart = revision;
    try {
      const terminal = await ouvrir(taille);
      if (!detruit && !fermes.has(terminal.id)) {
        choisir(fusionner(terminal, depart));
        fenetre.hidden = false;
        fenetre.focus();
      }
    } catch (e) { signaler(e); }
    finally { nouveau.disabled = false; }
  });
  const fermerBouton = bouton("Fermer", async () => {
    const s = active;
    if (!s || s.fermeture) return;
    if (s.etat === "actif" && !window.confirm("Ce terminal est encore actif. Le fermer arrêtera son programme. Continuer ?")) return;
    const focus = document.activeElement === fermerBouton || document.activeElement === s.onglet;
    s.fermeture = true;
    peint();
    try {
      await fermer(s.id);
      if (detruit) return;
      fermes.add(s.id);
      sessions.delete(s.id);
      s.onglet.remove();
      if (active === s) choisir(sessions.values().next().value ?? null);
      if (focus) (active?.onglet ?? nouveau).focus();
    } catch (e) { signaler(e); }
    finally { s.fermeture = false; peint(); }
  });
  const suivant = bouton("Suivant", () => chercher(1));
  const precedent = bouton("Précédent", () => chercher(-1));
  const copier = bouton("Copier la sélection", async () => {
    const texte = selectionLocale() || selection;
    if (!texte) { resultat.textContent = "Sélectionne du texte dans le terminal."; return; }
    try { await navigator.clipboard.writeText(texte); resultat.textContent = "Sélection copiée."; }
    catch { signaler("La copie n’a pas été autorisée par le navigateur."); }
  });
  // Demandé par X : rien n'est relevé pendant qu'une commande tourne.
  const changes = bouton("Fichiers changés", async () => {
    const s = active;
    if (!s) return;
    changes.disabled = true;
    try {
      const r = await changements(s.id);
      if (detruit || active !== s) return;
      const groupes = [["Ajouté", r.added], ["Modifié", r.modified], ["Supprimé", r.deleted]].filter(([, f]) => f.length);
      const total = groupes.reduce((n, [, f]) => n + f.length, 0);
      const notes = [total > 200 && `${total - 200} autres fichiers ne sont pas montrés.`, !r.complete && "Relevé incomplet : ce projet est trop grand, ou un dossier est illisible."].filter(Boolean);
      const fichiers = groupes.flatMap(([mot, f]) => f.map((nom) => el("li", "", `${mot} : ${nom}`))).slice(0, 200);
      const liste = el("ul", "");
      liste.append(...fichiers);
      changesListe.replaceChildren(el("p", "terminal-aide", total ? "Depuis l’ouverture de ce terminal, par toi ou par Relay :" : "Aucun fichier changé depuis l’ouverture de ce terminal."),
        ...(total ? [liste] : []), ...notes.map((n) => el("p", "terminal-aide", n)));
      changesListe.hidden = false;
      peint();
    } catch (e) { signaler(e); }
    finally { changes.disabled = !active; }
  });
  changes.title = "Compare les fichiers du projet avec leur état à l’ouverture de ce terminal";
  const changesListe = el("div", "terminal-changements");
  changesListe.setAttribute("role", "status");
  changesListe.hidden = true;
  const revenir = bouton("Quitter la saisie", () => (active?.onglet ?? nouveau).focus());
  revenir.className = "terminal-sortie";
  pied.append(aide, revenir);
  barre.append(onglets, nouveau);
  outils.append(recherche, precedent, suivant, copier, changes, fermerBouton);
  panneau.append(infos, manuel, outils, resultat, changesListe, fenetre, pied);
  bloc.append(barre, erreur, panneau);
  racine.replaceChildren(bloc);

  function signaler(e) {
    if (detruit) return;
    erreur.textContent = e?.message || (typeof e === "string" ? e : "Erreur du terminal.");
    erreur.hidden = false;
  }

  function peint() {
    if (!cadre && !detruit) cadre = requestAnimationFrame(dessiner);
  }

  function versMoteur(s, action) {
    s.envois = s.envois.then(() => {
      if (!detruit && !s.fermeture && s.etat === "actif") return action();
    }).catch(signaler);
  }

  function fusionner(d, depart = Infinity) {
    let s = sessions.get(d.id);
    if (!s) {
      const onglet = bouton("", () => choisir(s));
      onglet.id = prefixe + "-onglet-" + ++ongletNumero;
      onglet.setAttribute("role", "tab");
      onglet.setAttribute("aria-controls", panneau.id);
      s = { id: d.id, onglet, ecran: new Ecran(d.cols ?? taille.cols, d.rows ?? taille.rows),
        cols: d.cols, rows: d.rows, envois: Promise.resolve(), etiquette: "", fermeture: false,
        revisions: {} };
      sessions.set(d.id, s);
      onglets.append(onglet);
    }
    for (const champ of ["etat", "origine", "commande", "detail"]) {
      if (Object.hasOwn(d, champ) && (s.revisions[champ] ?? 0) <= depart) {
        s[champ] = d[champ];
        s.revisions[champ] = ++revision;
      }
    }
    if (!active) choisir(s);
    peint();
    return s;
  }

  function choisir(s) {
    if (active === s) return;
    active = s;
    suivre = true;
    trouve = null;
    cherche = 0;
    selection = "";
    recherche.value = "";
    resultat.textContent = "";
    changesListe.hidden = true;
    peint();
  }

  function ajuster(s) {
    const rect = mesure.getBoundingClientRect();
    if (!fenetre.clientWidth || !rect.width || !rect.height) return;
    const style = globalThis.getComputedStyle?.(fenetre);
    const largeur = fenetre.clientWidth - (parseFloat(style?.paddingLeft) || 0) - (parseFloat(style?.paddingRight) || 0);
    const hauteur = fenetre.clientHeight - (parseFloat(style?.paddingTop) || 0) - (parseFloat(style?.paddingBottom) || 0);
    if (largeur <= 0 || hauteur <= 0) return;
    taille = {
      cols: Math.max(1, Math.min(1000, Math.floor(largeur * 10 / rect.width))),
      rows: Math.max(1, Math.min(1000, Math.floor(hauteur / rect.height))),
    };
    if (s?.etat !== "actif" || s.fermeture || (s.cols === taille.cols && s.rows === taille.rows)) return;
    const { cols, rows } = taille;
    s.ecran.redimensionner(cols, rows);
    s.cols = cols;
    s.rows = rows;
    versMoteur(s, async () => {
      try { await redimensionner(s.id, cols, rows); }
      catch (e) {
        if (s.cols === cols && s.rows === rows) { s.cols = undefined; s.rows = undefined; }
        throw e;
      }
    });
  }

  function vue(ecran) {
    return ecran.alternatif ? ecran.lignes : [...ecran.historique, ...ecran.lignes];
  }

  function dessiner() {
    cadre = 0;
    const s = active;
    ajuster(s);
    for (const t of sessions.values()) {
      const nom = t.ecran.titre || t.commande || "Terminal";
      const suffixe = t.etat === "fini" ? " (fini)" : t.etat === "erreur" ? " (erreur)" : "";
      const etiquette = (ORIGINES[t.origine] ?? "non disponible") + " · " + nom + suffixe;
      if (t.etiquette !== etiquette) { t.etiquette = etiquette; t.onglet.textContent = etiquette; }
      t.onglet.dataset.etat = t.etat ?? "";
      t.onglet.setAttribute("aria-selected", String(t === s));
      t.onglet.tabIndex = t === s ? 0 : -1;
    }
    const vide = !s;
    bloc.classList.toggle("terminal-vide", vide);
    onglets.hidden = vide;
    outils.hidden = vide;
    resultat.hidden = vide;
    fenetre.hidden = vide;
    pied.hidden = vide;
    panneau.setAttribute("role", s ? "tabpanel" : "group");
    if (s) panneau.setAttribute("aria-labelledby", s.onglet.id);
    else panneau.removeAttribute("aria-labelledby");
    const etat = s ? (ETATS[s.etat] ?? "non disponible") : "Aucun terminal ouvert.";
    const nom = s ? (s.ecran.titre || s.commande || "Terminal") : "";
    const commande = s && s.commande && s.commande !== nom ? s.commande : "";
    const info = s ? [etat, s.detail, commande].filter(Boolean).join(" · ") : etat;
    if (infos.textContent !== info) infos.textContent = info;
    manuel.hidden = vide || s.origine !== "toi";
    fermerBouton.disabled = !s || s.fermeture;
    fermerBouton.title = s?.etat === "actif"
      ? "Arrête le programme actif et ferme le terminal"
      : "Ferme l’onglet du terminal";
    recherche.disabled = precedent.disabled = suivant.disabled = copier.disabled = !s;
    if (!s) {
      lignes.replaceChildren();
      for (const r of dessinees.values()) palette.rendre(r.couleurs);
      dessinees.clear();
      return;
    }
    const ecran = s.ecran;
    const cases = vue(ecran);
    const curseur = ecran.curseur;
    const rangee = curseur.visible ? ecran.lignes[curseur.y] : null;
    const garder = new Set(cases);
    const ancre = suivre ? null : lignes.children[Math.floor(fenetre.scrollTop / mesure.getBoundingClientRect().height)];
    const avant = ancre?.offsetTop;
    for (const [c, r] of dessinees) {
      if (garder.has(c)) continue;
      r.noeud.remove();
      palette.rendre(r.couleurs);
      dessinees.delete(c);
    }
    let ici = lignes.firstChild;
    for (const c of cases) {
      let r = dessinees.get(c);
      if (!r) {
        r = { noeud: el("div", "terminal-ligne"), couleurs: [], version: -1, curseur: -1 };
        dessinees.set(c, r);
      }
      const x = c === rangee ? curseur.x : -1;
      if (r.version !== c.version || r.curseur !== x) dessinerLigne(r, c, x, palette);
      if (r.noeud !== ici) lignes.insertBefore(r.noeud, ici);
      ici = r.noeud.nextSibling;
      const correspond = c === trouve;
      if (r.noeud.classList.contains("terminal-trouve") !== correspond) {
        r.noeud.classList.toggle("terminal-trouve", correspond);
      }
    }
    if (cherche) {
      const cible = dessinees.get(trouve)?.noeud;
      if (cible) fenetre.scrollTop = cible.offsetTop - fenetre.clientHeight / 2;
      cherche = 0;
    } else if (suivre) fenetre.scrollTop = fenetre.scrollHeight;
    else if (ancre?.isConnected) fenetre.scrollTop += ancre.offsetTop - avant;
  }

  function chercher(sens) {
    const terme = recherche.value.toLocaleLowerCase();
    const cases = active ? vue(active.ecran) : [];
    const index = trouve ? cases.indexOf(trouve) : -1;
    const depart = index >= 0 ? index : sens > 0 ? -1 : 0;
    trouve = null;
    if (terme) {
      for (let i = 1; i <= cases.length; i++) {
        const pos = (depart + i * sens + cases.length) % cases.length;
        if (texteLigne(cases[pos]).toLocaleLowerCase().includes(terme)) {
          trouve = cases[pos];
          suivre = false;
          cherche = sens;
          break;
        }
      }
    }
    resultat.textContent = trouve ? "Correspondance à la ligne " + (cases.indexOf(trouve) + 1) + "." :
      terme ? "Aucune correspondance." : "";
    peint();
  }

  function selectionLocale() {
    const s = document.getSelection();
    return s && !s.isCollapsed && lignes.contains(s.anchorNode) && lignes.contains(s.focusNode) ? s.toString() : "";
  }

  function retenirSelection() {
    const texte = selectionLocale();
    if (texte) selection = texte;
    else if (lignes.contains(document.getSelection()?.anchorNode)) selection = "";
  }

  onglets.addEventListener("keydown", (e) => {
    const choix = [...sessions.values()], i = choix.indexOf(active);
    if (i < 0) return;
    const n = { ArrowRight: (i + 1) % choix.length, ArrowLeft: (i + choix.length - 1) % choix.length,
      Home: 0, End: choix.length - 1 }[e.key];
    if (typeof n !== "number") return;
    e.preventDefault();
    choisir(choix[n]);
    choix[n].onglet.focus();
  });
  recherche.addEventListener("input", () => { trouve = null; chercher(1); });
  recherche.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); chercher(e.shiftKey ? -1 : 1); }
  });
  fenetre.addEventListener("scroll", () => {
    suivre = fenetre.scrollHeight - fenetre.clientHeight - fenetre.scrollTop <= 2;
  });
  fenetre.addEventListener("pointerdown", () => { selection = ""; });
  document.addEventListener("selectionchange", retenirSelection);
  let sortie = false;
  let morte = 0; // 1 après une touche morte, 2 quand le navigateur compose la lettre suivante
  fenetre.addEventListener("blur", () => { sortie = false; morte = 0; });
  fenetre.addEventListener("keydown", (e) => {
    const s = active;
    const sortir = sortie && e.key === "Tab" && !e.altKey && !e.ctrlKey;
    sortie = false;
    if (sortir || e.defaultPrevented || s?.etat !== "actif" || s.fermeture) return;
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.getModifierState("AltGraph")) {
      const key = e.key.toLowerCase();
      if (key === "v" || (key === "c" && selectionLocale())) return;
      if (key === "f") { e.preventDefault(); recherche.focus(); return; }
    }
    // Touche morte (^, ¨, ~ ou `) : le navigateur compose la lettre suivante et la donne à « keypress ».
    if (e.key === "Dead") { morte = 1; return; }
    if (morte && ["Shift", "AltGraph", "Control", "Alt", "CapsLock"].includes(e.key)) return;
    const raccourci = (e.ctrlKey || e.altKey || e.metaKey) && !e.getModifierState("AltGraph");
    morte = morte === 1 && [...e.key].length === 1 && !raccourci ? 2 : 0;
    if (morte) return;
    const texte = touche(e, s.ecran.application, s.ecran.pave);
    if (!texte) return;
    e.preventDefault();
    sortie = e.key === "Escape" && !e.altKey && !e.ctrlKey && !e.metaKey;
    versMoteur(s, () => envoyer(s.id, texte));
  });
  fenetre.addEventListener("keypress", (e) => {
    const s = active;
    if (morte !== 2 || [...e.key].length !== 1 || s?.etat !== "actif" || s.fermeture) return;
    e.preventDefault();
    versMoteur(s, () => envoyer(s.id, e.key));
  });
  fenetre.addEventListener("paste", (e) => {
    const s = active;
    if (s?.etat !== "actif" || s.fermeture) return;
    e.preventDefault();
    const texte = e.clipboardData?.getData("text/plain");
    if (!texte || (/[\r\n]/.test(texte) && !window.confirm("Coller plusieurs lignes dans le terminal ?"))) return;
    const contenu = texteColle(texte, s.ecran.collage);
    versMoteur(s, () => envoyer(s.id, contenu));
  });
  const observateur = new ResizeObserver(peint);
  observateur.observe(fenetre);

  async function actualiser() {
    const demande = ++listeEnCours;
    const depart = revision;
    try {
      const liste = await lister();
      if (detruit || demande !== listeEnCours) return;
      for (const terminal of liste) if (!fermes.has(terminal.id)) fusionner(terminal, depart);
    } catch (e) { if (demande === listeEnCours) signaler(e); }
  }

  function recevoir(d) {
    if (detruit || fermes.has(d.id)) return;
    const s = fusionner(d);
    if (typeof d.texte === "string") {
      const reponses = s.ecran.ecrire(d.texte).join("");
      // Une sortie relue contient d'anciennes questions du programme : ne plus y répondre.
      if (reponses && !d.rejeu) versMoteur(s, () => envoyer(s.id, reponses));
    }
    peint();
  }

  function demonter() {
    detruit = true;
    cancelAnimationFrame(cadre);
    observateur.disconnect();
    document.removeEventListener("selectionchange", retenirSelection);
    palette.retirer();
    bloc.remove();
  }

  peint();
  actualiser();
  return { recevoir, actualiser, demonter };
}
