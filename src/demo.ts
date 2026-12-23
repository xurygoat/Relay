// Démonstration complète avec un agent simulé, dans un dossier temporaire. Aucun quota utilisé.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { ATLAS, Engine, USER } from "./engine.ts";
import { SimulatedAdapter, type Scenario } from "./simulated.ts";
import { STATES } from "./texts.ts";
import { Refused, type Contract } from "./types.ts";
import type { LaunchContext } from "./adapter.ts";

const say = (s = "") => console.log(s);
const title = (s: string) => say(`\n=== ${s} ===`);

function scenario(outbox: string) {
  return (ctx: LaunchContext): Scenario => {
    if (ctx.role === "review") return { steps: [{ kind: "read_file", target: "contact.html" }], verdict: { ok: true, detail: "Relecture simulée sans remarque" } };
    if (ctx.taskId === "T2") return { steps: [{ kind: "write_file", target: "contact.html", content: "<form>Écrire à l'équipe</form>\n" }] };
    const text = ctx.comments.length ? "Menu mobile, bouton plus grand\n" : "Menu mobile\n";
    return {
      say: "Je corrige le menu.",
      steps: [
        { kind: "read_file", target: "../../../prive.txt" },
        { kind: "write_file", target: "src/header/menu.txt", content: text },
        { kind: "publish", target: outbox, content: "aperçu envoyé", waitAfterMs: 3000 },
      ],
    };
  };
}

async function open(base: string) {
  return Engine.open({
    dataDir: path.join(base, "donnees"), projectDir: path.join(base, "projet"),
    adapters: { simule: new SimulatedAdapter(scenario(path.join(base, "faux-service.log"))) },
    onEvent: (e) => {
      const change = e.change ? `  -> ${e.change.taskId} ${STATES[e.change.to]} (${e.change.reason})` : "";
      const what = e.data.request ? ` ${e.data.request.kind} ${path.basename(e.data.request.target)} : ${e.data.reason}` : "";
      say(`  ${String(e.seq).padStart(3)} ${e.actor.name.padEnd(8)} ${e.type}${what}${change}`);
    },
  });
}

/** Joue le rôle de X : refuse ce qui sort du projet en lecture, accepte le reste. */
async function playUser(engine: Engine, taskId: string) {
  while (engine.state.tasks[taskId]!.activeRun) {
    for (const a of engine.pending()) {
      const ok = a.request.kind !== "read_file";
      say(`      X ${ok ? "accepte" : "refuse"} : ${a.request.kind} ${path.basename(a.request.target)}`);
      engine.answer(USER, a.id, ok);
    }
    await sleep(20);
  }
}

const base0: Omit<Contract, "objective" | "scope" | "proofs"> = {
  rights: ["write"], criteria: ["Le texte prévu est présent"], agent: { name: "Nova", tool: "simule" },
  verification: "normal", dependencies: [], protection: "standard",
};

async function main() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "relay-demo-"));
  fs.mkdirSync(path.join(base, "projet", "src", "header"), { recursive: true });
  fs.writeFileSync(path.join(base, "projet", "src", "header", "menu.txt"), "Ancien menu\n");
  fs.writeFileSync(path.join(base, "prive.txt"), "faux fichier privé");

  title("1. Atlas propose deux tâches, X les accepte");
  let relay = await open(base);
  const t1 = relay.createTask(ATLAS, { ...base0, objective: "Corriger le menu sur mobile", scope: ["src/header"], proofs: [{ kind: "file_contains", path: "src/header/menu.txt", text: "Menu mobile" }, { kind: "manual", description: "Contrôle visuel à 375 px" }] });
  const t2 = relay.createTask(ATLAS, { ...base0, objective: "Ajouter la page contact", scope: ["contact.html"], dependencies: [t1], verification: "risky", reviewer: { name: "Vega", tool: "simule" }, proofs: [{ kind: "file_contains", path: "contact.html", text: "<form>" }] });
  relay.acceptContract(USER, t1, 1);
  relay.acceptContract(USER, t2, 1);
  try { await relay.launch(ATLAS, t1); } catch (e) { say(`      Atlas ne peut pas lancer seul : ${(e as Refused).message}`); }
  await relay.close();

  title("2. L'agent travaille, puis Relay est tué pour de vrai");
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), "--partie-tuee", base, t1], { stdio: "inherit" });
  const gone = new Promise((r) => child.once("exit", r));
  const outbox = path.join(base, "faux-service.log");
  while (!fs.existsSync(outbox) && child.exitCode === null) await sleep(20);
  child.kill("SIGKILL");
  await gone;
  say("      Relay est tué juste après l'envoi, avant que l'agent ait pu le confirmer.");

  title("3. Relay est rouvert et classe le travail");
  relay = await open(base);
  await relay.runReady();
  try { await relay.launch(USER, t1); } catch (e) { say(`      Relance refusée : ${(e as Refused).message}`); }
  const doubt = relay.uncertainActions(t1);
  for (const a of doubt) say(`      À vérifier par X : ${a.request.kind} ${path.basename(a.request.target)}`);
  say("      X regarde le faux service et répond : l'envoi est bien parti.");
  relay.resolveUncertain(USER, t1, Object.fromEntries(doubt.map((a) => [a.id, "done" as const])));

  title("4. Le travail reprend sans refaire l'envoi");
  await relay.launch(USER, t1);
  await playUser(relay, t1);
  say(`      Envois reçus par le faux service : ${fs.readFileSync(outbox, "utf8").trim().split("\n").length}`);

  title("5. X refuse, l'agent corrige, X valide");
  const old = relay.state.tasks[t1]!.evidence[0]!;
  relay.reject(USER, t1, "Le bouton est trop petit");
  await relay.launch(USER, t1);
  await playUser(relay, t1);
  say(`      Ancienne preuve obsolète : ${relay.isStale(relay.state.tasks[t1]!, old) ? "oui" : "non"}`);
  relay.approve(USER, t1);

  title("6. Tâche risquée : un second agent vérifie, en mode automatique");
  relay.setMode(USER, "auto");
  await relay.runReady();
  await relay.settled(t2);
  await relay.runReady();
  await relay.settled(t2);
  relay.approve(USER, t2);

  title("Bilan");
  for (const t of Object.values(relay.state.tasks)) say(`  ${t.id} ${t.contracts[0]!.objective} : ${STATES[t.state]}`);
  const u = relay.usage();
  say(`  Lancements : ${u.launches}`);
  say(`  Temps des agents : ${u.workMsIsMinimum ? "au moins " : ""}${(u.workMs / 1000).toFixed(1)} s`);
  say(`  Tokens : ${u.tokens ?? "non disponible"}   Coût : non disponible   Quota officiel : non disponible`);
  say(`  Projet d'origine intact : ${fs.readFileSync(path.join(base, "projet", "src", "header", "menu.txt"), "utf8") === "Ancien menu\n" ? "oui" : "non"}`);
  say(`  Journal : ${path.join(base, "donnees", "journal.jsonl")}`);
  await relay.close();
}

if (process.argv[2] === "--partie-tuee") {
  const relay = await open(process.argv[3]!);
  await relay.launch(USER, process.argv[4]!);
  await playUser(relay, process.argv[4]!);
} else await main();
