import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { PassThrough } from "node:stream";
import { test, type TestContext } from "node:test";
import { checkCopy, dropCheckCopy, launcher, parseCommand, probeCheckIsolation, type CheckSandbox } from "../src/checks.ts";
import { runCheck, type CheckLaunch } from "../src/check-runner.ts";
import { PROBE_ADDRESS } from "../src/codex.ts";
import { Engine, USER, type Options } from "../src/engine.ts";
import { history } from "../src/history.ts";
import { openIsolatedLaunch } from "../src/isolated-launch.ts";
import { openJobs } from "../src/job.ts";
import type { Contract } from "../src/types.ts";

const address = "essai.example:1234";
const proof = parseCommand('node "./essai été.cjs"');
type Kind = "témoin" | "sonde" | "standard" | "isolé";

function fixture(t: TestContext) {
  const root = fs.mkdtempSync(path.join(process.cwd(), ".test-isoles-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
  const project = path.join(root, "projet été");
  const data = path.join(root, "données");
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, "essai été.cjs"), "console.log('test lancé');\r\n");
  return { root, project, data };
}

function fake() {
  const calls: { kind: Kind; file: string; dir: string; target?: string }[] = [];
  const stops: Kind[] = [];
  const config = {
    witness: true, network: "bloqué", read: "bloqué", write: "bloqué", version: "codex-cli 0.177.0",
    depsRead: "permis", depsWrite: "bloqué", createOutside: false, isolatedCode: 0,
    hold: undefined as Kind | undefined, address,
  };
  const resolved: string[] = [];
  let onHeld: () => void = () => {};
  const held = new Promise<void>((resolve) => { onHeld = resolve; });
  function start(kind: Kind, file: string, args: string[], dir: string): ReturnType<CheckLaunch> {
    const [inside, secret, outside, link, real, target, port] = args.slice(4) as string[];
    const probe = kind === "sonde" || kind === "témoin";
    calls.push({ kind, file, dir, ...(probe ? { target: target + ":" + port } : {}) });
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() });
    let closed = false;
    const close = (code: number | null) => {
      if (closed) return;
      closed = true;
      child.stdout.end();
      child.stderr.end();
      child.emit("close", code);
    };
    queueMicrotask(() => {
      if (closed) return;
      if (config.hold === kind) { onHeld(); return; }
      if (probe) {
        const control = kind === "témoin";
        assert.ok(fs.statSync(secret!).isFile());
        fs.writeFileSync(inside!, "témoin");
        if (control || config.createOutside) fs.writeFileSync(outside!, "témoin");
        if (link) assert.equal(fs.realpathSync.native(link), real);
        child.stdout.write(JSON.stringify({
          inside: "permis", read: control ? "permis" : config.read, write: control ? "permis" : config.write,
          depsRead: control ? "permis" : config.depsRead, depsLinkWrite: control ? "permis" : config.depsWrite,
          depsRealWrite: control ? "permis" : config.depsWrite,
          internet: control ? config.witness ? "192.0.2.1" : "inconnu" : config.network,
        }) + "\n");
      } else child.stdout.write(kind === "isolé" && config.isolatedCode ? "Connexion refusée\n" : "OK\n");
      close(kind === "isolé" ? config.isolatedCode : 0);
    });
    return { child: child as unknown as ChildProcess, stop: async () => { stops.push(kind); close(null); } };
  }
  const control: CheckLaunch = (file, args, opt) => start(args[1] === "-e" ? "témoin" : "standard", file, args, opt.cwd);
  const open = (): CheckSandbox => ({
    version: config.version,
    profile: (file) => file,
    prepareProbe: (file, dir) => {
      resolved.push(file);
      return (args) => start("sonde", file, args, dir);
    },
    launch: (file, args, opt) => start("isolé", file, args, opt.cwd),
  });
  return { config, open, control, calls, stops, held, resolved, kinds: () => calls.map((call) => call.kind) };
}

async function task(t: TestContext, protection: Contract["protection"] = "standard", deps = false) {
  const { root, project, data } = fixture(t);
  if (deps) {
    fs.mkdirSync(path.join(project, "node_modules", "dépendance"), { recursive: true });
    fs.writeFileSync(path.join(project, "node_modules", "dépendance", "package.json"), "{}");
  }
  const mock = fake();
  const opt: Options = {
    dataDir: data, projectDir: project, adapters: {},
    openCheckSandbox: mock.open, checkLauncher: mock.control, checkAddress: () => mock.config.address,
  };
  const e = await Engine.open(opt);
  let current = e;
  t.after(async () => { await current.close(); });
  const id = e.createTask(USER, {
    objective: "Vérifier le projet", scope: ["essai été.cjs"], rights: ["write"], criteria: ["Le test passe"],
    proofs: [proof], agent: { name: "Simulation", tool: "simulation" }, verification: "normal", dependencies: [], protection,
  });
  e.acceptContract(USER, id, 1);
  fs.mkdirSync(e.workspace(id), { recursive: true });
  fs.copyFileSync(path.join(project, "essai été.cjs"), path.join(e.workspace(id), "essai été.cjs"));
  // Les états de fin de travail sont journalisés sans lancer d’agent dans le bac à sable.
  for (const to of ["running", "to_verify"] as const) {
    e["record"]("task.changed", USER, { taskId: id }, { taskId: id, to, reason: "Fin du travail simulé" });
  }
  const reopen = async () => { await current.close(); return current = await Engine.open(opt); };
  const clean = () => {
    const dir = path.join(data, "essais");
    assert.deepEqual(fs.existsSync(dir) ? fs.readdirSync(dir) : [], []);
  };
  return { e, id, mock, root, project, state: e.state.tasks[id]!, reopen, clean };
}

test("manuel : X déclenche le test, la sonde et le test partagent la copie", async (t) => {
  const { e, id, mock, state, clean } = await task(t);
  await e.runReady();
  assert.deepEqual(mock.kinds(), []);
  e.runChecks(USER, id);
  await e.checksSettled(id);
  assert.deepEqual(mock.kinds(), ["témoin", "sonde", "isolé"]);
  assert.deepEqual(mock.stops, mock.kinds());
  assert.equal(mock.calls[0]!.target, address);
  assert.equal(mock.calls[1]!.target, "192.0.2.1:1234");
  assert.equal(mock.calls[2]!.dir, mock.calls[1]!.dir);
  assert.equal(mock.calls[2]!.file, mock.resolved[0]);
  assert.equal(state.evidence.at(-1)?.ok, true);
  assert.match(state.evidence.at(-1)!.detail, /isolé.*Isolation vérifiée/);
  assert.equal(state.checkIsolation?.address, address);
  clean();
});

test("automatique : lance une preuve acceptée et vérifiée une seule fois", async (t) => {
  const { e, id, mock, state } = await task(t, "isolated");
  e.setMode(USER, "auto");
  await Promise.all([e.runReady(), e.runReady()]);
  await e.checksSettled(id);
  await e.runReady();
  assert.deepEqual(mock.kinds(), ["témoin", "sonde", "isolé"]);
  assert.equal(state.state, "awaiting_approval");
  assert.equal(e.events.find((ev) => ev.type === "check.started")?.actor.kind, "engine");
});

test("automatique sans témoin joignable : attend X, puis conserve la raison dans la preuve et le journal", async (t) => {
  const { e, id, mock, state, reopen, clean } = await task(t);
  mock.config.witness = false;
  e.setMode(USER, "auto");
  await e.runReady();
  await e.checksSettled(id);
  await e.runReady();
  assert.deepEqual(mock.kinds(), ["témoin"]);
  assert.equal(state.evidence.length, 0);
  assert.match(state.checkIsolation!.reason, /n’a pas atteint.*À toi/);
  e.runChecks(USER, id);
  await e.checksSettled(id);
  assert.deepEqual(mock.kinds(), ["témoin", "témoin"], "« Lancer les tests » ne se passe pas de l’isolation sans le dire");
  assert.equal(state.evidence.length, 0);
  e.runChecks(USER, id, e.checksWithoutIsolation(state)[0]!.checkId);
  await e.checksSettled(id);
  assert.deepEqual(mock.kinds(), ["témoin", "témoin", "standard"]);
  assert.match(state.evidence.at(-1)!.detail, /sans isolation.*demandée par X/);
  const after = await reopen();
  assert.deepEqual(after.state.tasks[id]!.checkIsolation, state.checkIsolation);
  assert.ok(history(after.events, {}).rows.some((line) => line.type === "check.isolation" && line.detail.includes(address)));
  clean();
});

test("adresse vide ou invalide : aucun témoin et aucun lancement pour un contrat isolé", async (t) => {
  const { e, id, mock, state, clean } = await task(t, "isolated");
  for (const value of ["", "pas une adresse"]) {
    mock.config.address = value;
    e.runChecks(USER, id);
    await e.checksSettled(id);
    assert.match(state.checkIsolation!.reason, /vide ou invalide.*exige l’isolation/);
  }
  assert.deepEqual(mock.kinds(), []);
  assert.equal(state.evidence.length, 0);
  clean();
});

test("chaque programme et chaque adresse ont leur propre sonde avec la version courante", async (t) => {
  const { project } = fixture(t);
  const mock = fake();
  const first = await probeCheckIsolation(proof, project, address, t.signal, mock.control, mock.open);
  assert.ok(first.launch, first.reason);
  assert.match(first.reason, /0\.177\.0/);
  const other = { ...proof, file: process.execPath };
  assert.throws(() => first.launch!(other.file, other.args, { cwd: project, env: {}, shell: false }), /profil du programme/);
  mock.config.version = "codex-cli 0.178.0";
  const otherAddress = "autre.example:443";
  const second = await probeCheckIsolation(other, project, otherAddress, t.signal, mock.control, mock.open);
  assert.ok(second.launch, second.reason);
  assert.match(second.reason, /0\.178\.0/);
  assert.deepEqual(mock.resolved, [proof.file, process.execPath]);
  assert.deepEqual(mock.calls.filter((call) => call.kind === "témoin").map((call) => call.target), [address, otherAddress]);
});

test("un refus non observé de lecture, d’écriture ou de réseau bloque le lancement automatique", async (t) => {
  for (const change of [{ read: "permis" }, { write: "inconnu" }, { createOutside: true }, { network: "inconnu" }, { network: "192.0.2.1" }]) {
    await t.test(JSON.stringify(change), async (t) => {
      const { e, id, mock, state, clean } = await task(t);
      Object.assign(mock.config, change);
      e.setMode(USER, "auto");
      await e.runReady();
      await e.checksSettled(id);
      assert.deepEqual(mock.kinds(), ["témoin", "sonde"]);
      assert.equal(state.checkIsolation?.level, "bloqué");
      clean();
    });
  }
});

test("node_modules : refuse un résultat sans lecture ou sans refus d’écriture", async (t) => {
  for (const [read, write, level] of [["permis", "bloqué", "isolé"], ["bloqué", "bloqué", "bloqué"], ["permis", "permis", "bloqué"]]) {
    await t.test(`${read}, ${write}`, async (t) => {
      const { project, data } = fixture(t);
      const mock = fake();
      const copy = path.join(data, "copie jetable");
      fs.mkdirSync(data);
      t.after(() => dropCheckCopy(copy));
      fs.mkdirSync(path.join(project, "node_modules", "dépendance"), { recursive: true });
      fs.writeFileSync(path.join(project, "node_modules", "dépendance", "package.json"), "{}");
      mock.config.depsRead = read!;
      mock.config.depsWrite = write!;
      checkCopy(project, project, copy);
      const verdict = await probeCheckIsolation(proof, copy, address, t.signal, mock.control, mock.open, project);
      assert.equal(!!verdict.launch, level === "isolé", verdict.reason);
      if (!verdict.launch) assert.match(verdict.reason, /lecture seule de node_modules/);
      assert.deepEqual(mock.kinds(), ["témoin", "sonde"]);
    });
  }
});

test("la jonction node_modules est vérifiée dans la copie sans modifier sa destination", async (t) => {
  const { e, id, mock, project, state, clean } = await task(t, "isolated", true);
  e.runChecks(USER, id);
  await e.checksSettled(id);
  assert.equal(state.checkIsolation!.level, "isolé", state.checkIsolation!.reason);
  assert.deepEqual(mock.kinds(), ["témoin", "sonde", "isolé"]);
  assert.equal(fs.readFileSync(path.join(project, "node_modules", "dépendance", "package.json"), "utf8"), "{}");
  clean();
});

test("échec isolé : résultat en échec et relance explicite sans isolation pour un contrat standard", async (t) => {
  const { e, id, mock, state } = await task(t);
  mock.config.isolatedCode = 1;
  e.runChecks(USER, id);
  await e.checksSettled(id);
  assert.equal(state.state, "failed");
  assert.equal(state.evidence.at(-1)?.ok, false);
  assert.match(state.evidence.at(-1)!.detail, /Connexion refusée/);
  const [retry] = e.checksWithoutIsolation(state);
  assert.equal(retry!.label, proof.label);
  assert.throws(() => e.runChecks(USER, id, "autre test"), { code: "stale" });
  e.runChecks(USER, id, retry!.checkId);
  await e.checksSettled(id);
  assert.deepEqual(mock.kinds(), ["témoin", "sonde", "isolé", "standard"]);
  assert.match(state.evidence.at(-1)!.detail, /Relance sans isolation demandée/);
  assert.equal(state.state, "awaiting_approval");
});

test("un échec isolé n’autorise pas un contrat isolé à sortir de l’isolation", async (t) => {
  const { e, id, mock, state } = await task(t, "isolated");
  mock.config.isolatedCode = 127;
  e.runChecks(USER, id);
  await e.checksSettled(id);
  assert.equal(state.evidence.at(-1)?.ok, false);
  assert.deepEqual(e.checksWithoutIsolation(state), []);
  assert.throws(() => e.runChecks(USER, id, e.events.findLast((ev) => ev.type === "check.ended")!.data.checkId), { code: "protection" });
  assert.deepEqual(mock.kinds(), ["témoin", "sonde", "isolé"]);
});

test("un test isolé arrêté par X ne propose pas de relance sans isolation", async (t) => {
  const { e, id, mock, state } = await task(t);
  mock.config.hold = "isolé";
  e.runChecks(USER, id);
  await mock.held;
  await e.stopChecks(USER, id);
  await e.checksSettled(id);
  assert.equal(state.evidence.at(-1)?.ok, null);
  assert.deepEqual(e.checksWithoutIsolation(state), []);
});

test("pause, arrêt ou fermeture pendant le témoin ou la sonde ferment le groupe et la copie", async (t) => {
  for (const action of ["pause", "arrêt", "fermeture"]) {
    await t.test(action, async (t) => {
      const { e, id, mock, state, reopen, clean } = await task(t);
      mock.config.hold = action === "pause" ? "témoin" : "sonde";
      e.setMode(USER, "auto");
      await e.runReady();
      await mock.held;
      if (action === "pause") e.setPaused(USER, true);
      else if (action === "arrêt") await e.stopChecks(USER, id);
      const after = action === "fermeture" ? await reopen() : e;
      await after.checksSettled(id);
      if (action === "pause") e.setPaused(USER, false);
      await after.runReady();
      await after.checksSettled(id);
      assert.deepEqual(mock.kinds(), action === "pause" ? ["témoin"] : ["témoin", "sonde"]);
      assert.deepEqual(mock.stops, mock.kinds());
      assert.equal(state.checking, undefined);
      assert.match(after.state.tasks[id]!.checkIsolation!.reason, /arrêtée/);
      clean();
    });
  }
});

test("reprise après une coupure pendant la sonde et lecture des anciens événements", async (t) => {
  const { e, id, mock, root, reopen, clean } = await task(t);
  e["record"]("check.started", USER, { taskId: id, checkId: "ancien", label: proof.label, index: 0, contractVersion: 1 });
  e["record"]("check.ended", USER, { taskId: id, checkId: "ancien", label: proof.label, ok: null, code: null });
  e["record"]("check.isolation", USER, {
    taskId: id, checkId: "coupé", index: 0, contractVersion: 1, label: proof.label, level: "sonde", reason: "En cours", address,
  });
  fs.mkdirSync(path.join(root, "données", "essais", "coupé"), { recursive: true });
  fs.mkdirSync(path.join(root, "données", "essais", ".relay-sonde-restante"));
  e.setMode(USER, "auto");
  const after = await reopen();
  await after.runReady();
  assert.deepEqual(mock.kinds(), []);
  assert.equal(after.state.tasks[id]!.checking, undefined);
  assert.equal(after.state.tasks[id]!.checkIsolation?.address, address);
  assert.match(after.state.tasks[id]!.checkIsolation!.reason, /Relay s’est arrêté/);
  assert.ok(history(after.events, {}).rows.some((line) => line.type === "check.ended"));
  clean();
});

test("MXC réel : sonde puis lancement du même programme", {
  skip: !(process.platform === "win32" && process.env.RELAY_TEST_MXC === "1") && "Activer RELAY_TEST_MXC=1 sous Windows hors du bac à sable.",
}, async (t) => {
  const { project, data } = fixture(t);
  const jobs = await openJobs();
  const copy = path.join(data, "copie jetable");
  const dep = path.join(project, "node_modules", "dépendance");
  try {
    fs.mkdirSync(data);
    fs.mkdirSync(dep, { recursive: true });
    fs.writeFileSync(path.join(dep, "package.json"), "{}");
    // Sans lui, Node remonterait jusqu'au package.json de Relay, qui est hors de la copie.
    fs.writeFileSync(path.join(project, "package.json"), "{}");
    fs.writeFileSync(path.join(dep, "index.js"), "module.exports = 1;");
    checkCopy(project, project, copy);
    const verdict = await probeCheckIsolation(proof, copy, process.env.RELAY_TEST_PROBE_ADDRESS ?? PROBE_ADDRESS, t.signal,
      launcher((pid, at) => jobs.attach(pid, at)), (deps) => openIsolatedLaunch(jobs, data, deps), project);
    assert.ok(verdict.launch, verdict.reason);
    const result = await runCheck(proof, { workspace: copy, launch: verdict.launch, signal: t.signal, disposable: true });
    assert.equal(result.ok, true, result.detail + "\n" + result.output);
    assert.match(result.output, /test lancé/);
    // Les dépendances du projet de X servent au test, qui ne peut ni les changer ni en ajouter.
    const code = `if (require("dépendance") !== 1) process.exit(2);
      for (const f of ["index.js", "neuf.js"]) try { require("fs").writeFileSync("node_modules/dépendance/" + f, "x"); process.exit(3); } catch (e) { if (e.code !== "EPERM" && e.code !== "EACCES") throw e; }`;
    const deps = await runCheck({ ...proof, args: ["-e", code] }, { workspace: copy, launch: verdict.launch, signal: t.signal, disposable: true });
    assert.equal(deps.ok, true, deps.detail + "\n" + deps.output);
    assert.deepEqual(fs.readdirSync(dep).sort(), ["index.js", "package.json"]);
  } finally {
    try { dropCheckCopy(copy); } finally { await jobs.close(); }
  }
});
