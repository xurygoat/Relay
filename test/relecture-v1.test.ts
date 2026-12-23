// Défauts trouvés en relisant la 0.6.3, puis pendant les essais réels de la 0.6.4. Chaque essai échoue sans sa correction.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { USER } from "../src/engine.ts";
import { briefing } from "../src/briefing.ts";
import { parseCommand } from "../src/checks.ts";
import { TOOL_RULES } from "../src/codex-tools.ts";
import { commitPreview, commitTask } from "../src/git-commit.ts";
import { forPrompt } from "../src/memory.ts";
import { applyFiles } from "../src/project.ts";
import { notesRead, systemPrompt } from "../src/prompts.ts";
import { checkSize, fileHash, fingerprint, snapshot, TooBig } from "../src/workspace.ts";
import { contract, open, ready, sandbox, until } from "./helpers.ts";

/** Deux fichiers à écrire, et une coupure après le premier. */
async function coupee() {
  const base = sandbox(), projet = path.join(base, "projet");
  fs.writeFileSync(path.join(projet, "src", "b.txt"), "avant b");
  let e = await open(base, { steps: ["a", "b"].map((n) => ({ kind: "write_file" as const, target: `src/${n}.txt`, content: "après" })) });
  const id = ready(e);
  e.setMode(USER, "auto");
  await e.launch(USER, id); await e.settled(id);
  assert.equal(e.state.tasks[id]!.state, "awaiting_approval");
  e["record"]("apply.started", USER, { taskId: id, files: e.changes(id) });
  fs.mkdirSync(path.join(base, "donnees", "sauvegardes"), { recursive: true });
  applyFiles(projet, e.workspace(id), e["backupDir"](id), e.changes(id).slice(0, 1));
  await e.close();
  e = await open(base);
  const lire = () => ["a", "b"].map((n) => fs.readFileSync(path.join(projet, "src", `${n}.txt`), "utf8"));
  assert.deepEqual(lire(), ["après", "avant b"]);
  return { e, id, projet, lire };
}

test("après une écriture coupée, refuser ou annuler ne laisse pas le projet à moitié écrit en silence", async () => {
  const { e, id, lire } = await coupee();
  assert.throws(() => e.reject(USER, id, "non"), /approuve encore pour la terminer/);
  assert.throws(() => e.cancel(USER, id), /approuve encore pour la terminer/);
  assert.equal(e.state.tasks[id]!.state, "awaiting_approval");
  e.approve(USER, id);
  assert.deepEqual(lire(), ["après", "après"]);
  e.undo(USER, id);
  assert.deepEqual(lire(), ["avant", "avant b"]);
  await e.close();
});

test("si X a changé un fichier depuis la coupure, annuler reste possible et nomme ce qui reste", async () => {
  const { e, id, projet, lire } = await coupee();
  fs.writeFileSync(path.join(projet, "src", "b.txt"), "travail de X");
  assert.throws(() => e.approve(USER, id), /b\.txt/);
  assert.throws(() => e.reject(USER, id, "non"), /seulement abandonner/);
  assert.throws(() => e.restart(USER, id), /seulement abandonner/);
  e.cancel(USER, id);
  assert.equal(e.state.tasks[id]!.state, "cancelled");
  assert.match(e.state.tasks[id]!.reason, /src\/a\.txt, src\/b\.txt/);
  assert.deepEqual(lire(), ["après", "travail de X"]);
  await e.close();
});

test("seuls les octets approuvés entrent dans le projet", () => {
  const base = sandbox(), projet = path.join(base, "projet"), copie = path.join(base, "copie"), a = path.join(projet, "src", "a.txt");
  fs.mkdirSync(path.join(copie, "src"), { recursive: true });
  fs.writeFileSync(path.join(copie, "src", "a.txt"), "approuvé");
  const f = { path: "src/a.txt", before: fileHash(a), after: fileHash(path.join(copie, "src", "a.txt")) };
  // « avant » : la copie revenue à l'ancien contenu n'est pas non plus ce que X a approuvé.
  for (const contenu of ["changé après l'accord", "avant"]) {
    fs.writeFileSync(path.join(copie, "src", "a.txt"), contenu);
    assert.throws(() => applyFiles(projet, copie, path.join(base, "sauvegarde"), [f]), /a changé : src\/a\.txt/);
    assert.equal(fs.readFileSync(a, "utf8"), "avant");
  }
  assert.deepEqual(fs.readdirSync(path.dirname(a)), ["a.txt"], "aucun fichier temporaire oublié");
});

test("Claude : la consigne de départ ne confirme pas un message de X encore en attente", () => {
  const consigne = "Tâche : change a.txt. Fais simple.", notes = [{ id: "1", text: "Fais simple." }, { id: "2", text: "Fais simple." }];
  assert.deepEqual(notesRead(notes, consigne, consigne), []);
  assert.deepEqual(notesRead(notes, "Fais simple.", consigne), [notes[0]], "un écho ne confirme qu'un exemplaire");
  assert.deepEqual(notesRead(notes, `${consigne}\nFais simple.\nFais simple.`, consigne), notes);
});

/** Lance un programme d'agent face à un faux outil écrit en JavaScript. */
function lancer(programme: string, start: object, quand: (m: any, ecrire: (o: object) => void) => void) {
  const p = spawn(process.execPath, [fileURLToPath(new URL(`../src/${programme}`, import.meta.url))], { windowsHide: true, stdio: ["pipe", "pipe", "inherit"], timeout: 15_000 });
  p.stdin.on("error", () => {});
  const messages: any[] = [], ecrire = (o: object) => { p.stdin.write(JSON.stringify(o) + "\n"); };
  createInterface({ input: p.stdout }).on("line", (l) => {
    const m = JSON.parse(l);
    messages.push(m);
    quand(m, ecrire);
    if (m.t === "done" || m.t === "failed") p.stdin.end();
  });
  ecrire({ t: "start", role: "work", contract: contract(), briefing: "", ...start });
  return new Promise<any[]>((ok, ko) => { p.once("error", ko); p.once("close", () => ok(messages)); });
}

test("Codex : si l'arrêt du tour est refusé, il reçoit quand même la réponse de X", async () => {
  const faux = String.raw`
    const send = (v) => console.log(JSON.stringify(v));
    const ouvert = { model: "", thread: { id: "c" }, activePermissionProfile: { id: "relay-lecture" }, sandbox: { type: "readOnly", networkAccess: false }, approvalPolicy: "never" };
    require("node:readline").createInterface({ input: process.stdin }).on("line", (l) => {
      const { id, method, params, result } = JSON.parse(l), reply = (r) => send({ id, result: r });
      if (id === "outil") {
        send({ method: "item/completed", params: { item: { type: "agentMessage", text: "REÇU " + result.success } } });
        return send({ method: "turn/completed", params: { turn: { status: "completed" } } });
      }
      if (method === "account/read") return reply({ account: null, requiresOpenaiAuth: false });
      if (method === "config/read") return reply({ config: {} });
      if (method === "thread/start") return reply(ouvert);
      if (method === "turn/start") { reply({ turn: { id: "t" } }); return send({ id: "outil", method: "item/tool/call", params: { threadId: "c", callId: "a1", tool: "write_file", arguments: { path: "src/a.txt", content: "après" } } }); }
      if (method === "turn/interrupt") return send({ id, error: { code: -1, message: "refusé" } });
      if (id !== undefined) reply({});
    });`;
  const base = sandbox();
  const messages = await lancer("codex-agent.ts", { exe: process.execPath, args: ["-e", faux], workspace: path.join(base, "projet"), agent: { name: "Nova", tool: "codex" }, parkMs: 50 },
    (m, ecrire) => { if (m.t === "request") setTimeout(() => ecrire({ t: "answer", id: m.id, allow: true }), 600); });
  assert.equal(messages.at(-1)?.t, "done", JSON.stringify(messages));
  assert.ok(messages.some((m) => m.t === "message" && m.text === "REÇU true"));
});

test("commit : un aperçu ne vaut plus si Git enregistrerait d'autres octets", () => {
  const dir = path.join(sandbox(), "projet"), git = (...a: string[]) => execFileSync("git", ["-C", dir, "-c", "user.name=X", "-c", "user.email=x@exemple.fr", ...a], { stdio: "pipe" });
  git("init", "-q", "-b", "principal");
  for (const [k, v] of [["user.name", "X"], ["user.email", "x@exemple.fr"], ["core.autocrlf", "false"]]) git("config", k!, v!);
  git("add", "src"); git("commit", "-qm", "départ");
  const f = path.join(dir, "src", "a.txt"), before = fileHash(f);
  fs.writeFileSync(f, "un\r\ndeux\r\n");
  const files = [{ path: "src/a.txt", before, after: fileHash(f) }], { version } = commitPreview(dir, files);
  git("config", "core.autocrlf", "input");
  assert.throws(() => commitTask(dir, files, "essai", version));
  assert.equal(execFileSync("git", ["-C", dir, "rev-list", "--count", "HEAD"], { encoding: "utf8" }).trim(), "1");
});

test("un fichier secret, jamais copié, ne compte pas dans la limite de taille", () => {
  const projet = path.join(sandbox(), "projet"), gros = path.join(projet, "coffre.kdbx");
  fs.closeSync(fs.openSync(gros, "w"));
  fs.truncateSync(gros, 501 * 1024 * 1024);
  checkSize(projet);
  fs.renameSync(gros, path.join(projet, "video.bin"));
  assert.throws(() => checkSize(projet), TooBig);
});

test("un fichier nommé __proto__ compte dans l'empreinte", () => {
  const projet = path.join(sandbox(), "projet"), avant = fingerprint(snapshot(projet));
  fs.writeFileSync(path.join(projet, "__proto__"), "x");
  assert.notEqual(fingerprint(snapshot(projet)), avant);
});

test("mémoire : une entrée trop longue ne cache pas les suivantes", () => {
  const entree = (id: string, texte: string) => ({ id, type: "fait" as const, texte, date: "2026-12-23", source: "X" });
  const texte = forPrompt([entree("1", "court avant"), entree("2", "long ".repeat(300)), entree("3", "court après")], 700);
  assert.match(texte, /court avant[\s\S]*court après[\s\S]*Mémoire tronquée/);
  assert.ok(texte.length <= 700);
});

test("consignes : Codex écrit malgré l'annonce de lecture seule, et personne ne renvoie à X un test que Relay lance", () => {
  assert.match(TOOL_RULES, /lecture seule : c'est normal[^.]*edit_file, write_file et delete_file/);
  const c = contract({ proofs: [parseCommand("node --test test/prix.test.js")] });
  const texte = briefing({ role: "work", contract: c, comments: [], started: false });
  assert.match(texte, /node --test test\/prix\.test\.js/);
  assert.match(texte, /pas à demander à X de le faire/);
  const systeme = systemPrompt({ taskId: "T1", role: "work", agent: c.agent, contract: c, workspace: "", done: [], comments: [] });
  assert.match(systeme, /si un test est nécessaire et que Relay ne le lance pas déjà/);
  assert.match(systeme, /N'y mets pas les tests que Relay lancera/);
});
