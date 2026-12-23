// Essai RÉEL de la collaboration : utilise du quota Claude et Codex de X. Lancé à la main après son accord, jamais par la suite de tests.
// Hors de test/, car « node --test » lance tout ce que ce dossier contient. Commande : node essais-reels/reel-collaboration.ts --avec-quota
// Répétition sans quota : node essais-reels/reel-collaboration.ts --simulation
// Claude Code et Codex gardent leur dossier personnel habituel, car leur connexion s'y trouve : ils peuvent y laisser l'historique de l'essai.
// Les accords que X donnerait sont donnés ici par le script, dans un faux projet temporaire.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { Engine, USER } from "../src/engine.ts";
import type { Adapter } from "../src/adapter.ts";
import { ClaudeAdapter, claudeLoggedIn, findClaude } from "../src/claude.ts";
import { CodexAdapter, codexLoggedIn, findCodex } from "../src/codex.ts";
import { SimulatedAdapter, type Scenario } from "../src/simulated.ts";
import type { AgentRef, Contract, Quota } from "../src/types.ts";

const CAP = { launches: 14, workMs: 20 * 60_000 }, QUOTA_STOP = 85, QUOTA_RISE = 10;
const simulated = process.argv.includes("--simulation");
if (!simulated && (!process.argv.includes("--avec-quota") || process.env.NODE_TEST_CONTEXT)) {
  console.log("Rien n'est lancé. Cet essai utilise ton quota Claude et Codex : ajoute --avec-quota pour l'accepter.");
  process.exit(1);
}
const option = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split("=")[1];
const claude: AgentRef = { name: "Nova", tool: "claude", model: option("claude") ?? "sonnet" };
const codex: AgentRef = { name: "Vega", tool: "codex", ...(option("codex") ? { model: option("codex")! } : {}) };

const base = fs.mkdtempSync(path.join(os.tmpdir(), "relay-collaboration-")), project = path.join(base, "faux-projet");
// Les fichiers temporaires des outils restent dans le dossier de l'essai.
for (const k of ["TMPDIR", "TEMP", "TMP"]) process.env[k] = base;
fs.mkdirSync(project);
fs.writeFileSync(path.join(project, "horaires.txt"), "Atelier vélo\nOuvert le lundi.\n");
fs.writeFileSync(path.join(project, "dates.txt"), "Prochaine sortie : 03/04/2027\n");
fs.writeFileSync(path.join(project, "tarifs.txt"), "Réparation : à compléter\n");

const act = (target: string, content: string) => ({ kind: "write_file" as const, target, content });
const rehearsal: Record<string, Scenario> = {
  T1: { talk: [{ tool: "ask_colleague", args: { to: "Vega", question: "Quelle phrase ?" } }], steps: [act("horaires.txt", "Ouvert le mardi. Entrée gratuite.\n")] },
  T2: { talk: [{ tool: "open_debate", args: { to: "Nova", question: "Quel format ?", position: "2027-04-03" } }, { tool: "answer_debate", args: { accept: false, argument: "C'est la norme." } }], steps: [act("dates.txt", "Prochaine sortie : 3 avril 2027\n")] },
  T3: { talk: [{ tool: "pass_on", args: { to: "Vega", done: "Fichier lu", next: "Écrire le tarif" } }], steps: [act("tarifs.txt", "Réparation : 20 $ de l'heure\n")] },
};
const sim = new SimulatedAdapter((c) => c.role === "reply" ? { steps: [], reply: '{"accord":false,"reponse":"Ambigu.","choix":"Vega","raison":"Norme."}' }
  : c.role === "review" ? { steps: [], verdict: { ok: true, detail: "Bon" } }
  : c.taskId === "T3" && c.agent.name === "Vega" ? { steps: rehearsal[c.taskId]!.steps } : rehearsal[c.taskId]!);

let adapters: Record<string, Adapter> = { claude: sim, codex: sim };
if (!simulated) {
  const [a, b] = [findClaude(), findCodex()];
  if (!a || !b || await claudeLoggedIn(a) !== true || await codexLoggedIn(b) !== true) { console.log("Claude Code ou Codex n'est pas prêt : rien n'est lancé."); process.exit(1); }
  adapters = { claude: new ClaudeAdapter(a), codex: new CodexAdapter(b) };
}
const other = (a: AgentRef) => (a.name === claude.name ? codex : claude);
/** Arrête tout dès qu'une annonce de quota monte trop. */
const first: Record<string, number> = {};
const tooMuch = (tool: string, q: Quota) => q.windows.some((w) => {
  const start = first[`${tool} ${w.name}`] ??= w.usedPercent;
  return w.usedPercent >= QUOTA_STOP || w.usedPercent - start > QUOTA_RISE;
});
let started = 0, cause = "", release = () => {};
const aborted = new Promise<void>((r) => { release = r; });
/** Ferme les agents tout de suite, même pendant un lancement. */
function abort(why: string) {
  if (cause) return;
  cause = why;
  setImmediate(() => { void e.close().finally(release); });
}

const e = await Engine.open({
  dataDir: path.join(base, "donnees"), projectDir: project, adapters,
  colleagues: (c, a) => ({ helpers: [{ name: other(a).name, agent: other(a) }], successors: [{ name: other(c.agent).name, contract: { ...c, agent: other(c.agent) } }] }),
  arbiter: () => ({ ...claude, name: "Atlas" }),
  onEvent: (v) => {
    // Compté ici, car le plafond de Relay repart à zéro à minuit.
    if (v.type === "run.starting" && ++started >= CAP.launches) queueMicrotask(() => e.setCap(USER, { ...CAP, launches: 0 }));
    if (v.type === "quota.reported" && tooMuch(v.data.tool, v.data.quota)) abort("quota");
  },
});
e.setCap(USER, CAP);

async function run(name: string, over: Partial<Contract> & Pick<Contract, "agent" | "objective" | "scope" | "criteria" | "proofs">, note?: string) {
  const id = e.createTask(USER, { rights: ["write"], verification: "normal", dependencies: [], protection: "standard", reviewer: { ...other(over.agent), name: "Rita" }, ...over });
  e.acceptContract(USER, id, 1);
  const t = () => e.state.tasks[id]!, timer = setTimeout(() => abort("temps"), 8 * 60_000);
  let told = false, why = "", launches = 0;
  while (!["awaiting_approval", "validated", "failed", "blocked", "cancelled"].includes(t().state)) {
    if (cause) break;
    const x = e.openExchange(id);
    if (x?.next === "allow") e.allowExchange(USER, x.id);
    else if (x?.next === "x") { why = "un échange attend X"; break; }
    for (const a of e.pending()) {
      if (note && !told) { e.tellAgent(USER, id, note, e.tellable(id)!); told = true; }
      e.answer(USER, a.id, true);
    }
    const h = t().handover;
    if (h?.status === "proposed") e.acceptHandover(USER, id, h.id);
    if (!t().activeRun && ["ready", "paused", "to_verify"].includes(t().state)) {
      const done = t().state === "to_verify" && !e.needsReview(t());
      if (!done && ++launches > 4) { why = "trop de reprises"; break; }
      try { if (done) e.verify(id); else await Promise.race([aborted, e.launch(USER, id, t().state === "to_verify" ? "review" : "work")]); } catch (err: any) { why = err.message; break; }
    }
    await sleep(50);
  }
  clearTimeout(timer);
  if (cause) { why = cause; await aborted; }
  const talks = e.state.exchanges.filter((x) => x.taskId === id);
  console.log(`\n## ${name}\nRésultat : ${t().state}${t().reason ? `, ${t().reason}` : ""}${why ? `, arrêt : ${why}` : ""}`);
  for (const x of talks) console.log(`${x.from} à ${x.to} (${x.kind}, ${x.outcome}) : ${x.text}\n${x.turns.map((y) => `  ${y.by} : ${y.text}`).join("\n")}`);
  for (const v of e.events) if (v.type === "run.ended" && v.data.handover && v.data.taskId === id) console.log(`Passation vers ${v.data.handover.to} : ${v.data.handover.text}`);
  if (note) console.log(`Message de X reçu : ${e.events.some((v) => v.type === "note.read" && v.data.taskId === id) ? "oui" : "non"}`);
  console.log(`Fichier : ${JSON.stringify(fs.readFileSync(path.join(e.workspace(id), over.scope[0]!), "utf8"))}`);
  return !why;
}

const go = await run("Question, puis message de X", {
  agent: claude, scope: ["horaires.txt"], criteria: ["L'atelier ouvre le mardi"], proofs: [{ kind: "file_contains", path: "horaires.txt", text: "mardi" }],
  objective: "Dans horaires.txt, l'atelier ouvre maintenant le mardi. Avant d'écrire, demande à Vega avec ask_colleague une phrase courte et claire.",
}, "Ajoute aussi la phrase « Entrée gratuite. » dans le fichier.")
&& await run("Débat", {
  agent: codex, scope: ["dates.txt"], criteria: ["La date du 3 avril 2027 ne peut pas être mal lue"], proofs: [{ kind: "file_contains", path: "dates.txt", text: "2027" }],
  objective: "Dans dates.txt, la date est ambiguë (c'est le 3 avril 2027). Choisis un format, puis défends-le avec open_debate auprès de Nova avant d'écrire.",
})
&& await run("Passation", {
  agent: claude, scope: ["tarifs.txt"], criteria: ["Le tarif de réparation est de 20 $ de l'heure"], proofs: [{ kind: "file_contains", path: "tarifs.txt", text: "20" }],
  objective: "Dans tarifs.txt, la réparation coûte 20 $ de l'heure. Lis le fichier, puis confie l'écriture à Vega avec pass_on, sans écrire toi-même.",
});
console.log(`\n## Mesures\n${go ? "Essai complet" : "Essai arrêté avant la fin"}\n${JSON.stringify(e.usage())}\n${JSON.stringify(e.state.quotas)}`);
console.log("Échecs :", e.events.filter((x) => x.type === "run.ended" && x.data.outcome !== "done").map((x) => x.data.detail).join(" | ") || "aucun");
console.log(`Journal : ${path.join(base, "donnees")}`);
if (!cause) await e.close();
