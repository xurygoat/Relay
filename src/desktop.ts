import fs from "node:fs";
import path from "node:path";
import { execFile, spawn } from "node:child_process";

const win = process.platform === "win32";
const system = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32");

/** Ouvre Relay dans une fenêtre sans barre d'adresse si Edge est là, sinon dans le navigateur. */
export function openWindow(url: string) {
  const start = (file: string, args: string[]) => {
    const p = spawn(file, args, { detached: true, stdio: "ignore" });
    p.on("error", () => {});
    p.unref();
  };
  if (!win) return start("xdg-open", [url]);
  const edge = [process.env["ProgramFiles(x86)"], process.env.ProgramFiles]
    .filter(Boolean).map((d) => path.join(d!, "Microsoft", "Edge", "Application", "msedge.exe")).find((p) => fs.existsSync(p));
  if (edge) start(edge, [`--app=${url}`, "--window-size=1360,860"]);
  else start(path.join(system, "rundll32.exe"), ["url.dll,FileProtocolHandler", url]);
}

let picking: Promise<string | null> | null = null;
/** Fenêtre Windows de choix d'un dossier. null si X annule ou hors de Windows. */
export function pickFolder(): Promise<string | null> {
  if (!win) return Promise.resolve(null);
  const script = `
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -AssemblyName System.Windows.Forms
$owner = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true; ShowInTaskbar = $false; Opacity = 0; StartPosition = 'CenterScreen' }
$owner.Show(); $owner.Activate()
$d = New-Object System.Windows.Forms.FolderBrowserDialog -Property @{ Description = 'Choisis le dossier du projet' }
if ($d.ShowDialog($owner) -eq 'OK') { [Console]::Out.Write($d.SelectedPath) }
$owner.Dispose()`;
  picking ??= new Promise<string | null>((done) => {
    execFile(path.join(system, "WindowsPowerShell", "v1.0", "powershell.exe"),
      ["-NoProfile", "-STA", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")],
      { windowsHide: true, encoding: "utf8" }, (e, out) => done(e ? null : out.trim() || null));
  }).finally(() => { picking = null; });
  return picking;
}
