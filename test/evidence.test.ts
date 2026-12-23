import assert from "node:assert/strict";
import { ChildProcess, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { runCheck, validateCommand } from "../src/check-runner.ts";
import { evidenceView, needsConsent } from "../src/evidence.ts";
import type { CommandProof, RecordedEvidence } from "../src/evidence.ts";
import type { Contract, Task } from "../src/types.ts";
import { fingerprint, snapshot } from "../src/workspace.ts";

function workspace(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(process.cwd(), "copie vérifiée "));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const script = (file = "test vérifié.cjs"): CommandProof => ({
  kind: "command", file: process.execPath, args: [file], timeoutMs: 10_000, label: "Tests",
});

const launch: Parameters<typeof runCheck>[1]["launch"] = (file, args, options) => {
  const child = spawn(file, args, { ...options, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
  return {
    child,
    stop: () => {
      if (child.pid && child.exitCode === null && child.signalCode === null) child.kill();
      return closed;
    },
  };
};

test("commande structurée, délai borné et chemins sans ambiguïté", () => {
  validateCommand(script());
  validateCommand({ ...script(), file: "./outils accentués/test.exe" });
  validateCommand({ ...script(), file: "npm.cmd", args: ["test"], timeoutMs: 1_800_000 });
  for (const file of ["cmd.exe", "C:\\Windows\\System32\\cmd.exe", "pwsh", "bash", "npm test", "C:test.exe",
    "../test.exe", "\\test.exe", "outils/test.exe", "./nul.exe", "./test.exe:flux", "./test .exe.", '"node"']) {
    assert.throws(() => validateCommand({ ...script(), file }), file);
  }
  for (const timeoutMs of [0, 1.5, undefined, Infinity, 1_800_001]) {
    assert.throws(() => validateCommand({ ...script(), timeoutMs: timeoutMs as number }));
  }
  assert.throws(() => validateCommand({ ...script(), args: ["\0"] }));
});

test("réussite réelle, chemins avec espaces et accents, environnement nettoyé", async (t) => {
  const dir = workspace(t);
  const spec = script();
  fs.writeFileSync(path.join(dir, spec.args[0]!), 'console.log("réussi");');
  let output = "";
  const secret = "RELAY_TEST_PRIVATE_VARIABLE";
  t.after(() => { delete process.env[secret]; });
  process.env[secret] = "secret factice";
  const result = await runCheck(spec, { workspace: dir, launch(file, args, options) {
    assert.equal(options.shell, false);
    assert.equal(options.cwd, dir);
    assert.equal(options.env[secret], undefined);
    return launch(file, args, options);
  }, onOutput: (text) => { output += text; } });
  assert.equal(result.ok, true);
  assert.equal(result.code, 0);
  assert.match(output, /réussi/);
  assert.equal(output, result.output);
  assert.equal(result.before, fingerprint(snapshot(dir)));
  assert.equal(result.before, result.after);
  assert.equal(result.changed, false);
  assert.ok(result.durationMs >= 0);
});

test("échec et programme absent donnent des résultats distincts", async (t) => {
  const dir = workspace(t);
  const spec = script();
  fs.writeFileSync(path.join(dir, spec.args[0]!), 'console.error("échec"); process.exitCode = 7;');
  const failure = await runCheck(spec, { workspace: dir, launch });
  assert.equal(failure.ok, false);
  assert.equal(failure.code, 7);
  assert.match(failure.output, /échec/);
  const missing = await runCheck({ ...spec, file: "./absent.exe" }, { workspace: dir, launch });
  assert.equal(missing.ok, null);
  assert.equal(missing.code, null);
  assert.match(missing.detail, /ENOENT/);
});

test("délai dépassé et annulation arrêtent la commande", async (t) => {
  const dir = workspace(t);
  const spec = script();
  fs.writeFileSync(path.join(dir, spec.args[0]!), "setInterval(() => {}, 1000);");
  const timeout = await runCheck({ ...spec, timeoutMs: 150 }, { workspace: dir, launch });
  assert.equal(timeout.ok, null);
  assert.equal(timeout.code, null);
  assert.match(timeout.detail, /Délai dépassé/);
  const controller = new AbortController();
  const result = await runCheck(spec, { workspace: dir, signal: controller.signal, launch(file, args, options) {
    const running = launch(file, args, options);
    controller.abort();
    return running;
  } });
  assert.equal(result.ok, null);
  assert.match(result.detail, /annulée/);
});

test("l'empreinte finale attend la fin de l'arrêt", async (t) => {
  const dir = workspace(t);
  const file = path.join(dir, "suivi.txt");
  fs.writeFileSync(file, "avant");
  const before = fingerprint(snapshot(dir));
  const child = new ChildProcess();
  queueMicrotask(() => child.emit("close", 0, null));
  const result = await runCheck(script(), { workspace: dir, launch: () => ({
    child,
    async stop() {
      await fs.promises.writeFile(file, "arrêt terminé");
    },
  }) });
  assert.equal(result.before, before);
  assert.equal(result.after, fingerprint(snapshot(dir)));
  assert.equal(result.changed, true);
  assert.equal(result.ok, null);
});

test("l'arrêt ferme aussi le descendant qui écrit après la sortie du programme", async (t) => {
  const dir = workspace(t);
  const child = new ChildProcess();
  const file = path.join(dir, "descendant.txt");
  let writes = 0;
  const result = await runCheck(script(), { workspace: dir, launch: () => {
    let descendant: ReturnType<typeof setInterval> | undefined;
    const firstWrite = new Promise<void>((resolve) => {
      descendant = setInterval(() => {
        fs.appendFileSync(file, "écriture\n");
        writes++;
        resolve();
      }, 5);
    });
    t.after(() => clearInterval(descendant));
    queueMicrotask(() => child.emit("close", 0, null));
    return { child, async stop() {
      await firstWrite;
      clearInterval(descendant);
    } };
  } });
  assert.equal(result.code, 0);
  assert.equal(result.ok, null);
  assert.equal(result.changed, true);
  assert.equal(result.after, fingerprint(snapshot(dir)));
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(writes, 1);
});

test("un arrêt qui échoue rend le code 0 non testé", async (t) => {
  const child = new ChildProcess();
  queueMicrotask(() => child.emit("close", 0, null));
  const result = await runCheck(script(), { workspace: workspace(t), launch: () => ({
    child,
    async stop() { throw new Error("groupe inaccessible"); },
  }) });
  assert.equal(result.code, 0);
  assert.equal(result.ok, null);
  assert.equal(result.changed, false);
  assert.match(result.detail, /Impossible d'arrêter le groupe de processus.*groupe inaccessible/);
});

test("l'annulation appelle une seule fois l'arrêt malgré la fermeture du programme", async (t) => {
  const child = new ChildProcess();
  const controller = new AbortController();
  let stops = 0;
  queueMicrotask(() => controller.abort());
  const result = await runCheck(script(), { workspace: workspace(t), signal: controller.signal, launch: () => ({
    child,
    stop() {
      stops++;
      child.emit("close", 0, null);
    },
  }) });
  assert.equal(stops, 1);
  assert.equal(result.ok, null);
  assert.match(result.detail, /annulée/);
});

test("garde les extrémités d'une grosse sortie et masque les secrets", async (t) => {
  const dir = workspace(t);
  const spec = script();
  fs.writeFileSync(path.join(dir, spec.args[0]!), `
    process.stdout.write("début\\napi_key = sk-");
    process.stdout.write("1234567890123456789012\\n");
    process.stdout.write("-----BEGIN PRIVATE KEY-----\\ncontenu confidentiel\\n-----END PRIVATE KEY-----\\n");
    process.stdout.write(("journal de test ".repeat(30) + "\\n").repeat(3000));
    process.stderr.write("password: exemple-prive\\n");
    process.stdout.write("fin de sortie\\n");
  `);
  const outputs: string[] = [];
  const result = await runCheck(spec, { workspace: dir, launch, onOutput: (text) => outputs.push(text) });
  assert.equal(result.ok, true);
  assert.match(result.output, /^début/);
  assert.match(result.output, /sortie coupée/);
  assert.match(result.output, /fin de sortie/);
  assert.match(result.output, /\[masqué\]/);
  assert.ok(result.output.length < 33_000);
  for (const text of [result.output, ...outputs]) {
    assert.doesNotMatch(text, /1234567890|contenu confidentiel|exemple-prive/);
  }
});

test("garde les extrémités d'une seule ligne énorme", async (t) => {
  const dir = workspace(t);
  const spec = script();
  fs.writeFileSync(path.join(dir, spec.args[0]!), 'console.log("début" + "x".repeat(100_000) + "fin");');
  const result = await runCheck(spec, { workspace: dir, launch });
  assert.equal(result.ok, true);
  assert.match(result.output, /^début/);
  assert.match(result.output, /sortie coupée/);
  assert.match(result.output, /fin\r?\n$/);
  assert.ok(result.output.length < 33_000);
});

test("masque une valeur entre guillemets sur plusieurs lignes", async (t) => {
  const dir = workspace(t);
  const spec = script();
  fs.writeFileSync(path.join(dir, spec.args[0]!), `
    process.stderr.write('password="première ligne sensible\\n');
    process.stderr.write('deuxième ligne sensible"\\n');
    process.stderr.write("fin visible\\n");
  `);
  const result = await runCheck(spec, { workspace: dir, launch });
  assert.equal(result.ok, true);
  assert.doesNotMatch(result.output, /ligne sensible/);
  assert.match(result.output, /password=\[masqué\]/);
  assert.match(result.output, /fin visible/);
});

test("un test qui modifie un fichier ne fournit aucune preuve valide", async (t) => {
  const dir = workspace(t);
  const spec = script();
  fs.writeFileSync(path.join(dir, "suivi.txt"), "avant\r\n");
  fs.writeFileSync(path.join(dir, spec.args[0]!), 'require("node:fs").writeFileSync("suivi.txt", "après");');
  const before = fingerprint(snapshot(dir));
  const result = await runCheck(spec, { workspace: dir, launch });
  assert.equal(result.code, 0);
  assert.equal(result.ok, null);
  assert.equal(result.changed, true);
  assert.equal(result.before, before);
  assert.equal(result.after, fingerprint(snapshot(dir)));
  assert.notEqual(result.before, result.after);
  assert.match(result.detail, /a changé/);
});

test("npm test réel passe par Node et suit le résultat du script", async (t) => {
  const dir = workspace(t);
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ scripts: { test: "node test.cjs" } }));
  fs.writeFileSync(path.join(dir, "test.cjs"), 'console.log("script npm exécuté");');
  const result = await runCheck({ ...script(), file: "npm", args: ["test"] }, { workspace: dir, launch(file, args, options) {
    assert.equal(file, process.execPath);
    assert.equal(path.basename(args[0]!), "npm-cli.js");
    assert.equal(options.shell, false);
    return launch(file, args, options);
  } });
  assert.equal(result.ok, true, result.detail + "\n" + result.output);
  assert.match(result.output, /script npm exécuté/);
});

test("consentement manuel et protection non vérifiée", () => {
  assert.equal(needsConsent("manual", true), true);
  assert.equal(needsConsent("manual", false), true);
  assert.equal(needsConsent("auto", false), true);
  assert.equal(needsConsent("auto", true), false);
});

test("la vue montre chaque preuve, les anciens journaux et les résultats obsolètes", () => {
  const contract: Omit<Contract, "proofs"> & { proofs: (Contract["proofs"][number] | CommandProof)[] } = {
    objective: "Tester", scope: [], rights: [], criteria: [], verification: "normal", dependencies: [],
    protection: "standard", agent: { name: "Agent", tool: "simulé" },
    proofs: [
      script(), { kind: "file_contains", path: "a.txt", text: "ok" },
      { kind: "manual", description: "Vérifier l'écran" },
      { ...script(), label: "Compilation" },
    ],
  };
  const command: RecordedEvidence = {
    proofIndex: 0, at: "2026-12-22T13:15:00.000Z", by: "Relay", kind: "check", ok: true,
    detail: "Commande réussie.", fingerprint: "copie-1", contractVersion: 1,
  };
  const task: Task = {
    id: "T1", state: "to_verify", reason: "", contracts: [contract as Contract], acceptedVersion: 1,
    evidence: [command, { by: "Relay", kind: "check", ok: false, detail: "a.txt contient « ok »",
      fingerprint: "copie-1", contractVersion: 1 }], comments: [], sessions: {}, failures: 0,
  };
  const view = evidenceView(task, "copie-1");
  assert.deepEqual(view.map((proof) => proof.status), ["réussi", "échoué", "non testé", "non testé"]);
  assert.deepEqual(view[0], { ...command, kind: "command", label: "Tests", status: "réussi" });
  assert.equal(view[1]?.at, "non disponible");
  assert.equal(view[2]?.by, "non disponible");
  assert.deepEqual(evidenceView(task, "copie-2").map((proof) => proof.status),
    ["obsolète", "obsolète", "non testé", "non testé"]);
  task.contracts.push({ ...contract, proofs: [contract.proofs[1]!, contract.proofs[0]!] } as Contract);
  task.acceptedVersion = 2;
  const updated = evidenceView(task, "copie-1");
  assert.deepEqual(updated.map((proof) => proof.status), ["obsolète", "obsolète"]);
  assert.equal(updated[1]?.contractVersion, 1);
  const retry: RecordedEvidence = { ...command, proofIndex: 1, contractVersion: 2, ok: null };
  task.evidence.push(retry);
  assert.equal(evidenceView(task, "copie-1")[1]?.status, "non testé");
});
