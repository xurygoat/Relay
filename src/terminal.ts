import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import { helperCommand, powershell } from "./aide.ts";
import { redact } from "./redact.ts";

const limit = 1024 * 1024;

interface Options {
  project: string;
  cwd: string;
  file?: string;
  args?: string[];
  cols: number;
  rows: number;
  origin: "user" | "relay";
}

interface Info {
  id: string;
  project: string;
  cwd: string;
  origin: Options["origin"];
  command: string;
  hostPid?: number;
  state: "active" | "finished" | "error";
  code?: number;
  error?: string;
}

interface Session {
  info: Info;
  child: ChildProcessWithoutNullStreams;
  buffer: Buffer;
  end: number;
}

function dimensions(cols: number, rows: number) {
  if (![cols, rows].every(n => Number.isInteger(n) && n > 0 && n <= 32767))
    throw new Error("Dimensions du terminal invalides.");
}

// Sous Windows, doubler les antislashs devant un guillemet, y compris celui de fin.
function quote(arg: string) {
  if (arg.includes("\0")) throw new Error("Argument invalide.");
  if (arg && !/[\s"]/.test(arg)) return arg;
  return '"' + arg.replace(/(\\*)"/g, '$1$1\\"').replace(/\\+$/, "$&$&") + '"';
}

export class Terminals {
  private sessions = new Map<string, Session>();
  private closing = 0;
  onData?: (id: string) => void | Promise<void>;
  onExit?: (info: Info) => void;

  open({ project, cwd, file = powershell, args, cols, rows, origin }: Options) {
    if (process.platform !== "win32") throw new Error("Terminal non disponible hors Windows.");
    if (this.sessions.size + this.closing >= 12) throw new Error("Limite de 12 terminaux atteinte.");
    if (!cwd || !statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) throw new Error("Dossier du terminal introuvable.");
    if (origin !== "user" && origin !== "relay") throw new Error("Origine invalide.");
    dimensions(cols, rows);
    if (!file || file.includes('"')) throw new Error("Programme invalide.");
    const command = [file, ...(args ?? (file === powershell ? ["-NoProfile"] : []))].map(quote).join(" ");
    if (command.length >= 32767) throw new Error("Commande trop longue.");
    cwd = path.resolve(cwd);
    const child = spawn(...helperCommand("terminal", "terminal-host.ps1", String(process.pid)),
      { windowsHide: true, shell: false, cwd: import.meta.dirname });
    const id = randomUUID();
    const info: Info = { id, project, cwd, origin, command: redact(command), hostPid: child.pid, state: "active" };
    const session = { info, child, buffer: Buffer.alloc(limit), end: 0 };
    this.sessions.set(id, session);
    const decoder = new StringDecoder("utf8");
    let pending = "", error = "", code: number | undefined;
    let timer: NodeJS.Timeout | undefined;
    /** Lecteur encore occupé par l'avis précédent. */
    let busy: Promise<void> | undefined;
    const notify = () => {
      timer = undefined;
      if (!this.sessions.has(id)) return;
      const wait = this.onData?.(id);
      if (wait) {
        child.stdout.pause();
        const resume = () => { busy = undefined; child.stdout.resume(); };
        busy = wait.then(resume, resume);
      }
    };
    const append = (text: string) => {
      if (!text) return;
      const data = Buffer.from(text);
      const copied = data.copy(session.buffer, session.end % limit);
      data.copy(session.buffer, 0, copied);
      session.end += data.length;
      timer ??= setTimeout(notify, 16);
    };
    const fail = (e: Error) => {
      error ||= e.message;
      child.kill();
    };
    child.on("error", e => { error ||= e.message; });
    child.stdin.on("error", fail);
    child.stdout.on("error", fail);
    child.stderr.on("error", fail);
    child.stderr.on("data", chunk => { error = (error + chunk).slice(0, 2048); });
    child.stdout.setEncoding("ascii").on("data", chunk => {
      const lines = (pending + chunk).split("\n");
      pending = lines.pop()!;
      try {
        if (pending.length > 65536) throw new Error();
        for (const line of lines) {
          const m = JSON.parse(line);
          if (code !== undefined) throw new Error();
          if (typeof m.data === "string") append(decoder.write(Buffer.from(m.data, "base64")));
          else if (Number.isInteger(m.code)) code = m.code;
          else throw new Error();
        }
      } catch { fail(new Error("Réponse invalide de l’aide du terminal.")); }
    });
    child.once("close", status => {
      append(decoder.end());
      if (status === 0 && code !== undefined && !pending) {
        info.state = "finished";
        info.code = code;
      } else {
        info.state = "error";
        info.error = redact(error.trim() || "Aide du terminal interrompue.");
      }
      // Le dernier avis attend la fin du précédent : une aide rapide peut se fermer pendant qu'il est lu.
      const unread = timer !== undefined;
      clearTimeout(timer);
      const last = () => {
        if (unread) notify();
        this.onExit?.({ ...info });
      };
      if (busy) void busy.then(last); else last();
    });
    child.stdin.write(JSON.stringify({ command, cwd, cols, rows }) + "\n");
    return id;
  }

  private get(id: string) {
    const s = this.sessions.get(id);
    if (!s) throw new Error("Terminal inconnu.");
    return s;
  }

  private send(id: string, message: object) {
    const { child, info } = this.get(id);
    if (info.state !== "active" || !child.stdin.writable) throw new Error("Terminal fermé.");
    if (child.stdin.writableLength > 262144) throw new Error("Entrée du terminal saturée.");
    child.stdin.write(JSON.stringify(message) + "\n");
  }

  write(id: string, text: string) {
    if (Buffer.byteLength(text) > 65536) throw new Error("Entrée trop longue.");
    this.send(id, { type: "write", data: Buffer.from(text).toString("base64") });
  }

  resize(id: string, cols: number, rows: number) {
    dimensions(cols, rows);
    this.send(id, { type: "resize", cols, rows });
  }

  /** Programmes hôtes des terminaux ouverts, pour les mesurer à part de Relay. */
  pids(): number[] { return [...this.sessions.values()].flatMap((s) => s.info.state === "active" && s.info.hostPid ? [s.info.hostPid] : []); }

  list(project: string) {
    return [...this.sessions.values()].filter(s => s.info.project === project).map(s => ({ ...s.info }));
  }

  read(id: string, depuis = 0) {
    const { buffer, end } = this.get(id);
    if (!Number.isSafeInteger(depuis) || depuis < 0 || depuis > end) throw new Error("Position invalide.");
    let start = Math.max(depuis, end - limit);
    while (start < end && (buffer[start % limit]! & 0xc0) === 0x80) start++;
    const offset = start % limit;
    const size = end - start;
    const text = offset + size <= limit ? buffer.toString("utf8", offset, offset + size)
      : Buffer.concat([buffer.subarray(offset), buffer.subarray(0, end % limit)]).toString();
    return { text, next: end, truncated: start !== depuis };
  }

  close(id: string) {
    const s = this.sessions.get(id);
    if (!s) return;
    this.sessions.delete(id);
    if (s.info.state === "active") {
      this.closing++;
      s.child.stdout.resume();
      s.child.stdin.end();
      const timeout = setTimeout(() => s.child.kill(), 1000);
      s.child.once("close", () => {
        this.closing--;
        clearTimeout(timeout);
      });
    }
  }
}
