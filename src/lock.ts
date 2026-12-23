import net from "node:net";
import fs from "node:fs";
import { createHash } from "node:crypto";

/**
 * Un seul moteur par dossier. Le verrou est tenu par le système, donc il disparaît
 * tout seul si Relay est tué : pas de fichier de verrou oublié.
 */
export async function lock(dir: string, onKnock?: () => void): Promise<() => Promise<void>> {
  const name = address(dir);
  const server = net.createServer((s) => { s.on("error", () => {}); s.destroy(); onKnock?.(); });
  await new Promise<void>((ok, ko) => {
    server.once("error", (e: any) => ko(e.code === "EADDRINUSE" ? Object.assign(new Error("Relay est déjà ouvert sur ce dossier"), { code: "RELAY_OPEN" }) : e));
    server.listen(name, ok);
  });
  server.unref();
  return () => new Promise((ok) => server.close(() => ok()));
}

/** Demande au Relay déjà ouvert de montrer sa fenêtre. */
export function knock(dir: string): Promise<void> {
  return new Promise((ok) => { const s = net.connect(address(dir)); s.on("error", () => ok()); s.on("close", () => ok()); });
}

function address(dir: string): string {
  let real = fs.realpathSync.native(dir);
  if (process.platform === "win32") real = real.toLowerCase();
  const id = createHash("sha256").update(real).digest("hex").slice(0, 32);
  if (process.platform === "win32") return `\\\\.\\pipe\\relay-${id}`;
  if (process.platform === "linux") return `\0relay-${id}`;
  throw new Error("Relay fonctionne seulement sous Windows et Linux pour l'instant");
}
