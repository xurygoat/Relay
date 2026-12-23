
const indisponible = "non disponible";
const nombre = new Intl.NumberFormat("fr-CA", { maximumFractionDigits: 2 });
const calendrier = new Intl.DateTimeFormat("fr-CA", { dateStyle: "medium", timeStyle: "medium" });
const roles = { plan: "Atlas", work: "Travail", review: "Vérification" };
const categories = { input: "Entrée", output: "Sortie", cacheRead: "Lecture du cache", cacheWrite: "Écriture du cache" };
let panneau;

function element(balise, texte) {
  const noeud = document.createElement(balise);
  if (texte !== undefined) noeud.textContent = texte;
  return noeud;
}

function mesure(valeur, unite) {
  return valeur == null ? indisponible : nombre.format(valeur) + " " + unite;
}

function date(at) {
  return at && Number.isFinite(Date.parse(at)) ? calendrier.format(new Date(at)) : indisponible;
}

function bloc(titre, source, at) {
  const section = element("section");
  section.append(element("h3", titre), element("p", "Source · " + source + " · " + date(at)));
  const liste = element("dl");
  section.append(liste);
  panneau.details.append(section);
  return liste;
}

function ligne(liste, nom, valeur) {
  liste.append(element("dt", nom), element("dd", valeur));
}

function champ(formulaire, titre, pas) {
  const label = element("label", titre + " ");
  const input = element("input");
  input.type = "number";
  input.required = true;
  input.min = "0";
  input.step = pas;
  label.append(input);
  formulaire.append(label);
  return input;
}

function barre(conteneur, titre) {
  const label = element("label");
  const texte = element("span", titre);
  const progress = element("progress");
  progress.max = 1;
  label.append(texte, progress);
  conteneur.append(label);
  return { texte, progress };
}

export function monter(racine) {
  const cadre = element("section");
  cadre.className = "relay-mesures";
  cadre.append(element("h2", "Mesures"));
  const formulaire = element("form");
  formulaire.append(element("h3", "Plafond local"));
  const statut = element("p");
  statut.setAttribute("role", "status");
  formulaire.append(statut);
  const avancement = element("div");
  avancement.className = "relay-mesures-barres";
  const barreLancements = barre(avancement, "Lancements");
  const barreTemps = barre(avancement, "Temps de travail");
  formulaire.append(avancement);
  const lancements = champ(formulaire, "Plafond en lancements", "1");
  const minutes = champ(formulaire, "Plafond en minutes", "any");
  const bouton = element("button", "Enregistrer le plafond");
  bouton.type = "submit";
  formulaire.append(bouton);
  const details = element("div");
  cadre.append(formulaire, details);
  racine.replaceChildren(cadre);

  const vue = { details, statut, barreLancements, barreTemps, lancements, minutes, modifie: false, demande: null };
  panneau = vue;
  formulaire.addEventListener("input", () => {
    minutes.setCustomValidity("");
    lancements.setCustomValidity("");
    vue.modifie = true;
    vue.demande = null;
  });
  formulaire.addEventListener("submit", (event) => {
    event.preventDefault();
    const launches = lancements.valueAsNumber;
    const workMs = minutes.valueAsNumber * 60_000;
    lancements.setCustomValidity(Number.isSafeInteger(launches) && launches >= 0 ? "" : "Entrez un nombre entier de lancements.");
    minutes.setCustomValidity(Number.isFinite(workMs) && workMs >= 0 && workMs <= Number.MAX_SAFE_INTEGER ? "" : "Entrez un nombre de minutes valide.");
    if (!formulaire.reportValidity()) return;
    vue.demande = { launches, workMs };
    racine.dispatchEvent(new CustomEvent("mesures:plafond", { bubbles: true, detail: vue.demande }));
  });
}

export function dessiner(donnees) {
  if (!panneau || !donnees) return;
  const { cap, usage, tasks, atlas, at, dayStartedAt, tokens, quotas, money, computer } = donnees;
  if (panneau.statut.textContent !== cap.text) panneau.statut.textContent = cap.text;
  const duree = (work) => (work.workMsIsMinimum && work.workMs != null ? "Au moins " : "") + mesure(work.workMs == null ? null : work.workMs / 1000, "s");
  panneau.barreLancements.texte.textContent = mesure(usage.launches, "lancements") + " / " + mesure(cap.launches, "lancements");
  panneau.barreLancements.progress.value = cap.progress.launches;
  panneau.barreTemps.texte.textContent = "Travail · " + duree(usage) + " / " + mesure(cap.workMs / 1000, "s");
  panneau.barreTemps.progress.value = cap.progress.work;
  if (panneau.demande?.launches === cap.launches && panneau.demande.workMs === cap.workMs) {
    panneau.modifie = false;
    panneau.demande = null;
  }
  if (!panneau.modifie) {
    panneau.lancements.value = cap.launches;
    panneau.minutes.value = cap.workMs / 60_000;
  }

  panneau.details.replaceChildren();
  const local = bloc("Activité du jour · depuis " + date(dayStartedAt), "Relay", at);
  ligne(local, "Lancements des tâches", mesure(tasks.launches, "lancements"));
  ligne(local, "Temps de travail des tâches", duree(tasks));
  ligne(local, "Lancements d’Atlas", mesure(atlas.launches, "lancements"));
  ligne(local, "Temps de travail d’Atlas", duree(atlas));

  if (!tokens.length) ligne(bloc("Tokens", "Outils", at), "Tokens", indisponible);
  for (const groupe of tokens) {
    const liste = bloc("Tokens · " + groupe.tool + " · " + roles[groupe.role], groupe.tool + " (relevé Relay)", at);
    for (const categorie of groupe.categories) {
      const partiel = categorie.reports > 0 && categorie.reports < groupe.launches
        ? " (" + categorie.reports + " / " + groupe.launches + " lancements renseignés)" : "";
      ligne(liste, categories[categorie.key], mesure(categorie.value, "tokens") + partiel);
    }
  }

  ligne(bloc("Coût en argent", "Fournisseur", null), "Coût", money ?? indisponible);
  if (!quotas.length) ligne(bloc("Quota officiel", "Fournisseur", null), "Quota", indisponible);
  for (const quota of quotas) {
    const liste = bloc("Quota officiel · " + quota.tool, quota.tool, quota.at);
    ligne(liste, "Âge de la donnée", mesure(quota.ageMs == null ? null : Math.floor(quota.ageMs / 1000), "s"));
    if (!quota.windows.length) ligne(liste, "Quota", indisponible);
    for (const fenetre of quota.windows) {
      ligne(liste, fenetre.name, "Utilisé · " + mesure(fenetre.usedPercent, "%") + " · Remise à zéro · " + date(fenetre.resetsAt));
    }
  }

  const matiere = bloc("Mémoire et processeur", "Windows", computer?.at);
  for (const [cle, titre] of [["pc", "PC"], ["relay", "Relay"], ["agents", "Agents"], ["other", "Autres programmes suivis"]]) {
    const memoire = mesure(computer?.[cle]?.memoryBytes, "octets");
    const total = cle === "pc" && computer?.pc?.totalMemoryBytes != null
      ? " / " + mesure(computer.pc.totalMemoryBytes, "octets") : "";
    ligne(matiere, titre + " · mémoire", memoire + total);
    ligne(matiere, titre + " · processeur", mesure(computer?.[cle]?.cpuPercent, "%"));
  }
  matiere.after(element("p", "La mémoire partagée peut être comptée plusieurs fois dans les mesures par programme."));
}
