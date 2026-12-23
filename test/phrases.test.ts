// Les actions demandées par phrase, vues depuis l'application : même résultat et mêmes refus que le clic.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { App } from "../src/app.ts";
import { USER } from "../src/engine.ts";
import { SimulatedAdapter } from "../src/simulated.ts";
import { contract, sandbox, until } from "./helpers.ts";

/** Atlas simulé : la demande de X est directement l'action à proposer. */
async function start() {
  const base = sandbox(), targets: any[] = [];
  let wait = 0;
  const adapter = new SimulatedAdapter((c) => {
    if (c.role !== "plan") return { steps: [{ kind: "write_file", target: "src/a.txt", content: "après" }] };
    targets.push(JSON.parse(c.targets!));
    const asked = c.request!.startsWith("{") ? { intent: JSON.parse(c.request!) } : {};
    return { say: "Voici.", steps: wait ? [{ kind: "read_file", target: "src/a.txt", cheat: true, waitBeforeMs: wait }] : [], ...asked };
  });
  const app = new App(path.join(base, "relay"), { simulation: adapter });
  const id = app.addProject(path.join(base, "projet")), e = await app.engine(id);
  const errors: string[] = [];
  app.notify = (m: any) => { if (m.t === "error") errors.push(m.text); };
  const act = (name: string, a: object = {}): Promise<any> => app.act(id, name, a);
  const view = async (): Promise<any> => app.view(id);
  const propose = async (name: string, args: object) => {
    await act("ask", { text: JSON.stringify({ name, args }) });
    await e.atlasSettled();
    return (await view()).card;
  };
  /** Demande par phrase, puis clic sur Confirmer. */
  const say = async (name: string, args: object) => {
    const card = await propose(name, args);
    assert.ok(card, `${name} : ${errors.at(-1)}`);
    return act("confirmCard", { card: card.id });
  };
  return { base, app, id, e, act, view, propose, say, errors, targets, slow: (ms: number) => { wait = ms; } };
}

test("équipe, mémoire, dates et réglages : rien avant le clic, puis le même effet que le bouton", async () => {
  const t = await start();
  const roles = async () => (await t.view()).equipe.roles;
  const card = await t.propose("teamCreate", { name: "Lina", mission: "Écrire.", kind: "work", rights: ["write"] });
  assert.match(card.text, /Droits maximum : modifier/);
  assert.equal((await roles()).length, 3, "rien avant le clic");
  await t.act("confirmCard", { card: card.id });
  await t.say("teamUpdate", { role: "lina", mission: "Relire.", rights: ["write", "test"] });
  assert.deepEqual((await roles()).map((r: any) => [r.name, r.mission, r.rights]).at(-1), ["Lina", "Relire.", ["write", "test"]]);

  const task = t.e.createTask(USER, contract({ agent: { name: "Nova", tool: "simulation" } }));
  await t.say("teamAssign", { task, role: "Lina" });
  assert.equal(t.e.state.tasks[task]!.contracts.at(-1)!.agent.name, "Lina");
  await t.say("setDue", { task, date: "2027-01-02" });
  assert.equal(t.e.events.at(-1)!.data.date, "2027-01-02");
  await t.say("teamDuplicate", { role: "Lina" });
  await t.say("teamRemove", { role: "Lina" });
  assert.deepEqual((await roles()).map((r: any) => r.name).slice(3), ["Lina (copie 1)"]);
  await assert.rejects(t.say("teamRemove", { role: "Nova" }), /rôle de départ/, "même refus que le bouton");

  await t.say("memoryAdd", { type: "décision", text: "Le site reste en français" });
  const entry = t.e.memoryView().vue.entrees[0]!;
  assert.deepEqual([entry.texte, entry.source], ["Le site reste en français", "X"]);
  await t.say("memoryFix", { id: entry.id, text: "Le site devient bilingue" });
  assert.deepEqual(t.targets.at(-1).memoire, [{ id: entry.id, texte: "Le site reste en français" }], "Atlas reçoit l'identifiant");
  assert.equal(t.e.memoryView().vue.entrees[0]!.texte, "Le site devient bilingue");
  await t.say("memoryDrop", { id: entry.id });
  assert.equal(t.e.memoryView().vue.entrees.length, 0);

  await t.say("savePreferences", { theme: "sombre", ici: true });
  await t.say("savePreferences", { densite: "compacte" });
  const p = t.app.readPreferences(t.id).preferences;
  assert.deepEqual([p.general.theme, p.general.densite, p.projets[t.id]], ["windows", "compacte", { theme: "sombre" }]);
  await t.say("renameProject", { name: "Vitrine" });
  assert.equal((await t.view()).projects[0].name, "Vitrine");
  await t.say("cap", { launches: 80 });
  assert.deepEqual(t.e.state.cap, { launches: 80, workMs: 2 * 60 * 60_000 }, "les minutes ne changent pas");
  await t.say("setTool", { tool: "simulation" });
  assert.deepEqual(await t.say("openTab", { tab: "journal" }), { onglet: "journal" });
  await t.app.close();
});

test("points de retour par phrase : la copie change, jamais le projet", async () => {
  const t = await start(), task = t.e.createTask(USER, contract({ agent: { name: "Nova", tool: "simulation" } }));
  t.e.acceptContract(USER, task, 1);
  t.e.setMode(USER, "auto");
  await until(() => t.e.state.tasks[task]!.state === "awaiting_approval");
  await t.say("savePoint", { task, message: "Avant essai" });
  await t.propose("diff", { task });
  const { points } = t.targets.at(-1).points[0];
  assert.deepEqual(points.map((p: any) => p.message), ["État de départ", "Après le travail de Nova", "Avant essai"]);
  await t.say("restorePoint", { task, point: points[0].point });
  assert.equal(fs.readFileSync(path.join(t.e.workspace(task), "src/a.txt"), "utf8"), "avant");
  assert.equal(t.e.state.tasks[task]!.state, "failed");
  assert.equal(fs.readFileSync(path.join(t.base, "projet/src/a.txt"), "utf8"), "avant");
  await t.app.close();
});

test("une carte périme quand l'équipe ou la mémoire change entre-temps", async () => {
  const t = await start();
  let card = await t.propose("memoryAdd", { type: "fait", text: "un" });
  t.e.addMemory(USER, t.e.memoryView().vue.version, { type: "fait", texte: "autre" });
  await assert.rejects(t.act("confirmCard", { card: card.id }), /périmée/);
  card = await t.propose("teamUpdate", { role: "Nova", mission: "Autre" });
  await t.act("teamCreate", { role: { kind: "work", name: "Lina", mission: "Écrire.", tool: "simulation", rights: [] } });
  await assert.rejects(t.act("confirmCard", { card: card.id }), /périmée/);
  assert.equal(t.e.memoryView().vue.entrees.length, 1);
  assert.equal(await t.propose("terminalOpen", { cols: 80, rows: 24 }), null);
  assert.match(t.errors.at(-1)!, /terminal appartient à X/);
  await t.app.close();
});

test("en pause, au plafond ou pendant une réponse : quelques phrases marchent sans Atlas, avec la même carte", async () => {
  const t = await start();
  const local = async (text: string) => { await t.act("ask", { text }); const { card } = await t.view(); assert.equal(card.by, "Relay"); return card.id; };
  await t.act("pause", { paused: true });
  const runs = Object.keys(t.e.state.runs).length;
  let card = await local("Reprends");
  assert.equal(t.e.state.paused, true, "rien avant le clic");
  await t.act("confirmCard", { card });
  assert.equal(t.e.state.paused, false);
  await t.act("cap", { launches: 0, minutes: 10 });
  await t.act("confirmCard", { card: await local("Mets le plafond à 5 lancements") });
  assert.deepEqual(t.e.state.cap, { launches: 5, workMs: 600_000 });
  assert.equal(Object.keys(t.e.state.runs).length, runs, "aucun lancement");
  await t.act("pause", { paused: true });
  await assert.rejects(t.act("ask", { text: "Change le menu" }), /en pause/);
  await t.act("pause", { paused: false });

  t.slow(20_000);
  await t.act("ask", { text: "Bonjour" });
  card = await local("Stop");
  assert.ok(t.e.state.atlasRun);
  await t.act("confirmCard", { card });
  await t.e.atlasSettled();
  assert.equal(t.e.state.atlasRun, undefined);
  await t.app.close();
});

test("commit par phrase : même aperçu et mêmes refus que la fenêtre", async () => {
  const t = await start(), dir = path.join(t.base, "projet"), git = (...a: string[]) => execFileSync("git", ["-C", dir, ...a], { encoding: "utf8" });
  const task = t.e.createTask(USER, contract({ agent: { name: "Nova", tool: "simulation" } }));
  t.e.acceptContract(USER, task, 1);
  await t.act("mode", { mode: "auto" });
  await until(() => t.e.state.tasks[task]!.state === "awaiting_approval");
  assert.equal(await t.propose("commit", { task }), null, "pas encore validée");
  await t.act("approve", { task, vu: (await t.act("diff", { task }) as any).vu });
  assert.equal(await t.propose("commit", { task }), null);
  assert.match(t.errors.at(-1)!, /pas dans un dépôt/);
  fs.writeFileSync(path.join(dir, "src/a.txt"), "avant");
  git("init", "-q", "-b", "principal"); git("config", "user.name", "X"); git("config", "user.email", "x@exemple.fr");
  git("add", "src"); git("commit", "-qm", "départ");
  fs.writeFileSync(path.join(dir, "src/a.txt"), "après");
  await t.say("commit", { task, message: "Par phrase" });
  assert.equal(git("log", "-1", "--format=%s").trim(), "Par phrase");
  assert.equal(git("rev-list", "--count", "HEAD").trim(), "2");
  await t.app.close();
});
