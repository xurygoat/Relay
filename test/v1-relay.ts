// Relay entier dans un programme séparé, que les tests tuent pour de vrai. Arguments : dossier de données, fichier des consignes.
// Les outils portent les noms des vrais, mais aucun modèle n'est lancé.
import fs from "node:fs";
import { App } from "../src/app.ts";
import { serve } from "../src/server.ts";
import { SimulatedAdapter, type Scenario } from "../src/simulated.ts";
import type { LaunchContext } from "../src/adapter.ts";

const [root, received] = process.argv.slice(2) as [string, string];
const LONG = 60_000;

const PLAN = {
  resume: "Un menu qui se ferme sur mobile, et sa documentation",
  taches: [
    { objectif: "Corriger le menu sur mobile", perimetre: ["src/menu"], criteres: ["Le menu se ferme à 375 px"], outil: "claude", risquee: true, tests: ["node test/menu.mjs"] },
    { objectif: "Expliquer le menu", perimetre: ["docs"], criteres: ["La page docs/menu.md existe"], outil: "codex" },
  ],
};
/** Troisième tâche du second test : elle envoie quelque chose dehors, donc une coupure la rend incertaine. */
const SEND = { objectif: "Envoyer le menu", perimetre: ["envoi"], criteres: ["Le menu est envoyé"], outil: "codex" };

function play(ctx: LaunchContext): Scenario {
  if (ctx.role === "plan") {
    if (/coupure/.test(ctx.request!)) {
      const target = /journal : (.*)$/m.exec(ctx.request!)![1]!;
      return { steps: [], say: "Voici le plan.", plan: { ...PLAN, taches: [...PLAN.taches, { ...SEND, objectif: `Envoyer vers ${target}` }] } };
    }
    if (!/375/.test(ctx.request!)) return { steps: [], say: "À partir de quelle largeur le menu doit-il se fermer ?" };
    return { steps: [], say: "Voici le plan.", plan: PLAN };
  }
  if (ctx.role === "review") return { steps: [{ kind: "read_file", target: "src/menu/menu.js" }], say: "J'ai relu les changements.", verdict: { ok: true, detail: "Le menu se ferme" }, tokens: { input: 20, output: 2, cacheRead: 0, cacheWrite: 0 } };
  const c = ctx.contract!, tokens = { input: 100, output: 10, cacheRead: 0, cacheWrite: 0 };
  if (c.scope[0] === "docs") return { say: "Page écrite.", tokens, steps: [{ kind: "write_file", target: "docs/menu.md", content: "# Menu\n" }] };
  if (c.scope[0] === "envoi") return { say: "Envoi.", steps: [{ kind: "publish", target: c.objective.replace("Envoyer vers ", ""), content: "envoi", waitAfterMs: LONG }] };
  // Le premier fichier est écrit, puis l'agent est lent : c'est là que Relay est tué. Repris, il garde ce qui est fait.
  const fix = ctx.comments.at(-1), first = !ctx.done.length;
  const js = { kind: "write_file" as const, target: "src/menu/menu.js", content: `fermer(375);\r\n${fix ? `// ${fix}\r\n` : ""}` };
  const css = { kind: "write_file" as const, target: "src/menu/menu.css", content: ".menu { width: 100% }\n", waitBeforeMs: first ? LONG : 0 };
  return { say: fix ? "Correction faite." : "Menu corrigé.", tokens, steps: first ? [js, css] : fix ? [js] : [css] };
}

const tool = () => new SimulatedAdapter((ctx) => {
  fs.appendFileSync(received, JSON.stringify({ task: ctx.taskId, role: ctx.role, tool: ctx.agent.tool, briefing: ctx.briefing ?? ctx.request, comments: ctx.comments }) + "\n");
  return play(ctx);
});
const app = new App(root, { claude: tool(), codex: tool() });
const server = await serve(app, { pickFolder: async () => null, status: async () => ({ claude: true, codex: true }) });
fs.writeSync(1, server.url + "\n");
process.on("message", async (m) => { if (m === "fermer") { await server.close(); await app.close(); process.exit(0); } });
