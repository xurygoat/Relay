import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { PassThrough } from "node:stream";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { Application } from "../src/application.ts";
import { lock } from "../src/lock.ts";
import { sandbox } from "./helpers.ts";

/** Joue le rôle de Relay.exe. */
function relay(data: string) {
  const p = spawn(process.execPath, [path.join(import.meta.dirname, "..", "src", "main.ts"), "--application"], { env: { ...process.env, RELAY_DATA: data }, stdio: ["pipe", "pipe", "inherit"] });
  const lines = createInterface({ input: p.stdout })[Symbol.asyncIterator]();
  return { p, exited: once(p, "exit"), next: async () => JSON.parse((await lines.next()).value as string), say: (m: object) => p.stdin.write(JSON.stringify(m) + "\n") };
}

test("Relay.exe : adresse avec clé, second lancement, choix d'un dossier, arrêt propre", async () => {
  const data = path.join(sandbox(), "relay");
  const a = relay(data);
  const ready = await a.next();
  assert.equal(ready.t, "ready");
  const url = new URL(ready.url);
  assert.equal(url.hostname, "127.0.0.1");
  assert.ok(url.searchParams.get("cle")!.length >= 40);

  const b = relay(data);
  assert.deepEqual(await b.next(), { t: "already", page: false });
  assert.deepEqual(await b.exited, [0, null]);
  assert.deepEqual(await a.next(), { t: "show" });

  const picked = fetch(`${url.origin}/api/pick`, { method: "POST", headers: { "x-relay-key": url.searchParams.get("cle")!, origin: url.origin, "content-type": "application/json" }, body: "{}" });
  const ask = await a.next();
  assert.equal(ask.t, "pick");
  a.p.stdin.write("pas du JSON\n");
  a.say({ t: "picked", id: ask.id + 1, dir: "C:\\autre" });
  a.say({ t: "picked", id: ask.id, dir: "C:\\Projets\\été" });
  assert.deepEqual(await (await picked).json(), { dir: "C:\\Projets\\été" });

  a.p.stdin.end(); // fenêtre fermée, ou tuée
  assert.deepEqual(await a.exited, [0, null]);
  const c = relay(data); // le verrou est bien libre
  assert.equal((await c.next()).t, "ready");
  c.p.stdin.end();
  await c.exited;
});

test("Relay.exe : prévient seulement quand le nombre d'agents change, et la fermeture libère un choix en attente", async () => {
  const input = new PassThrough(), output = new PassThrough();
  let closed = 0, n = 0;
  const app = new Application(input, output, () => { closed++; });
  const timer = app.watch(async () => n, 5);
  await sleep(40);
  n = 2;
  await sleep(40);
  n = 0;
  await sleep(40);
  clearInterval(timer);
  const choice = app.pickFolder();
  assert.equal(app.pickFolder(), choice); // une seule fenêtre
  input.end();
  assert.equal(await choice, null);
  assert.equal(closed, 1);
  // Selon la version de Node, read() rend tout d'un coup ou un message à la fois.
  let text = "";
  for (let part; (part = output.read()) !== null;) text += part;
  assert.deepEqual(text.trim().split("\n").map((l: string) => JSON.parse(l)), [{ t: "active", n: 2 }, { t: "active", n: 0 }, { t: "pick", id: 1 }]);
});

test("Relay.exe : dit si le Relay déjà ouvert est dans une page", async () => {
  const data = path.join(sandbox(), "relay");
  fs.mkdirSync(data, { recursive: true });
  let knocks = 0;
  const unlock = await lock(data, () => { knocks++; return "page"; });
  const a = relay(data);
  assert.deepEqual(await a.next(), { t: "already", page: true });
  assert.deepEqual(await a.exited, [0, null]);
  assert.equal(knocks, 1);
  await unlock();
});
