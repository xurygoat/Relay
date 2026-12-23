import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

export interface Apparence {
  theme: "windows" | "clair" | "sombre";
  densite: "confortable" | "compacte";
  projets: boolean;
  taches: boolean;
}

export interface Preferences {
  general: Apparence;
  projets: Record<string, Partial<Apparence>>;
}

const defaut: Apparence = { theme: "windows", densite: "confortable", projets: true, taches: true };

function objet(valeur: unknown): Record<string, unknown> {
  return valeur !== null && typeof valeur === "object" && !Array.isArray(valeur)
    ? valeur as Record<string, unknown> : {};
}

function apparence(valeur: unknown): Partial<Apparence> {
  const { theme, densite, projets, taches } = objet(valeur);
  const choix: Partial<Apparence> = {};
  if (theme === "windows" || theme === "clair" || theme === "sombre") choix.theme = theme;
  if (densite === "confortable" || densite === "compacte") choix.densite = densite;
  if (typeof projets === "boolean") choix.projets = projets;
  if (typeof taches === "boolean") choix.taches = taches;
  return choix;
}

export function lirePreferences(dossier: string): Preferences {
  const fichier = path.join(dossier, "preferences.json");
  let contenu: Buffer;
  try {
    contenu = fs.readFileSync(fichier);
  } catch (erreur) {
    if ((erreur as NodeJS.ErrnoException).code !== "ENOENT") throw erreur;
    return { general: { ...defaut }, projets: {} };
  }
  let valeur: unknown;
  try {
    valeur = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(contenu));
    if (objet(valeur) !== valeur) throw new SyntaxError("Réglages illisibles");
  } catch (erreur) {
    if (!(erreur instanceof SyntaxError) && !(erreur instanceof TypeError)) throw erreur;
    fs.renameSync(fichier, path.join(dossier, `preferences.abime-${randomUUID()}.json`));
    return { general: { ...defaut }, projets: {} };
  }
  const { general, projets } = objet(valeur);
  return {
    general: { ...defaut, ...apparence(general) },
    projets: Object.fromEntries(Object.entries(objet(projets)).map(([id, choix]) => [id, apparence(choix)])),
  };
}

export function preferencesPourProjet(preferences: Preferences, projet?: string): Apparence {
  return {
    ...preferences.general,
    ...(projet !== undefined && Object.hasOwn(preferences.projets, projet) ? preferences.projets[projet] : {}),
  };
}

export function ecrirePreferences(dossier: string, valeur: unknown, projet?: string): Preferences {
  const preferences = lirePreferences(dossier);
  const choix = apparence(valeur);
  if (projet === undefined) preferences.general = { ...defaut, ...choix };
  else if (Object.keys(choix).length === 0) delete preferences.projets[projet];
  else preferences.projets = { ...preferences.projets, [projet]: choix };

  const fichier = path.join(dossier, "preferences.json");
  const temporaire = path.join(dossier, `preferences-${randomUUID()}.tmp`);
  const fd = fs.openSync(temporaire, "wx");
  try {
    try {
      const texte = (JSON.stringify(preferences, null, 2) + "\n").replaceAll("\n", "\r\n");
      fs.writeFileSync(fd, texte, { flush: true });
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(temporaire, fichier);
  } catch (erreur) {
    try { fs.unlinkSync(temporaire); } catch { /* Un fichier verrouillé peut rester à côté. */ }
    throw erreur;
  }
  return preferences;
}
