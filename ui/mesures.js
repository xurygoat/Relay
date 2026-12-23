
const indisponible = "non disponible";
const nombre = new Intl.NumberFormat("fr-CA", { maximumFractionDigits: 2 });
const heureCourte = new Intl.DateTimeFormat("fr-CA", { hour: "2-digit", minute: "2-digit" });
const dateCourte = new Intl.DateTimeFormat("fr-CA", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const dateComplete = new Intl.DateTimeFormat("fr-CA", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
const roles = { plan: "Atlas", work: "Travail", review: "Vérification", reply: "Réponses entre agents" };
const categories = { input: "Entrée", output: "Sortie", cacheRead: "Lecture du cache", cacheWrite: "Écriture du cache" };
const explicationAuMoins = "« Au moins » indique une durée minimale : une partie du temps de travail manque ou n’a pas pu être mesurée précisément.";
const explicationTokens = "Les tokens sont les morceaux de texte (mots ou bouts de mots) lus et écrits par l’IA. Le cache réutilise du contexte déjà envoyé : la lecture réutilise ce qui est mémorisé, l’écriture le met en mémoire.";
const explicationPlafond = "Limite du jour fixée dans Relay (Atlas inclus). Quand elle est atteinte, les nouveaux lancements sont bloqués, mais le travail en cours peut finir. Le compteur repart à minuit.";
let panneau;

function element(balise, texte, classe) {
  const noeud = document.createElement(balise);
  if (texte !== undefined) noeud.textContent = texte;
  if (classe) noeud.className = classe;
  return noeud;
}

function mesure(valeur, unite) {
  return valeur == null ? indisponible : nombre.format(valeur) + " " + unite;
}

function accorderLancements(valeur) {
  if (valeur == null) return indisponible;
  return nombre.format(valeur) + (valeur <= 1 ? " lancement" : " lancements");
}

function formaterDuree(ms) {
  if (ms == null || !Number.isFinite(ms)) return indisponible;
  const totalSecondes = Math.max(0, Math.round(ms / 1000));
  if (totalSecondes === 0) return "0 min";
  if (totalSecondes < 60) return totalSecondes + " s";
  const totalMinutes = Math.floor(totalSecondes / 60);
  const heures = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (heures === 0) return minutes + " min";
  if (minutes === 0) return heures + " h";
  return heures + " h " + String(minutes).padStart(2, "0") + " min";
}

function formaterDureeTravail(work) {
  const prefixe = work.workMsIsMinimum && work.workMs != null ? "Au moins " : "";
  return prefixe + formaterDuree(work.workMs);
}

function formaterMemoire(octets) {
  if (octets == null || !Number.isFinite(octets)) return indisponible;
  const mo = octets / (1024 * 1024);
  if (mo >= 1024) return nombre.format(mo / 1024) + " Go";
  return nombre.format(mo) + " Mo";
}

function memeJour(a, b) {
  return a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate();
}

function formaterDate(at, reference) {
  if (!at) return indisponible;
  const timestamp = Date.parse(at);
  if (!Number.isFinite(timestamp)) return indisponible;
  const d = new Date(timestamp);
  if (reference && memeJour(d, reference)) return heureCourte.format(d);
  if (reference && d.getFullYear() === reference.getFullYear()) return dateCourte.format(d);
  return dateComplete.format(d);
}

function bloc(conteneur, titre, source, at, reference) {
  const section = element("section", undefined, "relay-mesures-carte");
  section.append(
    element("h3", titre),
    element("p", "Source · " + source + " · " + formaterDate(at, reference), "relay-mesures-meta"),
  );
  const liste = element("dl");
  section.append(liste);
  conteneur.append(section);
  return { section, liste };
}

function blocRepliable(conteneur, cle, titre, ouvertParDefaut) {
  const details = element("details", undefined, "relay-mesures-carte relay-mesures-repli");
  details.dataset.cle = cle;
  const summary = element("summary", titre);
  details.append(summary);
  details.open = panneau.ouverts.get(cle) ?? ouvertParDefaut;
  details.addEventListener("toggle", () => {
    panneau.ouverts.set(cle, details.open);
  });
  conteneur.append(details);
  return details;
}

function ligne(liste, nom, valeur) {
  liste.append(element("dt", nom), element("dd", valeur));
}

function activite(liste, donnees) {
  for (const [nom, total] of [["Atlas", donnees.atlas], ["Agents", donnees.tasks]]) {
    ligne(liste, nom, accorderLancements(total.launches) + " · " + formaterDureeTravail(total));
    for (const categorie of total.categories ?? []) {
      const partiel = categorie.reports > 0 && categorie.reports < total.launches;
      const valeur = mesure(categorie.value, "tokens");
      ligne(liste, nom + " · " + categories[categorie.key], partiel
        ? "Au moins " + valeur + " (" + categorie.reports + " / " + total.launches + " lancements renseignés)"
        : valeur);
    }
  }
}

function activiteParOutil(fragment, cle, titre, outils, at, reference) {
  const details = blocRepliable(fragment, cle, titre, false);
  for (const groupe of outils) {
    const source = "Relay et " + groupe.tool;
    activite(bloc(details, groupe.tool, source, at, reference).liste, groupe);
    if (groupe.models.some(({ model }) => model !== null)) {
      for (const modele of groupe.models) {
        activite(bloc(details, groupe.tool + " · Modèle " + (modele.model ?? indisponible), source, at, reference).liste, modele);
      }
    }
  }
}

function champ(formulaire, titre, pas) {
  const label = element("label", titre, "relay-mesures-champ");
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
  const label = element("label", undefined, "relay-mesures-barre");
  const texte = element("span", titre);
  const progress = element("progress");
  progress.max = 1;
  label.append(texte, progress);
  conteneur.append(label);
  return { texte, progress };
}

function lireFocusCle(conteneur) {
  const actif = document.activeElement;
  if (!actif || !conteneur.contains(actif)) return null;
  const repli = actif.closest("details[data-cle]");
  return repli && actif.tagName === "SUMMARY" ? repli.dataset.cle : null;
}

export function monter(racine) {
  const cadre = element("section", undefined, "relay-mesures");
  cadre.append(element("h2", "Mesures"));

  const formulaire = element("form", undefined, "relay-mesures-carte relay-mesures-plafond");
  formulaire.append(
    element("h3", "Plafond local"),
    element("p", explicationPlafond, "relay-mesures-note"),
  );
  const statut = element("p", undefined, "relay-mesures-statut");
  statut.setAttribute("role", "status");
  formulaire.append(statut);

  const avancement = element("div", undefined, "relay-mesures-barres");
  const barreLancements = barre(avancement, "Lancements");
  const barreTemps = barre(avancement, "Temps de travail");
  formulaire.append(avancement);

  const noteAuMoins = element("p", explicationAuMoins, "relay-mesures-note");
  noteAuMoins.hidden = true;
  formulaire.append(noteAuMoins);

  const champs = element("div", undefined, "relay-mesures-champs");
  const lancements = champ(champs, "Plafond en lancements", "1");
  const minutes = champ(champs, "Plafond en minutes", "any");
  const bouton = element("button", "Enregistrer le plafond");
  bouton.type = "submit";
  champs.append(bouton);
  formulaire.append(champs);

  const details = element("div", undefined, "relay-mesures-sections");
  cadre.append(formulaire, details);
  racine.replaceChildren(cadre);

  const vue = {
    racine,
    details,
    statut,
    noteAuMoins,
    barreLancements,
    barreTemps,
    lancements,
    minutes,
    modifie: false,
    demande: null,
    ouverts: new Map(),
    cleRendu: null,
  };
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
    lancements.setCustomValidity(Number.isSafeInteger(launches) && launches >= 0 ? "" : "Entre un nombre entier de lancements.");
    minutes.setCustomValidity(Number.isFinite(workMs) && workMs >= 0 && workMs <= Number.MAX_SAFE_INTEGER ? "" : "Entre un nombre de minutes valide.");
    if (!formulaire.reportValidity()) return;
    vue.demande = { launches, workMs };
    racine.dispatchEvent(new CustomEvent("mesures:plafond", { bubbles: true, detail: vue.demande }));
  });
}

export function dessiner(donnees) {
  if (!panneau || !donnees) return;
  const { cap, usage, tasks, atlas, at, dayStartedAt, dayByTool, project, tokens, quotas, money, computer } = donnees;
  const reference = at && Number.isFinite(Date.parse(at)) ? new Date(at) : new Date();

  if (panneau.statut.textContent !== cap.text) panneau.statut.textContent = cap.text;
  panneau.statut.dataset.statut = cap.status ?? "normal";

  const texteLancements = accorderLancements(usage.launches) + " / " + accorderLancements(cap.launches);
  if (panneau.barreLancements.texte.textContent !== texteLancements) {
    panneau.barreLancements.texte.textContent = texteLancements;
  }
  panneau.barreLancements.progress.value = cap.progress.launches;

  const texteTemps = "Travail · " + formaterDureeTravail(usage) + " / " + formaterDuree(cap.workMs);
  if (panneau.barreTemps.texte.textContent !== texteTemps) {
    panneau.barreTemps.texte.textContent = texteTemps;
  }
  panneau.barreTemps.progress.value = cap.progress.work;

  const montrerAuMoins = Boolean(
    (usage.workMsIsMinimum && usage.workMs != null) ||
    (tasks.workMsIsMinimum && tasks.workMs != null) ||
    (atlas.workMsIsMinimum && atlas.workMs != null),
  );
  panneau.noteAuMoins.hidden = !montrerAuMoins;

  if (panneau.demande?.launches === cap.launches && panneau.demande.workMs === cap.workMs) {
    panneau.modifie = false;
    panneau.demande = null;
  }
  if (!panneau.modifie) {
    const valeurLancements = String(cap.launches);
    const valeurMinutes = String(cap.workMs / 60_000);
    if (panneau.lancements.value !== valeurLancements) panneau.lancements.value = valeurLancements;
    if (panneau.minutes.value !== valeurMinutes) panneau.minutes.value = valeurMinutes;
  }

  const cleRendu = JSON.stringify({
    dayStartedAt,
    tasks,
    atlas,
    tokens,
    dayByTool,
    project,
    quotas,
    money,
    computer,
    jour: memeJour(reference, new Date()) ? reference.toDateString() : at,
    heureAt: formaterDate(at, reference),
  });
  if (cleRendu === panneau.cleRendu) return;
  panneau.cleRendu = cleRendu;

  const scrollAvant = panneau.racine.scrollTop;
  const focusCle = lireFocusCle(panneau.details);
  const fragment = document.createDocumentFragment();
  const manquantes = [];

  // 1. Quota officiel (prioritaire)
  const quotasActifs = quotas.filter((q) => q.windows.length > 0 || q.at != null);
  const quotasVides = quotas.filter((q) => q.windows.length === 0 && q.at == null);
  if (!quotas.length) {
    manquantes.push("Quota officiel : non disponible (aucun fournisseur n’a encore répondu).");
  } else {
    for (const quota of quotasActifs) {
      const { liste } = bloc(fragment, "Quota officiel · " + quota.tool, quota.tool, quota.at, reference);
      ligne(liste, "Âge de la donnée", formaterDuree(quota.ageMs));
      if (!quota.windows.length) {
        ligne(liste, "Quota", indisponible);
      } else {
        for (const fenetre of quota.windows) {
          ligne(
            liste,
            fenetre.name,
            "Utilisé · " + mesure(fenetre.usedPercent, "%") + " · Remise à zéro · " + formaterDate(fenetre.resetsAt, reference),
          );
        }
      }
    }
    if (quotasVides.length) {
      manquantes.push("Quota officiel (" + quotasVides.map((q) => q.tool).join(", ") + ") : non disponible.");
    }
  }

  // 2. Activité du jour (prioritaire)
  const { liste: local } = bloc(
    fragment,
    "Activité du jour · depuis " + formaterDate(dayStartedAt, reference),
    "Relay",
    at,
    reference,
  );
  ligne(local, "Tâches", accorderLancements(tasks.launches) + " · " + formaterDureeTravail(tasks));
  ligne(local, "Atlas", accorderLancements(atlas.launches) + " · " + formaterDureeTravail(atlas));

  // 3. Tokens (repliable, avec explication en mots simples)
  if (!tokens.length) {
    manquantes.push("Tokens : non disponible.");
  } else {
    const detailsTokens = blocRepliable(fragment, "tokens", "Tokens · relevé du jour (" + tokens.length + ")", false);
    detailsTokens.append(
      element("p", explicationTokens, "relay-mesures-note"),
      element("p", "Source · Outils (relevé Relay) · " + formaterDate(at, reference), "relay-mesures-meta"),
    );
    for (const groupe of tokens) {
      const sousTitre = groupe.tool + " · " + (roles[groupe.role] ?? groupe.role) + " (" + accorderLancements(groupe.launches) + ")";
      detailsTokens.append(element("h4", sousTitre, "relay-mesures-sous-titre"));
      const liste = element("dl");
      for (const categorie of groupe.categories) {
        const partiel = categorie.reports > 0 && categorie.reports < groupe.launches
          ? " (" + categorie.reports + " / " + groupe.launches + (groupe.launches <= 1 ? " lancement renseigné)" : " lancements renseignés)")
          : "";
        ligne(liste, categories[categorie.key] ?? categorie.key, mesure(categorie.value, "tokens") + partiel);
      }
      detailsTokens.append(liste);
    }
  }
  if (dayByTool?.length) activiteParOutil(fragment, "jour", "Détail du jour par outil", dayByTool, at, reference);
  if (project) {
    activite(bloc(fragment, "Activité du projet", "Relay", at, reference).liste, project);
    if (project.byTool.length) activiteParOutil(fragment, "projet", "Détail du projet par outil", project.byTool, at, reference);
  }

  // 4. Coût en argent
  if (money == null) {
    manquantes.push("Coût en argent : non disponible (le journal ne conserve pas les prix).");
  } else {
    const { liste } = bloc(fragment, "Coût en argent", "Fournisseur", null, reference);
    ligne(liste, "Coût", String(money));
  }

  // 5. Mémoire et processeur (repliable si au moins une donnée est disponible)
  const groupesOrdi = [
    ["pc", "PC"],
    ["relay", "Relay"],
    ["agents", "Agents"],
    ["other", "Autres programmes suivis"],
  ];
  const aMesureOrdi = computer != null && groupesOrdi.some(([cle]) => {
    const g = computer[cle];
    return g && (g.memoryBytes != null || g.cpuPercent != null || (cle === "pc" && g.totalMemoryBytes != null));
  });
  if (!aMesureOrdi) {
    manquantes.push("Mémoire et processeur (Windows) : non disponible.");
  } else {
    const detailsOrdi = blocRepliable(fragment, "ordinateur", "Mémoire et processeur", false);
    detailsOrdi.append(element("p", "Source · Windows · " + formaterDate(computer.at, reference), "relay-mesures-meta"));
    const liste = element("dl");
    for (const [cle, titre] of groupesOrdi) {
      const groupe = computer[cle];
      const memoire = formaterMemoire(groupe?.memoryBytes);
      const total = cle === "pc" && groupe?.totalMemoryBytes != null
        ? " / " + formaterMemoire(groupe.totalMemoryBytes) : "";
      ligne(liste, titre + " · mémoire", memoire + total);
      ligne(liste, titre + " · processeur", mesure(groupe?.cpuPercent, "%"));
    }
    detailsOrdi.append(
      liste,
      element("p", "La mémoire partagée peut être comptée plusieurs fois dans les mesures par programme.", "relay-mesures-note"),
    );
  }

  // 6. Données indisponibles regroupées (rien n’est caché, rien n’est inventé)
  if (manquantes.length) {
    const section = element("section", undefined, "relay-mesures-carte relay-mesures-manquantes");
    section.append(element("h3", "Données indisponibles"));
    const ul = element("ul");
    for (const texte of manquantes) ul.append(element("li", texte));
    section.append(ul);
    fragment.append(section);
  }

  panneau.details.replaceChildren(fragment);
  panneau.racine.scrollTop = scrollAvant;
  if (focusCle) {
    const cible = panneau.details.querySelector('details[data-cle="' + focusCle + '"] > summary');
    cible?.focus();
  }
}
