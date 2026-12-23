import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { Adapter } from "./adapter.ts";
import { cleanEnv } from "./process.ts";

/**
 * Lance le programme officiel Claude Code, non modifié, avec la connexion que X y a déjà faite.
 * Relay ne lit pas les identifiants. Les clés API ne sont pas transmises : elles seraient facturées.
 */
export class ClaudeAdapter implements Adapter {
  readonly env: Record<string, string>;
  private exe: string;
  constructor(exe: string, env: Record<string, string> = {}) {
    this.exe = exe;
    this.env = { ...homeEnv(), ...env };
  }
  command() { return { file: process.execPath, args: [fileURLToPath(new URL("./claude-agent.ts", import.meta.url))] }; }
  extra() { return { exe: this.exe }; }
  /** Sous Windows, aucune isolation n'est vérifiée. Relay ne donne donc aucun outil de commande à Claude. */
  async probeProtection() { return { ok: false, detail: "Relay ne peut pas vérifier l'isolation de Claude Code. Il ne lui donne ni terminal, ni accès au Web" }; }
}

function homeEnv(): Record<string, string> {
  const keep = /^(HOME|USERPROFILE|HOMEDRIVE|HOMEPATH|USERNAME|USER|APPDATA|LOCALAPPDATA|PROGRAMDATA|PROGRAMFILES.*|HTTPS?_PROXY|NO_PROXY|NODE_EXTRA_CA_CERTS|CLAUDE_CODE_GIT_BASH_PATH)$/i;
  return Object.fromEntries(Object.entries(process.env).filter(([k, v]) => v !== undefined && keep.test(k))) as Record<string, string>;
}

export function findClaude(): string | null {
  const win = process.platform === "win32";
  const home = process.env.USERPROFILE ?? process.env.HOME ?? "";
  const dirs = (process.env.PATH ?? process.env.Path ?? "").split(path.delimiter).filter((d) => path.isAbsolute(d));
  const name = win ? "claude.exe" : "claude";
  const guesses = [...dirs.map((d) => path.join(d, name)), path.join(home, ".local", "bin", name)];
  if (win) {
    for (const d of dirs) guesses.push(path.join(d, "node_modules", "@anthropic-ai", "claude-code", "bin", name));
    const packages = path.join(process.env.LOCALAPPDATA ?? "", "Microsoft", "WinGet", "Packages");
    try {
      for (const p of fs.readdirSync(packages)) if (p.startsWith("Anthropic.ClaudeCode_")) guesses.push(path.join(packages, p, name));
    } catch { /* WinGet n'est pas utilisé */ }
  }
  return guesses.find((p) => { try { return fs.statSync(p).isFile(); } catch { return false; } }) ?? null;
}

/** true, false, ou null si Claude Code n'a pas répondu clairement. Rien d'autre n'est gardé de sa réponse. */
export function claudeLoggedIn(exe: string): Promise<boolean | null> {
  return new Promise((done) => {
    execFile(exe, ["auth", "status"], { env: { ...cleanEnv(), ...homeEnv() }, timeout: 15_000, windowsHide: true }, (_e, out) => {
      const m = /"loggedIn"\s*:\s*(true|false)/.exec(String(out));
      done(m ? m[1] === "true" : null);
    });
  });
}
