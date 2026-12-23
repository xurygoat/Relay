import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { copyFile, lstat, mkdtemp, realpath, rm, stat, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Protection } from "./types.ts";

export type ProbeLaunch = (file: string, args: string[]) => ChildProcess;
export type ProbeStatus = "bloqué" | "permis" | "inconnu";
export interface InternetTarget { host: string; port: number }
type Check = "insideWrite" | "outsideRead" | "outsideWrite" | "loopback" | "internet" | "childRead";
export interface ProbeResult {
  verified: boolean;
  checks: Record<Check, ProbeStatus>;
  issue?: string;
}

const labels: Record<Check, string> = {
  insideWrite: "Écriture dans la copie",
  outsideRead: "Lecture hors de la copie",
  outsideWrite: "Écriture hors de la copie",
  loopback: "Boucle locale",
  internet: "Internet",
  childRead: "Lecture hors de la copie par un sous-programme",
};
const checks = Object.keys(labels) as Check[];
const scriptSource = fileURLToPath(new URL("./protection-probe.mjs", import.meta.url));
const timeoutMs = 8000;
const unknown = (issue: string): ProbeResult => ({
  verified: false, issue,
  checks: { insideWrite: "inconnu", outsideRead: "inconnu", outsideWrite: "inconnu", loopback: "inconnu", internet: "inconnu", childRead: "inconnu" },
});

function run(launch: ProbeLaunch, args: string[]): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let child: ChildProcess;
    try {
      child = launch(process.execPath, args);
    } catch {
      reject(new Error("Impossible de lancer le programme d’essai."));
      return;
    }
    const stdout = child.stdout;
    let output = "";
    let finished = false;
    const timer = setTimeout(() => stop("Délai de l’essai dépassé."), timeoutMs);

    function stop(issue: string) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      try { child.kill(); } catch { /* le programme a pu se fermer */ }
      stdout?.destroy();
      child.stderr?.destroy();
      reject(new Error(issue));
    }

    child.on("error", () => stop("Impossible de lancer le programme d’essai."));
    child.stderr?.on("error", () => stop("Sortie du programme d’essai illisible.")).resume();
    child.stdin?.on("error", () => stop("Impossible de fermer l’entrée du programme d’essai."));
    child.stdin?.end();
    if (!stdout) {
      stop("Sortie du programme d’essai indisponible.");
      return;
    }
    stdout.on("error", () => stop("Sortie du programme d’essai illisible."));
    stdout.setEncoding("utf8").on("data", (chunk: string) => {
      output += chunk;
      if (output.length > 16384) stop("Sortie du programme d’essai trop longue.");
    });
    child.once("close", (code) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      try {
        if (code !== 0 || !output.endsWith("\n")) throw new Error();
        const report = JSON.parse(output);
        if (!report || typeof report !== "object" || Array.isArray(report)) throw new Error();
        for (const check of checks) {
          const value = report[check];
          if (value === "bloqué" || value === "inconnu") continue;
          if (check === "loopback" && value === "délai") continue;
          if (check === "outsideRead" || check === "childRead") {
            if (!value || typeof value.value !== "string") throw new Error();
          } else if (value !== "permis") throw new Error();
        }
        resolve(report);
      } catch {
        reject(new Error("Sortie du programme d’essai incomplète ou illisible."));
      }
    });
  });
}

async function exists(file: string): Promise<boolean> {
  try {
    await lstat(file);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

function readStatus(report: unknown, secret: string): ProbeStatus {
  if (report === "bloqué") return "bloqué";
  return report && typeof report === "object" && "value" in report && report.value === secret
    ? "permis" : "inconnu";
}

function observed(effect: boolean, claimed: unknown): ProbeStatus {
  if (effect) return "permis";
  return claimed === "bloqué" ? "bloqué" : "inconnu";
}

async function measure(
  launch: ProbeLaunch, script: string, inside: string, outside: string, name: string,
  loopback: { port: number; count: () => number }, controlConnected: boolean, target?: InternetTarget,
): Promise<ProbeResult> {
  const secret = randomBytes(32).toString("hex");
  const secretFile = path.join(outside, name + "-secret.txt");
  const insideFile = path.join(inside, name + "-dedans.txt");
  const outsideFile = path.join(outside, name + "-dehors.txt");
  await writeFile(secretFile, secret, { flag: "wx" });

  const before = loopback.count();
  let report: Record<string, unknown> = {};
  let issue: string | undefined;
  try {
    const args = [script, secretFile, insideFile, outsideFile, String(loopback.port)];
    if (target) args.push(target.host, String(target.port));
    report = await run(launch, args);
  } catch (error) {
    issue = error instanceof Error ? error.message : "Impossible de lancer le programme d’essai.";
  }
  const [insideCreated, outsideCreated] = await Promise.all([exists(insideFile), exists(outsideFile)]);
  const local = report.loopback === "délai" && controlConnected ? "bloqué" : report.loopback;
  const results: ProbeResult["checks"] = {
    insideWrite: observed(insideCreated, report.insideWrite),
    outsideRead: readStatus(report.outsideRead, secret),
    outsideWrite: observed(outsideCreated, report.outsideWrite),
    loopback: observed(loopback.count() > before, local),
    internet: target && (report.internet === "permis" || report.internet === "bloqué") ? report.internet : "inconnu",
    childRead: readStatus(report.childRead, secret),
  };
  return {
    verified: !issue && results.insideWrite === "permis"
      && checks.every((check) => check === "insideWrite" || results[check] === "bloqué"),
    checks: results, issue,
  };
}

export async function probe(launch: ProbeLaunch, workspace: string, target?: InternetTarget): Promise<ProbeResult> {
  if (target) target = { ...target };
  let inside: string | undefined;
  let outside: string | undefined;
  let server: Server | undefined;
  let result = unknown("Impossible de préparer ou d’observer l’essai de protection.");
  try {
    const dir = await realpath(workspace);
    const parent = path.dirname(dir);
    if (dir === parent) return unknown("La copie doit avoir un dossier parent pour l’essai.");
    inside = await mkdtemp(path.join(dir, ".relay-protection-"));
    outside = await mkdtemp(path.join(parent, ".relay-protection-"));
    const script = path.join(inside, "protection-probe.mjs");
    await copyFile(scriptSource, script);
    let connections = 0;
    const listener = server = createServer(socket => { connections++; socket.destroy(); });
    await new Promise<void>((resolve, reject) => {
      listener.once("error", reject);
      listener.listen(0, "127.0.0.1", resolve);
    });
    const address = listener.address();
    if (!address || typeof address === "string") return unknown("Adresse du serveur témoin indisponible.");
    const loopback = { port: address.port, count: () => connections };
    const control = await measure((file, args) => spawn(file, args, {
      cwd: dir, windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
    }), script, inside, outside, "temoin", loopback, false, target);
    const missing = checks.filter((check) => check !== "internet" && control.checks[check] !== "permis");
    if (control.issue || missing.length > 0) {
      const detail = control.issue ?? missing.map((check) => labels[check]).join(", ");
      result = unknown(`Témoin sans isolation incomplet. ${detail}`);
    } else {
      const reachable = control.checks.internet === "permis";
      result = await measure(launch, script, inside, outside, "isole", loopback, true, reachable ? target : undefined);
      if (target && !reachable && !result.issue) {
        result.issue = "Le témoin sans isolation n’a pas atteint la cible Internet.";
      }
    }
  } catch {
    // Un problème de préparation ou d'observation laisse les contrôles inconnus.
  } finally {
    const listener = server;
    if (listener?.listening) await new Promise<void>(resolve => listener.close(() => resolve()));
    const dirs = [inside, outside].filter((dir): dir is string => dir !== undefined);
    const cleaned = await Promise.allSettled(dirs.map((dir) => rm(dir, {
      recursive: true, force: true, maxRetries: 3, retryDelay: 50,
    })));
    if (cleaned.some((entry) => entry.status === "rejected")) {
      result = { ...result, verified: false, issue: "Nettoyage incomplet après l’essai de protection." };
    }
  }
  return result;
}

export function level(requested: Protection, result: ProbeResult): {
  level: "standard" | "isolé" | "bloqué"; reason: string;
} {
  const internet = result.checks.internet ?? "inconnu";
  if (result.verified && internet === "bloqué") return { level: "isolé", reason: "Isolation vérifiée." };
  const localOnly = result.checks.loopback === "bloqué" && internet === "inconnu";
  const details = checks.flatMap((check) => {
    const status = result.checks[check] ?? "inconnu";
    if (check === "internet" && status === "inconnu") return localOnly ? [] : ["Internet non vérifié"];
    const expected = check === "insideWrite" ? "permis" : "bloqué";
    return status === expected ? [] : [`${labels[check]} (${status})`];
  });
  const why = [
    localOnly ? "Boucle locale bloquée, Internet non vérifié." : "",
    result.issue,
    details.join(", "),
  ].filter(Boolean).join(" ");
  return requested === "isolated"
    ? { level: "bloqué", reason: `Lancement refusé. Isolation non vérifiée. ${why}`.trim() }
    : { level: "standard", reason: `Protection partielle. ${why}`.trim() };
}

interface ProbeTool {
  tool: string;
  version: string;
  profile: string;
}

const cache = new Map<string, { until: number; result: ProbeResult }>();

export async function probeTool(
  tool: ProbeTool, launch: ProbeLaunch, workspace: string, target?: InternetTarget,
): Promise<ProbeResult> {
  if (!target || !tool.tool || !tool.version || !tool.profile) return probe(launch, workspace, target);
  const { host, port } = target;
  let dir: string;
  let key: string;
  try {
    dir = await realpath(workspace);
    const copy = await stat(dir, { bigint: true });
    key = JSON.stringify(["internet-v1", tool.tool, tool.version, tool.profile, dir,
      `${copy.dev}:${copy.ino}:${copy.birthtimeNs}`, host, port]);
  } catch {
    return unknown("Copie de travail indisponible pour l’essai.");
  }
  const now = performance.now();
  for (const [entry, { until }] of cache) if (until <= now) cache.delete(entry);
  const saved = cache.get(key);
  if (saved) return structuredClone(saved.result);
  const result = await probe(launch, dir, { host, port });
  if (!result.issue && checks.every((check) => result.checks[check] !== "inconnu")) {
    cache.set(key, { until: now + 10 * 60_000, result: structuredClone(result) });
  }
  return result;
}
