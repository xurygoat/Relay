import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { App } from "../src/app.ts";
import { serve } from "../src/server.ts";
import { simulation, FILE } from "../src/simulation.ts";
import { USER } from "../src/engine.ts";
import { good, open, ready, sandbox, until } from "./helpers.ts";

const extra = { pickFolder: async () => null, status: async () => ({}) };
function request(port: number, o: http.RequestOptions, body?: string): Promise<{ code: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((ok, ko) => {
    const q = http.request({ host: "127.0.0.1", port, ...o }, (r) => { let b = ""; r.on("data", (d) => { b += d; }); r.on("end", () => ok({ code: r.statusCode!, headers: r.headers, body: b })); });
    q.on("error", ko); q.end(body);
  });
}

test("serveur : clé obligatoire, autres sites refusés", async () => {
  const app = new App(path.join(sandbox(), "relay"), { simulation: simulation() });
  const s = await serve(app, extra);
  const own = `http://127.0.0.1:${s.port}`;
  assert.equal((await request(s.port, { path: "/" })).code, 401);
  assert.equal((await request(s.port, { path: "/api/view" })).code, 401);
  assert.equal((await request(s.port, { path: "/?cle=faux" })).code, 401);
  assert.equal((await request(s.port, { path: s.url.slice(own.length), headers: { host: "pirate.example" } })).code, 403);
  const cookie = (await request(s.port, { path: s.url.slice(own.length) })).headers["set-cookie"]![0]!.split(";")[0]!;
  assert.equal((await request(s.port, { path: "/api/view", headers: { cookie } })).code, 200);
  const json = { "content-type": "application/json", cookie };
  assert.equal((await request(s.port, { path: "/api/setTool", method: "POST", headers: { ...json, origin: "https://pirate.example" } }, "{}")).code, 403);
  assert.equal((await request(s.port, { path: "/api/setTool", method: "POST", headers: json }, "{}")).code, 403);
  assert.equal((await request(s.port, { path: "/api/setTool", method: "POST", headers: { ...json, origin: own } }, '{"tool":"simulation","model":"haiku"}')).code, 200);
  await s.close();
  await app.close();
});

test("parcours complet en simulation, puis réouverture", async () => {
  const base = sandbox(), root = path.join(base, "relay"), dir = path.join(base, "projet");
  let app = new App(root, { simulation: simulation() });
  assert.throws(() => app.addProject("projet"), /chemin complet/);
  assert.throws(() => app.addProject(base), /données de Relay/);
  const id = app.addProject(dir);
  let e = await app.engine(id);
  await app.act(id, "ask", { text: "Bonjour" });
  await e.atlasSettled();
  const plan = e.state.plans[0]!;
  assert.equal(e.usage().atlasLaunches, 1);
  await app.act(id, "acceptPlan", { plan: plan.id });
  await until(() => e.pending().length);
  await app.act(id, "answer", { action: e.pending()[0]!.id, allow: true });
  await e.settled("T1");
  assert.equal(e.state.tasks.T1!.state, "awaiting_approval");
  await app.close();

  app = new App(root, { simulation: simulation() });
  e = await app.engine(id);
  assert.equal(e.state.tasks.T1!.state, "awaiting_approval", "l'état est gardé");
  await app.act(id, "approve", { task: "T1" });
  assert.match(fs.readFileSync(path.join(dir, FILE), "utf8"), /Essai de Relay/);
  // En automatique, la suite et la relecture par le second agent partent seules.
  await app.act(id, "mode", { mode: "auto" });
  await until(() => e.state.tasks.T2!.state === "awaiting_approval");
  assert.equal(e.state.tasks.T2!.evidence.at(-1)!.kind, "review");
  const v: any = await app.view(id);
  assert.equal(v.tasks.length, 2);
  await app.close();
});

test("un nouveau plan remplace celui que X n'a pas accepté", async () => {
  const base = sandbox();
  const app = new App(path.join(base, "relay"), { simulation: simulation() });
  const id = app.addProject(path.join(base, "projet"));
  const e = await app.engine(id);
  for (const text of ["un", "deux"]) { await app.act(id, "ask", { text }); await e.atlasSettled(); }
  assert.deepEqual(e.state.plans.map((p) => p.decided), ["refused", undefined]);
  assert.equal(e.state.tasks.T1!.state, "cancelled");
  await app.act(id, "refusePlan", { plan: e.state.plans[1]!.id });
  assert.equal(e.usage().launches, 2);
  await app.close();
});

test("projet changé par X pendant la tâche : conflit, rien n'est écrasé", async () => {
  const base = sandbox(), real = path.join(base, "projet/src/a.txt");
  const e = await open(base);
  e.setMode(USER, "auto");
  const id = ready(e);
  await e.launch(USER, id);
  await e.settled(id);
  fs.writeFileSync(real, "travail de X");
  assert.throws(() => e.approve(USER, id), (x: any) => x.code === "conflict");
  assert.equal(fs.readFileSync(real, "utf8"), "travail de X");
  e.restart(USER, id);
  await e.launch(USER, id);
  await e.settled(id);
  e.approve(USER, id);
  assert.equal(fs.readFileSync(real, "utf8"), "après");
  fs.writeFileSync(real, "encore X");
  assert.throws(() => e.undo(USER, id), (x: any) => x.code === "no_undo");
  assert.equal(fs.readFileSync(real, "utf8"), "encore X");
  await e.close();
});

test("écriture coupée au milieu : approuver encore la termine", async () => {
  const base = sandbox();
  const e = await open(base, { steps: [...good.steps, { kind: "write_file", target: "src/z/b.txt", content: "b" }] });
  e.setMode(USER, "auto");
  const id = ready(e);
  await e.launch(USER, id);
  await e.settled(id);
  // Un fichier occupe la place du dossier « z » : la seconde écriture échoue.
  const block = path.join(base, "projet/src/z");
  fs.writeFileSync(block, "");
  assert.throws(() => e.approve(USER, id));
  fs.rmSync(block);
  if (e.state.tasks[id]!.applied) assert.equal(e.state.tasks[id]!.state, "awaiting_approval");
  e.approve(USER, id);
  assert.equal(fs.readFileSync(path.join(base, "projet/src/z/b.txt"), "utf8"), "b");
  e.undo(USER, id);
  assert.ok(!fs.existsSync(path.join(base, "projet/src/z/b.txt")));
  assert.equal(fs.readFileSync(path.join(base, "projet/src/a.txt"), "utf8"), "avant");
  await e.close();
});
