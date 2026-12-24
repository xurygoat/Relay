import fs from "node:fs";
import http from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { fileURLToPath } from "node:url";
import { Refused } from "./types.ts";
import type { App } from "./app.ts";

const SCREENS = ["bilan", "equipe", "fichiers", "journal", "memoire", "mesures", "reglages", "replay", "terminal", "timeline"];
const FILES: Record<string, [string, string]> = {
  "/": ["index.html", "text/html"],
  ...Object.fromEntries(["app", "pont", "plan", "choix-modele", "panneaux", "points", "commit", "composer", "mentions", "terminal-ecran", ...SCREENS].map((n) => [`/${n}.js`, [`${n}.js`, "text/javascript"]])),
  ...Object.fromEntries(["style", "panneaux", "mentions", ...SCREENS].map((n) => [`/${n}.css`, [`${n}.css`, "text/css"]])),
};
const MAX_BODY = 1_000_000;
const MAX_DIRECT = 20_000;

export interface Extra {
  pickFolder: () => Promise<string | null>;
  status: () => Promise<object>;
}

/**
 * Serveur visible seulement depuis ce PC. Il faut en plus un mot de passe tiré au hasard à chaque
 * démarrage, sinon n'importe quelle page web ou programme pourrait approuver à la place de X.
 */
export async function serve(app: App, extra: Extra, port = 0): Promise<{ url: string; port: number; close: () => Promise<void> }> {
  const token = randomBytes(32).toString("base64url");
  const clients = new Set<http.ServerResponse>();
  const direct = new Map<string, string>();
  const frame = (m: object) => `data: ${JSON.stringify(m)}\n\n`;
  let host = "";
  app.notify = (m) => {
    if ("t" in m && m.t === "delta" && "run" in m && typeof m.run === "string" && "text" in m && typeof m.text === "string") {
      if (!m.text) direct.delete(m.run);
      else {
        const before = direct.get(m.run) ?? "";
        if (before.length <= MAX_DIRECT) {
          const room = MAX_DIRECT - before.length;
          direct.set(m.run, before + m.text.slice(0, room) + (m.text.length > room ? "…" : ""));
        }
      }
    }
    const data = frame(m);
    for (const c of clients) {
      // Une page qui ne lit plus ne doit pas accumuler tous les fragments en mémoire.
      if (c.writableLength > MAX_BODY) c.destroy();
      else c.write(data);
    }
  };
  const expected = Buffer.from(token);

  const server = http.createServer(async (q, s) => {
    const reply = (code: number, body: unknown) => { s.writeHead(code, { "content-type": "application/json; charset=utf-8" }); s.end(JSON.stringify(body)); };
    s.setHeader("cache-control", "no-store");
    s.setHeader("x-content-type-options", "nosniff");
    s.setHeader("referrer-policy", "no-referrer");
    s.setHeader("content-security-policy", "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    try {
      // Une page web qui détourne un nom de domaine vers ce PC aurait un autre « host ».
      if (q.headers.host !== host) return reply(403, { error: "Adresse refusée" });
      const origin = q.headers.origin;
      if (origin !== undefined && origin !== `http://${host}`) return reply(403, { error: "Demande refusée" });
      const url = new URL(q.url ?? "/", `http://${host}`);
      const f = q.method === "GET" && Object.hasOwn(FILES, url.pathname) ? FILES[url.pathname] : undefined;
      if (f) {
        s.writeHead(200, { "content-type": `${f[1]}; charset=utf-8` });
        return s.end(fs.readFileSync(fileURLToPath(new URL(`../ui/${f[0]}`, import.meta.url))));
      }
      const key = q.headers["x-relay-key"];
      const given = typeof key === "string" ? Buffer.from(key) : Buffer.alloc(0);
      if (given.length !== expected.length || !timingSafeEqual(given, expected)) return reply(401, { error: "Ouvre Relay avec relay.cmd" });

      if (q.method === "GET") {
        if (url.pathname === "/events") {
          s.writeHead(200, { "content-type": "text/event-stream" });
          s.write(frame({ t: "direct", runs: Object.fromEntries(direct) }));
          clients.add(s);
          s.on("close", () => clients.delete(s));
          return;
        }
        if (url.pathname === "/api/view") return reply(200, await app.view(url.searchParams.get("project") ?? undefined));
        if (url.pathname === "/api/status") return reply(200, await extra.status());
        return reply(404, { error: "Introuvable" });
      }
      const mime = q.headers["content-type"]?.split(";")[0]?.trim().toLowerCase();
      if (q.method !== "POST" || origin !== `http://${host}` || mime !== "application/json") return reply(403, { error: "Demande refusée" });
      const route = /^\/api\/([a-zA-Z]+)$/.exec(q.url ?? "");
      if (!route) return reply(404, { error: "Introuvable" });
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const c of q) { size += c.length; if (size > MAX_BODY) return reply(413, { error: "Texte trop long" }); chunks.push(c); }
      let a;
      try { a = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { return reply(400, { error: "JSON invalide" }); }
      if (!a || typeof a !== "object" || Array.isArray(a)) return reply(400, { error: "Objet attendu" });
      const name = route[1]!;
      if (name === "pick") return reply(200, { dir: await extra.pickFolder() });
      if (name === "addProject") return reply(200, { project: app.addProject(a.dir) });
      if (name === "createProject") return reply(200, { project: app.createProject(a.parent, a.name) });
      if (name === "archiveProject") { await app.archiveProject(String(a.project)); return reply(200, {}); }
      if (name === "restoreProject") { app.restoreProject(String(a.project)); return reply(200, {}); }
      if (name === "renameProject") { app.renameProject(String(a.project), String(a.name)); return reply(200, {}); }
      if (name === "moveProject") { await app.moveProject(String(a.project), a.dir); return reply(200, {}); }
      if (name === "setTool") { app.setTool(String(a.tool), String(a.model)); return reply(200, {}); }
      if (name === "readPreferences") return reply(200, app.readPreferences(a.project || undefined));
      if (name === "savePreferences") { app.savePreferences(a.valeur, a.projet); return reply(200, {}); }
      if (name === "saveDisplay") { app.saveDisplay(String(a.project), a); return reply(200, {}); }
      // Une recherche s'arrête si la page n'attend plus la réponse.
      const gone = new AbortController();
      s.on("close", () => gone.abort());
      return reply(200, (await app.act(String(a.project), name, a, gone.signal)) ?? {});
    } catch (e: any) {
      if (s.headersSent || s.destroyed) return s.end();
      reply(e instanceof Refused ? 409 : 500, { error: e.message ?? "Erreur" });
    }
  });
  await new Promise<void>((ok, ko) => { server.once("error", ko); server.listen(port, "127.0.0.1", ok); });
  const real = (server.address() as { port: number }).port;
  host = `127.0.0.1:${real}`;
  return {
    url: `http://${host}/?cle=${token}`, port: real,
    close: () => new Promise((ok) => { for (const c of clients) c.end(); server.close(() => ok()); server.closeAllConnections(); }),
  };
}
