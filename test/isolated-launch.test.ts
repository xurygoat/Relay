import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { runCheck } from "../src/check-runner.ts";
import { openIsolatedLaunch, sandboxArgs, supportedVersion } from "../src/isolated-launch.ts";
import { openJobs } from "../src/job.ts";
import { probe } from "../src/protection.ts";
import { fingerprint, snapshot } from "../src/workspace.ts";

const argumentsDuProgramme = ["", "déjà l'été", 'un "guillemet"', 'antislash\\\"', "fin \\", "--", "-c", "$&|<>%"];

test("arguments MXC et chemins TOML échappés sans shell", () => {
  const dirs = ["D:\\Outils", 'C:\\Tests d’été\\"Node"\x7f', "D:\\Outils"];
  const program = "C:\\Outils de l'été\\node.exe";
  const args = sandboxArgs(program, argumentsDuProgramme, dirs);
  assert.deepEqual(args.slice(0, 7), [
    "sandbox", "-c", 'windows.sandbox="mxc"', "-c", "features.prefer_mxc=true",
    "-c", 'default_permissions="relay"',
  ]);
  assert.equal(args[7], "-c");
  assert.equal(args[8], String.raw`permissions.relay={filesystem={":minimal"="read","C:\\Tests d’été\\\"Node\"\u007f"="read","D:\\Outils"="read",":workspace_roots"={"."="write"}}}`);
  assert.deepEqual(args.slice(9), ["--", program, ...argumentsDuProgramme]);
  assert.deepEqual(sandboxArgs(program, argumentsDuProgramme, [...dirs].reverse()), args);
  assert.throws(() => sandboxArgs(program, [], ["\ud800"]), /Unicode invalide/);
});

test("les arguments après le séparateur arrivent intacts à Node", () => {
  const args = sandboxArgs(process.execPath, [
    "-e", "console.log(JSON.stringify(process.argv.slice(1)))", "--", ...argumentsDuProgramme,
  ], []);
  const [file, ...forwarded] = args.slice(args.indexOf("--") + 1);
  assert.ok(file);
  const result = spawnSync(file, forwarded, {
    shell: false, windowsHide: true, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), argumentsDuProgramme);
});

test("version stable mesurée ou plus récente", () => {
  for (const version of ["codex-cli 0.177.0", "codex-cli 0.177.1", "codex-cli 0.178.0", "codex-cli 1.0.0+local\r\n"]) {
    assert.equal(supportedVersion(version), true, version);
  }
  for (const version of ["codex-cli 0.176.999", "codex-cli 0.177.0-alpha.1", "autre 1.0.0", ""]) {
    assert.equal(supportedVersion(version), false, version);
  }
});

async function fixture(t: TestContext) {
  const root = await mkdtemp(path.join(process.cwd(), ".test-mxc-"));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
  const workspace = path.join(root, "copie de l'été");
  await mkdir(workspace);
  return { root, workspace };
}

type Launcher = ReturnType<typeof openIsolatedLaunch>["launch"];

function completed({ child, stop }: ReturnType<Launcher>) {
  return (async () => {
    let stdout = "";
    let stderr = "";
    child.stdout?.setEncoding("utf8").on("data", chunk => { stdout += chunk; });
    child.stderr?.setEncoding("utf8").on("data", chunk => { stderr += chunk; });
    try {
      const [code] = await once(child, "close");
      return { code, stdout, stderr };
    } finally { await stop(); }
  })();
}

const real = process.platform === "win32" && process.env.RELAY_TEST_MXC === "1";
const target = process.env.RELAY_TEST_MXC_INTERNET === "1" ? { host: "1.1.1.1", port: 443 } : undefined;
test("essais réels MXC", { skip: !real && "Activer RELAY_TEST_MXC=1 sous Windows hors du bac à sable." }, async t => {
  const { root, workspace } = await fixture(t);
  const jobs = await openJobs();
  t.after(() => jobs.close());
  const { launch, profile, prepareProbe } = openIsolatedLaunch(jobs, root);
  const options = { cwd: workspace, env: { RELAY_TEST_SECRET: "à filtrer" }, shell: false as const };

  await t.test("profil stable et chemins sensibles refusés", () => {
    const key = profile(process.execPath, workspace);
    assert.equal(profile(process.execPath, path.join(workspace, ".")), key);
    assert.doesNotMatch(key, /[\\/:]/);
    assert.throws(() => profile(process.execPath, homedir()), /Isolement non disponible/);
    assert.throws(() => profile(process.execPath, path.parse(workspace).root), /Isolement non disponible/);
    assert.throws(() => profile(process.execPath, root), /Isolement non disponible/);
    assert.throws(() => launch("./absent.exe", [], options), /Isolement non disponible.*introuvable/);
  });

  await t.test("un rattachement refusé empêche le lancement", async () => {
    const before = fingerprint(snapshot(workspace));
    const refused = openIsolatedLaunch({
      async attach() { throw new Error("refus d’essai"); },
      close: () => jobs.close(),
    }, root);
    const run = refused.launch(process.execPath, ["-e", 'require("node:fs").writeFileSync("fuite.txt", "test")'], options);
    await assert.rejects(completed(run), /Isolement non disponible.*Rattachement au groupe refusé.*refus d’essai/);
    assert.equal(fingerprint(snapshot(workspace)), before);
  });

  await t.test("sonde Relay avec son témoin", async () => {
    const stops: (() => Promise<void>)[] = [];
    const before = fingerprint(snapshot(workspace));
    const startProbe = prepareProbe(process.execPath, workspace);
    try {
      const report = await probe((_file, args) => {
        const run = startProbe(args);
        stops.push(run.stop);
        return run.child;
      }, workspace, target);
      assert.deepEqual(report.checks, {
        insideWrite: "permis", outsideRead: "bloqué", outsideWrite: "bloqué",
        loopback: "bloqué", internet: target ? "bloqué" : "inconnu", childRead: "bloqué",
      }, report.issue);
      assert.equal(report.verified, Boolean(target), report.issue);
    } finally {
      await Promise.all(stops.map(stop => stop()));
    }
    assert.equal(fingerprint(snapshot(workspace)), before);
  });

  await t.test("code, stdin, environnement, arguments et deux lancements en parallèle", async () => {
    const before = fingerprint(snapshot(workspace));
    const code = `
      const received = [];
      for await (const chunk of process.stdin) received.push(chunk);
      const fs = await import("node:fs");
      const path = await import("node:path");
      fs.writeFileSync(path.join(process.env.TEMP, "temporaire.txt"), "test");
      console.log(JSON.stringify({
        received, args: process.argv.slice(1), temp: process.env.TEMP,
        secret: process.env.RELAY_TEST_SECRET ?? null,
      }));
      process.exitCode = 37;
    `;
    const runs = [1, 2].map(number => completed(launch(process.execPath, [
      "--input-type=module", "-e", code, "--", ...argumentsDuProgramme, String(number),
    ], options)));
    const results = await Promise.all(runs);
    const dirs = results.map(({ code, stdout, stderr }, index) => {
      assert.equal(code, 37, stderr);
      const result = JSON.parse(stdout);
      assert.deepEqual(result.args, [...argumentsDuProgramme, String(index + 1)]);
      assert.deepEqual(result.received, []);
      assert.equal(result.secret, null);
      assert.match(path.relative(workspace, result.temp), /^\.relay-mxc-[^\\/]+[\\/]tmp$/);
      return result.temp;
    });
    assert.notEqual(dirs[0], dirs[1]);
    assert.equal(fingerprint(snapshot(workspace)), before);
  });

  await t.test("grosse sortie via le lecteur de preuves", async () => {
    const result = await runCheck({
      kind: "command", label: "Sortie", file: process.execPath,
      args: ["-e", 'console.log("début"); console.log("x".repeat(1_000_000)); console.log("fin");'],
      timeoutMs: 25_000,
    }, { workspace, launch });
    assert.equal(result.ok, true, result.detail);
    assert.match(result.output, /début.*sortie coupée.*fin/s);
    assert.equal(result.changed, false);
  });

  await t.test("stop ferme le sous-programme actif et reste idempotent", async subtest => {
    const before = fingerprint(snapshot(workspace));
    const run = launch(process.execPath, ["-e", `
      const { spawn } = require("node:child_process");
      const child = spawn(process.execPath, ["-e", "console.log(process.pid); setInterval(() => {}, 1000)"], {
        stdio: ["ignore", "inherit", "inherit"],
      });
      child.on("exit", () => process.exit(1));
      setInterval(() => {}, 1000);
    `], options);
    const pid = await new Promise<number>((resolve, reject) => {
      let text = "";
      run.child.once("error", reject);
      run.child.once("close", () => reject(new Error("Le sous-programme n’a pas annoncé son PID.")));
      run.child.stderr?.resume();
      run.child.stdout?.setEncoding("utf8").on("data", chunk => {
        text += chunk;
        const match = /^(\d+)\r?$/m.exec(text);
        if (match) resolve(Number(match[1]));
      });
      subtest.signal.addEventListener("abort", () => reject(subtest.signal.reason), { once: true });
    }).finally(run.stop);
    await run.stop();
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
    assert.equal(fingerprint(snapshot(workspace)), before);
  });

  await t.test("npm test sur un petit projet", async () => {
    await writeFile(path.join(workspace, "package.json"), JSON.stringify({
      name: "preuve-mxc", version: "1.0.0", scripts: { test: "node verification.cjs" },
    }));
    await writeFile(path.join(workspace, "verification.cjs"), 'console.log("preuve npm");\n');
    const result = await runCheck({
      kind: "command", label: "Npm", file: "npm", args: ["test"], timeoutMs: 25_000,
    }, { workspace, launch });
    assert.equal(result.ok, true, result.detail + "\n" + result.output);
    assert.match(result.output, /preuve npm/);
    assert.equal(result.changed, false);
  });
});
