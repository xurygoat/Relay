import net from "node:net";
import fs from "node:fs";
import { createHash } from "node:crypto";

/**
 * Un seul moteur par dossier. Le verrou est tenu par le système, donc il disparaît
 * tout seul si Relay est tué : pas de fichier de verrou oublié.
 */
export async function lock(dir: string, onKnock?: () => string | void): Promise<() => Promise<void>> {
  const name = address(dir);
  const listen = () => new Promise<net.Server>((ok, ko) => {
    const server = net.createServer((s) => { s.on("error", () => {}); s.end(onKnock?.() ?? ""); });
    server.once("error", ko);
    server.listen(name, () => ok(server));
  });
  // Un Relay qui vient d'être tué peut garder le verrou un court instant.
  let server: net.Server | undefined;
  for (let left = 3; !server; left--) {
    try { server = await listen(); } catch (e: any) {
      if (e.code !== "EADDRINUSE") throw e;
      if (left === 0) throw Object.assign(new Error("Relay est déjà ouvert sur ce dossier"), { code: "RELAY_OPEN" });
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  server.unref();
  return () => new Promise((ok) => server.close(() => ok()));
}

/** Demande au Relay déjà ouvert de montrer sa fenêtre. Il répond par le nom de cette fenêtre. */
export function knock(dir: string): Promise<string> {
  return new Promise((ok) => {
    let text = "";
    const s = net.connect(address(dir)), end = () => { s.destroy(); ok(text); };
    s.setTimeout(3000, end);
    s.setEncoding("utf8").on("data", (d) => { text = (text + d).slice(0, 50); }).on("error", end).on("close", end);
  });
}

function address(dir: string): string {
  let real = fs.realpathSync.native(dir);
  if (process.platform === "win32") real = real.toLowerCase();
  const id = createHash("sha256").update(real).digest("hex").slice(0, 32);
  if (process.platform === "win32") return `\\\\.\\pipe\\relay-${id}`;
  if (process.platform === "linux") return `\0relay-${id}`;
  throw new Error("Relay fonctionne seulement sous Windows et Linux pour l'instant");
}
