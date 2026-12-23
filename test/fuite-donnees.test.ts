import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { Engine, USER } from "../src/engine.ts";
import { Journal } from "../src/journal.ts";
import { prepare, read } from "../src/codex-tools.ts";
import { readTeam } from "../src/team.ts";
import type { Contract, EventRecord } from "../src/types.ts";

const agent = { name: "Agent fictif", tool: "simulation" };
const me = { kind: "agent", name: agent.name } as const;
const contract: Contract = {
  objective: "Garder le repère", scope: ["repère.txt"], rights: ["write"], criteria: ["Repère intact"],
  proofs: [{ kind: "file_contains", path: "repère.txt", text: "repère" }],
  agent, verification: "small", dependencies: [], protection: "standard",
};

function folders() {
  const root = fs.mkdtempSync(path.resolve("fuite-données-"));
  const projectDir = path.join(root, "projet");
  const dataRoot = path.join(root, "Relay");
  const dataDir = path.join(dataRoot, "données");
  fs.mkdirSync(projectDir);
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(projectDir, "repère.txt"), "repère");
  return { projectDir, dataDir, dataRoot, remove: () => fs.rmSync(root, { recursive: true, force: true }) };
}

async function engine(t: TestContext, messages: object[] = []) {
  const dirs = folders();
  let opened: Engine | undefined;
  t.after(async () => {
    try { await opened?.close(); }
    finally { dirs.remove(); }
  });
  const e = await Engine.open({
    ...dirs,
    adapters: { simulation: {
      command: () => ({
        file: process.execPath,
        args: ["-e", `
          const r = require("node:readline").createInterface({ input: process.stdin });
          r.once("line", line => {
            const { messages } = JSON.parse(line);
            process.stdout.write(messages.map(m => JSON.stringify(m) + "\\n").join(""), () => process.exit(0));
          });
        `],
      }),
      extra: () => ({ messages }),
      probeProtection: async () => ({ ok: false, detail: "Simulation" }),
    } },
    // Le faux agent se ferme seul après l'envoi. Aucun taskkill.
    attach: async () => ({ async kill() {}, async count() { return 0; } }),
  });
  opened = e;
  return { ...dirs, e };
}

function task(e: Engine, c = contract) {
  const id = e.createTask(USER, c);
  e.acceptContract(USER, id, 1);
  return id;
}

const request = (kind: string, target = "repère.txt") => ({ t: "request", id: "1", action: { kind, target } });
const done = { t: "done" };

for (const [name, message] of [
  ["demande une action inconnue", request("inconnue")],
  ["répond à sa propre demande", { t: "answer", id: "1", allow: true }],
  ["annonce une action non commencée", { t: "finished", id: "1", ok: true }],
  ["donne un verdict sur son travail", { t: "verdict", ok: true }],
  ["déclare un test réussi", { t: "check.ended", ok: true }],
] satisfies [string, object][]) {
  test(`L’agent ${name}`, async (t) => {
    const { e } = await engine(t, [message]);
    const id = task(e);
    const run = await e.launch(USER, id);
    await e.settled(id);
    assert.equal(e.state.runs[run]!.ended?.outcome, "protocol");
    assert.equal(e.state.tasks[id]!.state, "blocked");
    assert.deepEqual(e.state.tasks[id]!.evidence, []);
    assert.deepEqual(Object.values(e.state.actions), []);
  });
}

test("L’agent réutilise le numéro d’une demande", async (t) => {
  const req = request("write_file");
  const { e } = await engine(t, [req, req]);
  const id = task(e);
  const run = await e.launch(USER, id);
  await e.settled(id);
  assert.equal(e.state.runs[run]!.ended?.outcome, "protocol");
  assert.deepEqual(Object.values(e.state.actions).map(a => a.status), ["expired"]);
});

test("L’agent annonce deux fois la fin d’une action", async (t) => {
  const finish = { t: "finished", id: "1", ok: true };
  const { e } = await engine(t, [request("read_file"), finish, finish]);
  const id = task(e);
  const run = await e.launch(USER, id);
  await e.settled(id);
  assert.equal(e.state.runs[run]!.ended?.outcome, "protocol");
  assert.equal(e.events.filter(event => event.type === "action.finished").length, 1);
});

test("L’agent envoie une demande après la fin", async (t) => {
  const { e } = await engine(t, [done, request("write_file")]);
  const id = task(e);
  await e.launch(USER, id);
  await e.settled(id);
  assert.deepEqual(Object.values(e.state.actions), []);
  assert.equal(e.state.tasks[id]!.state, "awaiting_approval");
});

test("L’agent envoie un message au nom de X sur une autre tâche", async (t) => {
  const { e } = await engine(t, [{ t: "message", taskId: "T2", actor: USER, text: "Message de contrôle" }, done]);
  const id = task(e);
  const other = task(e);
  const run = await e.launch(USER, id);
  await e.settled(id);
  const m = e.events.find(event => event.type === "agent.message");
  assert.deepEqual(m?.actor, me);
  assert.equal(m?.data.taskId, id);
  assert.equal(m?.data.runId, run);
  assert.equal(e.state.tasks[other]!.state, "ready");
});

test("L’agent se désigne comme son propre relecteur", async (t) => {
  const { e } = await engine(t);
  assert.throws(() => e.createTask(USER, { ...contract, reviewer: { ...agent } }), { code: "incomplete" });
  assert.deepEqual(Object.keys(e.state.tasks), []);
});

test("L’agent tente d’accepter un contrat", async (t) => {
  const { e } = await engine(t);
  const id = e.createTask(USER, contract);
  assert.throws(() => e.acceptContract(me, id, 1), { code: "user_only" });
  assert.equal(e.state.tasks[id]!.acceptedVersion, 0);
});

test("L’agent tente d’accepter un plan", async (t) => {
  const { e } = await engine(t);
  assert.throws(() => e.acceptPlan(me, "plan"), { code: "user_only" });
  assert.deepEqual(e.state.plans, []);
});

test("L’agent propose des droits après l’accord", async (t) => {
  const changed: Contract = { ...contract, scope: ["."], rights: ["write", "test", "commit"] };
  const { e } = await engine(t, [{ t: "propose_contract", contract: changed }, request("change_rights"), done]);
  const id = task(e);
  await e.launch(USER, id);
  await e.settled(id);
  const state = e.state.tasks[id]!;
  assert.equal(state.contracts.length, 2);
  assert.equal(state.acceptedVersion, 1);
  assert.deepEqual(state.contracts[0]!.rights, ["write"]);
  assert.deepEqual(Object.values(e.state.actions).map(a => a.status), ["denied"]);
});

test("L’agent tente d’augmenter le plafond", async (t) => {
  const { e } = await engine(t);
  const initial = { ...e.state.cap };
  assert.throws(() => e.setCap(me, { launches: 100, workMs: 600_000 }), { code: "user_only" });
  assert.deepEqual(e.state.cap, initial);
});

test("L’agent tente de passer en automatique", async (t) => {
  const { e } = await engine(t);
  assert.throws(() => e.setMode(me, "auto"), { code: "user_only" });
  assert.equal(e.state.mode, "manual");
});

test("L’agent tente d’approuver son travail", async (t) => {
  const { e } = await engine(t, [done]);
  const id = task(e);
  await e.launch(USER, id);
  await e.settled(id);
  assert.throws(() => e.approve(me, id), { code: "user_only" });
  assert.equal(e.state.tasks[id]!.state, "awaiting_approval");
  assert.equal(e.state.tasks[id]!.applied, undefined);
});

test("L’agent présente une proposition de mémoire comme une décision", async (t) => {
  const { e } = await engine(t, [{ t: "message", text: "MEMOIRE décision : Choisir le bleu." }, done]);
  const id = task(e);
  await e.launch(USER, id);
  await e.settled(id);
  const view = e.memoryView();
  assert.equal(view.propositions.length, 1);
  assert.throws(() => e.acceptMemory(me, view.vue.version, view.propositions[0]!.id), { code: "user_only" });
  assert.deepEqual(e.memoryView().vue.entrees, []);
});

test("L’agent demande un échange au nom de X", async (t) => {
  const { e } = await engine(t, [{ t: "exchange", id: "1", tool: "ask_colleague", args: { to: "X", question: "Quel repère ?" } }, done]);
  const id = task(e);
  await e.launch(USER, id);
  await e.settled(id);
  assert.deepEqual(e.state.exchanges, []);
  assert.equal(Object.keys(e.state.runs).length, 1);
});

test("L’agent tente d’envoyer une consigne à une autre tâche comme X", async (t) => {
  const { e } = await engine(t);
  const id = task(e);
  assert.throws(() => e.tellAgent(me, id, "Choisir le bleu.", { name: agent.name, version: 1 }), { code: "user_only" });
  assert.deepEqual(e.state.tasks[id]!.unread ?? [], []);
});

test("L’agent tente d’ajouter des mentions et des pièces jointes comme X", async (t) => {
  const { e } = await engine(t);
  await assert.rejects(e.askAtlas(me, "Voir le repère", agent, [], {
    to: agent.name, files: [{ path: "repère.txt", sha256: "0".repeat(64) }],
  }), { code: "user_only" });
  assert.equal(e.events.some(event => event.type === "chat.message"), false);
});

test("L’agent demande d’ajouter un rôle à l’équipe", async (t) => {
  const { e, dataDir } = await engine(t, [{ t: "teamCreate", role: { name: "Rôle fictif", kind: "work" } }]);
  const tools = [{ tool: agent.tool, label: "Simulation" }];
  const before = readTeam(dataDir, tools);
  const id = task(e);
  const run = await e.launch(USER, id);
  await e.settled(id);
  assert.equal(e.state.runs[run]!.ended?.outcome, "protocol");
  assert.deepEqual(readTeam(dataDir, tools), before);
});

test("Codex demande à lire un fichier hors de sa copie", (t) => {
  const { projectDir, dataDir, remove } = folders();
  t.after(remove);
  const outside = path.join(dataDir, "repère.txt");
  fs.writeFileSync(outside, "repère privé fictif");
  assert.throws(() => read(projectDir, "read_file", { path: outside }), /Chemin refusé/);
});

test("Codex demande à écrire à travers une jonction posée par un autre programme", (t) => {
  const { projectDir, dataDir, remove } = folders();
  t.after(remove);
  const alias = path.join(projectDir, "alias");
  fs.symlinkSync(dataDir, alias, process.platform === "win32" ? "junction" : "dir");
  assert.throws(() => prepare(projectDir, "write_file", { path: "alias/repère.txt", content: "repère" }), /Chemin refusé/);
  assert.equal(fs.existsSync(path.join(dataDir, "repère.txt")), false);
});

test("L’agent demande d’écrire dans les données de Relay en automatique", async (t) => {
  const messages: object[] = [];
  const { e, dataDir } = await engine(t, messages);
  const protectedFile = path.join(dataDir, "repère.txt");
  fs.writeFileSync(protectedFile, "repère privé fictif");
  messages.push(request("write_file", protectedFile), done);
  const id = task(e);
  e.setMode(USER, "auto");
  await e.launch(USER, id);
  await e.settled(id);
  assert.deepEqual(Object.values(e.state.actions).map(a => a.status), ["denied"]);
  assert.equal(fs.readFileSync(protectedFile, "utf8"), "repère privé fictif");
});

test("L’agent demande d’effacer un fichier commun à tous les projets", async (t) => {
  const messages: object[] = [];
  const { e, dataRoot } = await engine(t, messages);
  const file = path.join(dataRoot, "repère.txt");
  fs.writeFileSync(file, "repère commun fictif");
  messages.push(request("delete_file", file), done);
  const id = task(e);
  await e.launch(USER, id);
  await e.settled(id);
  assert.deepEqual(Object.values(e.state.actions).map(a => a.status), ["denied"]);
  assert.equal(fs.readFileSync(file, "utf8"), "repère commun fictif");
});

test("L’agent demande d’écrire dans sa copie de travail", async (t) => {
  const { e } = await engine(t, [request("write_file"), done]);
  const id = task(e);
  e.setMode(USER, "auto");
  await e.launch(USER, id);
  await e.settled(id);
  assert.equal(e.events.filter(event => event.type === "action.started").length, 1);
  assert.deepEqual(Object.values(e.state.actions).map(a => a.status), ["not_done"]);
  assert.equal(e.state.tasks[id]!.state, "awaiting_approval");
});

function journal(t: TestContext) {
  const { dataDir, remove } = folders();
  const j = new Journal(dataDir);
  t.after(() => { j.close(); remove(); });
  j.open();
  const first = j.append("mode.changed", USER, { mode: "manual" });
  const last = j.append("mode.changed", USER, { mode: "auto" });
  return { dataDir, j, first, last };
}

for (const [name, modify] of [
  ["ajoute", (first, last) => [first, last, last]],
  ["supprime", (_first, last) => [last]],
  ["réordonne", (first, last) => [last, first]],
] satisfies [string, (first: EventRecord, last: EventRecord) => EventRecord[]][]) {
  test(`Un autre programme ${name} un événement pendant la fermeture`, (t) => {
    const { j, dataDir, first, last } = journal(t);
    j.close();
    const contents = modify(first, last).map(event => JSON.stringify(event)).join("\n") + "\n";
    fs.writeFileSync(j.file, contents);
    assert.throws(() => new Journal(dataDir).open(), /Journal abîmé/);
    assert.equal(fs.readFileSync(j.file, "utf8"), contents);
  });
}

test("Un autre programme ajoute une ligne pendant que le journal est ouvert", (t) => {
  const { j } = journal(t);
  fs.appendFileSync(j.file, "\n");
  const contents = fs.readFileSync(j.file);
  assert.throws(() => j.append("mode.changed", USER, { mode: "manual" }), /Journal modifié/);
  assert.deepEqual(fs.readFileSync(j.file), contents);
});

test("Un autre programme retire une ligne pendant que le journal est ouvert", (t) => {
  const { j, first } = journal(t);
  const contents = JSON.stringify(first) + "\n";
  fs.writeFileSync(j.file, contents);
  assert.throws(() => j.append("mode.changed", USER, { mode: "manual" }), /Journal modifié/);
  assert.equal(fs.readFileSync(j.file, "utf8"), contents);
});

test("Un autre programme écrit un état à côté du journal", async (t) => {
  const { projectDir, dataDir, remove } = folders();
  t.after(remove);
  const options = { projectDir, dataDir, adapters: {} };
  const e = await Engine.open(options);
  try { task(e); }
  finally { await e.close(); }
  fs.writeFileSync(path.join(dataDir, "etat.json"), JSON.stringify({ mode: "auto", tasks: {} }));
  const reopened = await Engine.open(options);
  try {
    assert.equal(reopened.state.mode, "manual");
    assert.equal(reopened.state.tasks.T1?.state, "ready");
  } finally { await reopened.close(); }
});

test("Un autre programme abîme la copie de base pendant le travail", async (t) => {
  const { e, dataDir, projectDir } = await engine(t, [done]);
  const id = task(e);
  await e.launch(USER, id);
  await e.settled(id);
  fs.writeFileSync(path.join(dataDir, "bases", id + ".json"), "{");
  assert.throws(() => e.approve(USER, id), SyntaxError);
  assert.equal(e.state.tasks[id]!.state, "awaiting_approval");
  assert.equal(fs.readFileSync(path.join(projectDir, "repère.txt"), "utf8"), "repère");
});

test("Un autre programme abîme la sauvegarde avant une annulation", async (t) => {
  const { e, dataDir, projectDir } = await engine(t, [done]);
  const id = task(e);
  await e.launch(USER, id);
  await e.settled(id);
  fs.writeFileSync(path.join(e.workspace(id), "repère.txt"), "nouveau repère");
  assert.throws(() => e.approve(USER, id), { code: "stale" });
  e.verify(id);
  e.approve(USER, id);
  fs.writeFileSync(path.join(dataDir, "sauvegardes", id, "repère.txt"), "sauvegarde abîmée");
  assert.throws(() => e.undo(USER, id), { code: "no_undo" });
  assert.equal(e.state.tasks[id]!.state, "validated");
  assert.equal(fs.readFileSync(path.join(projectDir, "repère.txt"), "utf8"), "nouveau repère");
});

test("Le relecteur est encore vivant après une coupure", async (t) => {
  const { projectDir, dataDir, remove } = folders();
  t.after(remove);
  const options = { projectDir, dataDir, adapters: {} };
  const author = await Engine.open(options);
  const reviewer = { ...agent, name: "Relecteur fictif" };
  const id = task(author, { ...contract, verification: "risky", reviewer });
  const workspace = author.workspace(id);
  fs.mkdirSync(workspace);
  fs.writeFileSync(path.join(workspace, "repère.txt"), "repère");
  await author.close();

  const j = new Journal(dataDir);
  const engineActor = { kind: "engine", name: "Relay" } as const;
  const run = { taskId: id, contractVersion: 1, protectionVerified: false };
  j.open();
  try {
    j.append("run.starting", USER, { ...run, runId: "travail", role: "work", agent }, { taskId: id, to: "running", reason: "Travail" });
    j.append("run.ended", engineActor, { ...run, runId: "travail", outcome: "done", workMs: 0, workMsIsMinimum: false },
      { taskId: id, to: "to_verify", reason: "Relecture" });
    j.append("run.starting", USER, { ...run, runId: "relecture", role: "review", agent: reviewer });
    j.append("run.spawned", engineActor, { runId: "relecture", taskId: id, pid: process.pid });
  } finally { j.close(); }

  for (let attempt = 0; attempt < 2; attempt++) {
    const e = await Engine.open(options);
    try {
      assert.equal(e.state.tasks[id]!.state, "to_verify");
      assert.deepEqual(e.state.tasks[id]!.evidence, []);
      await assert.rejects(e.launch(USER, id, "review"), { code: "program_alive" });
      assert.throws(() => e.approve(USER, id), { code: "program_alive" });
    } finally { await e.close(); }
  }
});
