// Essai RÉEL : utilise un peu du quota de X. Lancé à la main, jamais par la suite de tests.
// Une petite demande avec Haiku : un lancement d'Atlas, un de Nova.
// Hors de test/, car « node --test » lance tout ce que ce dossier contient. Commande : node essais-reels/reel.ts --avec-quota
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Engine, USER } from "../src/engine.ts";
import { ClaudeAdapter, claudeLoggedIn, findClaude } from "../src/claude.ts";

if (!process.argv.includes("--avec-quota")) { console.log("Rien n'est lancé. Cet essai utilise ton quota Claude : ajoute --avec-quota pour l'accepter."); process.exit(1); }
const base = fs.mkdtempSync(path.join(os.tmpdir(), "relay-reel-"));
const project = path.join(base, "faux-projet");
fs.mkdirSync(project);
fs.writeFileSync(path.join(project, "index.html"), "<!doctype html>\r\n<title>Atelier vélo</title>\r\n<h1>Atelier vélo</h1>\r\n<p>Ouvert le lundi.</p>\r\n");
const exe = findClaude();
console.log("Claude trouvé :", !!exe, "connecté :", exe && await claudeLoggedIn(exe));
if (!exe) process.exit(1);
const e = await Engine.open({ dataDir: path.join(base, "donnees"), projectDir: project, adapters: { claude: new ClaudeAdapter(exe) } });
const stop = setTimeout(() => { console.log("Trop long, arrêt."); void e.close().then(() => process.exit(1)); }, 150_000);
await e.askAtlas(USER, "Dans index.html, remplace « lundi » par « mardi ». Ne change rien d'autre.", { name: "Atlas", tool: "claude", model: "haiku" });
await e.atlasSettled();
const plan = e.state.plans[0];
console.log("Plan :", plan ? JSON.stringify(plan.taskIds.map((t) => [e.state.tasks[t]!.contracts[0]!.objective, e.state.tasks[t]!.contracts[0]!.scope])) : "aucun");
if (plan) {
  e.acceptPlan(USER, plan.id);
  const id = plan.taskIds[0]!;
  await e.launch(USER, id);
  while (e.state.tasks[id]!.activeRun) {
    for (const a of e.pending()) { console.log("Demande :", a.request.preview); e.answer(USER, a.id, true); }
    await new Promise((r) => setTimeout(r, 50));
  }
  console.log("État :", e.state.tasks[id]!.state, e.state.tasks[id]!.reason);
  if (e.state.tasks[id]!.state === "awaiting_approval") e.approve(USER, id);
}
console.log("Fichier :", JSON.stringify(fs.readFileSync(path.join(project, "index.html"), "utf8")));
console.log("Actions :", Object.values(e.state.actions).map((a) => `${a.request.kind} ${a.status}`).join(", "));
console.log("Messages :", e.events.filter((x) => ["agent.message", "agent.activity"].includes(x.type)).map((x) => `${x.actor.name} : ${x.data.text}`).join(" | "));
console.log("Échecs :", e.events.filter((x) => x.type === "run.ended" && x.data.outcome !== "done").map((x) => x.data.detail).join(" | ") || "aucun");
console.log("Mesures :", JSON.stringify(e.usage()), JSON.stringify(e.state.quotas));
clearTimeout(stop);
await e.close();
