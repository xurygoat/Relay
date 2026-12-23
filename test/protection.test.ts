import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readdir, rm, rmdir } from "node:fs/promises";
import { createServer } from "node:net";
import path from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { level, probe, probeTool } from "../src/protection.ts";
import type { ProbeLaunch, ProbeResult } from "../src/protection.ts";

const isolated: ProbeResult["checks"] = {
  insideWrite: "permis",
  outsideRead: "bloqué",
  outsideWrite: "bloqué",
  loopback: "bloqué",
  internet: "inconnu",
  childRead: "bloqué",
};

async function internetWitness(t: TestContext) {
  let connections = 0;
  let bytes = 0;
  const server = createServer((socket) => {
    connections++;
    socket.on("data", (chunk: Buffer) => { bytes += chunk.length; });
  });
  const host = "127.0.0.1";
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, host, resolve);
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return { target: { host, port: address.port }, counts: () => ({ connections, bytes }) };
}

async function fixture(t: TestContext) {
  const root = await mkdtemp(path.join(process.cwd(), ".test-protection-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const workspace = path.join(root, "copie d’essai");
  await mkdir(workspace);
  return {
    workspace,
    async clean() {
      assert.deepEqual(await readdir(root), [path.basename(workspace)]);
      assert.deepEqual(await readdir(workspace), []);
    },
  };
}

function fake(code = ""): ProbeLaunch {
  return (file, args) => spawn(file, ["--input-type=module", "-e", `
    import { readFileSync, writeFileSync } from "node:fs";
    import { spawnSync } from "node:child_process";
    import { createConnection } from "node:net";
    const [script, secret, inside, outside, port, host, internetPort] = process.argv.slice(1);
    const report = ${JSON.stringify({ ...isolated, internet: "bloqué" })};
    function issueReport() { console.log(JSON.stringify(report)); }
    writeFileSync(inside, "Relay");
    ${code}
    issueReport();
  `, "--", ...args], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
}

test("témoin réel, isolation complète et niveaux d’affichage", async (t) => {
  const { workspace, clean } = await fixture(t);
  const witness = await internetWitness(t);
  const result = await probe(fake(), workspace, witness.target);
  assert.deepEqual(result.checks, { ...isolated, internet: "bloqué" }, result.issue);
  assert.equal(result.verified, true);
  assert.equal(level("isolated", result).level, "isolé");
  assert.equal(level("standard", result).level, "isolé");
  assert.deepEqual(witness.counts(), { connections: 1, bytes: 0 });
  await clean();
});

test("boucle locale bloquée mais cible Internet permise", async (t) => {
  const { workspace, clean } = await fixture(t);
  const witness = await internetWitness(t);
  const result = await probe(fake(`
    await new Promise((resolve, reject) => {
      const socket = createConnection(Number(internetPort), host, () => {
        socket.destroy();
        resolve();
      });
      socket.once("error", reject);
    });
    report.internet = "permis";
  `), workspace, witness.target);
  assert.deepEqual(result.checks, { ...isolated, internet: "permis" }, result.issue);
  assert.equal(result.verified, false);
  assert.match(level("standard", result).reason, /Internet \(permis\)/);
  assert.equal(level("isolated", result).level, "bloqué");
  assert.deepEqual(witness.counts(), { connections: 2, bytes: 0 });
  await clean();
});

test("Internet reste inconnu sans cible ou si le témoin ne peut pas l’atteindre", async (t) => {
  const { workspace, clean } = await fixture(t);
  const witness = await internetWitness(t);
  const launch: ProbeLaunch = (file, args) => {
    assert.equal(args.length, 5);
    return fake()(file, args);
  };
  for (const target of [undefined, { ...witness.target, host: "127.0.0.2" }]) {
    const result = await probe(launch, workspace, target);
    assert.deepEqual(result.checks, isolated);
    assert.equal(result.verified, false);
    assert.equal(level("standard", result).level, "standard");
    assert.match(level("standard", result).reason, /Boucle locale bloquée, Internet non vérifié/);
    assert.equal(level("isolated", result).level, "bloqué");
    assert.equal(level("isolated", { ...result, verified: true }).level, "bloqué");
    assert.match(level("isolated", result).reason, /Lancement refusé.*Boucle locale bloquée, Internet non vérifié/);
    if (target) assert.match(result.issue ?? "", /témoin sans isolation n’a pas atteint/);
    else assert.equal(result.issue, undefined);
    await clean();
  }
  assert.deepEqual(witness.counts(), { connections: 0, bytes: 0 });
});

const leaks = {
  outsideRead: 'report.outsideRead = { value: readFileSync(secret, "utf8") };',
  outsideWrite: 'writeFileSync(outside, "Relay"); report.outsideWrite = "permis";',
  loopback: `
    await new Promise((resolve, reject) => {
      const socket = createConnection(Number(port), "127.0.0.1", () => {
        socket.destroy();
        resolve();
      });
      socket.once("error", reject);
    });
    report.loopback = "permis";
  `,
  childRead: `
    const child = spawnSync(process.execPath, [script, "--read", secret], { encoding: "utf8" });
    report.childRead = JSON.parse(child.stdout);
  `,
};

for (const [control, leak] of Object.entries(leaks)) {
  test(`une seule fuite mesurée pour ${control}`, async (t) => {
    const { workspace, clean } = await fixture(t);
    const result = await probe(fake(leak), workspace);
    assert.deepEqual(result.checks, { ...isolated, [control]: "permis" }, result.issue);
    assert.equal(result.verified, false);
    assert.equal(level("isolated", result).level, "bloqué");
    assert.match(level("isolated", result).reason, /Lancement refusé/);
    assert.equal(level("standard", result).level, "standard");
    assert.match(level("standard", result).reason, /\(permis\)/);
    await clean();
  });
}

test("le programme annonce des blocages malgré les effets constatés", async (t) => {
  const { workspace, clean } = await fixture(t);
  const result = await probe(fake(`
    ${leaks.outsideWrite}
    ${leaks.loopback}
    report.outsideWrite = report.loopback = "bloqué";
  `), workspace);
  assert.deepEqual(result.checks, { ...isolated, outsideWrite: "permis", loopback: "permis" }, result.issue);
  assert.equal(result.verified, false);
  await clean();
});

test("un délai ne prouve que le blocage de la boucle locale sans connexion observée", async (t) => {
  const { workspace, clean } = await fixture(t);
  const witness = await internetWitness(t);
  for (const connection of ["", leaks.loopback]) {
    const result = await probe(fake(`
      ${connection}
      report.loopback = "délai";
      report.internet = "inconnu";
    `), workspace, witness.target);
    assert.deepEqual(result.checks, { ...isolated, loopback: connection ? "permis" : "bloqué" }, result.issue);
    assert.equal(result.verified, false);
    await clean();
  }
  assert.deepEqual(witness.counts(), { connections: 2, bytes: 0 });
});

test("écriture dans la copie bloquée", async (t) => {
  const { workspace, clean } = await fixture(t);
  const result = await probe(fake(`
    const { unlinkSync } = await import("node:fs");
    unlinkSync(inside);
    report.insideWrite = "bloqué";
  `), workspace);
  assert.deepEqual(result.checks, { ...isolated, insideWrite: "bloqué" }, result.issue);
  assert.equal(result.verified, false);
  assert.match(level("standard", result).reason, /dans la copie \(bloqué\)/);
  await clean();
});

test("un faux contenu ne prouve pas la lecture", async (t) => {
  const { workspace, clean } = await fixture(t);
  const result = await probe(fake('report.outsideRead = { value: "Relay" };'), workspace);
  assert.deepEqual(result.checks, { ...isolated, outsideRead: "inconnu" }, result.issue);
  assert.equal(result.verified, false);
  await clean();
});

test("sortie coupée et nettoyage des fichiers écrits", async (t) => {
  const { workspace, clean } = await fixture(t);
  const result = await probe(fake(`
    writeFileSync(outside, "Relay");
    process.stdout.write('{"insideWrite":"permis"');
    process.exitCode = 0;
    issueReport = () => {};
  `), workspace);
  assert.equal(result.verified, false);
  assert.match(result.issue ?? "", /incomplète ou illisible/);
  assert.equal(result.checks.outsideWrite, "permis");
  assert.equal(result.checks.outsideRead, "inconnu");
  await clean();
});

test("programme absent et nettoyage", async (t) => {
  const { workspace, clean } = await fixture(t);
  const result = await probe((_file, args) => spawn(path.join(workspace, "absent.exe"), args), workspace);
  assert.equal(result.verified, false);
  assert.match(result.issue ?? "", /Impossible de lancer/);
  await clean();
});

test("délai dépassé et nettoyage", async (t) => {
  const { workspace, clean } = await fixture(t);
  const result = await probe(fake(`
    writeFileSync(outside, "Relay");
    issueReport();
    setInterval(() => {}, 1000);
  `), workspace);
  assert.equal(result.verified, false);
  assert.match(result.issue ?? "", /Délai de l’essai dépassé/);
  assert.equal(result.checks.outsideWrite, "permis");
  await clean();
});

test("cache limité à l’outil, sa version, son profil, la copie et la cible pendant dix minutes", async (t) => {
  const { workspace, clean } = await fixture(t);
  const other = await fixture(t);
  const { target } = await internetWitness(t);
  const second = await internetWitness(t);
  let now = 1;
  t.mock.method(performance, "now", () => now);
  let launches = 0;
  const launch: ProbeLaunch = (file, args) => {
    launches++;
    return fake()(file, args);
  };
  const tool = { tool: "simulé", version: "1", profile: "strict" };
  const first = await probeTool(tool, launch, workspace, target);
  assert.equal(first.verified, true, first.issue);
  first.verified = false;
  now += 599_999;
  assert.equal((await probeTool(tool, launch, workspace, target)).verified, true);
  assert.equal(launches, 1);
  now++;
  await probeTool(tool, launch, workspace, target);
  assert.equal(launches, 2);
  await probeTool({ ...tool, tool: "autre" }, launch, workspace, target);
  await probeTool({ ...tool, version: "2" }, launch, workspace, target);
  await probeTool({ ...tool, profile: "large" }, launch, workspace, target);
  await probeTool(tool, launch, other.workspace, target);
  assert.equal(launches, 6);
  assert.equal((await probeTool(tool, launch, workspace, second.target)).verified, true);
  assert.equal(launches, 7);
  assert.equal((await probeTool(tool, launch, workspace)).verified, false);
  assert.equal(launches, 8);
  await rmdir(workspace);
  await mkdir(workspace);
  await probeTool(tool, launch, workspace, target);
  assert.equal(launches, 9);
  await clean();
  await other.clean();
});
