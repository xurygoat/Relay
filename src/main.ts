import os from "node:os";
import path from "node:path";
import { App } from "./app.ts";
import { serve } from "./server.ts";
import { lock, knock } from "./lock.ts";
import { ClaudeAdapter, claudeLoggedIn, findClaude } from "./claude.ts";
import { CodexAdapter, codexLoggedIn, findCodex } from "./codex.ts";
import { simulation } from "./simulation.ts";
import { openWindow, pickFolder } from "./desktop.ts";
import type { Adapter } from "./adapter.ts";
import { Application } from "./application.ts";
import fs from "node:fs";

const root = process.env.RELAY_DATA ?? path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), ".local", "share"), "Relay");
const quiet = process.argv.includes("--sans-fenetre");
let end = async (): Promise<void> => process.exit(0);
// Lancé par Relay.exe : c'est lui qui montre la fenêtre.
const application = process.argv.includes("--application") ? new Application(process.stdin, process.stdout, () => void end()) : null;
// stdout est réservé aux messages pour Relay.exe.
if (application) console.log = console.error;
fs.mkdirSync(root, { recursive: true });

let show = (): string => "";
let unlock: () => Promise<void>;
try {
  unlock = await lock(root, () => show());
} catch (e: any) {
  if (e.code !== "RELAY_OPEN") throw e;
  const where = await knock(root);
  if (application) await application.send({ t: "already", page: where !== "application" });
  else console.log("Relay est déjà ouvert : sa fenêtre va revenir.");
  process.exit(0);
}

const exe = findClaude(), codex = findCodex();
const adapters: Record<string, Adapter> = { simulation: simulation(), ...(exe ? { claude: new ClaudeAdapter(exe) } : {}), ...(codex ? { codex: new CodexAdapter(codex) } : {}) };
const app = new App(root, adapters);
const status = async () => {
  const [claude, cx] = await Promise.all([exe ? claudeLoggedIn(exe) : "absent", codex ? codexLoggedIn(codex) : "absent"] as const);
  // Atlas ne confie rien à un outil installé mais pas connecté.
  app.disconnected = new Set([...(claude === false ? ["claude"] : []), ...(cx === false ? ["codex"] : [])]);
  return { claude, codex: cx };
};
const server = await serve(app, {
  pickFolder: application?.pickFolder ?? pickFolder,
  status,
});
show = () => {
  if (application) void application.send({ t: "show" });
  else openWindow(server.url);
  return application ? "application" : "page";
};

let ending = false;
end = async () => {
  if (ending) return;
  ending = true;
  // Sans fenêtre, personne ne verrait un arrêt bloqué.
  if (application) setTimeout(() => process.exit(1), 10_000).unref();
  await server.close();
  await app.close();
  await unlock();
  process.exit(0);
};
for (const s of ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"] as const) process.on(s, () => void end());

if (application) {
  app.relayRoot = process.ppid;
  void application.send({ t: "ready", url: server.url });
  application.watch(() => app.activeAgents());
} else if (quiet) console.log(server.url);
else {
  console.log("Relay est ouvert. Garde cette fenêtre : la fermer arrête Relay.");
  console.log("Pour rouvrir la page, double-clique encore sur relay.cmd.");
  show();
}
