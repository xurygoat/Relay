import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { channel } from "node:diagnostics_channel";
import { once } from "node:events";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { openJobs, type Jobs } from "../src/job.ts";
import { USER } from "../src/engine.ts";
import { good, open, ready, sandbox } from "./helpers.ts";

const windows = process.platform === "win32";
const agent = `
  const {spawn} = require("node:child_process");
  process.stdin.once("data", () => {
    const child = spawn(process.execPath, ["-e", "setTimeout(()=>{},20000)"],
      {detached: ${windows}, stdio: "ignore", windowsHide: true});
    child.unref();
    console.log(child.pid);
  });
  setTimeout(()=>{},20000);
  console.log("ready");
`;

async function tree(jobs: Jobs) {
  const start = Date.now();
  const child = spawn(process.execPath, ["-e", agent], { detached: !windows, windowsHide: true });
  try {
    // Laisser Windows finir de créer la console avant de compter les deux processus Node.
    const out = createInterface({ input: child.stdout });
    assert.deepEqual(await once(out, "line", { signal: AbortSignal.timeout(5000) }), ["ready"]);
    const job = await jobs.attach(child.pid!, start);
    const line = once(out, "line", { signal: AbortSignal.timeout(5000) });
    child.stdin.write("start\n");
    const grandchild = Number((await line)[0]);
    assert.ok(grandchild > 0);
    process.kill(grandchild, 0);
    assert.equal(await job.count(), 2);
    return { job, pids: [child.pid!, grandchild] };
  } catch (e) { child.kill(); throw e; }
}

async function gone(pids: number[]) {
  for (const pid of pids) {
    const start = performance.now();
    for (;;) {
      try { process.kill(pid, 0); }
      catch (e: any) { if (e.code === "ESRCH") break; throw e; }
      assert.ok(performance.now() - start < 5000, "Processus encore actif " + pid);
      await delay(20);
    }
  }
}

test("deux groupes indépendants, arrêt du premier puis fermeture de l’aide", async t => {
  const start = performance.now();
  const jobs = await openJobs();
  t.diagnostic("Démarrage de l’aide en " + Math.round(performance.now() - start) + " ms");
  t.after(() => jobs.close());
  const a = await tree(jobs);
  const b = await tree(jobs);
  await Promise.all([a.job.kill(), a.job.kill()]);
  assert.equal(await a.job.count(), 0);
  await gone(a.pids);
  assert.equal(await b.job.count(), 2);
  for (const pid of b.pids) process.kill(pid, 0);
  await jobs.close();
  await gone(b.pids);
});

test("PID inexistant et date incompatible refusés avant start", async t => {
  const jobs = await openJobs();
  t.after(() => jobs.close());
  await assert.rejects(jobs.attach(2147483647), /Groupe de processus/);
  const child = spawn(process.execPath, ["-e", agent], { detached: !windows, windowsHide: true });
  t.after(() => { child.kill(); });
  await delay(windows ? 100 : 1500);
  await assert.rejects(jobs.attach(child.pid!, Date.now()), /date de cr/i);
  const job = await jobs.attach(child.pid!);
  assert.equal(await job.count(), 1);
  await job.kill();
});

test("mort brutale de Relay, l’aide ferme toute la descendance", async () => {
  const code = `
    import { openJobs } from "${new URL("../src/job.ts", import.meta.url).href}";
    import { spawn } from "node:child_process";
    const jobs = await openJobs();
    const child = spawn(process.execPath, ["-e", ${JSON.stringify(agent)}],
      {detached: ${!windows}, windowsHide: true});
    await new Promise(resolve => child.stdout.once("data", resolve));
    const job = await jobs.attach(child.pid);
    child.stdout.once("data", data => console.log(JSON.stringify([child.pid, Number(data)])));
    child.stdin.write("start\\n");
  `;
  const relay = spawn(process.execPath, ["--input-type=module", "-e", code],
    { windowsHide: true, stdio: ["ignore", "pipe", "inherit"] });
  try {
    const out = createInterface({ input: relay.stdout });
    const [line] = await once(out, "line", { signal: AbortSignal.timeout(10000) });
    const pids: number[] = JSON.parse(line);
    for (const pid of pids) process.kill(pid, 0);
    assert.ok(relay.kill("SIGKILL"));
    await gone(pids);
  } finally { if (!relay.killed) relay.kill(); }
});

test("aide tuée, aucune confirmation inventée", { skip: !windows }, async () => {
  const events = channel("child_process");
  let host!: ChildProcess;
  function capture(message: unknown) { host = (message as { process: ChildProcess }).process; }
  events.subscribe(capture);
  const opening = openJobs();
  events.unsubscribe(capture);
  const jobs = await opening;
  try {
    const a = await tree(jobs);
    const exit = once(host, "close");
    assert.ok(host.kill("SIGKILL"));
    await exit;
    await assert.rejects(a.job.count(), /Aide/);
    await assert.rejects(a.job.kill(), /Aide/);
    await assert.rejects(jobs.attach(123), /Aide/);
    await gone(a.pids);
  } finally { await assert.rejects(jobs.close(), /Aide/); }
});

test("délai dépassé pendant le comptage, le groupe se ferme", { skip: !windows }, async t => {
  const jobs = await openJobs();
  t.after(async () => { await assert.rejects(jobs.close(), /Délai dépassé/); });
  const a = await tree(jobs);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const pending = a.job.count();
    t.mock.timers.tick(10001);
    await assert.rejects(pending, /Délai dépassé/);
    await assert.rejects(a.job.kill(), /Délai dépassé/);
  } finally { t.mock.timers.reset(); }
  await gone(a.pids);
});

test("moteur : l'agent travaille dans son groupe, et n'est pas lancé si le groupe est refusé", async () => {
  const jobs = await openJobs();
  try {
    const kills: number[] = [];
    const e = await open(sandbox(), good, false, { attach: async (pid, at) => {
      const job = await jobs.attach(pid, at);
      return { count: job.count, kill: async () => { await job.kill(); kills.push(pid); } };
    } });
    e.setMode(USER, "auto");
    const id = ready(e);
    await e.launch(USER, id);
    await e.settled(id);
    assert.equal(e.state.tasks[id]!.state, "awaiting_approval");
    assert.equal(kills.length, 1);
    await e.close();

    const refused = await open(sandbox(), good, false, { attach: async () => { throw new Error("Refus simulé."); } });
    refused.setMode(USER, "auto");
    const t = ready(refused);
    await refused.launch(USER, t);
    await refused.settled(t);
    assert.equal(refused.state.tasks[t]!.state, "failed");
    assert.match(refused.events.findLast((x) => x.type === "run.ended")!.data.detail, /ne l'a donc pas lancé/);
    assert.equal(Object.keys(refused.state.actions).length, 0);
    await refused.close();

    const lost = await open(sandbox(), good, false, { attach: async () => ({ count: async () => 1, kill: async () => { throw new Error("x"); } }) });
    lost.setMode(USER, "auto");
    const u = ready(lost);
    await lost.launch(USER, u);
    await lost.settled(u);
    assert.equal(lost.state.tasks[u]!.state, "failed", "arrêt non confirmé : résultat non proposé");
    await lost.close();
  } finally { await jobs.close(); }
});

test("un arrêt refusé peut être redemandé", { skip: !windows }, async () => {
  // Copie de src/ dont l'aide refuse le premier arrêt.
  const dir = mkdtempSync(path.join(tmpdir(), "relay-job-"));
  cpSync(path.join(import.meta.dirname, "..", "src"), dir, { recursive: true });
  const file = path.join(dir, "job-host.ps1");
  const script = readFileSync(file, "utf8");
  const marker = "[RelayJob]::Kill($groups[$key])";
  assert.ok(script.includes(marker));
  writeFileSync(file, script.replace(marker, () => "if (-not $script:refus) { $script:refus = $true; throw 'refus' }; " + marker));
  const copy: typeof import("../src/job.ts") = await import(pathToFileURL(path.join(dir, "job.ts")).href);
  const jobs = await copy.openJobs();
  try {
    const { job, pids } = await tree(jobs);
    await assert.rejects(job.kill(), /refus/);
    assert.equal(await job.count(), 2);
    await job.kill();
    assert.equal(await job.count(), 0);
    await gone(pids);
  } finally {
    await jobs.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
