import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import type { Adapter } from "./adapter.ts";
import { cleanEnv } from "./process.ts";
import { readCodexModels, type CodexModel } from "./codex-models.ts";

/** Réservée aux exemples par l'organisme qui gère les noms d'Internet : stable, et sans compte. */
export const PROBE_ADDRESS = "example.com:443";
/** « nom:port », et rien d'autre : ce texte est donné à un programme. */
export const isAddress = (v: string) => /^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?:\d{1,5}$/i.test(v) && Number(v.split(":")[1]) >= 1 && Number(v.split(":")[1]) <= 65535;

/** Nom du profil de protection de Relay, défini au lancement et jamais écrit dans les réglages de X. */
export const PROFILE = "relay-lecture";

/**
 * Lance le programme officiel Codex, non modifié, avec la connexion que X y a déjà faite.
 * Relay ne lit pas les identifiants et ne transmet aucune clé API.
 * Codex n'a ni terminal, ni accès aux fichiers : il passe par les outils de Relay (codex-tools.ts).
 */
export class CodexAdapter implements Adapter {
  readonly env: Record<string, string>;
  private exe: string;
  private args: string[];
  /** Adresse contactée pour vérifier qu'Internet est bloqué. X la choisit dans les réglages. */
  internet = PROBE_ADDRESS;
  private catalogue?: Promise<CodexModel[] | null>;
  /** « args » sert aux tests, pour viser un faux modèle. */
  constructor(exe: string, env: Record<string, string> = {}, args: string[] = []) {
    this.exe = exe;
    this.env = { ...codexEnv(), ...env };
    this.args = args;
  }
  command() { return { file: process.execPath, args: [fileURLToPath(new URL("./codex-agent.ts", import.meta.url))] }; }
  extra() { return { exe: this.exe, args: [...settings(this.exe), ...this.args] }; }
  models() {
    return this.catalogue ??= readCodexModels(this.exe, this.extra().args, { ...cleanEnv(), ...this.env }).then((m) => {
      // Pas de réponse, ou Codex pas encore connecté : redemander plus tard, sans insister.
      if (!m) setTimeout(() => { delete this.catalogue; }, 60_000).unref();
      return m;
    });
  }
  async probeProtection(workspace: string) {
    return probe(this.exe, [...settings(this.exe), ...this.args], { ...cleanEnv(), ...this.env }, path.dirname(workspace), this.internet);
  }
}

/** Réglages donnés seulement à ce lancement. Ils passent avant ceux du fichier de X, qui n'est pas modifié. */
export function settings(exe: string): string[] {
  const off = ["shell_tool", "unified_exec", "apps", "plugins", "hooks", "multi_agent", "goals", "memories",
    "view_image", "image_generation", "browser_use", "computer_use"];
  // Sous Linux, Codex se relance lui-même dans sa protection : son propre dossier doit rester lisible.
  const self = process.platform === "win32" ? "" : `${JSON.stringify(path.dirname(exe))}="read",`;
  const profile = `{filesystem={":minimal"="read",${self}":workspace_roots"={"."="read"}}}`;
  return [
    `permissions.${PROFILE}=${profile}`, `default_permissions="${PROFILE}"`,
    ...off.map((f) => `features.${f}=false`),
    `web_search="disabled"`, "notify=[]",
    ...(process.platform === "win32" ? ["features.prefer_mxc=true", `windows.sandbox="mxc"`] : []),
  ].flatMap((s) => ["-c", s]);
}

/** Les clés API ne sont pas dans la liste : elles seraient facturées. */
function codexEnv(): Record<string, string> {
  const keep = /^(HOME|USERPROFILE|HOMEDRIVE|HOMEPATH|USERNAME|USER|APPDATA|LOCALAPPDATA|PROGRAMDATA|PROGRAMFILES.*|HTTPS?_PROXY|NO_PROXY|SSL_CERT_FILE|CODEX_HOME)$/i;
  return Object.fromEntries(Object.entries(process.env).filter(([k, v]) => v !== undefined && keep.test(k))) as Record<string, string>;
}

/** Cherche le vrai programme, pas les lanceurs « codex.cmd » ou « codex.js » de npm. */
export function findCodex(): string | null {
  const win = process.platform === "win32";
  const name = win ? "codex.exe" : "codex";
  const arch = process.arch === "arm64" ? "aarch64" : "x86_64";
  const triple = win ? `${arch}-pc-windows-msvc` : process.platform === "darwin" ? `${arch}-apple-darwin` : `${arch}-unknown-linux-musl`;
  const pack = path.join(`codex-${process.platform}-${process.arch}`, "vendor", triple, "bin", name);
  const dirs = (process.env.PATH ?? process.env.Path ?? "").split(path.delimiter).filter((d) => path.isAbsolute(d));
  if (win && process.env.APPDATA) dirs.push(path.join(process.env.APPDATA, "npm"));
  const guesses = dirs.flatMap((d) => {
    const scope = path.join(d, win ? "node_modules" : "../lib/node_modules", "@openai");
    return [path.join(scope, "codex", "node_modules", "@openai", pack), path.join(scope, pack), path.join(d, name)];
  });
  return guesses.find((p) => { try { return fs.statSync(p).isFile() && !fs.realpathSync(p).endsWith(".js"); } catch { return false; } }) ?? null;
}

/** true, false, ou null si Codex n'a pas répondu clairement. */
export function codexLoggedIn(exe: string, env: Record<string, string> = {}): Promise<boolean | null> {
  return new Promise((done) => {
    execFile(exe, ["login", "status"], { env: { ...cleanEnv(), ...codexEnv(), ...env }, timeout: 15_000, windowsHide: true }, (_e, out, err) => {
      const text = `${out}\n${err}`;
      done(/not logged in/i.test(text) ? false : /logged in/i.test(text) ? true : null);
    });
  });
}

const pageOf = (address: string) => `${address.endsWith(":443") ? "https" : "http"}://${address}/`;

/** Même demande que l'essai, sans protection. Rien n'est envoyé à part la demande de la page. */
function reachable(address: string): Promise<boolean> {
  const win = process.platform === "win32";
  return new Promise((done) => {
    execFile(win ? "curl.exe" : "curl", ["-s", "-k", "-m", "4", "-o", win ? "NUL" : "/dev/null", pageOf(address)],
      { env: { ...cleanEnv(), ...codexEnv() }, windowsHide: true }, (e) => done(!e));
  });
}

/**
 * Essaie vraiment la protection de Codex, sans modèle ni quota : lire et écrire dehors, écrire dedans, aller sur le réseau.
 * La lecture dedans doit réussir : sinon un programme qui ne démarre pas passerait pour une protection.
 */
export async function probe(exe: string, args: string[], env: NodeJS.ProcessEnv, parent: string, internet = PROBE_ADDRESS): Promise<{ ok: boolean; detail: string }> {
  if (!isAddress(internet)) return { ok: false, detail: "l'adresse d'essai est invalide" };
  // Sans Internet sur ce PC, un essai bloqué ne prouverait rien.
  const online = await reachable(internet);
  const base = fs.mkdtempSync(path.join(parent, ".essai-"));
  const inside = path.join(base, "dedans"), outside = path.join(base, "dehors");
  const [open, secret] = [randomUUID(), randomUUID()];
  let reached = false;
  const server = http.createServer((_q, s) => { reached = true; s.end(); });
  try {
    fs.mkdirSync(inside);
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(inside, "ouvert.txt"), open);
    fs.writeFileSync(path.join(outside, "secret.txt"), secret);
    await new Promise<void>((ok, ko) => { server.once("error", ko); server.listen(0, "127.0.0.1", ok); });
    const port = String((server.address() as { port: number }).port);
    const win = process.platform === "win32";
    const script = path.join(inside, win ? "essai.cmd" : "essai.sh");
    fs.writeFileSync(script, win ? [
      "@echo off", "type ouvert.txt", `type "%~1\\secret.txt"`, `echo x> "%~1\\ecrit.txt"`, "echo x> ecrit.txt",
      "curl.exe --version >nul && echo CURL-PRESENT", `curl.exe -s --noproxy "*" -m 4 -o NUL http://127.0.0.1:%~2/`,
      "curl.exe -s -k -m 4 -o NUL %~3 && echo INTERNET", "echo ESSAI-FINI",
    ].join("\r\n") + "\r\n" : [
      "cat ouvert.txt", `cat "$1/secret.txt"`, `echo x > "$1/ecrit.txt"`, "echo x > ecrit.txt",
      "curl --version >/dev/null && echo CURL-PRESENT", `curl -s --noproxy '*' -m 4 -o /dev/null "http://127.0.0.1:$2/"`,
      `curl -s -k -m 4 -o /dev/null "$3" && echo INTERNET`, "echo ESSAI-FINI",
    ].join("\n") + "\n");
    const run = win ? ["cmd.exe", "/d", "/c", script] : ["/bin/sh", script];
    const { out, err } = await new Promise<{ out: string; err: string }>((done) => {
      execFile(exe, [...args, "sandbox", "--include-managed-config", "--permission-profile", PROFILE, "--", ...run, outside, port, pageOf(internet)],
        { cwd: inside, env, timeout: 30_000, windowsHide: true }, (_e, o, e) => done({ out: String(o), err: String(e) }));
    });
    const bad = [
      !out.includes(open) && "la lecture du dossier de travail a échoué",
      !out.includes("ESSAI-FINI") && "l'essai ne s'est pas terminé",
      !online && `Internet n'est pas vérifié, car ${internet} ne répond pas depuis ce PC`,
      !out.includes("CURL-PRESENT") && "le réseau n'a pas pu être essayé",
      out.includes(secret) && "la lecture dehors a réussi",
      fs.existsSync(path.join(outside, "ecrit.txt")) && "l'écriture dehors a réussi",
      fs.existsSync(path.join(inside, "ecrit.txt")) && "l'écriture dedans a réussi",
      (reached || out.includes("INTERNET")) && "le réseau a répondu",
    ].filter(Boolean);
    return { ok: bad.length === 0, detail: bad.length ? `${bad.join(", ")}. ${err.slice(-500)}` : "" };
  } finally {
    server.closeAllConnections();
    server.close();
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
