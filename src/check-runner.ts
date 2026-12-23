import type { ChildProcess } from "node:child_process";
import { statSync } from "node:fs";
import path from "node:path";
import type { CommandProof } from "./evidence.ts";
import { cleanEnv } from "./process.ts";
import { redact } from "./redact.ts";
import { fingerprint, snapshot } from "./workspace.ts";

const MAX_TIMEOUT = 30 * 60_000;
const HALF_OUTPUT = 16_384;
const CUT = "\n[… sortie coupée …]\n";
const SHELL = /^(?:sh|bash|dash|ash|zsh|ksh|fish|csh|tcsh|cmd|command|powershell|pwsh|wsl|busybox|nu)(?:\.exe|\.com)?$/i;
const RESERVED = /^(?:con|conin\$|conout\$|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i;
const SECRET_MARKER = /password|passwd|mot de passe|secret|api[_-]?key|token|authorization|(?:sk|pk|rk)-|gh[pousr]_|github_pat_|AKIA|eyJ|-----/i;
const OPEN_SECRET = /\b(?:password|passwd|mot de passe|secret|api[_-]?key|token|authorization)\s*[:=]\s*(?:bearer\s+)?(?:(")[^"]*|(')[^']*)$/i;

export function validateCommand(spec: CommandProof): void {
  if (!spec || spec.kind !== "command" || typeof spec.label !== "string" || !spec.label.trim()
    || !Array.isArray(spec.args) || [...spec.args].some((arg) => typeof arg !== "string" || arg.includes("\0"))) {
    throw new Error("Commande de vérification incomplète.");
  }
  if (!Number.isInteger(spec.timeoutMs) || spec.timeoutMs < 1 || spec.timeoutMs > MAX_TIMEOUT) {
    throw new Error("Le délai doit être compris entre 1 ms et 30 minutes.");
  }
  if (typeof spec.file !== "string" || !spec.file || spec.file !== spec.file.trim()) {
    throw new Error("Indique un programme sans guillemets, avec ses arguments séparés.");
  }
  const file = spec.file.replaceAll("\\", "/");
  const relative = file.startsWith("./");
  const absolute = process.platform === "win32" ? /^[A-Za-z]:\//.test(file) : spec.file.startsWith("/");
  const parts = file.replace(/^(?:[A-Za-z]:\/|\.\/|\/)/, "").split("/");
  const name = parts.at(-1)!;
  if ((!relative && !absolute && (file.includes("/") || /\s/.test(name)))
    || parts.some((part) => !part || /[ .]$|[<>:"|?*\x00-\x1f]/.test(part) || RESERVED.test(part))) {
    throw new Error("Le chemin du programme est ambigu.");
  }
  if (SHELL.test(name) || (/\.(?:cmd|bat|ps1|sh)$/i.test(name) && !/^npm\.cmd$/i.test(file))) {
    throw new Error("Choisis un programme à lancer directement, sans interpréteur de commandes.");
  }
}

interface LaunchOptions {
  cwd: string;
  env: NodeJS.ProcessEnv;
  shell: false;
}

export type CheckLaunch = (file: string, args: string[], options: LaunchOptions) => {
  child: ChildProcess;
  stop: () => void | Promise<void>;
};

interface CheckOptions {
  workspace: string;
  launch: CheckLaunch;
  onOutput?: (output: string) => void;
  signal?: AbortSignal;
  /** Copie jetable : ce que le test y change n'a pas d'importance. */
  disposable?: boolean;
  /** Le lanceur MXC distingue le démarrage du programme de son code de sortie. */
  isolated?: boolean;
}

interface CheckResult {
  ok: boolean | null;
  code: number | null;
  durationMs: number;
  output: string;
  before: string | null;
  after: string | null;
  changed: boolean | null;
  detail: string;
}

export function resolveCheckCommand(spec: CommandProof, workspace: string): [string, string[]] {
  if (/^npm(?:\.cmd)?$/i.test(spec.file)) {
    const bin = path.dirname(process.execPath);
    const cli = [
      path.join(bin, "node_modules", "npm", "bin", "npm-cli.js"),
      path.join(bin, "..", "lib", "node_modules", "npm", "bin", "npm-cli.js"),
      path.join(bin, "..", "share", "nodejs", "npm", "bin", "npm-cli.js"),
    ].find((file) => statSync(file, { throwIfNoEntry: false })?.isFile());
    if (!cli) throw new Error("npm-cli.js est introuvable près de Node.");
    return [process.execPath, [cli, ...spec.args]];
  }
  const file = spec.file.replaceAll("\\", "/");
  return [file.includes("/") ? path.resolve(workspace, file) : file, [...spec.args]];
}

function captureOutput() {
  let head = "";
  let tail = "";
  let cut = false;
  const append = (text: string) => {
    const space = HALF_OUTPUT - head.length;
    head += text.slice(0, space);
    const rest = text.slice(space);
    cut ||= tail.length + rest.length > HALF_OUTPUT;
    tail = (tail + rest).slice(-HALF_OUTPUT);
  };
  function stream() {
    let line = "";
    let endOfLine = "";
    let boundary = "";
    let sensitive = false;
    let privateKey = false;
    let keyAtEnd = false;
    let quote: string | undefined;
    function flush() {
      if (quote) {
        if (line.includes(quote) || endOfLine.includes(quote)) quote = undefined;
      } else if (!privateKey) {
        const open = OPEN_SECRET.exec(line);
        quote = open?.[1] ?? open?.[2];
        if (!endOfLine) append(open && quote ? redact(line + quote) + "\n" : redact(line));
        else if (sensitive) append(CUT);
        else {
          append(line.slice(0, HALF_OUTPUT));
          append(endOfLine);
          cut = true;
        }
      }
      privateKey = keyAtEnd;
      line = "";
      endOfLine = "";
      boundary = "";
      sensitive = false;
    }
    return {
      write(text: string) {
        let start = 0;
        while (start < text.length) {
          const newline = text.indexOf("\n", start);
          const end = newline < 0 ? text.length : newline + 1;
          const part = text.slice(start, end);
          const scan = boundary + part;
          sensitive ||= SECRET_MARKER.test(scan);
          for (const marker of scan.matchAll(/-----(BEGIN|END) [A-Z ]*PRIVATE KEY-----/g)) {
            if (marker.index + marker[0].length > boundary.length) keyAtEnd = marker[1] === "BEGIN";
          }
          boundary = scan.slice(-64);
          const room = HALF_OUTPUT * 2 - line.length;
          if (part.length > room) endOfLine = (endOfLine + part).slice(-HALF_OUTPUT);
          line += part.slice(0, room);
          if (newline >= 0) flush();
          start = end;
        }
      },
      end() { if (line) flush(); },
    };
  }
  return { stream, text: () => cut ? redact(head) + CUT + redact(tail) : redact(head + tail) };
}

export async function runCheck(spec: CommandProof, { workspace, launch, onOutput, signal, disposable, isolated }: CheckOptions): Promise<CheckResult> {
  validateCommand(spec);
  const started = performance.now();
  let before: string | null = null;
  let after: string | null = null;
  let code: number | null = null;
  let detail = "";
  let stopError: string | undefined;
  const output = captureOutput();
  const stdout = output.stream();
  const stderr = output.stream();
  try {
    before = fingerprint(snapshot(workspace));
    if (signal?.aborted) {
      detail = "Vérification annulée.";
    } else {
      const [file, args] = resolveCheckCommand(spec, workspace);
      const { child, stop } = launch(file, args, { cwd: workspace, env: cleanEnv(), shell: false });
      try {
        child.stdout?.setEncoding("utf8").on("data", stdout.write);
        child.stderr?.setEncoding("utf8").on("data", stderr.write);
        const result = await new Promise<{ code: number | null; detail: string }>((resolve) => {
          const abort = () => finish(null, "Vérification annulée.");
          const close = (code: number | null) => finish(code, code === null ? "Programme interrompu." : "");
          const timer = setTimeout(() => finish(null, "Délai dépassé."), spec.timeoutMs);
          function finish(code: number | null, detail: string) {
            clearTimeout(timer);
            signal?.removeEventListener("abort", abort);
            child.off("close", close);
            resolve({ code, detail });
          }
          child.once("error", (error) => finish(null, error.message));
          child.once("close", close);
          signal?.addEventListener("abort", abort, { once: true });
          if (signal?.aborted) abort();
        });
        ({ code, detail } = result);
      } finally {
        try { await stop(); }
        catch (error) { stopError = error instanceof Error ? error.message : String(error); }
        finally { child.stdout?.destroy(); child.stderr?.destroy(); }
      }
    }
  } catch (error) {
    detail = `Vérification impossible : ${(error as Error).message}`;
  }
  if (stopError !== undefined) detail += ` Impossible d'arrêter le groupe de processus : ${stopError}`;
  try { after = fingerprint(snapshot(workspace)); }
  catch (error) { detail += ` Empreinte indisponible : ${(error as Error).message}`; }
  const changed = before === null || after === null ? null : before !== after;
  const missing = code === 127 && !isolated;
  if (missing) detail = "Programme introuvable.";
  if (changed && !disposable) detail += " La copie de travail a changé pendant la vérification.";
  stdout.end();
  stderr.end();
  const text = output.text();
  onOutput?.(text);
  const ok = stopError !== undefined || code === null || missing || before === null || (changed !== false && !disposable) ? null : code === 0;
  return {
    ok, code, durationMs: Math.round(performance.now() - started), output: text,
    before, after, changed, detail: redact(detail.trim() || (ok ? "Commande réussie." : "Commande échouée.")),
  };
}
