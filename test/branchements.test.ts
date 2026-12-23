import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { App } from "../src/app.ts";
import { USER } from "../src/engine.ts";
import { simulation } from "../src/simulation.ts";
import { sandbox, until } from "./helpers.ts";

async function opened(t: any) {
  const base = sandbox(), dir = path.join(base, "projet"), root = path.join(base, "relay");
  const app = new App(root, { simulation: simulation() });
  t.after(() => app.close());
  const id = app.addProject(dir);
  return { app, id, dir, root, e: await app.engine(id) };
}

test("plafond atteint : un seul avis par jour, un nouveau si X change le plafond", async (t) => {
  const { app, id, e } = await opened(t);
  const notices = () => e.events.filter((x) => x.type === "cap.noticed");
  e.setCap(USER, { launches: 1, workMs: 60_000 });
  await app.act(id, "ask", { text: "Bonjour" });
  await e.atlasSettled();
  await until(() => notices().length);
  e.noticeCap(); e.noticeCap();
  assert.equal(notices().length, 1);
  assert.match(((await app.view(id)) as any).feed.find((f: any) => /Plafond du jour/.test(f.text)).text, /1 lancement sur 1/);
  e.setCap(USER, { launches: 0, workMs: 60_000 });
  await until(() => notices().length === 2);
  e.setCap(USER, { launches: 9, workMs: 60_000 });
  e.noticeCap();
  assert.equal(notices().length, 2);
});

test("date dépassée : le suivi reçoit la tâche, sauf si elle est abandonnée", async (t) => {
  const { app, id, e } = await opened(t);
  await app.act(id, "ask", { text: "Bonjour" });
  await e.atlasSettled();
  await app.act(id, "setDue", { task: "T1", date: "2020-01-02" });
  await app.act(id, "setDue", { task: "T2", date: "2999-01-02" });
  assert.deepEqual((await app.act(id, "timeline", {}) as any).signaux, [{ taskId: "T1", date: "2020-01-02" }]);
  await app.act(id, "acceptPlan", { plan: e.state.plans[0]!.id });
  await app.act(id, "stop", { task: "T1" }); await e.settled("T1");
  await app.act(id, "cancel", { task: "T1" });
  assert.deepEqual((await app.act(id, "timeline", {}) as any).signaux, []);
});

test("tests du projet proposés, et fichiers changés depuis l'ouverture d'un terminal", async (t) => {
  const { app, id, dir } = await opened(t);
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ scripts: { test: "node --test", build: "x", autre: "y" } }));
  assert.deepEqual(await app.act(id, "findChecks", {}), { tests: ["npm test", "npm run build"] });
  const fake: any[] = [];
  (app as any).terminals = { open: (o: any) => { fs.writeFileSync(path.join(dir, "nouveau.txt"), "a"); fake.push({ id: "t1", project: o.project, command: "x", state: "active", origin: "user" }); return "t1"; }, list: (p: string) => fake.filter((x) => x.project === p), close() { fake.length = 0; } };
  await app.act(id, "terminalOpen", { cols: 80, rows: 24 });
  fs.rmSync(path.join(dir, "package.json"));
  fs.writeFileSync(path.join(dir, ".env"), "CLE=x");
  assert.deepEqual(await app.act(id, "terminalChanges", { id: "t1" }), { added: ["nouveau.txt"], modified: [], deleted: ["package.json"], complete: true });
  await assert.rejects(app.act(id, "terminalChanges", { id: "autre" }), /inconnu/);
  await app.act(id, "terminalClose", { id: "t1" });
  assert.equal((app as any).scans.size, 0);
});
