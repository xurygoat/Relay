import { existsSync } from "node:fs";
import path from "node:path";

const exe = path.join(import.meta.dirname, "..", "relay-aide.exe");
export const powershell = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");

/** Programme et arguments d'une aide Windows : relay-aide.exe s'il est livré avec Relay, sinon le script PowerShell équivalent. */
export function helperCommand(mode: "groupes" | "mesures" | "terminal", script: string, ...args: string[]): [string, string[]] {
  if (existsSync(exe)) return [exe, [mode, ...args]];
  return [powershell, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", path.join(import.meta.dirname, script), ...args]];
}
