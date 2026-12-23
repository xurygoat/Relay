import net from "node:net";
import fs from "node:fs";
import { createHash } from "node:crypto";

/**
 * Un seul moteur par dossier. Le verrou est tenu par le système, donc il disparaît
 * tout seul si Relay est tué : pas de fichier de verrou oublié.
 */
export async function lock(dir: string): Promise<() => Promise<void>> {
  let real = fs.realpathSync.native(dir);
  if (process.platform === "win32") real = real.toLowerCase();
  const id = createHash("sha256").update(real).digest("hex").slice(0, 32);
  let name: string;
  if (process.platform === "win32") name = `\\\\.\\pipe\\relay-${id}`;
  else if (process.platform === "linux") name = `\0relay-${id}`;
  else throw new Error("Le squelette fonctionne seulement sous Windows et Linux");
  const server = net.createServer((s) => s.destroy());
  await new Promise<void>((ok, ko) => {
    server.once("error", (e: any) => ko(e.code === "EADDRINUSE" ? new Error("Relay est déjà ouvert sur ce dossier") : e));
    server.listen(name, ok);
  });
  server.unref();
  return () => new Promise((ok) => server.close(() => ok()));
}
