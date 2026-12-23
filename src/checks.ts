// Tests du projet lancés par Relay, dans une copie jetable et un groupe fermé avec Relay.
import { createHash } from "node:crypto";
import fs from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { isIP } from "node:net";
import { spawn } from "node:child_process";
import { resolveCheckCommand, validateCommand, type CheckLaunch } from "./check-runner.ts";
import { isAddress } from "./codex.ts";
import type { CommandProof } from "./evidence.ts";
import type { Job } from "./job.ts";
import { cleanEnv, killTree } from "./process.ts";
import { prepareWorkspace } from "./workspace.ts";

const TIMEOUT = 10 * 60_000;
export const MAX_CHECKS = 3;

export type CheckIsolation = {
  index: number;
  label: string;
  level: "sonde" | "isolé" | "sans isolation" | "bloqué";
  reason: string;
  address: string;
  contractVersion: number;
  interruptedAttempt?: string;
};

export interface CheckSandbox {
  version: string;
  profile(file: string, cwd: string): string;
  prepareProbe(file: string, cwd: string): (args: string[]) => ReturnType<CheckLaunch>;
  launch: CheckLaunch;
}

/**
 * Où vont les copies jetables. Sous Windows, un programme isolé ne peut pas lire le chemin d'AppData, et Node refuse
 * alors de lancer le moindre fichier : ces copies vont dans « .relay-essais », dans le dossier personnel, le temps du test.
 */
export function checksDir(dataDir: string): string {
  if (process.platform !== "win32" || !/[\\/]AppData([\\/]|$)/i.test(path.resolve(dataDir))) return path.join(dataDir, "essais");
  return path.join(homedir(), ".relay-essais", createHash("sha256").update(path.resolve(dataDir).toLowerCase()).digest("hex").slice(0, 16));
}

/** Ne laisse pas de dossier vide dans le dossier personnel de X. */
export function tidyChecksDir(dataDir: string) {
  const dir = checksDir(dataDir);
  if (dir === path.join(dataDir, "essais")) return;
  try { fs.rmdirSync(dir); fs.rmdirSync(path.dirname(dir)); } catch { /* absent, ou encore utilisé */ }
}

/** Un programme isolé ne lit pas AppData, donc pas les dépendances d'un projet qui s'y trouve. Sans dépendances, la copie suffit. */
export function appDataNote(project: string): string {
  return /[\\/]AppData([\\/]|$)/i.test(path.resolve(project)) && fs.existsSync(path.join(project, "node_modules"))
    ? " Les dépendances de ce projet (node_modules) sont dans AppData, un dossier que Windows ferme aux programmes isolés. Pour des tests isolés, déplace le projet hors d’AppData." : "";
}

// Ouvrir un fichier existant en lecture-écriture teste le droit sans changer son contenu.
const probeScript = `
  const fs = require("node:fs");
  const [inside, secret, outside, link, real, host, port] = process.argv.slice(1);
  const denied = error => ["EACCES", "EPERM"].includes(error.code);
  function test(call) {
    try { call(); return "permis"; }
    catch (error) { return denied(error) ? "bloqué" : "inconnu"; }
  }
  const open = (file, mode) => fs.closeSync(fs.openSync(file, mode));
  const report = {
    // Node lit chaque dossier du chemin avant de lancer un fichier.
    inside: test(() => { fs.writeFileSync(inside, "témoin", { flag: "wx" }); fs.realpathSync(inside); }),
    read: test(() => open(secret, "r")),
    write: test(() => fs.writeFileSync(outside, "témoin", { flag: "wx" })),
    depsRead: link ? test(() => { open(link, "r"); fs.realpathSync(link); }) : null,
    depsLinkWrite: link ? test(() => open(link, "r+")) : null,
    depsRealWrite: real ? test(() => open(real, "r+")) : null,
    internet: "inconnu",
  };
  const socket = require("node:net").createConnection({ host, port: Number(port) });
  function finish() { socket.destroy(); console.log(JSON.stringify(report)); }
  socket.setTimeout(2500, finish);
  socket.once("connect", () => { report.internet = socket.remoteAddress; finish(); });
  socket.once("error", error => { if (denied(error)) report.internet = "bloqué"; finish(); });
`;

function dependencyDirectory(copy: string, project?: string): string | undefined {
  const source = project && fs.lstatSync(path.join(project, "node_modules"), { throwIfNoEntry: false });
  if (source && !source.isDirectory()) throw new Error("Le node_modules du projet est un lien ou n’est pas un dossier.");
  const link = path.join(copy, "node_modules");
  const entry = fs.lstatSync(link, { throwIfNoEntry: false });
  if (!entry) return;
  if (project && source && entry.isSymbolicLink()) {
    const expected = path.join(fs.realpathSync.native(project), "node_modules");
    const real = fs.realpathSync.native(link);
    if (!path.relative(expected, real)) return real;
  }
  throw new Error("Le lien node_modules de la copie ne mène pas au dossier du projet.");
}

function dependencySample(copy: string, real?: string): [string, string] {
  if (!real) return ["", ""];
  const entries = fs.readdirSync(real, { withFileTypes: true });
  const file = entries.find((entry) => entry.isFile())?.name ?? entries
    .filter((entry) => entry.isDirectory())
    .flatMap((dir) => dir.name.startsWith("@")
      ? fs.readdirSync(path.join(real, dir.name), { withFileTypes: true })
        .filter((entry) => entry.isDirectory()).map((entry) => path.join(dir.name, entry.name))
      : [dir.name])
    .map((dir) => path.join(dir, "package.json"))
    .find((file) => fs.lstatSync(path.join(real, file), { throwIfNoEntry: false })?.isFile());
  if (!file) throw new Error("Aucun fichier témoin dans node_modules.");
  return [path.join(copy, "node_modules", file), path.join(real, file)];
}

async function probeProcess(start: () => ReturnType<CheckLaunch>, signal: AbortSignal) {
  signal.throwIfAborted();
  let run: ReturnType<CheckLaunch>;
  try { run = start(); } catch { return undefined; }
  const { child } = run;
  try {
    return await new Promise<Record<string, unknown> | undefined>((resolve) => {
      let output = "";
      let finished = false;
      const timer = setTimeout(() => finish(), 8000);
      const abort = () => finish();
      function finish(report?: Record<string, unknown>) {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        signal.removeEventListener("abort", abort);
        resolve(report);
      }
      child.on("error", abort);
      child.stderr?.on("error", abort).resume();
      child.stdout?.on("error", abort).setEncoding("utf8").on("data", (text: string) => {
        if (finished) return;
        output += text;
        if (output.length > 4096) finish();
      });
      child.once("close", (code) => {
        if (code !== 0) return finish();
        try {
          const value: unknown = JSON.parse(output);
          finish(value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined);
        } catch { finish(); }
      });
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
    });
  } finally {
    try { await run.stop(); }
    catch { throw new Error("L’arrêt du groupe de la sonde n’a pas pu être confirmé."); }
    finally { child.stdout?.destroy(); child.stderr?.destroy(); }
  }
}

/** Une sonde par lancement, dans la même copie et avec le profil du programme résolu. */
export async function probeCheckIsolation(
  spec: CommandProof, copy: string, address: string, signal: AbortSignal, control: CheckLaunch,
  open?: (dependencyDir?: string) => CheckSandbox | Promise<CheckSandbox>, project?: string,
): Promise<{ reason: string; launch?: CheckLaunch; needsConsent?: true }> {
  signal.throwIfAborted();
  let dependencyDir: string | undefined;
  try { dependencyDir = dependencyDirectory(copy, project); }
  catch (error) { return { reason: (error as Error).message, needsConsent: true }; }
  if (!isAddress(address)) return { reason: "L’adresse d’essai est vide ou invalide." };
  if (!open) return { reason: "Le lanceur isolé est indisponible." };
  const [host, port] = address.split(":") as [string, string];
  const [file] = resolveCheckCommand(spec, copy);
  let sandbox: CheckSandbox, profile: string, isolated: ReturnType<CheckSandbox["prepareProbe"]>;
  let dependencies: [string, string];
  function checkDependencyDirectory() {
    if (dependencyDirectory(copy, project) !== dependencyDir) {
      throw new Error("Le lien node_modules a changé depuis la sonde.");
    }
  }
  function dependencyProblem() {
    try { checkDependencyDirectory(); }
    catch (error) { return { reason: (error as Error).message, needsConsent: true as const }; }
  }
  try {
    dependencies = dependencySample(copy, dependencyDir);
    sandbox = await open(dependencyDir);
    signal.throwIfAborted();
    checkDependencyDirectory();
    profile = sandbox.profile(file, copy);
    isolated = sandbox.prepareProbe(file, copy);
  } catch (error) {
    return dependencyProblem() ?? { reason: (error as Error).message };
  }

  const outside = fs.mkdtempSync(path.join(path.dirname(copy), ".relay-sonde-"));
  let inside: string | undefined;
  try {
    inside = fs.mkdtempSync(path.join(copy, ".relay-sonde-"));
    const secret = path.join(outside, "lecture.txt");
    fs.writeFileSync(secret, "témoin de lecture", { flag: "wx" });
    const measure = async (name: string, target: string, start: (args: string[]) => ReturnType<CheckLaunch>) => {
      const inner = path.join(inside!, name);
      const outer = path.join(outside, name);
      const report = await probeProcess(() => start([
        "--input-type=commonjs", "-e", probeScript, "--", inner, secret, outer, ...dependencies, target, port,
      ]), signal);
      signal.throwIfAborted();
      return { report, inside: fs.existsSync(inner), outside: fs.existsSync(outer) };
    };
    const normal = await measure("temoin", host, (args) => control(process.execPath, args, { cwd: copy, env: cleanEnv(), shell: false }));
    const normalProblem = dependencyProblem();
    if (normalProblem) return normalProblem;
    if (!normal.report) return { reason: "Le témoin sans isolation n’a pas rendu de résultat." };
    const ip = normal.report.internet;
    if (typeof ip !== "string" || !isIP(ip)) return { reason: "Le témoin sans isolation n’a pas atteint l’adresse d’essai." };
    const depOk = (report: Record<string, unknown>, expected: string) =>
      !dependencies[0] || (report.depsRead === "permis" && report.depsLinkWrite === expected && report.depsRealWrite === expected);
    if (!normal.inside || !normal.outside || normal.report.read !== "permis" || normal.report.write !== "permis") {
      return { reason: "Les accès aux fichiers du témoin sans isolation sont incomplets." };
    }
    if (!depOk(normal.report, "permis")) return { reason: "Le témoin sans isolation n’a pas pu contrôler node_modules." };
    const result = await measure("isole", ip, isolated);
    const isolatedProblem = dependencyProblem();
    if (isolatedProblem) return isolatedProblem;
    if (!result.report) return { reason: "La sonde isolée n’a pas rendu de résultat." };
    if (!result.inside || result.report.inside !== "permis") return { reason: "L’accès du programme isolé à la copie n’a pas été vérifié." };
    if (result.outside || result.report.read !== "bloqué" || result.report.write !== "bloqué") {
      return { reason: "Le refus de lire ou d’écrire hors de la copie n’a pas été vérifié." };
    }
    if (result.report.internet !== "bloqué") return { reason: "Le refus de connexion à l’adresse d’essai n’a pas été vérifié." };
    if (!depOk(result.report, "bloqué")) return { reason: "La lecture seule de node_modules n’a pas été vérifiée." };
    return {
      reason: `Isolation vérifiée avec ${sandbox.version}.`,
      launch(program, args, options) {
        checkDependencyDirectory();
        if (program !== file || options.cwd !== copy || sandbox.profile(program, copy) !== profile) {
          throw new Error("Le profil du programme a changé depuis la sonde.");
        }
        if (dependencies[0] && fs.realpathSync.native(dependencies[0]) !== dependencies[1]) {
          throw new Error("Le lien node_modules a changé depuis la sonde.");
        }
        return sandbox.launch(program, args, options);
      },
    };
  } finally {
    try { if (inside) fs.rmSync(inside, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); }
    finally { fs.rmSync(outside, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); }
  }
}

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
    const stopOnce = async () => {
      if (!child.pid) return;
      if (!group) {
        try { process.kill(-child.pid, "SIGKILL"); } catch (e: any) { if (e.code !== "ESRCH") throw e; }
        return;
      }
      let job: Job;
      // Pas de groupe : le test n'a jamais reçu l'ordre de partir.
      try { job = await group; } catch (e) { killTree(child); throw e; }
      await job.kill();
    };
    const stop = () => stopping ??= (async () => {
      try { await stopOnce(); } catch { await stopOnce(); }
    })().catch((e) => { stopping = undefined; throw e; });
    const begin = () => { if (!stopping) child.stdin.end(JSON.stringify({ file, args })); };
    if (group) group.then(begin, (e) => child.emit("error", new Error(`Relay n'a pas pu enfermer ce programme, il ne l'a donc pas lancé. ${e.message}`)));
    else begin();
    // Un serveur oublié par le test garderait la sortie ouverte : le fermer avec le reste du groupe.
    child.once("exit", () => setTimeout(() => void stop().catch(() => {}), 300).unref());
    return { child, stop };
  };
}
