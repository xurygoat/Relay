import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { App } from "../src/app.ts";
import { readDisplay, saveDisplay } from "../src/display.ts";
import { serve } from "../src/server.ts";
import { simulation } from "../src/simulation.ts";
import { sandbox } from "./helpers.ts";
// @ts-ignore : fichier de la page, sans types
import { planLines } from "../ui/plan.js";

test("deux projets gardent chacun leur onglet et leur tâche après une fermeture", async () => {
  const base = sandbox(), root = path.join(base, "relay");
  fs.mkdirSync(path.join(base, "autre"));
  let app = new App(root, { simulation: simulation() });
  const a = app.addProject(path.join(base, "projet")), b = app.addProject(path.join(base, "autre"));
  app.saveDisplay(a, { tab: "journal", task: "T2" });
  app.saveDisplay(b, { tab: "memoire" });
  app.saveDisplay(a, { tab: "fichiers" });
  await app.close();

  app = new App(root, { simulation: simulation() });
  assert.deepEqual((await app.view("") as any).display, { last: a }, "le dernier projet ouvert");
  assert.deepEqual((await app.view(a) as any).display, { last: a, tab: "fichiers", task: "T2" });
  assert.deepEqual((await app.view(b) as any).display, { last: a, tab: "memoire" });
  assert.throws(() => app.saveDisplay("__proto__", { tab: "journal" }), /inconnu/);
  await app.close();
});

test("un affichage abîmé ou invalide n'empêche rien", () => {
  const dir = sandbox(), file = path.join(dir, "affichage.json");
  assert.deepEqual(readDisplay(dir), { projects: {} });
  fs.writeFileSync(file, "{cassé");
  assert.deepEqual(readDisplay(dir), { projects: {} });
  saveDisplay(dir, "p", { tab: "../x", task: "<b>", autre: 1 });
  assert.deepEqual(readDisplay(dir), { last: "p", projects: { p: {} } });
  const { mtimeMs } = fs.statSync(file);
  saveDisplay(dir, "p", {});
  assert.equal(fs.statSync(file).mtimeMs, mtimeMs, "rien n'est réécrit sans changement");
  assert.deepEqual(fs.readdirSync(dir).filter((f) => f.endsWith(".tmp")), []);
});

test("la page retient l'affichage sans provoquer de rafraîchissement", async () => {
  const base = sandbox();
  const app = new App(path.join(base, "relay"), { simulation: simulation() });
  const id = app.addProject(path.join(base, "projet"));
  const server = await serve(app, { pickFolder: async () => null, status: async () => ({}) });
  const told: unknown[] = [];
  app.notify = (m) => { told.push(m); };
  const origin = new URL(server.url).origin;
  const r = await fetch(`${origin}/api/saveDisplay`, { method: "POST", headers: { "x-relay-key": new URL(server.url).searchParams.get("cle")!, origin, "content-type": "application/json" }, body: JSON.stringify({ project: id, tab: "journal", task: "T1" }) });
  assert.equal(r.status, 200);
  // Avant « view » : ouvrir le moteur du projet annonce, lui, un changement.
  assert.deepEqual(told, []);
  assert.deepEqual((await app.view(id) as any).display, { last: id, tab: "journal", task: "T1" });
  await server.close();
  await app.close();
});

test("le plan montre droits, zone, ordre, vérification et relecture avant l'accord", async () => {
  const base = sandbox();
  const app = new App(path.join(base, "relay"), { simulation: simulation() });
  const id = app.addProject(path.join(base, "projet")), e = await app.engine(id);
  await app.act(id, "ask", { text: "Bonjour" });
  await e.atlasSettled();
  const plan = e.state.plans[0]!, first = plan.taskIds[0]!;
  await app.act(id, "editPlanTask", { plan: plan.id, task: first, change: { risky: true, scope: ["."], tests: ["npm test"] } });
  const v: any = await app.view(id);
  const lines = Object.fromEntries(planLines(v.tasks.find((t: any) => t.id === first), { simulation: "Simulation" }));
  assert.deepEqual(Object.keys(lines), ["Agent", "Droits", "Zone", "Ordre", "Vérification", "Relecture"]);
  assert.match(lines.Droits, /dans une copie/);
  assert.equal(lines.Zone, "tout le projet");
  assert.match(lines["Vérification"], /avec ton accord : npm test/);
  assert.match(lines.Relecture, /Simulation/);
  assert.deepEqual(Object.values(e.state.runs).filter((r) => r.role !== "plan"), [], "modifier le plan ne lance rien");
  await app.close();
});
