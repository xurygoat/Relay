import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { Terminals } from "../src/terminal.ts";

const options = { project: "A", cwd: process.cwd(), cols: 100, rows: 30, origin: "user" as const };
const windows = { skip: process.platform !== "win32" };

function setup(ctx: TestContext) {
  const t = new Terminals();
  ctx.after(() => {
    for (const s of [...t.list("A"), ...t.list("B")]) t.close(s.id);
  });
  return t;
}

async function until(check: () => boolean) {
  const deadline = Date.now() + 15000;
  while (!check()) {
    if (Date.now() > deadline) assert.fail("Délai dépassé");
    await delay(25);
  }
}

function live(t: Terminals, id: string) {
  const s = t.list("A").find(i => i.id === id)!;
  assert.equal(s.state, "active", s.error ?? String(s.code));
  return t.read(id).text;
}

function node(t: Terminals, script: string, args: string[] = []) {
  return t.open({ ...options, file: process.execPath, args: ["-e", script, ...args], origin: "relay" });
}

test("contrôles avant lancement", ctx => {
  const t = setup(ctx);
  if (process.platform !== "win32") {
    assert.throws(() => t.open(options), /non disponible/);
    return;
  }
  assert.throws(() => t.open({ ...options, cwd: import.meta.filename }), /Dossier/);
  assert.throws(() => t.open({ ...options, rows: 0 }), /Dimensions/);
  assert.deepEqual(t.list("A"), []);
});

test("écho UTF-8, couleurs, taille réelle et code de fin", windows, async ctx => {
  const t = setup(ctx);
  const arg = 'été "bleu" \\';
  let exits = 0;
  t.onExit = () => { exits++; };
  const id = node(t, `
    process.stdin.setRawMode(true);
    process.stdin.setEncoding("utf8");
    let text = "";
    process.stdin.on("data", chunk => {
      text += chunk;
      if (text.includes("!")) {
        // Le flux initial de Node garde en cache les dimensions du démarrage.
        const screen = new (require("node:tty").WriteStream)(1);
        console.log("ECHO=" + text, ...screen.getWindowSize());
        process.exit(17);
      }
    });
    console.log("\\x1b[31mOK\\x1b[0m", process.argv[1]);
  `, [arg]);
  await until(() => live(t, id).includes(arg));
  const first = t.read(id);
  assert.match(first.text, /\x1b\[(?:\d+;)*31m/);
  t.resize(id, 91, 27);
  t.write(id, "café🌍!");
  await until(() => exits === 1);
  const last = t.read(id, first.next);
  // Hors du bac à sable, Node colore les nombres.
  assert.match(last.text.replace(/\x1b\[[\d;]*m/g, ""), /ECHO=café🌍! 91 27/);
  assert.equal(first.text + last.text, t.read(id).text);
  assert.equal(t.list("A")[0]!.state, "finished");
  assert.equal(t.list("A")[0]!.code, 17);
  assert.throws(() => t.write(id, "x"), /fermé/);
});

test("trois PowerShell simultanés, projets séparés et origine fixe", windows, async ctx => {
  const t = setup(ctx);
  const ids = ["A", "A", "B"].map(project => t.open({ ...options, project }));
  const a = t.list("A");
  assert.deepEqual(a.map(s => s.id), ids.slice(0, 2));
  a[0]!.origin = "relay";
  assert.equal(t.list("A")[0]!.origin, "user");
  await until(() => ids.every(id => t.read(id).text.includes("PS ")));
  ids.forEach((id, i) => t.write(id, "Write-Output ('resultat' + " + i + ")\r"));
  await until(() => ids.every((id, i) => t.read(id).text.includes("resultat" + i)));
  assert.ok([...t.list("A"), ...t.list("B")].every(s => s.state === "active"));
});

function stopped(pid: number) {
  try { process.kill(pid, 0); return false; }
  catch (e: any) { return e.code === "ESRCH"; }
}

test("disparition de Relay sans fermeture explicite", windows, async ctx => {
  const relay = spawn(process.execPath, ["--input-type=module", "-e", `
    import { Terminals } from "./src/terminal.ts";
    const t = new Terminals();
    t.onData = id => {
      const match = /PID=(\\d+)\\./.exec(t.read(id).text);
      if (match) process.send([t.list("A")[0].hostPid, Number(match[1])]);
    };
    t.open({ ...${JSON.stringify(options)}, file: process.execPath,
      args: ["-e", "console.log('PID=' + process.pid + '.'); setInterval(()=>{},1000)"] });
  `], { stdio: ["ignore", "ignore", "inherit", "ipc"], windowsHide: true });
  ctx.after(() => { if (!relay.killed) relay.kill(); });
  let pids: number[] = [];
  relay.once("message", (value: number[]) => { pids = value; });
  await until(() => pids.length === 2);
  for (const pid of pids) process.kill(pid, 0);
  relay.kill();
  await until(() => pids.every(stopped));
});

for (const kill of [false, true]) {
  test(kill ? "aide tuée, erreur et arrêt des descendants" : "fermer arrête aussi le petit-fils", windows, async ctx => {
    const t = setup(ctx);
    const id = node(t, `
      const child = require("node:child_process").spawn(process.execPath,
        ["-e", "setInterval(()=>{},1000)"], {stdio:"ignore", detached:true});
      console.log("PIDS=" + process.pid + "," + child.pid + ".");
      setInterval(()=>{},1000);
    `);
    const pattern = /PIDS=(\d+),(\d+)\./;
    await until(() => pattern.test(live(t, id)));
    const pids = pattern.exec(t.read(id).text)!.slice(1).map(Number);
    for (const pid of pids) process.kill(pid, 0);
    if (kill) {
      process.kill(t.list("A")[0]!.hostPid!);
      await until(() => t.list("A")[0]!.state === "error");
      assert.equal(t.list("A")[0]!.code, undefined);
    } else {
      t.close(id);
      assert.deepEqual(t.list("A"), []);
    }
    await until(() => pids.every(stopped));
  });
}

test("débit élevé, lecteur lent et début oublié", windows, async ctx => {
  const t = setup(ctx);
  let busy = false, overlap = false, calls = 0;
  t.onData = async () => {
    if (busy) overlap = true;
    busy = true;
    calls++;
    await delay(35);
    busy = false;
  };
  const id = node(t, `
    let i = 0;
    const timer = setInterval(() => {
      process.stdout.write((String(i) + "é".repeat(80) + "\\r\\n").repeat(25));
      if (++i === 400) { clearInterval(timer); console.log("FIN-DEBIT"); }
    }, 8);
  `);
  await until(() => t.list("A")[0]!.state !== "active");
  const result = t.read(id);
  assert.equal(t.list("A")[0]!.code, 0);
  assert.ok(result.truncated, String(result.next));
  assert.ok(Buffer.byteLength(result.text) <= 1024 * 1024);
  assert.ok(!result.text.includes("�"));
  assert.match(result.text, /FIN-DEBIT/);
  assert.ok(calls > 1 && !overlap);
  assert.equal(t.read(id, result.next).text, "");
});

test("programme absent", windows, async ctx => {
  const t = setup(ctx);
  t.open({ ...options, file: "relay-outil-inexistant-91273.exe" });
  await until(() => t.list("A")[0]!.state === "error");
  assert.ok(t.list("A")[0]!.error);
});
