// Tests du projet lancés par Relay, dans une copie jetable et un groupe fermé avec Relay.
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { validateCommand } from "./check-runner.ts";
import type { CommandProof } from "./evidence.ts";
import type { Job } from "./job.ts";
import { killTree } from "./process.ts";
import { prepareWorkspace } from "./workspace.ts";

const TIMEOUT = 10 * 60_000;
export const MAX_CHECKS = 3;

/** « npm test » devient un programme et ses arguments. Aucun interpréteur de commandes n'est utilisé. */
export function parseCommand(line: string): CommandProof {
  const args: string[] = [];
  let word: string | undefined, quote = "";
  for (const c of line.trim()) {
    if (quote) { if (c === quote) quote = ""; else word += c; }
    else if (c === '"' || c === "'") { quote = c; word ??= ""; }
    else if (/\s/.test(c)) { if (word !== undefined) args.push(word); word = undefined; }
    else if ("&|;<>`".includes(c)) throw new Error("Une seule commande par ligne, sans enchaînement ni redirection.");
    else word = (word ?? "") + c;
  }
  if (quote) throw new Error("Un guillemet n'est pas fermé.");
  if (word !== undefined) args.push(word);
  const [file = "", ...rest] = args;
  // Le texte montré à X est refait à partir de ce qui sera vraiment lancé.
  const label = args.map((a) => (a === "" || /\s/.test(a) ? `"${a}"` : a)).join(" ");
  const spec: CommandProof = { kind: "command", file, args: rest, timeoutMs: TIMEOUT, label };
  validateCommand(spec);
  return spec;
}

/** Copie jetable : un test peut y créer des fichiers sans salir la copie de la tâche. */
export function checkCopy(workspace: string, project: string, dest: string) {
  prepareWorkspace(workspace, dest);
  const deps = path.join(project, "node_modules");
  if (fs.existsSync(deps)) fs.symlinkSync(deps, path.join(dest, "node_modules"), "junction");
}

/** Retire d'abord le lien : les dépendances de X ne doivent jamais être effacées. */
export function dropCheckCopy(dest: string) {
  const link = path.join(dest, "node_modules");
  if (fs.lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink()) fs.unlinkSync(link);
  fs.rmSync(dest, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

export function launcher(attach?: (pid: number, startedAt: number) => Promise<Job>) {
  return (file: string, args: string[], { cwd, env }: { cwd: string; env: NodeJS.ProcessEnv }) => {
    const windows = process.platform === "win32";
    if (windows && !attach) throw new Error("Relay ne peut pas garantir l'arrêt de ce programme.");
    const born = Date.now();
    const child = spawn(process.execPath, [path.join(import.meta.dirname, "check-host.mjs")],
      { cwd, env, shell: false, windowsHide: true, detached: !windows, stdio: ["pipe", "pipe", "pipe"] });
    child.stdin.on("error", () => { /* « close » s'en occupe */ });
    const group = child.pid && attach ? attach(child.pid, born) : undefined;
    let stopping: Promise<void> | undefined;
    const stop = () => stopping ??= (async () => {
      if (!child.pid) return;
      if (!group) {
        try { process.kill(-child.pid, "SIGKILL"); } catch (e: any) { if (e.code !== "ESRCH") throw e; }
        return;
      }
      let job: Job;
      // Pas de groupe : le test n'a jamais reçu l'ordre de partir.
      try { job = await group; } catch (e) { killTree(child); throw e; }
      await job.kill();
    })().catch((e) => { stopping = undefined; throw e; });
    const begin = () => { if (!stopping) child.stdin.end(JSON.stringify({ file, args })); };
    if (group) group.then(begin, (e) => child.emit("error", new Error(`Relay n'a pas pu enfermer ce programme, il ne l'a donc pas lancé. ${e.message}`)));
    else begin();
    // Un serveur oublié par le test garderait la sortie ouverte : le fermer avec le reste du groupe.
    child.once("exit", () => setTimeout(() => void stop().catch(() => {}), 300).unref());
    return { child, stop };
  };
}
