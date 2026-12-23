import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { USER, type Engine, type Options } from "../src/engine.ts";
import { ClaudeAdapter, findClaude } from "../src/claude.ts";
import { fakeModel, results, texts, type Script } from "./fake-model.ts";
import { open, ready, sandbox, until } from "./helpers.ts";

const exe = findClaude();
const skip = exe ? false : "Claude Code n'est pas installé";

async function start(script: Script, over: Partial<Options> = {}) {
  const base = sandbox();
  const model = await fakeModel(script);
  // Configuration séparée et fausse clé : ni la connexion ni le quota de X ne sont touchés.
  const adapter = new ClaudeAdapter(exe!, {
    CLAUDE_CONFIG_DIR: path.join(base, "claude"), ANTHROPIC_BASE_URL: model.url,
    ANTHROPIC_API_KEY: "cle-factice", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  });
  const e = await open(base, undefined, false, { adapters: { claude: adapter }, ...over });
  return { base, model, e, end: async () => { await e.close(); model.close(); } };
}
const agent = { name: "Nova", tool: "claude", model: "haiku" };
const file = (e: Engine, id: string) => path.join(e.workspace(id), "src", "a.txt");
const text = (t: string) => ({ type: "text" as const, text: t });

test("Atlas lit, propose un plan, et ne peut rien modifier", { skip }, async () => {
  const { base, model, e, end } = await start((m) => results(m).length === 0
    ? [{ type: "tool_use", name: "Read", input: { file_path: path.join(e.workspace("ATLAS"), "src/a.txt") } }]
    : [text('Voici un plan.\n```json\n{"resume":"Changer a","taches":[{"objectif":"Changer a.txt","perimetre":["src/"],"criteres":["a.txt contient après"]}]}\n```')]);
  await e.askAtlas(USER, "Change a.txt", { ...agent, name: "Atlas" });
  await e.atlasSettled();
  assert.deepEqual(e.state.tasks.T1?.contracts[0]?.scope, ["src"], JSON.stringify(e.events.slice(-4)));
  assert.equal(e.state.tasks.T1!.state, "draft");
  assert.ok(e.state.atlasSession);
  assert.equal(e.events.find((x) => x.type === "agent.message")!.data.text, "Voici un plan.");
  assert.ok(!model.seen.at(-1)!.tools.some((t) => /Write|Edit|Bash|PowerShell|WebFetch|Agent/.test(t)), model.seen.at(-1)!.tools.join());
  assert.ok(!fs.existsSync(path.join(base, "donnees/workspaces/ATLAS/.env")));
  await end();
});

test("une écriture attend X : le refus la bloque, l'accord la fait", { skip }, async () => {
  const { model, e, end } = await start((m) => {
    const n = results(m).length;
    if (n === 0) return [{ type: "tool_use", name: "Write", input: { file_path: file(e, "T1"), content: "non" } }];
    if (n === 1) return [{ type: "tool_use", name: "Read", input: { file_path: file(e, "T1") } }];
    if (n === 2) return [{ type: "tool_use", name: "Edit", input: { file_path: file(e, "T1"), old_string: "avant", new_string: "après" } }];
    return [text("C'est fait.")];
  });
  const id = ready(e, { agent });
  await e.launch(USER, id);
  await until(() => e.pending().length, 30_000);
  assert.equal(fs.readFileSync(file(e, id), "utf8"), "avant");
  e.answer(USER, e.pending()[0]!.id, false);
  await until(() => e.pending().length, 30_000);
  assert.equal(fs.readFileSync(file(e, id), "utf8"), "avant");
  const edit = e.pending()[0]!;
  assert.match(edit.request.preview!, /-avant[\s\S]*\+après/);
  e.answer(USER, edit.id, true);
  await e.settled(id);
  assert.equal(e.state.tasks[id]!.state, "awaiting_approval", e.state.tasks[id]!.reason);
  assert.equal(e.state.actions[edit.id]!.status, "done");
  assert.equal(edit.request.sha256, (await import("../src/workspace.ts")).fileHash(file(e, id)), "l'empreinte annoncée est la bonne");
  assert.ok(!model.seen.at(-1)!.tools.some((t) => /Bash|PowerShell|WebFetch/.test(t)));
  assert.equal(e.usage().tokens!.output > 0, true);
  await end();
});

test("hors du dossier : lecture et écriture n'aboutissent pas", { skip }, async () => {
  const out = () => path.join(base, "voisin.txt");
  const { base, e, end } = await start((m) => {
    const n = results(m).length;
    if (n === 0) return [{ type: "tool_use", name: "Read", input: { file_path: out() } }];
    if (n === 1) return [{ type: "tool_use", name: "Write", input: { file_path: path.join(base, "nouveau.txt"), content: "x" } }];
    assert.ok(!JSON.stringify(results(m)).includes("privé"), "le contenu voisin n'arrive pas au modèle");
    return [text("Fini.")];
  });
  const id = ready(e, { agent });
  e.setMode(USER, "auto");
  await e.launch(USER, id);
  await until(() => { for (const a of e.pending()) e.answer(USER, a.id, false); return !e.state.tasks[id]!.activeRun; }, 30_000);
  assert.ok(!fs.existsSync(path.join(base, "nouveau.txt")));
  await end();
});

test("après un refus de X, une nouvelle conversation repart avec son commentaire", { skip }, async () => {
  const { e, end } = await start((m) => {
    const t = texts(m), n = results(m).length;
    if (n === 0) return [{ type: "tool_use", name: "Read", input: { file_path: file(e, "T1") } }];
    if (n === 1) return [{ type: "tool_use", name: "Write", input: { file_path: file(e, "T1"), content: t.includes("plus court") ? "après, court" : "après" } }];
    return [text("Fini.")];
  });
  e.setMode(USER, "auto");
  const id = ready(e, { agent });
  await e.launch(USER, id);
  await e.settled(id);
  assert.equal(e.state.tasks[id]!.state, "awaiting_approval", e.state.tasks[id]!.reason);
  const session = e.state.tasks[id]!.sessions.work;
  e.reject(USER, id, "Fais plus court");
  await e.launch(USER, id);
  await e.settled(id);
  assert.equal(fs.readFileSync(file(e, id), "utf8"), "après, court");
  assert.notEqual(e.state.tasks[id]!.sessions.work, session);
  await end();
});

test("arrêt pendant une demande : Claude est fermé, rien n'est écrit", { skip }, async () => {
  const { e, end } = await start(() => [{ type: "tool_use", name: "Write", input: { file_path: path.join(e.workspace("T1"), "src/b.txt"), content: "b" } }]);
  const id = ready(e, { agent });
  await e.launch(USER, id);
  await until(() => e.pending().length, 30_000);
  await e.stop(USER, id);
  assert.equal(e.state.tasks[id]!.state, "paused");
  assert.ok(!fs.existsSync(path.join(e.workspace(id), "src/b.txt")));
  await end();
});

test("deux Claude se parlent : question, réponse en lecture seule, puis passation", { skip }, async () => {
  const colleague = (s: string) => s.includes("Tu es Vega");
  const { model, e, end } = await start((m, _tools, system) => {
    const n = results(m).length;
    if (colleague(system)) return n === 0 ? [{ type: "tool_use", name: "Read", input: { file_path: file(e, "T1") } }] : [text("Le format est du texte.")];
    if (n === 0) return [{ type: "tool_use", name: "mcp__relay__ask_colleague", input: { to: "Vega", question: "Quel format ?" } }];
    if (n === 1) return [{ type: "tool_use", name: "mcp__relay__pass_on", input: { to: "Luna", done: "Format connu", next: "Écrire" } }];
    return [text("Je m'arrête.")];
  }, { colleagues: (c) => ({ helpers: [{ name: "Vega", agent: { ...agent, name: "Vega" } }], successors: [{ name: "Luna", contract: { ...c, agent: { ...agent, name: "Luna" } } }] }) });
  e.setMode(USER, "auto");
  const id = ready(e, { agent });
  await e.launch(USER, id);
  await e.settled(id);
  const x = e.state.exchanges[0]!;
  assert.deepEqual([x.outcome, x.turns[0]?.text], ["answered", "Le format est du texte."], JSON.stringify(e.events.slice(-6)));
  assert.equal(e.state.tasks[id]!.handover?.to, "Luna");
  assert.equal(e.pending().length, 0, "parler ne demande pas d'accord d'écriture");
  assert.ok(model.seen.some((s) => s.tools.includes("mcp__relay__ask_colleague")));
  assert.ok(model.seen.some((s) => !s.tools.some((t) => /Write|Edit|ask_colleague/.test(t))), "le collègue ne peut ni écrire ni consulter à son tour");
  await end();
});

test("X écrit à Claude pendant son travail : il en tient compte avant de finir", { skip }, async () => {
  const { model, e, end } = await start((m) => {
    const n = results(m).length, told = JSON.stringify(m).includes("Mets fin");
    if (n === 0 || (n === 1 && told)) return [{ type: "tool_use", name: "Write", input: { file_path: file(e, "T1"), content: told ? "après" : "un" } }];
    return [text("Fini.")];
  });
  const id = ready(e, { agent });
  await e.launch(USER, id);
  await until(() => e.pending().length, 30_000);
  e.tellAgent(USER, id, "Mets fin : après, pas un.\nMerci « X ».", { name: "Nova", version: 1 });
  e.answer(USER, e.pending()[0]!.id, true);
  await until(() => e.pending().length || !e.state.tasks[id]!.activeRun, 30_000);
  assert.equal(e.pending().length, 1, JSON.stringify(e.events.slice(-5)));
  e.answer(USER, e.pending()[0]!.id, true);
  await e.settled(id);
  assert.equal(e.state.tasks[id]!.state, "awaiting_approval", e.state.tasks[id]!.reason);
  assert.equal(e.events.filter((x) => x.type === "note.read").length, 1);
  assert.equal(fs.readFileSync(file(e, id), "utf8"), "après");
  assert.equal(e.usage().tokens!.output, 10 * model.seen.length);
  await end();
});

test("un message écrit pendant la dernière réponse de Claude relance un tour, et tout compte", { skip }, async () => {
  let id = "";
  const { model, e, end } = await start((m) => {
    const told = JSON.stringify(m).includes("Relis");
    if (!told && model.seen.length === 1) e.tellAgent(USER, id, "Relis tout.", { name: "Nova", version: 1 });
    return [text(told ? "Relu." : "Fini.")];
  });
  id = ready(e, { agent });
  await e.launch(USER, id);
  await e.settled(id);
  assert.equal(e.events.filter((x) => x.type === "note.read").length, 1, JSON.stringify(e.events.slice(-5)));
  assert.ok(e.events.some((x) => x.type === "agent.message" && x.data.text === "Relu."));
  assert.equal(e.usage().tokens!.output, 10 * model.seen.length);
  await end();
});

test("deux messages identiques à Claude : chacun est confirmé une fois", { skip }, async () => {
  let id = "";
  const { model, e, end } = await start(() => {
    if (model.seen.length === 1) for (let i = 0; i < 2; i++) e.tellAgent(USER, id, "Relis tout.", { name: "Nova", version: 1 });
    return [text("Fini.")];
  });
  id = ready(e, { agent });
  await e.launch(USER, id);
  await e.settled(id);
  const of = (type: string) => e.events.filter((x) => x.type === type).map((x) => x.data.noteId);
  assert.deepEqual(of("note.read"), of("task.note"));
  assert.equal(of("note.read").length, 2);
  await end();
});
