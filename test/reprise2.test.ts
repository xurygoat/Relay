import assert from "node:assert/strict";
import childProcess from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import http from "node:http";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import type { TestContext } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import vm from "node:vm";
import type { Adapter } from "../src/adapter.ts";
import type { App } from "../src/app.ts";
import { runCheck } from "../src/check-runner.ts";
import { launcher, parseCommand } from "../src/checks.ts";
import { Engine, USER } from "../src/engine.ts";
import type { Job } from "../src/job.ts";
import { serve } from "../src/server.ts";
import type { Contract } from "../src/types.ts";

async function until(ready: () => unknown) {
  const deadline = Date.now() + 4000;
  while (!ready()) {
    assert.ok(Date.now() < deadline, "Condition attendue après 4 secondes");
    await wait(10);
  }
}

function directory(t: TestContext) {
  const root = path.resolve(".tmp");
  fs.mkdirSync(root, { recursive: true });
  const dir = fs.mkdtempSync(path.join(root, "reprise2-"));
  assert.equal(path.dirname(dir), root);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function program() {
  const child = Object.assign(new EventEmitter(), {
    pid: 2147483647 as number | undefined, stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
  });
  const close = () => { child.pid = undefined; child.stdout.end(); child.emit("close", 0); };
  return { child: child as unknown as ChildProcess, close };
}

function spawnWith(t: TestContext, start: () => ChildProcess) {
  const spawn = t.mock.method(childProcess, "spawn", start);
  syncBuiltinESMExports();
  t.after(() => { spawn.mock.restore(); syncBuiltinESMExports(); });
}

const adapter: Adapter = {
  command: () => ({ file: process.execPath, args: [] }),
  extra: () => ({}),
  probeProtection: async () => ({ ok: true, detail: "" }),
};
const agent = { name: "Nova", tool: "simulation" };
const contract: Contract = {
  objective: "Modifier le fichier", scope: ["a.txt"], rights: ["write"], criteria: ["Le texte est correct"],
  proofs: [{ kind: "manual", description: "Relire le texte" }], agent,
  verification: "small", dependencies: [], protection: "standard",
};
function engineOptions(t: TestContext) {
  const dir = directory(t), projectDir = path.join(dir, "projet");
  fs.mkdirSync(projectDir);
  return { dataDir: path.join(dir, "relay"), projectDir, adapters: { simulation: adapter } };
}
function ready(e: Engine) {
  const id = e.createTask(USER, contract);
  e.acceptContract(USER, id, 1);
  return id;
}

function loopback(t: TestContext) {
  let receive: (q: unknown, s: unknown) => void;
  const sockets = new Set<() => void>();
  t.mock.method(http, "createServer", (handler: typeof receive) => {
    receive = handler;
    return {
      once() {},
      listen(_port: number, _host: string, done: () => void) { done(); },
      address: () => ({ port: 32100 }),
      close(done: () => void) { done(); },
      closeAllConnections() {},
    };
  });
  const fetch = (url: string, init: { headers: Record<string, string> }) => new Promise<Response>((resolve) => {
    let stream: ReadableStreamDefaultController<Uint8Array>;
    let code = 200, started = false;
    const body = new ReadableStream<Uint8Array>({ start(c) { stream = c; } });
    const response = Object.assign(new EventEmitter(), {
      setHeader() {},
      writeHead(status: number) { code = status; },
      write(text: string) {
        stream.enqueue(new TextEncoder().encode(text));
        if (!started) { started = true; resolve(new Response(body, { status: code })); }
      },
      end(text?: string) {
        if (text) response.write(text);
        stream.close();
        sockets.delete(disconnect);
        response.emit("close");
      },
    });
    const disconnect = () => response.end();
    sockets.add(disconnect);
    receive({ method: "GET", url, headers: { host: "127.0.0.1:32100", ...init.headers } }, response);
  });
  return { fetch, disconnect: () => { for (const close of sockets) close(); } };
}

const extra = { pickFolder: async () => null, status: async () => ({}) };
function browser(fetch: ReturnType<typeof loopback>["fetch"], url: string) {
  const nodes = new Map<string, any>();
  const node = (): any => ({
    hidden: true, textContent: "", dataset: {}, children: [], addEventListener() {}, scrollIntoView() {},
    append(...kids: unknown[]) { this.children.push(...kids); },
    replaceChildren(...kids: unknown[]) { this.children = kids; },
    querySelector() { return node(); }, querySelectorAll() { return []; },
    setAttribute(k: string, v: unknown) { this[k] = v; },
  });
  const get = (id: string) => { if (!nodes.has(id)) nodes.set(id, node()); return nodes.get(id); };
  get("offline").textContent = "Relay est fermé. Double-clique sur relay.cmd pour le rouvrir.";
  const document = {
    body: node(), getElementById: get, createElement: node, querySelector: () => null, addEventListener() {},
    querySelectorAll: (selector: string) => selector === ".live"
      ? get("feed").children.filter((n: any) => n.className?.split(" ").includes("live")).map((n: any) => ({
        remove: () => { get("feed").children = get("feed").children.filter((child: unknown) => child !== n); },
      })) : [],
  };
  const kept = new Map<string, string>();
  const events: { key: string; status: number }[] = [];
  const context = vm.createContext({
    document, URL, TextDecoderStream, encodeURIComponent, setTimeout, clearTimeout,
    location: { href: url }, history: { replaceState() {} },
    sessionStorage: { getItem: (k: string) => kept.get(k), setItem: (k: string, v: string) => kept.set(k, v) },
    localStorage: { getItem: () => "P" },
    fetch: async (p: string, opts: { headers: Record<string, string> }) => {
      const r = await fetch(p, opts);
      if (p === "/events") events.push({ key: opts.headers["x-relay-key"]!, status: r.status });
      return r;
    },
    planUi: () => ({}), panneaux: () => ({ dessiner() {}, reprendre() {} }), changesUi() {}, pointsUi() {},
    commitUi() {}, composer: () => ({ actualiser() {} }), appliquer() {}, monterReglages() {},
  });
  const source = (file: string) => fs.readFileSync(new URL(`../ui/${file}.js`, import.meta.url), "utf8");
  vm.runInContext(source("pont").replace(/^export /gm, ""), context, { filename: "pont.js" });
  // La page et le pont sont évalués dans des portées distinctes, comme dans le navigateur.
  vm.runInContext(`{${source("app").replace(/^import .*\r?\n/gm, "")}\n}`, context, { filename: "app.js" });
  return {
    events, get,
    live: () => get("feed").children.filter((n: any) => n.className === "msg live").map((n: any) => n.children[1]),
  };
}

async function openPage(t: TestContext) {
  const link = loopback(t);
  const app = {
    notify: (_m: object) => {},
    view: async () => ({
      project: "P", projects: [], runs: [{ id: "R", name: "Atlas" }], feed: [], tasks: [], pending: [],
      usage: { launches: 0, workMs: 0 }, cap: { launches: 5, workMs: 0 }, quotas: {},
    }),
  };
  const server = await serve(app as unknown as App, extra);
  let active = server;
  const page = browser(link.fetch, server.url);
  const restart = async () => {
    await active.close();
    active = await serve(app as unknown as App, extra, server.port);
  };
  t.after(async () => {
    if (active === server) await restart();
    await until(() => page.events.some((e) => e.status === 401));
    await active.close();
  });
  await until(() => page.events.length === 1 && page.get("offline").hidden);
  return { app, link, page, restart, key: new URL(server.url).searchParams.get("cle") };
}

test("page : le direct reprend au milieu d'une réponse sans doublon", async (t) => {
  const { app, link, page } = await openPage(t);
  app.notify({ t: "delta", project: "P", run: "R", text: "Première partie. " });
  await until(() => page.live()[0] === "Première partie. ");
  link.disconnect();
  app.notify({ t: "delta", project: "P", run: "R", text: "Pendant la coupure. " });
  await until(() => !page.get("offline").hidden);
  assert.deepEqual(page.live(), ["Première partie. "]);
  await until(() => page.events.length === 2);
  app.notify({ t: "delta", project: "P", run: "R", text: "Dernière partie." });
  await until(() => page.live()[0]?.includes("Dernière partie."));
  assert.deepEqual(page.live(), ["Première partie. Pendant la coupure. Dernière partie."]);
  app.notify({ t: "delta", project: "P", run: "R", text: "" });
  await until(() => page.live().length === 0);
});

test("page : après un 401, elle garde sa clé, ne réessaie plus et demande de rouvrir Relay", async (t) => {
  const { page, restart, key } = await openPage(t);
  await restart();
  await until(() => page.events.some((e) => e.status === 401));
  await wait(1100);
  assert.deepEqual(page.events, [{ key, status: 200 }, { key, status: 401 }]);
  assert.equal(page.get("offline").hidden, false);
  assert.equal(page.get("offline").textContent, "Rouvre Relay avec relay.cmd.");
});

for (const success of [true, false]) test(`agent : arrêt ${success ? "confirmé au deuxième essai" : "non confirmé après deux refus"}`, async (t) => {
  const p = program();
  spawnWith(t, () => p.child);
  let attempts = 0;
  const attach = async () => ({
    kill: async () => {
      // Le premier appel peut échouer alors que l'agent se ferme de lui-même.
      if (++attempts === 1) queueMicrotask(p.close);
      if (attempts === 1 || !success) throw new Error("Arrêt refusé");
    },
  }) as Job;
  const e = await Engine.open({ ...engineOptions(t), attach });
  try {
    const id = ready(e);
    const run = await e.launch(USER, id);
    await e.stop(USER, id);
    assert.equal(attempts, 2);
    assert.equal(e.state.runs[run]?.ended?.outcome, success ? "stopped" : "failed");
    if (!success) assert.match(String(e.events.findLast((ev) => ev.type === "run.ended")?.data.detail), /n'est pas confirmé/);
  } finally { await e.close(); }
});

for (const success of [true, false]) test(`test annulé sans exit : arrêt ${success ? "confirmé au deuxième essai" : "non confirmé après deux refus"}`, async (t) => {
  const p = program();
  spawnWith(t, () => p.child);
  let attempts = 0;
  const start = launcher(async () => ({
    kill: async () => { if (++attempts === 1 || !success) throw new Error("Arrêt refusé"); },
  }) as Job);
  const abort = new AbortController();
  const r = await runCheck(parseCommand("node -v"), {
    workspace: directory(t), signal: abort.signal, disposable: true,
    launch: (...args) => { const p = start(...args); queueMicrotask(() => abort.abort()); return p; },
  });
  assert.equal(attempts, 2);
  assert.equal(r.ok, null);
  assert.equal(r.detail, success ? "Vérification annulée." : "Vérification annulée. Impossible d'arrêter le groupe de processus : Arrêt refusé");
});

test("la fermeture du collègue après réouverture réveille le mode automatique", async (t) => {
  const opt = engineOptions(t);
  const e = await Engine.open(opt);
  const id = ready(e);
  e.setMode(USER, "auto");
  // Journal d'une coupure avec un collègue encore en vie, sans vrai processus à fermer.
  const { record } = e as unknown as { record: (type: string, actor: typeof USER, data: object) => void };
  const runId = "ancien-collegue";
  record.call(e, "run.starting", USER, { runId, taskId: id, agent, role: "reply", contractVersion: 1 });
  record.call(e, "run.spawned", USER, { runId, taskId: id, pid: process.pid });
  await e.close();

  const p = program();
  let started = 0, alive = true;
  spawnWith(t, () => { started++; return p.child; });
  t.mock.method(process, "kill", () => {
    if (!alive) throw Object.assign(new Error("Processus fermé"), { code: "ESRCH" });
    return true;
  });
  const reopened = await Engine.open({
    ...opt, attach: async () => ({ kill: async () => p.close() }) as Job,
    onChecks: () => { void reopened.runReady(); },
  });
  try {
    assert.deepEqual(await reopened.runReady(), []);
    assert.equal(started, 0);
    alive = false;
    await until(() => started === 1);
    assert.equal(reopened.state.tasks[id]?.state, "running");
  } finally { await reopened.close(); }
});
