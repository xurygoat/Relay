import { modelLabel } from "./choix-modele.js";

const indisponible = "non disponible";
const nombre = new Intl.NumberFormat("fr-CA");
const duree = new Intl.NumberFormat("fr-CA", { maximumFractionDigits: 3 });
const outils = { claude: "Claude Code", codex: "Codex", simulation: "Simulation" };
const tokens = { input: "Entrée", output: "Sortie", cacheRead: "Lecture du cache", cacheWrite: "Écriture du cache" };

function element(balise, texte, classe) {
  const noeud = document.createElement(balise);
  if (texte !== undefined) noeud.textContent = texte;
  if (classe) noeud.className = classe;
  return noeud;
}

function carte(titre) {
  const section = element("section", undefined, "relay-mesures-carte");
  const liste = element("dl");
  section.append(element("h3", titre), liste);
  return { section, liste };
}

function ligne(liste, libelle, valeur) {
  liste.append(element("dt", libelle), element("dd", typeof valeur === "number" ? nombre.format(valeur) : valeur));
}

function interventions(liste, donnees) {
  ligne(liste, "Tes messages", donnees.messages);
  ligne(liste, "Actions que tu as refusées", donnees.actionRefusals);
}

function attribution(donnees) {
  const { section, liste } = carte("Attribution indéterminée");
  ligne(liste, "Tâches validées", donnees.approved);
  ligne(liste, "Résultats que tu as refusés", donnees.rejected);
  if ("messages" in donnees) interventions(liste, donnees);
  return section;
}

function agent(donnees) {
  const { section, liste } = carte(donnees.agent);
  const outil = Object.hasOwn(outils, donnees.tool) ? outils[donnees.tool] : donnees.tool;
  section.insertBefore(element("p", outil + " · Modèle " + (donnees.model ? modelLabel(donnees.model) : indisponible), "relay-mesures-meta"), liste);
  const decisions = donnees.approved + donnees.rejected;
  ligne(liste, "Lancements", donnees.launches);
  ligne(liste, "Validations sur tes décisions", decisions
    ? nombre.format(donnees.approved) + " sur " + nombre.format(decisions)
    : "Aucune décision attribuée");
  ligne(liste, "Résultats que tu as refusés", donnees.rejected);
  ligne(liste, "Échecs de lancement ou d’exécution", donnees.failures);
  ligne(liste, "Lancements coupés", donnees.interruptions);
  ligne(liste, "Corrections lancées", donnees.corrections);
  ligne(liste, "Temps de travail", donnees.workMs == null ? indisponible
    : (donnees.workMsIsMinimum ? "Au moins " : "") + duree.format(donnees.workMs / 1000) + " s");
  interventions(liste, donnees);
  for (const { key, value, reports } of donnees.tokens) {
    const partiel = reports < donnees.launches
      ? " (" + nombre.format(reports) + " sur " + nombre.format(donnees.launches) + " lancements renseignés)"
      : "";
    ligne(liste, "Tokens · " + tokens[key], value == null ? indisponible : nombre.format(value) + partiel);
  }
  return section;
}

export function monter(boite, _actions) {
  const cadre = element("section", undefined, "relay-mesures bilan");
  const contenu = element("div", undefined, "relay-mesures-sections");
  cadre.append(element("h2", "Bilan des agents"),
    element("p", "Depuis le début du projet. Les décisions successives sur une même tâche comptent chacune.", "relay-mesures-note"),
    contenu);
  boite.replaceChildren(cadre);

  return function dessiner({ agents, simulations, indetermine, simulationIndeterminee }) {
    const fragment = document.createDocumentFragment();
    fragment.append(...agents.map(agent));
    if (simulations.length) {
      const section = element("section", undefined, "relay-mesures-sections");
      section.append(element("h3", "Simulations"), ...simulations.map(agent));
      if (Object.values(simulationIndeterminee).some(Boolean)) section.append(attribution(simulationIndeterminee));
      fragment.append(section);
    }
    if (Object.values(indetermine).some(Boolean)) fragment.append(attribution(indetermine));
    if (!fragment.childNodes.length) fragment.append(element("p", "Aucune activité enregistrée.", "relay-mesures-note"));
    contenu.replaceChildren(fragment);
  };
}
