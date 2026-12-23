import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { App } from "../src/app.ts";
import { SimulatedAdapter } from "../src/simulated.ts";
import { serve } from "../src/server.ts";
import { sandbox, until } from "./helpers.ts";

test("page : la clé quitte l'adresse, et le direct reprend après une coupure", async () => {
  const app = new App(path.join(sandbox(), "relay"), { simulation: new SimulatedAdapter(() => ({ steps: [] })) });
  const extra = { pickFolder: async () => null, status: async () => ({}) };
  let s = await serve(app, extra);
  const port = s.port, g = globalThis as any, real = globalThis.fetch, kept = new Map<string, string>();
  let shown = "", key = new URL(s.url).searchParams.get("cle")!;
  g.location = { href: s.url };
  g.history = { state: null, replaceState: (_: unknown, __: string, u: URL) => { shown = String(u); } };
  g.sessionStorage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { kept.set(k, v); } };
  const sent: string[] = [];
  g.fetch = (p: string, o: any) => { sent.push(o.headers["x-relay-key"]); return real(new URL(p, `http://127.0.0.1:${port}`), { ...o, mode: undefined, headers: { ...o.headers, "x-relay-key": key } }); };
  try {
    // @ts-ignore la page est en JavaScript simple
    const { ecouter } = await import("../ui/pont.js");
    assert.ok(!shown.includes("cle="), "l'adresse affichée ne contient plus la clé");
    const told: any[] = [];
    let opened = 0, cut = 0;
    const listening = ecouter({ message: (m: any) => told.push(m), ouvert: () => { opened++; }, coupe: () => { cut++; } });
    await until(() => opened === 1);
    assert.equal(sent[0], key, "la clé part dans l'en-tête");
    app.notify({ t: "change", project: "un" } as any);
    await until(() => told.length === 1);
    await s.close();
    await until(() => cut >= 1);
    s = await serve(app, extra, port);
    key = new URL(s.url).searchParams.get("cle")!;
    await until(() => opened === 2);
    app.notify({ t: "change", project: "deux" } as any);
    await until(() => told.length === 2);
    assert.deepEqual(told.map((m) => m.project), ["un", "deux"]);
    // Avec une clé refusée, la page s'arrête au lieu d'insister.
    key = "fausse";
    await s.close();
    s = await serve(app, extra, port);
    await listening;
  } finally {
    g.fetch = real;
    await s.close();
    await app.close();
  }
});
