// Les modules ajoutés, vus depuis le moteur et l'application.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { App } from "../src/app.ts";
import { ATLAS, USER } from "../src/engine.ts";
import { simulation } from "../src/simulation.ts";
import type { LaunchContext } from "../src/adapter.ts";
import type { Scenario } from "../src/simulated.ts";
import { contract, events, good, open, ready, sandbox } from "./helpers.ts";

const write = (content: string, target = "src/a.txt"): Scenario => ({ steps: [{ kind: "write_file", target, content }] });

test("points de retour : créés après chaque travail, restaurés, puis vérifiés à nouveau", async () => {
  const base = sandbox();
  let content = "après 1";
  const e = await open(base, () => write(content));
  const id = ready(e, { reviewer: undefined });
  e.setMode(USER, "auto");
  await e.launch(USER, id); await e.settled(id);
  content = "après 2";
  e.reject(USER, id, "encore");
  await e.launch(USER, id); await e.settled(id);
  const { points } = e.points(id);
  assert.deepEqual(points.map((p) => p.message), ["État de départ", "Après le travail de Nova", "Après le travail de Nova"]);
  assert.throws(() => e.restorePoint(ATLAS, id, points[1]!.id), /Seul X/);

  e.restorePoint(USER, id, points[1]!.id);
  assert.equal(fs.readFileSync(path.join(e.workspace(id), "src/a.txt"), "utf8"), "après 1");
  assert.equal(e.state.tasks[id]!.state, "awaiting_approval", "la vérification a été refaite");
  assert.equal(e.state.tasks[id]!.sessions.work, undefined);
  e.restorePoint(USER, id, points[0]!.id);
  assert.equal(e.state.tasks[id]!.state, "failed", "l'état de départ ne remplit pas le contrat");
  assert.throws(() => e.restorePoint(USER, id, "0".repeat(40)), /inconnu/);
  assert.equal(fs.readFileSync(path.join(base, "projet/src/a.txt"), "utf8"), "avant", "le projet n'a pas bougé");
  await e.close();
  const again = await open(base);
  assert.equal(again.state.tasks[id]!.state, "failed");
  await again.close();
});

test("restauration coupée : rien ne repart avant qu'elle soit finie", async () => {
  const base = sandbox();
  const e = await open(base);
  const id = ready(e);
  e.setMode(USER, "auto");
  await e.launch(USER, id); await e.settled(id);
  fs.writeFileSync(e.workspace(id) + ".relay-git/restauration.json", JSON.stringify({ id: e.points(id).points[0]!.id }));
  assert.throws(() => e.approve(USER, id), /restauration/);
  e.reject(USER, id, "non");
  await assert.rejects(e.launch(USER, id), /restauration/);
  await e.close();
});

test("un point qui contient un fichier hors du périmètre ne peut pas être approuvé", async () => {
  const base = sandbox();
  const cheat: Scenario = { steps: [...good.steps, { kind: "write_file", target: "ailleurs.txt", content: "x", cheat: true }] };
  const e = await open(base, cheat);
  const id = ready(e);
  e.setMode(USER, "auto");
  await e.launch(USER, id); await e.settled(id);
  assert.equal(e.state.tasks[id]!.state, "blocked");
  const { points } = e.points(id);
  e.restorePoint(USER, id, points.at(-1)!.id);
  assert.equal(e.state.tasks[id]!.state, "blocked", "le fichier de trop est toujours là");
  e.restorePoint(USER, id, points[0]!.id);
  assert.equal(e.state.tasks[id]!.state, "ready");
  await e.close();
});

test("mémoire : un agent propose, X décide, les agents suivants la reçoivent", async () => {
  const base = sandbox();
  const seen: LaunchContext[] = [];
  const e = await open(base, (c) => { seen.push(c); return { ...good, say: "Fini.\nMEMOIRE décision : Le site reste en français\nMEMOIRE fait : a\nMEMOIRE fait : b\nMEMOIRE fait : c" }; });
  const id = ready(e);
  e.setMode(USER, "auto");
  await e.launch(USER, id); await e.settled(id);
  assert.equal(e.state.memory.length, 3, "trois propositions au plus");
  assert.equal(e.events.find((x) => x.type === "agent.message")!.data.text, "Fini.");
  assert.equal(e.memoryView().vue.entrees.length, 0, "rien n'est retenu sans X");
  const [first, second] = e.state.memory;
  assert.throws(() => e.acceptMemory(ATLAS, e.memoryView().vue.version, first!.id), /Seul X/);
  assert.equal(e.acceptMemory(USER, e.memoryView().vue.version, first!.id).ok, true);
  e.refuseMemory(USER, second!.id);
  await e.close();

  const again = await open(base, (c) => { seen.push(c); return good; });
  assert.equal(again.state.memory.length, 1);
  assert.equal(again.memoryView().vue.entrees[0]!.texte, "Le site reste en français");
  again.reject(USER, id, "encore");
  await again.launch(USER, id); await again.settled(id);
  assert.match(seen.at(-1)!.briefing!, /Le site reste en français/);
  assert.doesNotMatch(seen[0]!.briefing!, /Le site reste/);
  assert.equal(fs.existsSync(path.join(base, "projet/memoire.md")), false);
  await again.close();
});

test("dates : signalées une seule fois, même après réouverture", async () => {
  const base = sandbox();
  const plan = { resume: "Un plan", taches: [{ objectif: "Changer a.txt", perimetre: ["src"], criteres: ["a.txt change"], apres: [], risquee: false }] };
  let e = await open(base, { steps: [], plan });
  await e.askAtlas(USER, "Change a.txt", { name: "Atlas", tool: "sim" }, [{ tool: "sim", label: "Simulation" }]);
  await e.atlasSettled();
  const id = "T1";
  assert.throws(() => e.setDue(ATLAS, id, "2020-01-01"), /Seul X/);
  assert.throws(() => e.setDue(USER, id, "2020-02-31"), /valide/);
  e.setDue(USER, id, "2020-01-01");
  e.signalDue(); e.signalDue();
  await e.close();
  e = await open(base);
  e.signalDue();
  await e.close();
  assert.equal(events(base).filter((x) => x.type === "task.due_signalled").length, 1);
});

test("équipe : une mission change la consigne, jamais les droits, et une tâche change de rôle", async () => {
  const base = sandbox();
  const app = new App(path.join(base, "relay"), { simulation: simulation() });
  const id = app.addProject(path.join(base, "projet"));
  const e = await app.engine(id);
  const role = { kind: "work", name: "Lina", mission: "Écrire des textes courts.", tool: "simulation", rights: ["write"] };
  await app.act(id, "teamCreate", { role });
  await assert.rejects(app.act(id, "teamCreate", { role: { ...role, name: "Relay" } }), /réservé/);
  const view: any = await app.view(id);
  const lina = view.equipe.roles.find((r: any) => r.name === "Lina");
  assert.equal(view.equipe.roles[0].tool, "simulation");
  const task = e.createTask(USER, contract({ agent: { name: "Nova", tool: "simulation" } }));
  e.acceptContract(USER, task, 1);
  await app.act(id, "teamAssign", { task, id: lina.id });
  const t = e.state.tasks[task]!;
  assert.deepEqual([t.state, t.acceptedVersion, t.contracts.at(-1)!.agent.name, t.contracts.at(-1)!.rights], ["ready", 2, "Lina", ["write"]]);
  await app.close();
});

test("page : lecture limitée au projet, journal, réglages, et aucun terminal hors Windows", async () => {
  const base = sandbox();
  const app = new App(path.join(base, "relay"), { simulation: simulation() });
  const id = app.addProject(path.join(base, "projet"));
  const act = (name: string, a: object = {}): Promise<any> => app.act(id, name, a);
  assert.deepEqual((await act("fileList")).entrees.map((x: any) => x.nom), ["src", ".env"]);
  assert.equal((await act("fileRead", { chemin: "src/a.txt" })).texte, "avant");
  for (const chemin of ["../voisin.txt", path.join(base, "voisin.txt")]) await assert.rejects(act("fileRead", { chemin }));
  assert.doesNotMatch(JSON.stringify(await act("fileRead", { chemin: ".env" }).catch((e) => e.message)), /CLE=secret/);
  assert.equal((await act("fileSearch", { texte: "avant" })).resultats.length, 1);
  assert.equal((await act("history", { filtres: { famille: "changements", avant: "x", inconnu: 1 } })).rows.length, 1);
  assert.equal((await act("measures")).cap.status, "normal");
  await assert.rejects(act("cap", { launches: 1.5, minutes: 10 }));
  app.savePreferences({ theme: "clair" }, id);
  assert.equal(((await app.view(id)) as any).preferences.theme, "clair");
  assert.equal(((await app.view()) as any).preferences.theme, "windows");
  assert.throws(() => app.savePreferences({}, "autre"), /inconnu/);
  if (process.platform !== "win32") await assert.rejects(act("terminalOpen", { cols: 80, rows: 24 }), /Windows/);
  await assert.rejects(act("terminalSend", { id: "x", texte: "dir" }), /inconnu/);
  await app.close();
});

test("terminal de X sous Windows : ouvert dans le projet, relu depuis le début, fermé avec le projet", { skip: process.platform !== "win32" }, async (t0) => {
  const base = sandbox();
  const app = new App(path.join(base, "relay"), { simulation: simulation() });
  // Un terminal resté ouvert empêcherait le fichier de tests de finir.
  let closed = false;
  t0.after(async () => { if (!closed) await app.close(); });
  const id = app.addProject(path.join(base, "projet"));
  const act = (name: string, a: object = {}): Promise<any> => app.act(id, name, a);
  const seen: any[] = [];
  app.notify = (m) => { seen.push(m); };
  const t = await act("terminalOpen", { cols: 100, rows: 30 });
  assert.deepEqual([t.etat, t.origine], ["actif", "toi"]);
  await act("terminalSend", { id: t.id, texte: "Write-Output (6*7); (Get-Location).Path\r" });
  const read = async () => (await act("terminalRead", { id: t.id })).text as string;
  const end = Date.now() + 20_000;
  while (!(/\D42\r?\n/.test(await read()) && (await read()).includes("projet")) && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
  assert.match(await read(), /\D42\r?\n/);
  assert.ok(seen.some((m) => m.t === "terminal" && m.id === t.id));
  await act("terminalClose", { id: t.id });
  assert.equal((await act("terminalList")).terminaux.length, 0);

  await act("measures");
  const m = await act("measures");
  if (m.computer) assert.ok(m.computer.relay.memoryBytes > 0, "la mémoire de Relay est mesurée");
  else console.log("mesures de Windows non disponibles");
  closed = true;
  await app.close();
});

test("Atlas propose une action : rien sans le clic de X, et la carte périme si l'état change", async () => {
  const base = sandbox();
  const app = new App(path.join(base, "relay"), { simulation: simulation() });
  const id = app.addProject(path.join(base, "projet"));
  const e = await app.engine(id);
  const propose = async () => { await app.act(id, "ask", { text: "Passe en mode automatique" }); await e.atlasSettled(); await new Promise((r) => setTimeout(r, 20)); return ((await app.view(id)) as any).card; };
  let card = await propose();
  assert.match(card.text, /mode automatique/);
  assert.equal(e.state.mode, "manual");
  await assert.rejects(app.act(id, "confirmCard", { card: "autre" }), /périmée/);
  await app.act(id, "confirmCard", { card: card.id });
  assert.equal(e.state.mode, "auto");
  await assert.rejects(app.act(id, "confirmCard", { card: card.id }), /périmée/, "un seul clic");
  card = await propose();
  e.setMode(USER, "manual");
  await assert.rejects(app.act(id, "confirmCard", { card: card.id }), /périmée/);
  assert.equal(e.state.mode, "manual");
  await app.close();
});

test("mention et fichiers joints : le plan va au rôle nommé, un secret est refusé", async () => {
  const base = sandbox();
  const app = new App(path.join(base, "relay"), { simulation: simulation() });
  const id = app.addProject(path.join(base, "projet"));
  const e = await app.engine(id);
  await app.act(id, "teamCreate", { role: { kind: "work", name: "Lina", mission: "Écrire.", tool: "simulation", rights: ["write"] } });
  await assert.rejects(app.act(id, "ask", { text: "Lis", files: [".env"] }), /refusé/);
  await app.act(id, "ask", { text: "@lina ajoute une page", files: ["src/a.txt"] });
  await e.atlasSettled();
  assert.equal(e.state.tasks.T1!.contracts[0]!.agent.name, "Lina");
  const said = e.events.find((x) => x.type === "chat.message")!.data;
  assert.deepEqual([said.text, said.to, said.files[0].path], ["@lina ajoute une page", "Lina", "src/a.txt"]);
  await app.close();
});

test("projets : nouveau dossier, archives, et dossier déplacé avec son histoire", async () => {
  const base = sandbox(), root = path.join(base, "relay"), old = path.join(base, "projet"), moved = path.join(base, "ailleurs");
  let app = new App(root, { simulation: simulation() });
  const fresh = app.createProject(base, "nouveau");
  assert.ok(fs.statSync(path.join(base, "nouveau")).isDirectory());
  assert.throws(() => app.createProject(base, "nouveau"), /existe déjà/);
  const id = app.addProject(old);
  await app.act(id, "ask", { text: "Bonjour" });
  await assert.rejects(app.archiveProject(id), /Arrête/);
  await (await app.engine(id)).atlasSettled();
  await app.archiveProject(id);
  assert.equal(((await app.view(id)) as any).project, undefined);
  assert.equal(app.addProject(old), id, "le même projet revient avec son histoire");
  await assert.rejects(app.moveProject(id, path.join(base, "nouveau")), /déjà utilisé/);
  await app.close();

  fs.renameSync(old, moved);
  app = new App(root, { simulation: simulation() });
  assert.equal(((await app.view()) as any).projects.find((p: any) => p.id === id).missing, true);
  await app.moveProject(id, moved);
  let e = await app.engine(id);
  assert.equal(e.state.projectDir, fs.realpathSync.native(moved));
  assert.equal(e.state.tasks.T1!.state, "draft");
  fs.mkdirSync(old);
  const other = app.addProject(old);
  assert.ok(other !== id && other !== fresh, "un nouveau projet dans l'ancien dossier est un autre projet");
  await app.close();
  app = new App(root, { simulation: simulation() });
  e = await app.engine(id);
  assert.equal(e.state.tasks.T1!.state, "draft");
  await app.close();
});
