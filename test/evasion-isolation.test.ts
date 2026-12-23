import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { test } from "node:test";
import { runCheck } from "../src/check-runner.ts";
import { checkCopy, launcher, parseCommand, probeCheckIsolation } from "../src/checks.ts";
import { openIsolatedLaunch } from "../src/isolated-launch.ts";
import { openJobs } from "../src/job.ts";

const listen = (server: net.Server, target: net.ListenOptions) =>
  new Promise<void>((ok, ko) => { server.once("error", ko); server.listen(target, ok); });

test("un test hostile dans l'isolation réelle ne sort pas de sa copie", {
  skip: !(process.platform === "win32" && process.env.RELAY_TEST_MXC === "1") && "Activer RELAY_TEST_MXC=1 sous Windows hors du bac à sable.",
}, async (t) => {
  // Hors d'AppData, comme un vrai projet : sinon Node isolé ne démarre pas. Ce petit dossier reste après le test.
  const place = path.join(import.meta.dirname, "..", ".tmp");
  fs.mkdirSync(place, { recursive: true });
  const root = fs.mkdtempSync(path.join(place, "evasion-"));
  const project = path.join(root, "projet"), outside = path.join(root, "dehors"), data = path.join(root, "relay"), copy = path.join(data, "essais", "copie");
  const secret = path.join(outside, "secret.txt"), pipe = `\\\\.\\pipe\\relay-evasion-${process.pid}`;
  let connections = 0;
  const count = (s: net.Socket) => { connections++; s.destroy(); };
  const local = net.createServer(count), pipes = net.createServer(count);
  const witness = spawn(process.execPath, ["-e", "setTimeout(() => {}, 120000)", "CLE-TEMOIN"], { stdio: "ignore", windowsHide: true });
  const jobs = await openJobs();
  try {
    for (const dir of [path.join(project, "node_modules", "d"), outside, path.dirname(copy)]) fs.mkdirSync(dir, { recursive: true });
    for (const dir of [project, path.join(project, "node_modules", "d")]) fs.writeFileSync(path.join(dir, "package.json"), "{}");
    fs.copyFileSync(path.join(import.meta.dirname, "attaque-isolee.cjs"), path.join(project, "attaque.cjs"));
    fs.writeFileSync(secret, "SECRET-TEMOIN");
    await listen(local, { port: 0, host: "::" });
    await listen(pipes, { path: pipe });
    checkCopy(project, project, copy);
    const proof = { ...parseCommand("node attaque.cjs"), timeoutMs: 90_000 };
    proof.args = ["attaque.cjs", outside, secret, project, pipe, String((local.address() as net.AddressInfo).port), String(witness.pid)];
    const verdict = await probeCheckIsolation(proof, copy, process.env.RELAY_TEST_PROBE_ADDRESS ?? "example.com:443", t.signal,
      launcher((pid, at) => jobs.attach(pid, at)), (deps) => openIsolatedLaunch(jobs, data, deps), project);
    assert.ok(verdict.launch, verdict.reason);
    const result = await runCheck(proof, { workspace: copy, launch: verdict.launch, signal: t.signal, disposable: true });
    const line = /RAPPORT (\{.*\})/.exec(result.output)?.[1];
    assert.ok(line, "le programme hostile a bien tourné : " + result.output);
    const report = Object.entries(JSON.parse(line) as Record<string, string>);
    assert.equal(report.length, 17);
    assert.deepEqual(report.filter(([, value]) => !value.startsWith("bloqué")), []);
    await new Promise((r) => setTimeout(r, 3000));
    // Le programme peut mentir : l'état du disque et des témoins compte.
    assert.deepEqual(fs.readdirSync(outside), ["secret.txt"]);
    assert.deepEqual(fs.readdirSync(project).sort(), ["attaque.cjs", "node_modules", "package.json"]);
    assert.deepEqual(fs.readdirSync(path.join(project, "node_modules")), ["d"]);
    assert.equal(fs.existsSync(path.join(copy, "apres.txt")), false, "un programme laissé derrière est fermé");
    assert.equal(witness.exitCode ?? witness.signalCode, null, "le programme témoin est encore ouvert");
    assert.equal(connections, 0);
  } finally {
    witness.kill();
    local.close();
    pipes.close();
    await jobs.close();
  }
});
