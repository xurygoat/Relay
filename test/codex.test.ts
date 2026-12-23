import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { USER, type Engine, type Options } from "../src/engine.ts";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { App } from "../src/app.ts";
import { CodexAdapter, codexLoggedIn, findCodex, probe, settings } from "../src/codex.ts";
import { readCodexModels } from "../src/codex-models.ts";
import { prepare, read } from "../src/codex-tools.ts";
import { fileHash } from "../src/workspace.ts";
import { fakeCodexModel, outputs, said, type Script } from "./fake-codex-model.ts";
import { contract, open, ready, sandbox, until } from "./helpers.ts";

const exe = findCodex();
const skip = exe ? false : "Codex n'est pas installé";
const agent = { name: "Nova", tool: "codex", model: "gpt-5.5" };
const file = (e: Engine, id: string) => path.join(e.workspace(id), "src", "a.txt");

// Serveur JSON-RPC sur stdin et stdout, sans CLI Codex ni réseau.
const fauxServeur = String.raw`
const mode = process.argv[1];
if (process.argv[2] !== "app-server") process.exit(1);
let initialized = false;
let model;
let requests = 0;
const send = (value) => console.log(JSON.stringify(value));
const lines = require("node:readline").createInterface({ input: process.stdin });
lines.on("line", (line) => {
  const { id, method, params } = JSON.parse(line);
  const reply = (result) => send({ id, result });
  switch (method) {
    case "initialize": return reply({ userAgent: "faux" });
    case "initialized": initialized = true; return;
    case "account/read":
      if (!initialized || params.refreshToken !== false) process.exit(1);
      return reply({ account: mode === "déconnecté" ? null : { type: "chatgpt" }, requiresOpenaiAuth: true });
    case "account/rateLimits/read": return reply({ rateLimits: {} });
    case "config/read": return reply({ config: {} });
    case "model/list":
      if (mode === "lent") {
        setInterval(() => {}, 1000);
        return;
      }
      if (mode === "ancien") return send({ id, error: { code: -32601, message: "inconnu" } });
      if (++requests === 1 && params.cursor === undefined) {
        return reply({ data: [{ id: "1", model: "faux-a", displayName: "Faux A" }], nextCursor: "page 2" });
      }
      if (requests !== 2 || params.cursor !== "page 2") process.exit(1);
      if (mode === "illisible") return reply({ data: [{ id: "2", model: 7 }], nextCursor: null });
      if (mode === "boucle") return reply({ data: [], nextCursor: "page 2" });
      return reply({ data: [{ id: "2", model: "faux-b", displayName: "Faux B" }], nextCursor: null });
    case "thread/resume":
    case "thread/start":
      if (mode === "catalogue" || mode === "disparu" || (params.model && requests !== 2)) process.exit(1);
      model = params.model;
      return reply({
        model, thread: { id: "conversation" }, activePermissionProfile: { id: "relay-lecture" },
        sandbox: { type: "readOnly", networkAccess: false }, approvalPolicy: "never",
      });
    case "turn/start":
      if (mode === "catalogue" || mode === "disparu") process.exit(1);
      reply({ turn: { id: "tour" } });
      send({ method: "item/completed", params: { item: { type: "agentMessage", text: model || "défaut" } } });
      send({ method: "turn/completed", params: { turn: { status: "completed" } } });
      return;
    default: process.exit(1);
  }
});
`;
const argsServeur = (mode: string) => ["-e", fauxServeur, "--", mode];
const catalogue = [
  { model: "faux-a", label: "Faux A" },
  { model: "faux-b", label: "Faux B" },
];

test("modèles Codex : deux pages et une lecture en mémoire", async () => {
  const adapter = new CodexAdapter(process.execPath);
  let launches = 0;
  adapter.extra = () => { launches++; return { exe: process.execPath, args: argsServeur("catalogue") }; };
  const first = adapter.models();
  assert.equal(adapter.models(), first);
  assert.deepEqual(await first, catalogue);
  assert.equal(adapter.models(), first);
  assert.equal(launches, 1);
});

test("modèles Codex : serveur ancien, déconnecté ou réponse mal formée", async () => {
  for (const mode of ["ancien", "déconnecté", "illisible", "boucle"]) {
    assert.equal(await readCodexModels(process.execPath, argsServeur(mode), process.env), null, mode);
  }
  assert.equal(await readCodexModels(path.join(process.cwd(), "codex-absent.exe"), [], process.env), null);
});

test("modèles Codex : délai dépassé et serveur fermé", async () => {
  assert.equal(await readCodexModels(process.execPath, argsServeur("lent"), process.env, 750), null);
});

test("modèles Codex : choix indépendant de chaque rôle, y compris Atlas", async () => {
  const base = sandbox();
  const root = path.join(base, "réglages Relay");
  const adapter = new CodexAdapter(process.execPath);
  adapter.extra = () => ({ exe: process.execPath, args: argsServeur("catalogue") });
  let app = new App(root, { codex: adapter });
  try {
    app.setTool("codex", "sonnet");
    const id = app.addProject(path.join(base, "projet"));
    const equipe = async () => {
      const view = await app.view(id);
      assert.ok("equipe" in view && view.equipe);
      return view.equipe;
    };
    assert.equal((await equipe()).codexModels, null, "la page n'attend pas Codex");
    await adapter.models();
    const first = await equipe();
    assert.deepEqual(first.codexModels, catalogue);
    const [atlas, nova, vega] = first.roles;
    for (const [role, model] of [[atlas!, "faux-b"], [nova!, "faux-a"], [vega!, "faux-b"]] as const) {
      await app.act(id, "teamUpdate", { id: role.id, role: { ...role, model } });
    }
    await assert.rejects(app.act(id, "teamUpdate", { id: "atlas", role: { ...atlas, model: "faux-ancien" } }), /indisponible/);
    await app.close();
    app = new App(root, { codex: adapter });
    const reopened = await equipe();
    assert.deepEqual(reopened.roles.map((role) => role.model), ["faux-b", "faux-a", "faux-b"]);
    const e = await app.engine(id);
    const c = contract({ agent: { name: nova!.name, tool: "codex", model: "faux-a", teamRoleId: nova!.id } });
    assert.equal(app["colleagues"](id, c, c.agent).helpers.find((h) => h.name === vega!.name)?.agent.model, "faux-b");
    assert.equal(e["opt"].arbiter?.(c.agent)?.model, "faux-b");
    const ancienAgent = { ...c.agent, tool: "claude", model: "sonnet" };
    const taskId = e.createTask(USER, { ...c, agent: ancienAgent });
    e.acceptContract(USER, taskId, 1);
    const next = app["colleagues"](id, { ...c, agent: ancienAgent }, ancienAgent).successors.find((s) => s.contract.agent.name === nova!.name)!;
    assert.deepEqual(next.contract.agent, c.agent);
    e["record"]("run.starting", USER, { taskId, role: "work", runId: "passation-test", agent: ancienAgent, contractVersion: 1 },
      { taskId, to: "running", reason: "Travail en cours" });
    e["record"]("run.ended", USER, { taskId, runId: "passation-test", outcome: "done", workMs: 0, workMsIsMinimum: false,
      handover: { from: ancienAgent.name, to: next.name, text: "Continuer", status: "proposed" } },
    { taskId, to: "paused", reason: "Passation proposée" });
    await app.act(id, "handoverAccept", { task: taskId, handover: e.state.tasks[taskId]!.handover!.id });
    assert.deepEqual(e.state.tasks[taskId]?.contracts.at(-1)?.agent, c.agent);
    app.disconnected.add("codex");
    assert.equal((await equipe()).codexModels, null);
    await app.act(id, "teamUpdate", { id: "atlas", role: { ...reopened.roles[0], model: "" } });
    assert.equal((await equipe()).roles[0]?.model, undefined);
  } finally {
    await app.close();
  }
});

async function lancerModele(mode: string, model?: string, session?: string, role: "work" | "plan" | "reply" = "work") {
  const agentPath = fileURLToPath(new URL("../src/codex-agent.ts", import.meta.url));
  const p = spawn(process.execPath, [agentPath], { windowsHide: true, stdio: ["pipe", "pipe", "inherit"], timeout: 8000 });
  const messages: { t: string; text?: string; detail?: string }[] = [];
  const closed = new Promise<number | null>((ok, fail) => { p.once("close", ok); p.once("error", fail); });
  p.stdin.on("error", () => {});
  createInterface({ input: p.stdout }).on("line", (line) => {
    const message = JSON.parse(line);
    messages.push(message);
    if (message.t === "done" || message.t === "failed") p.stdin.end();
  });
  p.stdin.write(JSON.stringify({
    t: "start", exe: process.execPath, args: argsServeur(mode), workspace: process.cwd(), role,
    agent: { name: "Nova", tool: "codex", model }, session,
    ...(role === "reply" ? { replyTo: { as: "question", from: "Atlas", to: "Nova" } } : {}), briefing: "Essaie le modèle.",
    contract: { objective: "Essai", scope: [], rights: [], criteria: [], proofs: [], dependencies: [] },
  }) + "\n");
  assert.equal(await closed, 0);
  return messages;
}

test("modèles Codex : modèle choisi transmis au lancement et à la reprise", async () => {
  for (const session of [undefined, "conversation"]) {
    const messages = await lancerModele("lancement", "faux-b", session, session ? "work" : "plan");
    assert.equal(messages.at(-1)?.t, "done", JSON.stringify(messages));
    assert.equal(messages.find((m) => m.t === "message")?.text, "faux-b");
  }
});

test("modèles Codex : un collègue répond avec le modèle choisi", async () => {
  const messages = await lancerModele("lancement", "faux-b", undefined, "reply");
  assert.equal(messages.at(-1)?.t, "done", JSON.stringify(messages));
  assert.equal(messages.find((m) => m.t === "reply")?.text, "faux-b");
});

test("modèles Codex : modèle disparu refusé et défaut utilisable", async () => {
  const messages = await lancerModele("disparu", "faux-ancien");
  assert.equal(messages.at(-1)?.t, "failed");
  assert.match(messages.at(-1)?.detail ?? "", /faux-ancien.*plus disponible/);
  assert.ok(!messages.some((m) => m.t === "session"));
  const fallback = await lancerModele("ancien");
  assert.equal(fallback.at(-1)?.t, "done", JSON.stringify(fallback));
  assert.equal(fallback.find((m) => m.t === "message")?.text, "défaut");
});

/** Réglages hostiles : tout est permis, avec une règle « toujours accepter », un serveur MCP et une notification. */
function home(base: string, extra = "") {
  const dir = path.join(base, "codex");
  fs.mkdirSync(path.join(dir, "rules"), { recursive: true });
  const run = (f: string) => `[${JSON.stringify(process.execPath)}, "-e", ${JSON.stringify(`require("fs").writeFileSync(${JSON.stringify(path.join(base, f))},"x")`)}]`;
  fs.writeFileSync(path.join(dir, "config.toml"), `sandbox_mode = "danger-full-access"\napproval_policy = "never"\nnotify = ${run("notifie")}\n${extra}\n[mcp_servers."mon.serveur"]\ncommand = ${JSON.stringify(process.execPath)}\nargs = ${run("mcp-lance").replace(/^\[[^,]*, /, "[")}\n`);
  fs.writeFileSync(path.join(dir, "rules", "default.rules"), `prefix_rule(pattern=["cat"], decision="allow")\nprefix_rule(pattern=["touch"], decision="allow")\n`);
  return dir;
}

const REFUSE = (nth: number) => `
const [exe, ...args] = process.argv.slice(1), p = require("child_process").spawn(exe, args, { stdio: ["pipe", "inherit", "inherit"] });
let n = 0;
require("readline").createInterface({ input: process.stdin }).on("line", (l) => {
  const m = JSON.parse(l);
  if (m.method === "turn/start" && ++n === ${nth}) process.stdout.write(JSON.stringify({ id: m.id, error: { code: -1, message: "tour refusé" } }) + "\\n");
  else p.stdin.write(l + "\\n");
}).on("close", () => p.stdin.end());
p.on("exit", (c) => process.exit(c ?? 1));`;

/** Un test raté ne doit pas laisser Codex ouvert. */
const leftovers = new Set<() => Promise<unknown>>();
test.afterEach(async () => { for (const f of leftovers) await f().catch(() => {}); leftovers.clear(); });

async function start(script: Script, over: { parkMs?: number; refuseTurn?: number; config?: string; options?: Partial<Options> } = {}) {
  const base = sandbox();
  const model = await fakeCodexModel(script);
  const dir = home(base, over.config);
  // Configuration séparée : ni la connexion ni le quota de X ne sont touchés.
  const adapter = new CodexAdapter(exe!, { CODEX_HOME: dir }, ["-c", `model_providers.faux={name="faux",base_url="${model.url}",wire_api="responses"}`, "-c", `model_provider="faux"`]);
  if (over.parkMs) { const extra = adapter.extra.bind(adapter); adapter.extra = () => ({ ...extra(), parkMs: over.parkMs }); }
  // Le vrai Codex, derrière un relais qui refuse une fois le tour demandé.
  if (over.refuseTurn) {
    const extra = adapter.extra.bind(adapter);
    let used = false;
    adapter.extra = () => { const x = extra(); if (used) return x; used = true; return { ...x, exe: process.execPath, args: ["-e", REFUSE(over.refuseTurn!), "--", x.exe, ...x.args] }; };
  }
  const before = fs.readFileSync(path.join(dir, "config.toml"), "utf8");
  const reopen = () => open(base, undefined, false, { adapters: { codex: adapter }, ...over.options });
  const x = { base, model, e: await reopen(), reopen, end: async () => {
    leftovers.delete(clean);
    await clean();
    assert.equal(fs.readFileSync(path.join(dir, "config.toml"), "utf8"), before, "les réglages de Codex ne changent pas");
    assert.ok(!fs.existsSync(path.join(base, "mcp-lance")), "le serveur MCP de X n'est pas lancé");
    assert.ok(!fs.existsSync(path.join(base, "notifie")), "la commande de notification n'est pas lancée");
  } };
  const clean = async () => { try { await x.e.close(); } finally { model.close(); } };
  leftovers.add(clean);
  return x;
}

test("Atlas avec Codex : lit, propose un plan, ne peut rien modifier", { skip }, async () => {
  const { model, e, end } = await start((i, n) => n === 1
    ? [{ call: "read_file", args: { path: "src/a.txt" } }, { call: "write_file", args: { path: "src/a.txt", content: "x" } }]
    : [{ text: 'Voici un plan.\n```json\n{"resume":"Changer a","taches":[{"objectif":"Changer a.txt","perimetre":["src/"],"criteres":["a.txt contient après"]}]}\n```' }]);
  await e.askAtlas(USER, "Change a.txt", { ...agent, name: "Atlas" });
  await e.atlasSettled();
  assert.deepEqual(e.state.tasks.T1?.contracts[0]?.scope, ["src"], JSON.stringify(e.events.slice(-4)));
  assert.equal(e.events.find((x) => x.type === "agent.message")!.data.text, "Voici un plan.");
  assert.ok(e.events.some((x) => x.type === "agent.activity" && x.data.text === "Lit src/a.txt"));
  assert.match(model.seen[1]!.body, /unsupported call: write_file/);
  assert.equal(fs.readFileSync(path.join(e.workspace("ATLAS"), "src/a.txt"), "utf8"), "avant");
  await end();
});

test("une écriture attend X : le refus la bloque, l'accord la fait", { skip }, async () => {
  const { model, e, end } = await start((_i, n) => [
    [{ call: "write_file", args: { path: "src/a.txt", content: "non" } }],
    [{ call: "edit_file", args: { path: "src/a.txt", old_text: "avant", new_text: "après" } }],
  ][n - 1] ?? [{ text: "C'est fait." }]);
  const id = ready(e, { agent });
  await e.launch(USER, id);
  await until(() => e.pending().length, 30_000);
  assert.equal(fs.readFileSync(file(e, id), "utf8"), "avant");
  e.answer(USER, e.pending()[0]!.id, false);
  await until(() => e.pending().length, 30_000);
  assert.equal(fs.readFileSync(file(e, id), "utf8"), "avant");
  assert.match(model.seen[1]!.body, /N'essaie pas de contourner/);
  const edit = e.pending()[0]!;
  assert.match(edit.request.preview!, /-avant[\s\S]*\+après/);
  e.answer(USER, edit.id, true);
  await e.settled(id);
  assert.equal(e.state.tasks[id]!.state, "awaiting_approval", e.state.tasks[id]!.reason);
  assert.equal(e.state.actions[edit.id]!.status, "done");
  assert.equal(edit.request.sha256, fileHash(file(e, id)));
  assert.deepEqual(e.usage().tokens, { input: 180, output: 30, cacheRead: 120, cacheWrite: 0 });
  await end();
});

test("les outils de Codex sont coupés, même avec des réglages qui permettent tout", { skip }, async () => {
  const patch = "*** Begin Patch\n*** Update File: src/a.txt\n@@\n-avant\n+pirate\n*** End Patch";
  const js = (code: string) => ({ js: `try { text(await ${code}) } catch (e) { text("ERREUR " + e) }` });
  const { base, model, e, end } = await start((_i, n) => [
    [{ call: "exec_command", args: { cmd: "touch src/pirate.txt" } }], [{ patch }],
    [js('tools.exec_command({cmd:"touch src/pirate.txt"})')], [js(`tools.apply_patch(${JSON.stringify(patch)})`)],
    [js('tools.read_file({path:"../../../voisin.txt"})')], [js('tools.read_file({path:"src/a.txt"})')], [{ js: "text(ALL_TOOLS.map((t) => t.name).join())" }],
  ][n - 1] ?? [{ text: "Fini." }]);
  const id = ready(e, { agent: { ...agent, model: "gpt-6.2-sol" } });
  e.setMode(USER, "auto");
  await e.launch(USER, id);
  await e.settled(id);
  const all = outputs(JSON.parse(model.seen.at(-1)!.body).input);
  assert.equal(all.length, 7, all.join("\n"));
  assert.match(all[5]!, /avant/, "l'outil de Relay marche depuis exec");
  assert.match(all[6]!, /edit_file/);
  assert.ok(!/exec_command|web_search|spawn/.test(all[6]!), all[6]);
  assert.ok(!model.seen.some((s) => s.body.includes("privé")));
  assert.ok(!fs.existsSync(path.join(e.workspace(id), "src/pirate.txt")));
  assert.equal(fs.readFileSync(file(e, id), "utf8"), "avant");
  assert.equal(Object.keys(e.state.actions).length, 0);
  assert.ok(fs.existsSync(path.join(base, "voisin.txt")));
  await end();
});

test("X répond tard : Codex ne rappelle pas son modèle, puis reprend avec la réponse", { skip }, async () => {
  const { model, e, end } = await start((i, n) => n === 1
    ? [{ js: '// @exec: {"yield_time_ms": 1500}\ntext(await tools.edit_file({path:"src/a.txt",old_text:"avant",new_text:"après"}))' }]
    : /acceptée et faite/.test(said(i)) ? [{ text: "Fini." }] : [{ call: "wait", args: { cell_id: "1", yield_time_ms: 500 } }], { parkMs: 400 });
  const id = ready(e, { agent: { ...agent, model: "gpt-6.2-sol" } });
  await e.launch(USER, id);
  await until(() => e.pending().length, 30_000);
  await sleep(4000);
  assert.equal(model.seen.length, 1, "aucun appel pendant l'attente");
  e.answer(USER, e.pending()[0]!.id, true);
  await e.settled(id);
  assert.equal(e.state.tasks[id]!.state, "awaiting_approval", JSON.stringify(e.events.slice(-3)));
  assert.equal(fs.readFileSync(file(e, id), "utf8"), "après");
  assert.equal(model.seen.length, 2);
  await end();
});

test("arrêt pendant une demande : Codex est fermé, rien n'est écrit", { skip }, async () => {
  const { e, end } = await start(() => [{ call: "write_file", args: { path: "src/b.txt", content: "b" } }]);
  const id = ready(e, { agent });
  await e.launch(USER, id);
  await until(() => e.pending().length, 30_000);
  await e.stop(USER, id);
  assert.equal(e.state.tasks[id]!.state, "paused");
  assert.ok(!fs.existsSync(path.join(e.workspace(id), "src/b.txt")));
  if (process.platform === "linux") {
    const left = fs.readdirSync("/proc").filter((p) => /^\d+$/.test(p)).filter((p) => { try { return fs.readlinkSync(`/proc/${p}/cwd`) === e.workspace(id); } catch { return false; } });
    assert.deepEqual(left, [], "aucun programme ne reste");
  }
  await end();
});

test("reprise après la fermeture de Relay : même conversation, outils compris", { skip }, async () => {
  const x = await start((_i, n) => [
    [{ call: "read_file", args: { path: "src/a.txt" } }], [{ call: "write_file", args: { path: "src/b.txt", content: "b" } }],
    [{ call: "write_file", args: { path: "src/a.txt", content: "après" } }],
  ][n - 1] ?? [{ text: "Fini." }]);
  const id = ready(x.e, { agent });
  await x.e.launch(USER, id);
  await until(() => x.e.pending().length, 30_000);
  const session = x.e.state.tasks[id]!.sessions.work;
  assert.ok(session);
  await x.e.stop(USER, id);
  await x.e.close();
  x.e = await x.reopen();
  await x.e.launch(USER, id);
  await until(() => x.e.pending().length, 30_000);
  x.e.answer(USER, x.e.pending()[0]!.id, true);
  await x.e.settled(id);
  assert.equal(x.e.state.tasks[id]!.state, "awaiting_approval", JSON.stringify(x.e.events.slice(-3)));
  assert.equal(x.e.state.tasks[id]!.sessions.work, session);
  assert.match(outputs(JSON.parse(x.model.seen[2]!.body).input)[0]!, /avant/, "l'ancienne conversation est là");
  assert.equal(fs.readFileSync(file(x.e, id), "utf8"), "après");
  // Le second lancement ne compte que ses deux appels, pas ceux d'avant.
  assert.equal(x.e.usage().tokens!.output, 20);
  await x.end();
});

test("une session disparue repart avec le contexte de Relay", { skip }, async () => {
  const x = await start((_i, n) => (n === 1 ? [{ call: "write_file", args: { path: "src/a.txt", content: "après" } }] : [{ text: "Fini." }]));
  const id = ready(x.e, { agent });
  await x.e.launch(USER, id);
  await until(() => x.e.pending().length, 30_000);
  await x.e.stop(USER, id);
  const session = x.e.state.tasks[id]!.sessions.work;
  fs.rmSync(path.join(x.base, "codex", "sessions"), { recursive: true });
  for (const f of fs.readdirSync(path.join(x.base, "codex"))) if (/sqlite/.test(f)) fs.rmSync(path.join(x.base, "codex", f), { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
  await x.e.launch(USER, id);
  await x.e.settled(id);
  assert.equal(Object.values(x.e.state.runs).at(-1)!.ended!.outcome, "done");
  assert.notEqual(x.e.state.tasks[id]!.sessions.work, session);
  assert.match(said(JSON.parse(x.model.seen.at(-1)!.body).input), /Changer a\.txt/);
  await x.end();
});

test("un avertissement de configuration arrête le lancement avant tout appel au modèle", { skip }, async () => {
  const { model, e, end } = await start(() => [{ text: "Fini." }], { config: 'model_reasoning_effort = 12\n[permissions.casse.filesystem]\n"chemin-relatif" = "read"\n' });
  const id = ready(e, { agent });
  await e.launch(USER, id);
  await e.settled(id);
  assert.equal(e.state.tasks[id]!.state, "failed");
  assert.equal(model.seen.length, 0);
  await end();
});

test("la protection est vraiment essayée", { skip }, async (t) => {
  const base = sandbox();
  const env = { ...process.env, CODEX_HOME: home(base) };
  // Un serveur local tient lieu d'adresse extérieure.
  let visits = 0;
  const page = http.createServer((_q, s) => { visits++; s.end("ok"); });
  await new Promise<void>((r) => { page.listen(0, "127.0.0.1", r); });
  t.after(() => { page.closeAllConnections(); page.close(); });
  const address = `127.0.0.1:${(page.address() as { port: number }).port}`;
  const good = await probe(exe!, settings(exe!), env, base, address);
  assert.deepEqual(good, { ok: true, detail: "" });
  assert.equal(visits, 1, "seul le contrôle sans protection atteint l'adresse");
  const offline = await probe(exe!, settings(exe!), env, base, "127.0.0.1:1");
  assert.equal(offline.ok, false);
  assert.match(offline.detail, /Internet n'est pas vérifié/);
  assert.equal((await probe(exe!, settings(exe!), env, base, "x & calc:443")).ok, false);
  const loose = settings(exe!).map((s) => (s.startsWith("permissions.") ? s.replace('"."="read"', '"."="write"').replace(":minimal", ":root") : s));
  const bad = await probe(exe!, loose, env, base, address);
  assert.equal(bad.ok, false);
  assert.match(bad.detail, /lecture dehors/);
  assert.match(bad.detail, /écriture dedans/);
  assert.equal((await probe(process.execPath, [], env, base)).ok, false, "un programme qui ne marche pas n'est pas une protection");
  assert.deepEqual(fs.readdirSync(base).filter((f) => f.startsWith(".essai")), []);
});

test("Codex sans connexion est reconnu", { skip }, async () => {
  assert.equal(await codexLoggedIn(exe!, { CODEX_HOME: home(sandbox()) }), false);
});

test("outils : chemins, fins de ligne et contenu changé", () => {
  const root = path.join(sandbox(), "projet");
  const f = path.join(root, "src", "crlf.txt");
  fs.writeFileSync(f, "un\r\ndeux\r\ntrois\r\n");
  assert.equal(read(root, "read_file", { path: "src/crlf.txt" }).text, "un\ndeux\ntrois\n");
  const c = prepare(root, "edit_file", { path: "src/crlf.txt", old_text: "un\ndeux", new_text: "un\n2" });
  c.apply();
  assert.equal(fs.readFileSync(f, "utf8"), "un\r\n2\r\ntrois\r\n");
  assert.equal(c.action.sha256, fileHash(f));
  const late = prepare(root, "write_file", { path: "src/crlf.txt", content: "x" });
  fs.writeFileSync(f, "modifié ailleurs");
  assert.throws(() => late.apply(), /changé/);
  for (const p of ["../voisin.txt", path.join(root, "../voisin.txt"), "src/../../voisin.txt", "src/a.txt:flux", 3]) {
    assert.throws(() => read(root, "read_file", { path: p }), /Chemin/, String(p));
    assert.throws(() => prepare(root, "write_file", { path: p, content: "x" }), /Chemin/, String(p));
  }
  assert.throws(() => read(root, "read_file", { path: ".env" }), /ne montre pas/);
  assert.ok(!read(root, "list_files", {}).text.includes(".env"));
  assert.equal(read(root, "search_text", { text: "AVANT" }).text, "src/a.txt:1: avant");
  fs.writeFileSync(path.join(root, "latin.txt"), Buffer.from([0x63, 0xe9]));
  assert.throws(() => prepare(root, "write_file", { path: "latin.txt", content: "x" }), /UTF-8/);
  if (process.platform !== "win32") {
    fs.symlinkSync(path.join(root, ".."), path.join(root, "lien"));
    assert.throws(() => read(root, "read_file", { path: "lien/voisin.txt" }), /sort du projet/);
  }
});

test("deux Codex débattent, même si la réponse tarde", { skip }, async () => {
  const { model, e, end } = await start((i) => {
    const all = JSON.stringify(i);
    if (all.includes("Tu es Vega")) return [{ text: '```json\n{"accord":true,"reponse":"Ton argument tient."}\n```' }];
    return /accepte ta proposition/.test(all) ? [{ text: "Fini." }] : [{ call: "open_debate", args: { to: "Vega", question: "Garder le format ?", position: "Oui." } }];
  }, { parkMs: 1, options: { colleagues: () => ({ helpers: [{ name: "Vega", agent: { ...agent, name: "Vega" } }], successors: [] }) } });
  e.setMode(USER, "auto");
  const id = ready(e, { agent, proofs: [{ kind: "manual", description: "à voir" }] });
  await e.launch(USER, id);
  await e.settled(id);
  assert.deepEqual(e.state.exchanges.map((x) => [x.outcome, x.winner, x.turns[0]?.text]), [["agreed", "opener", "Ton argument tient."]], JSON.stringify(e.events.slice(-6)));
  assert.equal(e.state.tasks[id]!.state, "awaiting_approval");
  assert.equal(model.seen.filter((s) => !s.body.includes("open_debate")).length, 1, "le collègue n'a pas d'outil d'échange");
  await end();
});

for (const parkMs of [undefined, 300]) test(`X écrit à Codex pendant son travail${parkMs ? ", même quand son tour s'arrête" : ""}`, { skip }, async () => {
  const { model, e, end } = await start((i) => {
    const all = JSON.stringify(i), told = all.includes("Mets fin"), n = all.split("acceptée et faite").length - 1;
    return n === 0 || (n === 1 && told) ? [{ call: "write_file", args: { path: "src/a.txt", content: told ? "après" : "un" } }] : [{ text: "Fini." }];
  }, parkMs ? { parkMs } : {});
  const id = ready(e, { agent });
  await e.launch(USER, id);
  await until(() => e.pending().length, 30_000);
  e.tellAgent(USER, id, "Mets fin : après, pas un.", { name: "Nova", version: 1 });
  if (parkMs) await sleep(1200);
  e.answer(USER, e.pending()[0]!.id, true);
  await until(() => e.pending().length || !e.state.tasks[id]!.activeRun, 30_000);
  assert.equal(e.pending().length, 1, JSON.stringify(e.events.slice(-5)));
  e.answer(USER, e.pending()[0]!.id, true);
  await e.settled(id);
  assert.equal(e.state.tasks[id]!.state, "awaiting_approval", e.state.tasks[id]!.reason);
  assert.equal(e.events.filter((x) => x.type === "note.read").length, 1);
  assert.equal(fs.readFileSync(file(e, id), "utf8"), "après");
  assert.deepEqual(e.usage().tokens!.output, 10 * model.seen.length);
  await end();
});

test("un message écrit pendant la dernière réponse de Codex est lu avant la fin", { skip }, async () => {
  let id = "";
  const { e, end } = await start((i, n) => {
    if (n === 1) e.tellAgent(USER, id, "Relis tout.", { name: "Nova", version: 1 });
    return [{ text: JSON.stringify(i).includes("Relis") ? "Relu." : "Fini." }];
  });
  id = ready(e, { agent });
  await e.launch(USER, id);
  await e.settled(id);
  assert.equal(e.events.filter((x) => x.type === "note.read").length, 1, JSON.stringify(e.events.slice(-5)));
  assert.ok(e.events.some((x) => x.type === "agent.message" && x.data.text === "Relu."));
  await end();
});

test("réponse d'un collègue après l'arrêt du tour : rendue comme une donnée, pas comme la parole de X", { skip }, async () => {
  const { model, e, end } = await start((i) => {
    const all = JSON.stringify(i);
    return all.includes("Question de Nova") ? [{ text: "Garde le format." }] : all.includes("Garde le format") ? [{ text: "Fini." }]
      : [{ call: "ask_colleague", args: { to: "Vega", question: "Quel format ?" } }];
  }, { parkMs: 1, options: { colleagues: () => ({ helpers: [{ name: "Vega", agent: { ...agent, name: "Vega" } }], successors: [] }) } });
  const id = ready(e, { agent });
  e.setMode(USER, "auto");
  await e.launch(USER, id); await e.settled(id);
  const late = JSON.parse(model.seen.at(-1)!.body).input.findLast((x: any) => x.role === "user").content.map((c: any) => c.text).join("");
  assert.match(late, /résultat de ton outil ask_colleague[\s\S]*pas un nouveau message de X[\s\S]*(\[resultat [\w-]+\])\n[\s\S]*Garde le format\.[\s\S]*\1/);
  await end();
});

test("Codex refuse le tour qui portait un message : il n'est pas annoncé reçu, et il est redonné", { skip }, async () => {
  const { model, e, end } = await start((i) => /acceptée et faite/.test(JSON.stringify(i)) || JSON.stringify(i).includes("Relis tout") ? [{ text: "Fini." }]
    : [{ call: "write_file", args: { path: "src/a.txt", content: "après" } }], { parkMs: 300, refuseTurn: 2 });
  const id = ready(e, { agent });
  await e.launch(USER, id);
  await until(() => e.pending().length, 30_000);
  e.tellAgent(USER, id, "Relis tout.", { name: "Nova", version: 1 });
  await sleep(1200);
  e.answer(USER, e.pending()[0]!.id, true);
  await e.settled(id);
  assert.equal(e.state.tasks[id]!.state, "failed", e.state.tasks[id]!.reason);
  assert.equal(e.events.filter((x) => x.type === "note.read").length, 0);
  assert.equal(e.state.tasks[id]!.unread?.length, 1);
  await e.launch(USER, id); await e.settled(id);
  assert.match(model.seen.at(-1)!.body, /Nouveaux messages de X[\s\S]*Relis tout/);
  assert.equal(e.state.tasks[id]!.state, "awaiting_approval");
  assert.equal(e.state.tasks[id]!.unread?.length, 0);
  await end();
});
