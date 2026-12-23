import type { LaunchContext } from "./adapter.ts";
import { SimulatedAdapter, type Scenario } from "./simulated.ts";

/** Outil « Simulation » : montre le parcours complet sans modèle ni quota. Il écrit un seul petit fichier. */
export const FILE = "relay-essai.txt";
const LOG = "relay-essai-suivi.txt";

export const simulation = () => new SimulatedAdapter((ctx: LaunchContext): Scenario => {
  if (ctx.role === "plan") {
    if (/^(mets|passe).*automatique/i.test(ctx.request!)) return { say: "Simulation : voici l'action que je propose.", steps: [], intent: { name: "mode", args: { mode: "auto" } } };
    return {
      say: `Simulation : je ne comprends pas vraiment ta demande, mais voici à quoi ressemble un plan.`,
      steps: [],
      plan: {
        resume: `Deux petits fichiers d'essai, pour découvrir Relay. Ta demande y sera recopiée : « ${ctx.request!.slice(0, 200)} »`,
        taches: [
          { objectif: "Créer un fichier d'essai", perimetre: [FILE], criteres: ["Le fichier contient un texte d'essai"] },
          { objectif: "Créer un fichier de suivi, relu par un second agent", perimetre: [LOG], criteres: ["Le fichier de suivi existe"], apres: [1], risquee: true },
        ],
      },
    };
  }
  if (ctx.role === "review") return { steps: [{ kind: "read_file", target: LOG }], say: "Simulation : j'ai relu le fichier.", verdict: { ok: true, detail: "Relecture simulée, sans remarque" } };
  const target = ctx.contract!.scope[0]!;
  const notes = ctx.comments.map((c) => `Correction demandée : ${c}\n`).join("");
  return {
    say: "Simulation : je prépare la modification.",
    steps: [{ kind: "write_file", target, content: `Essai de Relay\n${ctx.contract!.objective}\n${notes}`, waitBeforeMs: 600, waitAfterMs: 300 }],
  };
});
