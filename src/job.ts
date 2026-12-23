import { spawn, execFileSync } from "node:child_process";
import path from "node:path";
import { createInterface } from "node:readline";
import { cleanEnv } from "./process.ts";

export interface Job {
  kill(): Promise<void>;
  count(): Promise<number>;
}

export interface Jobs {
  attach(pid: number, startedAt?: number): Promise<Job>;
  close(): Promise<void>;
}

const windows = process.platform === "win32";

export async function openJobs(): Promise<Jobs> {
  const exe = windows
    ? path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
    : process.execPath;
  const args = windows
    ? ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", path.join(import.meta.dirname, "job-host.ps1")]
    : [import.meta.filename, "--job-host"];
  const host = spawn(exe, args, { windowsHide: true, env: cleanEnv() });
  const pending = new Map<number, { finish(error?: Error, value?: number): void }>();
  let failure: Error | undefined;
  let closing: Promise<void> | undefined;
  let stderr = "";
  let seq = 0;
  const stopped = new Promise<void>(resolve => host.once("close", () => resolve()));
  host.stderr.on("data", chunk => { stderr = (stderr + chunk).slice(-1000); });

  function fail(reason: string) {
    failure ??= new Error("Aide des groupes indisponible. " + reason);
    for (const p of pending.values()) p.finish(failure);
    if (host.pid && host.exitCode === null && host.signalCode === null && !host.killed) host.kill("SIGKILL");
  }

  host.on("error", e => fail(e.message));
  host.stdin.on("error", e => fail(e.message));
  host.stdout.on("error", e => fail(e.message));
  host.on("close", code => {
    if (!closing || code !== 0 || pending.size) fail("Arrêt inattendu. " + stderr.trim());
  });
  createInterface({ input: host.stdout }).on("line", line => {
    try {
      const { id, error, value } = JSON.parse(line);
      const p = pending.get(id);
      if (p && typeof error === "string") return p.finish(new Error("Groupe de processus. " + error));
      if (p && Number.isSafeInteger(value) && value >= 0) return p.finish(undefined, value);
    } catch { /* réponse invalide */ }
    fail("Réponse illisible.");
  });

  function check() {
    if (failure) throw failure;
    if (closing || host.exitCode !== null || host.signalCode !== null) throw new Error("Aide des groupes fermée.");
  }

  function request(op: string, group = 0, extra = {}) {
    check();
    const id = seq++;
    return new Promise<number>((resolve, reject) => {
      const timer = setTimeout(() => fail("Délai dépassé pour " + op), 10000);
      pending.set(id, {
        finish(error, value) {
          clearTimeout(timer);
          pending.delete(id);
          if (error) reject(error);
          else resolve(value!);
        },
      });
      if (id) host.stdin.write(JSON.stringify({ id, op, group, ...extra }) + "\n");
    });
  }

  await request("démarrage");
  return {
    async attach(pid, startedAt = 0) {
      const until = Date.now();
      if (!Number.isInteger(pid) || pid <= 0 || pid > 0x7fffffff || pid === process.pid || pid === host.pid ||
          !Number.isSafeInteger(startedAt) || startedAt < 0 || startedAt > until) {
        throw new Error("PID ou date de création invalide.");
      }
      const group = seq;
      await request("attach", group, { pid, parent: process.pid, from: startedAt, until });
      let killing: Promise<void> | undefined;
      return {
        async kill() {
          check();
          killing ??= request("kill", group).then(() => {}, (e) => { killing = undefined; throw e; });
          return killing;
        },
        async count() {
          check();
          if (!killing) return request("count", group);
          await killing;
          return 0;
        },
      };
    },
    close() {
      return closing ??= new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          fail("Délai de fermeture dépassé.");
          reject(failure);
        }, 10000);
        host.stdin.end();
        stopped.then(() => {
          clearTimeout(timer);
          if (failure) reject(failure);
          else resolve();
        });
      });
    },
  };
}

// Sur Unix, un agent lancé avec detached forme son propre groupe.
function members(pid: number) {
  const rows = execFileSync("/bin/ps", ["-ax", "-o", "pid=,ppid=,pgid=,stat=,lstart="],
    { encoding: "utf8", timeout: 2000, env: { LC_ALL: "C" } });
  return rows.trim().split("\n").map(row => row.trim().split(/\s+/))
    .filter(row => Number(row[2]) === pid && !row[3]?.startsWith("Z"));
}

async function unixHost() {
  const groups = new Map<number, number>();
  function terminate(pid: number) {
    try { process.kill(-pid, "SIGKILL"); }
    catch (e: any) { if (e.code !== "ESRCH") throw e; }
  }

  const input = createInterface({ input: process.stdin });
  console.log('{"id":0,"value":0}');
  try {
    for await (const line of input) {
      const { id, op, group, pid, parent, from, until } = JSON.parse(line);
      try {
        let value = 0;
        if (op === "attach") {
          const leader = members(pid).find(row => Number(row[0]) === pid && Number(row[1]) === parent);
          // « ps » arrondit la date à la seconde et peut se tromper d'une seconde.
          const born = Date.parse(leader?.slice(4).join(" ") ?? "");
          if (!(born + 2000 >= from && born <= until + 1000)) throw new Error("Groupe ou date de création invalide.");
          groups.set(group, pid);
        } else {
          const target = groups.get(group);
          if (!target) throw new Error("Groupe inconnu.");
          if (op === "count") value = members(target).length;
          else {
            terminate(target);
            const start = performance.now();
            while (members(target).length) {
              if (performance.now() - start > 5000) throw new Error("Groupe encore actif après 5 s.");
              await new Promise(resolve => setTimeout(resolve, 10));
            }
            groups.delete(group);
          }
        }
        console.log(JSON.stringify({ id, value }));
      } catch (e: any) { console.log(JSON.stringify({ id, error: e.message })); }
    }
  } finally {
    for (const pid of groups.values()) terminate(pid);
  }
}

if (!windows && process.argv[1] === import.meta.filename && process.argv[2] === "--job-host") await unixHost();
