// Onglets du milieu. Chaque écran est ouvert à la première visite et fermé quand X change de projet.
import * as bilan from "./bilan.js";
import * as equipe from "./equipe.js";
import * as fichiers from "./fichiers.js";
import * as journal from "./journal.js";
import * as memoire from "./memoire.js";
import * as mesures from "./mesures.js";
import { ouvrirPanneau } from "./reglages.js";
import * as replay from "./replay.js";
import * as terminal from "./terminal.js";
import * as timeline from "./timeline.js";

/** « agir(nom, donnees, signal) » parle au moteur pour le projet courant. */
export function panneaux({ barre, main, agir, erreur, rafraichir, retenir = () => {} }) {
  const boutons = new Map(), ouverts = new Map(), onglets = new Map();
  let projet = "", vue = {}, choisi = "discussion";

  /** Redessine seulement si les données ont changé : une saisie en cours reste en place. */
  function siChange(dessiner) {
    let avant;
    return (donnees) => { const cle = JSON.stringify(donnees); if (cle !== avant) { avant = cle; dessiner(donnees); } };
  }

  const ECRANS = {
    suivi: ["Suivi", (boite, appel) => {
      timeline.monter(boite, { setDue: async (task, date) => { await appel("setDue", { task, date }); } });
      const dessiner = siChange(timeline.dessiner);
      return { actualiser: async () => dessiner(await appel("timeline")) };
    }],
    fichiers: ["Fichiers", (boite, appel) => {
      const demonter = fichiers.monter(boite, {
        lister: async (chemin) => (await appel("fileList", { chemin })).entrees,
        lire: (chemin) => appel("fileRead", { chemin }),
        chercher: (texte, { mode, majuscules, signal }) => appel(mode === "nom" ? "fileFind" : "fileSearch", { texte, majuscules }, signal),
      });
      return { demonter };
    }],
    journal: ["Journal", (boite, appel) => {
      const charger = async ({ seq, export: copie, ...filtres }) => {
        if (seq !== undefined) return (await appel("history", { seq })).causes;
        const page = await appel("history", { filtres, export: copie === true });
        return copie ? page.texte : page;
      };
      // Relu à chaque ouverture, jamais pendant la lecture.
      return { ouvrir: () => journal.monter(boite, { charger }) };
    }],
    replay: ["Replay", (boite, appel) => ({
      ouvrir: () => replay.monter(boite, { charger: (options) => appel("replay", options), chargerCauses: async (seq) => (await appel("replay", { seq })).causes }),
    })],
    memoire: ["Mémoire", (boite, appel) => {
      memoire.monter(boite, {
        ajouter: (version, saisie) => appel("memoryAdd", { version, saisie }),
        corriger: (version, id, saisie) => appel("memoryFix", { version, id, saisie }),
        supprimer: (version, id) => appel("memoryDrop", { version, id }),
        accepter: (version, id) => appel("memoryAccept", { version, id }),
        refuser: (id) => appel("memoryRefuse", { id }),
      });
      const dessiner = siChange(memoire.dessiner);
      return { actualiser: async () => dessiner(await appel("memory")) };
    }],
    equipe: ["Équipe", (boite, appel) => {
      const puis = (nom, donnees) => async (...a) => { await appel(nom, donnees(...a)); await rafraichir(); };
      equipe.monter(boite, {
        create: puis("teamCreate", (role) => ({ role })), update: puis("teamUpdate", (id, role) => ({ id, role })),
        remove: puis("teamRemove", (id) => ({ id })), duplicate: puis("teamDuplicate", (id) => ({ id })),
        previewAssign: (task, id) => appel("teamAssignPreview", { task, id }),
        assign: puis("teamAssign", (task, id, token) => ({ task, id, token })),
      });
      const dessiner = siChange(equipe.dessiner);
      return { actualiser: async () => dessiner(vue.equipe) };
    }],
    mesures: ["Mesures", (boite, appel) => {
      mesures.monter(boite);
      const actualiser = async () => mesures.dessiner(await appel("measures"));
      const plafond = async (e) => {
        try { await appel("cap", { launches: e.detail.launches, minutes: e.detail.workMs / 60_000 }); await actualiser(); } catch (x) { erreur(x.message); }
      };
      boite.addEventListener("mesures:plafond", plafond);
      const horloge = setInterval(() => { if (!boite.hidden) actualiser().catch(() => {}); }, 5000);
      return { actualiser, demonter: () => { clearInterval(horloge); boite.removeEventListener("mesures:plafond", plafond); } };
    }],
    bilan: ["Bilan", (boite, appel) => {
      const dessiner = siChange(bilan.monter(boite));
      return { actualiser: async () => dessiner(await appel("bilan")) };
    }],
    terminal: ["Terminal", ouvrirTerminaux],
  };

  /** La page lit la sortie à la suite de ce qu'elle a déjà : rien n'est perdu ni doublé après une coupure. */
  function ouvrirTerminaux(boite, appel) {
    const lus = new Map();
    const lire = (id, rejeu = false) => {
      let l = lus.get(id);
      if (!l) lus.set(id, l = { depuis: 0, rejeu });
      if (l.occupe) { l.encore = true; return l.occupe; }
      return l.occupe = (async () => {
        try {
          do {
            l.encore = false;
            const r = await appel("terminalRead", { id, depuis: l.depuis });
            if (r.truncated) ecran.recevoir({ id, texte: "\r\n[Début oublié]\r\n" });
            if (r.text) ecran.recevoir({ id, texte: r.text, rejeu: l.rejeu });
            l.depuis = r.next;
            l.rejeu = false;
          } while (l.encore);
        } catch { /* terminal fermé, ou Relay coupé : relu au retour */ } finally { l.occupe = undefined; }
      })();
    };
    const lister = async () => {
      const { terminaux } = await appel("terminalList");
      // Après l'affichage des fiches, relire ce que chaque terminal avait déjà écrit.
      setTimeout(() => { for (const t of terminaux) void lire(t.id, !lus.has(t.id)); });
      return terminaux;
    };
    const ecran = terminal.monter(boite, {
      ouvrir: async (taille) => { const t = await appel("terminalOpen", taille); setTimeout(() => void lire(t.id)); return t; },
      envoyer: (id, texte) => appel("terminalSend", { id, texte }),
      redimensionner: (id, cols, rows) => appel("terminalResize", { id, cols, rows }),
      fermer: (id) => appel("terminalClose", { id }), changements: (id) => appel("terminalChanges", { id }), lister,
    });
    return {
      demonter: ecran.demonter, reprendre: ecran.actualiser,
      message: async (e) => {
        if (!lus.has(e.id)) return;
        await lire(e.id);
        if (e.etat) ecran.recevoir({ id: e.id, etat: e.etat });
      },
    };
  }

  function actualiser() {
    ouverts.get(choisi)?.actualiser?.().catch((e) => erreur(e.message));
  }

  function montrer(nom, focus = false) {
    choisi = nom;
    if (projet && onglets.get(projet) !== nom) { onglets.set(projet, nom); retenir({ tab: nom }); }
    for (const [n, b] of boutons) { b.setAttribute("aria-selected", String(n === nom)); b.tabIndex = n === nom ? 0 : -1; }
    for (const boite of main.querySelectorAll(":scope > [role=tabpanel]")) boite.hidden = boite.id !== `p-${nom}`;
    if (focus) boutons.get(nom).focus();
    if (nom === "discussion" || !projet) return;
    if (!ouverts.has(nom)) {
      const ici = projet;
      ouverts.set(nom, ECRANS[nom][1](document.getElementById(`p-${nom}`), (action, donnees = {}, signal) => agir(action, { ...donnees, project: ici }, signal)));
    }
    ouverts.get(nom).ouvrir?.();
    actualiser();
  }

  for (const [nom, titre] of [["discussion", "Discussion"], ...Object.entries(ECRANS).map(([n, [t]]) => [n, t])]) {
    const b = document.createElement("button");
    b.type = "button";
    b.id = `o-${nom}`;
    b.textContent = titre;
    b.title = titre;
    b.setAttribute("role", "tab");
    b.setAttribute("aria-controls", `p-${nom}`);
    b.addEventListener("click", () => montrer(nom));
    boutons.set(nom, b);
    barre.append(b);
    if (nom !== "discussion") {
      const boite = document.createElement("section");
      Object.assign(boite, { id: `p-${nom}`, className: "panneau", hidden: true });
      boite.setAttribute("role", "tabpanel");
      boite.setAttribute("aria-labelledby", b.id);
      main.append(boite);
    }
  }
  barre.addEventListener("keydown", (e) => {
    const noms = [...boutons.keys()], i = noms.indexOf(choisi);
    const j = { ArrowDown: i + 1, ArrowUp: i - 1, ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: noms.length - 1 }[e.key];
    if (j === undefined) return;
    e.preventDefault();
    montrer(noms.at(j % noms.length), true);
  });
  montrer("discussion");
  // Un lien du journal vers une tâche : la carte peut être dans la discussion ou dans la colonne de droite.
  main.addEventListener("click", (e) => {
    const lien = e.target.closest?.('a[href^="#tache-"]');
    if (!lien) return;
    e.preventDefault();
    const carte = document.getElementById(decodeURIComponent(lien.getAttribute("href").slice(1)));
    if (!carte) return erreur("Cette tâche n'est plus affichée.");
    if (main.contains(carte)) montrer("discussion"); else ouvrirPanneau("taches");
    carte.scrollIntoView({ block: "nearest" });
    carte.focus();
  });

  return {
    montrer,
    dessiner(v) {
      vue = v;
      const nouveau = v.project ?? "";
      barre.hidden = !nouveau;
      if (nouveau !== projet) {
        for (const o of ouverts.values()) o.demonter?.();
        for (const nom of ouverts.keys()) document.getElementById(`p-${nom}`).replaceChildren();
        ouverts.clear();
        projet = nouveau;
        // Chaque projet retrouve son onglet, même après une fermeture de Relay.
        if (nouveau && !onglets.has(nouveau)) onglets.set(nouveau, boutons.has(v.display?.tab) ? v.display.tab : "discussion");
        montrer(onglets.get(nouveau) ?? "discussion");
      } else actualiser();
      const attente = (v.pending?.length ?? 0) + (v.tasks ?? []).filter((t) => t.accepted && (["uncertain", "awaiting_approval"].includes(t.state) || t.handover || ["allow", "x"].includes(t.exchange?.next))).length + (v.plans?.length ?? 0) + (v.card ? 1 : 0);
      boutons.get("discussion").textContent = attente ? `Discussion (${attente})` : "Discussion";
      boutons.get("discussion").setAttribute("data-n", attente || "");
      boutons.get("memoire").textContent = v.memories ? `Mémoire (${v.memories})` : "Mémoire";
    },
    message(e) { if (e.project === projet) void ouverts.get("terminal")?.message(e); },
    reprendre() { ouverts.get("terminal")?.reprendre(); },
  };
}
