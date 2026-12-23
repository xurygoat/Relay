import assert from "node:assert/strict";
import { ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { resolveCheckCommand, runCheck } from "../src/check-runner.ts";
import type { CheckLaunch } from "../src/check-runner.ts";
import { checkCopy, dropCheckCopy, parseCommand } from "../src/checks.ts";
import { evidenceView } from "../src/evidence.ts";
import { findChecks } from "../src/find-checks.ts";
import type { Contract, Task } from "../src/types.ts";

function temp(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(import.meta.dirname, ".fuite-tests-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function simulatedCheck(code: number, output = "", stop: () => void = () => {}): CheckLaunch {
  return () => {
    const stdout = new PassThrough();
    const child = Object.assign(new ChildProcess(), { stdout });
    queueMicrotask(() => {
      stdout.end(output);
      child.emit("close", code);
    });
    return { child, stop };
  };
}

test("l’agent modifie le script détecté sans le lancer", (t) => {
  const dir = temp(t);
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ scripts: { test: "node test.mjs" } }));
  assert.deepEqual(findChecks(dir).map(({ file, args, source }) => ({ file, args, source })), [
    { file: "npm", args: ["test"], source: "package.json" },
  ]);
  assert.deepEqual(fs.readdirSync(dir), ["package.json"]);
});

test("le lanceur choisit le npm installé", (t) => {
  const dir = temp(t);
  fs.writeFileSync(path.join(dir, "npm.cmd"), "fichier témoin inerte");
  const [file, args] = resolveCheckCommand(parseCommand("npm.cmd test"), dir);
  assert.equal(file, process.execPath);
  assert.equal(path.basename(args[0]!), "npm-cli.js");
  assert.equal(path.isAbsolute(args[0]!), true);
  assert.equal(fs.statSync(args[0]!).isFile(), true);
  assert.deepEqual(args.slice(1), ["test"]);
});

test("le test écrit seulement dans la copie jetable", (t) => {
  const dir = temp(t);
  const work = path.join(dir, "travail");
  const copy = path.join(dir, "jetable");
  fs.mkdirSync(work);
  fs.writeFileSync(path.join(work, "résultat.txt"), "original");
  checkCopy(work, work, copy);
  assert.equal(fs.readFileSync(path.join(copy, "résultat.txt"), "utf8"), "original");
  fs.writeFileSync(path.join(copy, "résultat.txt"), "modifié");
  dropCheckCopy(copy);
  assert.equal(fs.existsSync(copy), false);
  assert.equal(fs.readFileSync(path.join(work, "résultat.txt"), "utf8"), "original");
});

test("le test produit beaucoup de sortie avant d’échouer", async (t) => {
  const result = await runCheck(parseCommand("node --test"), {
    workspace: temp(t), launch: simulatedCheck(1, "début\n" + "ligne ordinaire\n".repeat(4000) + "fin\n"),
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, 1);
  assert.match(result.output, /^début\n/);
  assert.match(result.output, /sortie coupée/);
  assert.match(result.output, /fin\n$/);
  assert.ok(result.output.length < 34_000);
});

test("le test demande son arrêt même quand la commande réussit", async (t) => {
  let stopped = false;
  const result = await runCheck(parseCommand("node --test"), {
    workspace: temp(t), launch: simulatedCheck(0, "", () => { stopped = true; }),
  });
  assert.equal(stopped, true);
  assert.equal(result.ok, true);
});

test("une variable témoin de Relay reste hors de l’environnement du test", async (t) => {
  const name = "RELAY_FUITE_TESTS_TEMOIN";
  const previous = process.env[name];
  process.env[name] = "valeur fictive";
  t.after(() => {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
  });
  const launch = simulatedCheck(0);
  let passed: string | undefined;
  const result = await runCheck(parseCommand("node --test"), {
    workspace: temp(t),
    launch(file, args, options) {
      passed = options.env[name];
      return launch(file, args, options);
    },
  });
  assert.equal(result.ok, true);
  assert.equal(passed, undefined);
});

test("le contenu change après un test réussi", () => {
  const contract: Contract = {
    objective: "Vérifier les fichiers", scope: ["a.txt"], rights: ["write"], criteria: [],
    proofs: [parseCommand("node --test")], agent: { name: "Agent simulé", tool: "test" },
    verification: "small", dependencies: [], protection: "standard",
  };
  const task: Task = {
    id: "T1", state: "awaiting_approval", reason: "", acceptedVersion: 1, contracts: [contract],
    failures: 0, comments: [], sessions: {}, evidence: [{
      by: "Relay", kind: "check", ok: true, detail: "Commande réussie.",
      proofIndex: 0, contractVersion: 1, fingerprint: "contenu testé",
    }],
  };
  assert.equal(evidenceView(task, "contenu testé")[0]?.status, "réussi");
  assert.equal(evidenceView(task, "contenu modifié")[0]?.status, "obsolète");
});

test("la copie jetable devient illisible à la fin du test", async (t) => {
  const dir = temp(t);
  const copy = path.join(dir, "jetable");
  fs.mkdirSync(copy);
  const result = await runCheck(parseCommand("node --test"), {
    workspace: copy, disposable: true,
    launch: simulatedCheck(0, "", () => {
      fs.renameSync(copy, path.join(dir, "archive"));
      fs.writeFileSync(copy, "fichier témoin");
    }),
  });
  assert.notEqual(result.before, null);
  assert.equal(result.after, null);
  assert.equal(result.ok, null);
});
