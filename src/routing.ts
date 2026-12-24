import type { CodexModel } from "./codex-models.ts";
import type { AgentRef, Effort, Level, Quota, Role } from "./types.ts";

export const AUTOMATIQUE = "auto";
export const DEFAUT_OUTIL = "__default__";
const efforts: readonly Effort[] = ["low", "medium", "high"];
const claude = ["haiku", "sonnet", "opus"];
const label = { low: "bas", medium: "moyen", high: "haut" };

interface Entree {
  role: Role;
  verification?: Level;
  echecs: number;
  outil: string;
  modeles?: readonly CodexModel[] | null;
  quotas: Readonly<Record<string, Quota>>;
  choixDeX?: string;
  maintenant: Date;
  precedent?: Pick<AgentRef, "model" | "effort">;
}

interface Choix {
  model?: string;
  effort?: Effort;
  raison: string;
}

export function quotaUtilise(quotas: Readonly<Record<string, Quota>>, outil: string, maintenant: Date): number {
  const windows = Object.hasOwn(quotas, outil) ? quotas[outil]!.windows : [];
  return Math.max(-1, ...windows.filter((w) => Date.parse(w.resetsAt) > +maintenant &&
    Number.isFinite(w.usedPercent) && w.usedPercent >= 0 && w.usedPercent <= 100).map((w) => w.usedPercent));
}

function rang(modele: CodexModel): number | undefined {
  const nom = `${modele.model} ${modele.label}`;
  if (/\b(mini|nano|small)\b/i.test(nom)) return 0;
  if (/\b(large|max|pro)\b/i.test(nom)) return 2;
  return modele.isDefault ? 1 : undefined;
}

/** Une décision locale. Les noms des modèles Codex viennent exclusivement du catalogue. */
export function choisir({ role, verification, echecs, outil, modeles, quotas, choixDeX, maintenant, precedent }: Entree): Choix {
  const used = quotaUtilise(quotas, outil, maintenant);
  const quota = used < 0 ? "Quota non disponible." : used >= 85 ? `Attention, quota à ${used} %. Montée suspendue.` : "";
  const raison = (s: string) => [s, quota].filter(Boolean).join(" ");
  if (choixDeX !== AUTOMATIQUE) {
    return choixDeX && choixDeX !== DEFAUT_OUTIL
      ? { model: choixDeX, raison: raison("Modèle choisi par X.") }
      : { raison: raison("Modèle habituel de l’outil.") };
  }
  if (outil !== "claude" && outil !== "codex") return { raison: "Simulation sans quota." };

  const niveau = role === "plan" ? 1 : verification === "risky" ? 2 : verification === "small" || role === "review" ? 0 : 1;
  const plafond = used >= 70 && niveau !== 2 ? 1 : 2;
  const defaut = modeles?.find((m) => m.isDefault);
  const codexAuRang = (n: number) => {
    if (n === 1 && defaut && rang(defaut) !== 2) return defaut;
    return modeles?.find((m) => rang(m) === n);
  };
  let entree = codexAuRang(niveau);
  if (outil === "codex" && !entree && defaut && rang(defaut) === 2 && plafond === 1) {
    entree = modeles?.find((m) => rang(m) === 1) ?? codexAuRang(0) ?? modeles?.find((m) => rang(m) === undefined);
  }
  let model = outil === "claude" ? claude[niveau] : (entree ?? defaut)?.model;
  const niveaux = (id?: string) => {
    if (outil === "claude") return efforts;
    const modele = id === undefined ? defaut : modeles?.find((m) => m.model === id);
    return modele?.efforts ?? [];
  };
  const souhait = niveau === 0 ? "low" : "medium";
  const courant = (id?: string) => {
    const possibles = niveaux(id);
    if (niveau === 2) return efforts.find((e) => e !== "low" && possibles.includes(e));
    return efforts.filter((e) => possibles.includes(e) && efforts.indexOf(e) <= efforts.indexOf(souhait)).at(-1);
  };
  let effort = courant(model);
  let motif = niveau === 0 ? "Tâche simple." : niveau === 2 ? "Tâche risquée." : "Travail courant.";

  if (echecs > 0) {
    if (precedent) ({ model, effort } = precedent);
    if (used < 85) {
      const avant = effort ?? (outil === "codex" ? (model === undefined ? defaut : modeles?.find((m) => m.model === model))?.defaultEffort : souhait);
      const suivant = avant && efforts.find((e) => efforts.indexOf(e) > efforts.indexOf(avant) && niveaux(model).includes(e));
      const rangAvant = outil === "claude" ? claude.indexOf(model ?? "") : (model === undefined ? defaut : modeles?.find((m) => m.model === model));
      const indice = typeof rangAvant === "number" ? rangAvant : rangAvant && rang(rangAvant);
      if (suivant) {
        effort = suivant;
        motif = "Après un échec, effort augmenté d’un cran.";
      } else if (indice !== undefined && indice >= 0 && indice < plafond) {
        const autre = outil === "claude" ? claude[indice + 1] : codexAuRang(indice + 1)?.model;
        if (autre && autre !== model && (avant === undefined || niveaux(autre).includes(avant))) {
          model = autre;
          effort = avant;
          motif = "Après un échec, modèle augmenté d’un cran.";
        }
      }
    }
  }
  if (effort) motif += ` Effort ${label[effort]}.`;
  if (outil === "codex" && (!model || model === defaut?.model)) motif += " Modèle par défaut de Codex.";
  if (used >= 70 && used < 85 && plafond === 1) motif += ` Quota à ${used} %, grands modèles réservés aux tâches risquées.`;
  return { ...(model ? { model } : {}), ...(effort ? { effort } : {}), raison: raison(motif) };
}
