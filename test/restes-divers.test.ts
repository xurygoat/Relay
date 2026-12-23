import assert from "node:assert/strict";
import { ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import type { TestContext } from "node:test";
import type { App } from "../src/app.ts";
import type { CheckLaunch } from "../src/check-runner.ts";
import { checkCopy, checksDir, parseCommand, probeCheckIsolation, tidyChecksDir } from "../src/checks.ts";
import { redact, redactDelta } from "../src/redact.ts";
import { serve } from "../src/server.ts";

function copies(t: TestContext) {
  const root = fs.mkdtempSync(path.join(import.meta.dirname, "restes divers-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const project = path.join(root, "projet"), workspace = path.join(root, "travail");
  fs.mkdirSync(project);
  fs.mkdirSync(workspace);
  return { root, project, workspace, copy: path.join(root, "copie") };
}

function sonde(isolated: boolean): CheckLaunch {
  return (_file, args) => {
    const [inner, , outer, link] = args.slice(4) as [string, string, string, string];
    fs.writeFileSync(inner, "témoin");
    if (!isolated) fs.writeFileSync(outer, "témoin");
    const access = isolated ? "bloqué" : "permis";
    const stdout = new PassThrough();
    const child = Object.assign(new ChildProcess(), { stdout });
    queueMicrotask(() => {
      stdout.end(JSON.stringify({
        inside: "permis", read: access, write: access,
        depsRead: link ? "permis" : null, depsLinkWrite: access, depsRealWrite: access,
        internet: isolated ? "bloqué" : "192.0.2.1",
      }));
      child.emit("close", 0);
    });
    return { child, stop: async () => {} };
  };
}

function probe(copy: string, project: string) {
  let launches = 0;
  let program = "";
  const verdict = probeCheckIsolation(parseCommand("node -v"), copy, "example.net:443",
    new AbortController().signal, sonde(false), () => ({
      version: "sonde simulée", profile: (file) => { program = file; return "profil simulé"; },
      prepareProbe: () => (args) => sonde(true)(process.execPath, args, { cwd: copy, env: {}, shell: false }),
      launch() { launches++; throw new Error("programme appelé"); },
    }), project);
  return { verdict, launches: () => launches, program: () => program };
}

function junctions(t: TestContext, simulated: boolean) {
  if (!simulated) return;
  // Le bac à sable Windows interdit la création de jonctions, même dans la copie jetable.
  const links = new Map<string, string>();
  const lstat = fs.lstatSync;
  const realpath = fs.realpathSync.native;
  const junction = lstat(import.meta.dirname);
  junction.isSymbolicLink = () => true;
  junction.isDirectory = () => false;
  t.mock.method(fs, "symlinkSync", (target: string, dest: string) => links.set(dest, target));
  t.mock.method(fs, "existsSync", (file: string) => links.has(file) || !!lstat(file, { throwIfNoEntry: false }));
  t.mock.method(fs, "lstatSync", (file: string, options: { throwIfNoEntry: false }): fs.Stats | undefined =>
    links.has(file) ? junction : lstat(file, options));
  function resolve(file: string): string {
    for (const [link, target] of links) {
      if (file === link || file.startsWith(link + path.sep)) return resolve(target + file.slice(link.length));
    }
    return realpath(file);
  }
  t.mock.method(fs.realpathSync, "native", resolve);
}

for (const simulated of [true, false]) {
  const mode = simulated ? "jonctions simulées" : "jonctions réelles";
  test("node_modules pointant hors du projet ne permet pas de prouver l’isolation (" + mode + ")", async (t) => {
    const { root, project, workspace, copy } = copies(t);
    const outside = path.join(root, "extérieur", "node_modules");
    fs.mkdirSync(outside, { recursive: true });
    fs.writeFileSync(path.join(outside, "temoin.txt"), "témoin");
    junctions(t, simulated);
    fs.symlinkSync(outside, path.join(project, "node_modules"), "junction");
    checkCopy(workspace, project, copy);
    const verdict = await probe(copy, project).verdict;
    assert.equal(verdict.launch, undefined);
    assert.equal(verdict.needsConsent, true);
    assert.match(verdict.reason, /node_modules.*lien/i);
  });

  test(`un vrai dossier node_modules est accepté mais son remplacement invalide la sonde (${mode})`, async (t) => {
    const { root, project, workspace, copy } = copies(t);
    const deps = path.join(project, "node_modules");
    fs.mkdirSync(deps);
    fs.writeFileSync(path.join(deps, "temoin.txt"), "témoin");
    junctions(t, simulated);
    checkCopy(workspace, project, copy);
    const check = probe(copy, project);
    const { launch, reason } = await check.verdict;
    assert.ok(launch, reason);
    const outside = path.join(root, "extérieur", "node_modules");
    fs.mkdirSync(path.dirname(outside));
    fs.renameSync(deps, outside);
    fs.symlinkSync(outside, deps, "junction");
    assert.throws(() => launch(check.program(), ["-v"], { cwd: copy, env: {}, shell: false }), /node_modules/);
    assert.equal(check.launches(), 0);
  });
}

test("le direct dépasse 20 000 caractères et la reconnexion signale la coupure", async () => {
  const app = { notify(_message: object) {} };
  const server = await serve(app as App, { pickFolder: async () => null, status: async () => ({}) });
  const url = new URL(server.url);
  const abort = new AbortController();
  async function connect() {
    const response = await fetch(new URL("/events", url), {
      headers: { "x-relay-key": url.searchParams.get("cle")! }, signal: abort.signal,
    });
    assert.equal(response.status, 200);
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "";
    return async () => {
      while (!buffer.includes("\n\n")) {
        const part = await reader.read();
        assert.ok(!part.done);
        buffer += part.value;
      }
      const end = buffer.indexOf("\n\n");
      const message = JSON.parse(buffer.slice(6, end));
      buffer = buffer.slice(end + 2);
      return message;
    };
  }
  try {
    const next = await connect();
    const prefix = "a".repeat(19_999);
    assert.deepEqual(await next(), { t: "direct", runs: {} });
    for (const text of [prefix, "bc", " suite"]) app.notify({ t: "delta", run: "R", text });
    app.notify({ t: "change" });
    const reconnect = await connect();
    const snapshot = await reconnect();
    const fragments: string[] = [];
    for (let m = await next(); m.t === "delta"; m = await next()) fragments.push(m.text);
    assert.deepEqual([fragments.join("").slice(19_999), snapshot.runs.R.slice(19_999)], ["bc suite", "b…"]);
    assert.equal(fragments.join("").slice(0, 19_999), prefix);
    assert.equal(snapshot.runs.R.slice(0, 19_999), prefix);
    app.notify({ t: "delta", run: "R", text: "" });
    assert.deepEqual(await reconnect(), { t: "delta", run: "R", text: "" });
    const cleared = await connect();
    assert.deepEqual(await cleared(), { t: "direct", runs: {} });
  } finally {
    abort.abort();
    await server.close();
  }
});

test("un secret avec un point reste masqué en bloc et en direct", () => {
  const secret = "password = abc.def\nconnectionString = config.database;\n";
  const safe = "password = [masqué]\nconnectionString = [masqué]\n";
  const stream = redactDelta();
  assert.deepEqual([redact(secret), Array.from(secret, stream).join("")], [safe, safe]);
});

test("le nettoyage ne retire pas la racine de données d’un autre Relay", { skip: process.platform !== "win32" }, (t) => {
  const data = path.resolve("AppData", "Relay");
  const copies = checksDir(data);
  const remove = t.mock.method(fs, "rmdirSync", () => {});
  assert.equal(path.basename(path.dirname(copies)), ".relay-essais", "un nom réservé aux copies");
  tidyChecksDir(data);
  assert.deepEqual(remove.mock.calls.map(call => call.arguments[0]), [copies, path.dirname(copies)]);
});
