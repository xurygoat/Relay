import os from "node:os";
import path from "node:path";
import { spawnSync, type ChildProcess } from "node:child_process";

export function isAlive(pid: number, startedAt: string): boolean {
  // Lancé avant le démarrage du PC : le numéro appartient forcément à un autre programme.
  if (Date.parse(startedAt) < Date.now() - os.uptime() * 1000 - 5000) return false;
  try { process.kill(pid, 0); return true; } catch (e: any) { return e.code === "EPERM"; }
}

/**
 * Ferme l'agent et ses enfants. Sous Windows, c'est une version provisoire :
 * la V0 a montré qu'il faudra un « Job Object », qui tient aussi si Relay est tué.
 */
export function killTree(child: ChildProcess) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === "win32") {
    spawnSync(path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe"),
      ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true });
  } else {
    try { process.kill(-child.pid, "SIGKILL"); } catch { child.kill("SIGKILL"); }
  }
}

/** L'agent ne reçoit pas les variables de X, qui peuvent contenir des clés. */
export function cleanEnv(): NodeJS.ProcessEnv {
  const keep = ["PATH", "SYSTEMROOT", "WINDIR", "TEMP", "TMP", "TMPDIR", "LANG", "COMSPEC", "PATHEXT"];
  return Object.fromEntries(Object.entries(process.env).filter(([k]) => keep.includes(k.toUpperCase())));
}
