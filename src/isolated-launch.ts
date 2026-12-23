import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { findCodex } from "./codex.ts";
import type { Jobs } from "./job.ts";

const gate = "--relay-mxc";
const minimum = [0, 177, 0];
const localDrive = /^[a-z]:[\\/]/i;
const unavailable = (reason: string) => new Error(`Isolement non disponible. ${reason}`);

export function supportedVersion(version: string): boolean {
  const parts = /^codex-cli (\d+)\.(\d+)\.(\d+)(?:\+[\w.-]+)?$/.exec(version.trim());
  if (!parts) return false;
  for (const [index, floor] of minimum.entries()) {
    const current = Number(parts[index + 1]);
    if (current !== floor) return current > floor;
  }
  return true;
}

function toml(text: string): string {
  if (/[\uD800-\uDFFF]/u.test(text)) throw unavailable("Chemin Unicode invalide.");
  return JSON.stringify(text).replaceAll("\x7f", "\\u007f");
}

export function sandboxArgs(file: string, args: readonly string[], readDirs: readonly string[]): string[] {
  const reads = [...new Set(readDirs)].sort().map(dir => `${toml(dir)}="read"`);
  const filesystem = ['":minimal"="read"', ...reads, '":workspace_roots"={"."="write"}'].join(",");
  return [
    "sandbox", "-c", 'windows.sandbox="mxc"', "-c", "features.prefer_mxc=true",
    "-c", 'default_permissions="relay"', "-c", `permissions.relay={filesystem={${filesystem}}}`,
    "--", file, ...args,
  ];
}

function inDir(dir: string, file: string): boolean {
  const relative = path.relative(dir, file);
  return relative === "" || (relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative));
}

function directory(dir: string): string {
  if (!localDrive.test(dir)) throw unavailable("Un dossier local est requis.");
  const real = realpathSync.native(dir);
  if (!localDrive.test(real) || !path.relative(path.parse(real).root, real) || !statSync(real).isDirectory()) {
    throw unavailable("Dossier de lecture ou de travail interdit.");
  }
  return real;
}

function executable(file: string, workspace: string): string {
  const dirs = (process.env.PATH ?? "").split(path.delimiter).filter(dir => localDrive.test(dir));
  const files = localDrive.test(file) ? [file]
    : /^[.][\\/]/.test(file) ? [path.resolve(workspace, file)]
    : /^[^\\/:]+$/.test(file) ? dirs.map(dir => path.join(dir, file)) : [];
  for (const candidate of files) {
    const name = path.extname(candidate) ? candidate : candidate + ".exe";
    if (!/^[a-z]:[\\/][^:\x00-\x1f]*\.(?:exe|com)$/i.test(name)) continue;
    try {
      const real = realpathSync.native(name);
      if (localDrive.test(real) && /\.(?:exe|com)$/i.test(real) && statSync(real).isFile()) return real;
    } catch { /* autre dossier du PATH */ }
  }
  throw unavailable("Programme exécutable introuvable.");
}

function readDirectories(workspace: string, program: string, node: string, protectedDirs: string[]): string[] {
  if (protectedDirs.some(dir => inDir(workspace, dir))) {
    throw unavailable("La copie contient le profil de X ou les données de Relay.");
  }
  return [path.dirname(node), path.dirname(program)].flatMap(dir => {
    if (inDir(workspace, dir)) return [];
    const real = directory(dir);
    if (inDir(real, workspace)
      || protectedDirs.some(protectedDir => inDir(real, protectedDir) || inDir(protectedDir, real))) {
      throw unavailable("Le dossier de lecture touche au profil de X ou aux données de Relay.");
    }
    return [real];
  });
}

/** Relay relie les dépendances du projet à la copie : elles sont lisibles, sans ouvrir le reste du projet. */
function dependencies(workspace: string, protectedDirs: string[], expected?: string): string[] {
  const link = path.join(workspace, "node_modules");
  const entry = lstatSync(link, { throwIfNoEntry: false });
  if (!entry && !expected) return [];
  if (!expected || !entry?.isSymbolicLink()) throw unavailable("Le lien node_modules de la copie a changé.");
  const real = directory(link);
  if (path.relative(expected, real) || protectedDirs.some(dir => inDir(real, dir))) {
    throw unavailable("Le lien node_modules ne mène plus au dossier autorisé.");
  }
  return [expected];
}

interface LaunchOptions {
  cwd: string;
  env: NodeJS.ProcessEnv;
  shell: false;
}

interface Command {
  exe: string;
  args: string[];
  cwd: string;
  marker: string;
}

// Le témoin de démarrage distingue un code du test d'un refus du lanceur MXC.
const inside = `
  const { spawn } = require("node:child_process");
  const { writeFileSync } = require("node:fs");
  const [marker, file, ...args] = process.argv.slice(1);
  // MXC remplace TEMP par un dossier qu'il ne crée pas : remettre celui de la copie.
  const tmp = require("node:path").join(marker, "..", "tmp");
  const child = spawn(file, args, { shell: false, windowsHide: true, stdio: ["ignore", "inherit", "inherit"], env: { ...process.env, TEMP: tmp, TMP: tmp, TMPDIR: tmp } });
  child.once("spawn", () => writeFileSync(marker, "démarré", { flag: "wx" }));
  child.once("error", error => { console.error(error.message); process.exitCode = 1; });
  child.once("exit", code => { process.exitCode = code ?? 1; });
`;

export function openIsolatedLaunch(jobs: Jobs, relayData: string, dependencyDir?: string) {
  if (process.platform !== "win32") throw unavailable("MXC est réservé à Windows.");
  const found = findCodex();
  if (!found) throw unavailable("Codex est introuvable.");
  const exe = found;
  const windows = process.env.SystemRoot ?? "C:\\Windows";
  const system = path.join(windows, "System32");
  const systemEnv = { SystemRoot: windows, WINDIR: windows };
  let node: string;
  let protectedDirs: string[];
  let codexHome: string;
  try {
    node = executable(process.execPath, process.cwd());
    const home = directory(homedir());
    const config = process.env.CODEX_HOME || path.join(home, ".codex");
    if (!localDrive.test(config)) throw unavailable("Le profil Codex doit être local.");
    codexHome = statSync(config, { throwIfNoEntry: false }) ? directory(config) : path.resolve(config);
    protectedDirs = [home, directory(relayData), codexHome];
  } catch {
    throw unavailable("Impossible de vérifier les chemins de Node, du profil de X ou des données de Relay.");
  }
  const measured = spawnSync(exe, ["--version"], {
    cwd: path.dirname(exe), env: systemEnv, shell: false, windowsHide: true,
    encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 5000, maxBuffer: 8192,
  });
  if (measured.error || measured.status !== 0) throw unavailable("Impossible de lire la version de Codex.");
  const version = measured.stdout.trim();
  if (!supportedVersion(version)) throw unavailable("Codex 0.177.0 ou plus récent est requis.");

  function describe(file: string, cwd: string) {
    try {
      const workspace = directory(cwd);
      if (inDir(codexHome, workspace)) throw unavailable("La copie se trouve dans le profil de Codex.");
      const program = executable(file, workspace);
      return { workspace, program, reads: [
        ...readDirectories(workspace, program, node, protectedDirs),
        ...dependencies(workspace, protectedDirs, dependencyDir),
      ] };
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("Isolement non disponible.")) throw error;
      throw unavailable("Impossible de vérifier les chemins du lancement.");
    }
  }

  function profile(file: string, cwd: string): string {
    const reads = [...new Set(describe(file, cwd).reads)].sort();
    return "relay-mxc-v1-" + createHash("sha256").update(JSON.stringify([exe, node, reads])).digest("hex");
  }

  function start({ workspace, program, reads }: ReturnType<typeof describe>, args: string[], env: NodeJS.ProcessEnv) {
    if (args.some(arg => arg.includes("\0"))) throw unavailable("Argument du programme invalide.");
    const settings = sandboxArgs(node, [], reads);
    let temp: string;
    try { temp = mkdtempSync(path.join(workspace, ".relay-mxc-")); }
    catch { throw unavailable("Impossible de créer le dossier temporaire dans la copie."); }
    const marker = path.join(temp, "demarre"), tmp = path.join(temp, "tmp"), codexTemp = path.join(temp, "codex");
    try { for (const dir of [tmp, codexTemp]) mkdirSync(dir); }
    catch { rmSync(temp, { recursive: true, force: true }); throw unavailable("Impossible de créer le dossier temporaire dans la copie."); }
    const command: Command = {
      exe, cwd: workspace, marker,
      args: [...settings, "--input-type=commonjs", "-e", inside, "--", marker, program, ...args],
    };
    const startedAt = Date.now();
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(node, [import.meta.filename, gate], {
        shell: false, windowsHide: true, stdio: ["ignore", "pipe", "pipe", "ipc"],
        env: {
          ...systemEnv, ComSpec: path.join(system, "cmd.exe"), PATHEXT: ".EXE;.COM;.CMD;.BAT",
          PATH: [...new Set([path.dirname(node), system, path.dirname(program)])]
            .filter(dir => !dir.includes(path.delimiter)).join(path.delimiter),
          // MXC exige LOCALAPPDATA. Codex refuse un dossier de travail placé dans le dossier temporaire.
          LOCALAPPDATA: temp, TEMP: tmp, TMP: tmp, TMPDIR: tmp, CODEX_HOME: codexTemp,
          npm_config_cache: path.join(temp, "npm-cache"),
          npm_config_userconfig: path.join(temp, "npmrc"),
          LANG: env.LANG?.replaceAll("\0", ""),
        },
      });
    } catch (error) {
      rmSync(temp, { recursive: true, force: true });
      throw unavailable(`Le lanceur n’a pas démarré. ${(error as Error).message}`);
    }
    child.on("error", error => {
      if (!error.message.startsWith("Isolement non disponible.")) {
        error.message = unavailable(`Le lanceur n’a pas démarré. ${error.message}`).message;
      }
    });
    child.on("message", reason => {
      if (typeof reason === "string") child.emit("error", unavailable(reason));
    });
    const exited = new Promise<void>(resolve => {
      child.once("exit", resolve);
      child.once("close", resolve);
    });
    let stopping: Promise<void> | undefined;
    const attached = child.pid ? jobs.attach(child.pid, startedAt).catch(error => {
      if (!stopping) child.emit("error", unavailable(`Rattachement au groupe refusé. ${error.message}`));
      return undefined;
    }) : Promise.resolve(undefined);

    function stop(): Promise<void> {
      return stopping ??= (async () => {
        const job = await attached;
        if (job) try { await job.kill(); } catch { await job.kill(); }
        else if (child.pid && child.exitCode === null && child.signalCode === null && !child.killed && !child.kill()) {
          throw new Error("Arrêt du lanceur impossible à confirmer.");
        }
        await exited;
        rmSync(temp, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
      })().catch(error => { stopping = undefined; throw error; });
    }

    function cleanup() { void stop().catch(() => { /* stop() rapporte l'erreur à l'appelant */ }); }
    child.once("exit", cleanup);
    child.once("close", cleanup);
    void attached.then(job => {
      if (!job || stopping) { cleanup(); return; }
      child.send(command, error => {
        if (!error) return;
        if (!stopping) child.emit("error", unavailable(`Le lanceur ne répond pas. ${error.message}`));
        cleanup();
      });
    });
    return { child, stop };
  }

  function launch(file: string, args: string[], { cwd, env, shell }: LaunchOptions) {
    if (shell !== false) throw unavailable("Le programme doit être lancé sans shell.");
    return start(describe(file, cwd), args, env);
  }

  function prepareProbe(file: string, cwd: string) {
    const spec = describe(file, cwd);
    return (args: string[]) => start({ ...spec, program: node }, args, {});
  }

  return { launch, profile, prepareProbe, version };
}

if (process.argv[1] === import.meta.filename && process.argv[2] === gate && process.send) {
  function onDisconnect() { process.exit(1); }
  process.once("disconnect", onDisconnect);
  process.once("message", ({ exe, cwd, args, marker }: Command) => {
    const child = spawn(exe, args, {
      cwd, env: process.env, shell: false, windowsHide: true, stdio: ["ignore", "inherit", "inherit"],
    });
    function finish(code: number | null, reason?: string) {
      process.exitCode = code ?? 1;
      process.off("disconnect", onDisconnect);
      if (reason) process.send!(reason, () => process.disconnect?.());
      else process.disconnect?.();
    }
    child.once("error", error => finish(1, `Codex MXC n’a pas démarré. ${error.message}`));
    child.once("exit", code => {
      const started = statSync(marker, { throwIfNoEntry: false })?.isFile();
      finish(code, started ? undefined : `MXC n’a pas démarré le programme (code ${code ?? "inconnu"}).`);
    });
  });
}
