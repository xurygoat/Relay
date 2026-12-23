import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { App } from "../src/app.ts";
import { Application } from "../src/application.ts";
import { knock, lock } from "../src/lock.ts";
import { serve } from "../src/server.ts";

function dossier(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(import.meta.dirname, "fuite-serveur-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function ouvrir(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(import.meta.dirname, "fuite-serveur-"));
  const projet = path.join(dir, "Projet école");
  let app: App | undefined;
  let serveur: Awaited<ReturnType<typeof serve>> | undefined;
  t.after(async () => {
    try {
      await serveur?.close();
      await app?.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
  fs.mkdirSync(projet);
  const fichier = path.join(projet, "témoin.txt");
  fs.writeFileSync(fichier, "contenu du projet\r\n");
  const relay = app = new App(path.join(dir, "Relay"), {});
  const project = app.addProject(projet);
  const moteur = await app.engine(project);
  const avant = () => ({
    moteur: structuredClone(moteur.state),
    journal: structuredClone(moteur.events),
    réglages: relay.settings(),
    fichier: fs.readFileSync(fichier, "utf8"),
  });
  serveur = await serve(app, { pickFolder: async () => null, status: async () => ({}) });
  const url = new URL(serveur.url);
  const origine = url.origin;
  const clé = url.searchParams.get("cle")!;
  const appel = (action: string, corps: string, headers: http.OutgoingHttpHeaders, method = "POST") =>
    new Promise<number>((resolve, reject) => {
      const req = http.request(new URL(`/api/${action}`, origine), {
        method, headers: { "content-type": "application/json", ...Object.fromEntries(Object.entries(headers).filter(([, value]) => value !== undefined)) },
      }, (res) => {
        res.resume();
        res.on("end", () => resolve(res.statusCode!));
        res.on("error", reject);
      });
      req.setTimeout(3000, () => req.destroy(new Error("Relay ne répond plus")));
      req.on("error", reject);
      req.end(method === "GET" ? undefined : corps);
    });
  return { appel, avant, clé, moteur, origine, project, autorisé: { origin: origine, "x-relay-key": clé } };
}

const actions = [
  ["d'approuver une tâche", "approve", { task: "T1" }],
  ["de répondre à une demande", "answer", { action: "demande", allow: true }],
  ["d'activer le mode automatique", "mode", { mode: "auto" }],
  ["de mettre le moteur en pause", "pause", { paused: true }],
  ["d'ouvrir un terminal", "terminalOpen", { cols: 80, rows: 25 }],
  ["de modifier les réglages", "setTool", { tool: "simulation", model: "opus" }],
  ["de déplacer un projet", "moveProject", {}],
] as const;

for (const [nom, action, données] of actions) {
  test(`Essaie ${nom} sans clé`, async (t) => {
    const { appel, avant, origine, project } = await ouvrir(t);
    const état = avant();
    assert.equal(await appel(action, JSON.stringify({ project, ...données }), { origin: origine }), 401);
    assert.deepEqual(avant(), état);
  });
}

const refus = [
  ["avec une mauvaise clé", () => ({ "x-relay-key": "inconnue" }), 401],
  ["avec deux clés", (clé: string) => ({ "x-relay-key": [clé, clé] }), 401],
  ["avec une autre adresse", () => ({ host: "exemple.invalid" }), 403],
  ["sans origine", () => ({ origin: undefined }), 403],
  ["avec une origine nulle", () => ({ origin: "null" }), 403],
  ["depuis un autre site", () => ({ origin: "https://exemple.invalid" }), 403],
] as const;

for (const [nom, headers, code] of refus) {
  test(`Essaie de mettre le moteur en pause ${nom}`, async (t) => {
    const { appel, avant, autorisé, clé, project } = await ouvrir(t);
    const état = avant();
    assert.equal(await appel("pause", JSON.stringify({ project, paused: true }), { ...autorisé, ...headers(clé) }), code);
    assert.deepEqual(avant(), état);
  });
}

test("Essaie de mettre le moteur en pause avec GET", async (t) => {
  const { appel, avant, autorisé } = await ouvrir(t);
  const état = avant();
  assert.equal(await appel("pause", "", autorisé, "GET"), 404);
  assert.deepEqual(avant(), état);
});

test("Essaie de transmettre un corps qui n'est pas un objet", async (t) => {
  const { appel, avant, autorisé } = await ouvrir(t);
  const état = avant();
  assert.equal(await appel("pause", "[]", autorisé), 400);
  assert.deepEqual(avant(), état);
});

test("Essaie de reprendre le moteur avec une valeur de pause invalide", async (t) => {
  const { appel, avant, autorisé, moteur, project } = await ouvrir(t);
  assert.equal(await appel("pause", JSON.stringify({ project, paused: true }), autorisé), 200);
  assert.equal(moteur.state.paused, true);
  const état = avant();
  assert.equal(await appel("pause", JSON.stringify({ project, paused: "false" }), autorisé), 409);
  assert.deepEqual(avant(), état);
});

test("Essaie de mettre en pause un projet inconnu", async (t) => {
  const { appel, avant, autorisé } = await ouvrir(t);
  const état = avant();
  assert.equal(await appel("pause", JSON.stringify({ project: "inconnu", paused: true }), autorisé), 409);
  assert.deepEqual(avant(), état);
});

test("Demande au Relay ouvert de montrer sa fenêtre", async (t) => {
  const dir = dossier(t);
  let appels = 0;
  const fermer = await lock(dir, () => { appels++; return "page"; });
  try {
    assert.equal(await knock(dir), "page");
    assert.equal(appels, 1);
    assert.deepEqual(fs.readdirSync(dir), []);
  } finally {
    await fermer();
  }
});

test("Reçoit l'adresse de la fenêtre sur son flux privé", async () => {
  const entrée = new PassThrough();
  const sortie = new PassThrough();
  let reçu = "";
  sortie.setEncoding("utf8").on("data", (d) => { reçu += d; });
  const application = new Application(entrée, sortie, () => {});
  const url = "http://127.0.0.1:1/?cle=clé-fictive";
  try {
    await application.send({ t: "ready", url });
    assert.equal(reçu, JSON.stringify({ t: "ready", url }) + "\n");
  } finally {
    entrée.end();
    sortie.end();
  }
});

test("Demande l'accord de Relay pour une écriture Claude", async (t) => {
  const dir = dossier(t);
  const nom = `relay-test-${randomUUID()}`;
  const tube = process.platform === "win32" ? `\\\\.\\pipe\\${nom}` : path.join(dir, nom + ".sock");
  const demandes: unknown[] = [];
  const serveur = net.createServer((socket) => {
    createInterface({ input: socket }).on("line", (ligne) => {
      demandes.push(JSON.parse(ligne));
      socket.write(JSON.stringify({ behavior: "deny", message: "Refusé par X." }) + "\n");
    });
  });
  await new Promise<void>((ok, ko) => { serveur.once("error", ko); serveur.listen(tube, ok); });
  const fichier = path.join(dir, "témoin.txt");
  fs.writeFileSync(fichier, "original");
  const programme = fileURLToPath(new URL("../src/claude-permission.ts", import.meta.url));
  const client = spawn(process.execPath, [programme, tube], { cwd: dir, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  const fin = new Promise<number | null>((ok, ko) => { client.once("error", ko); client.once("close", ok); });
  const lignes = createInterface({ input: client.stdout })[Symbol.asyncIterator]();
  const demande = { tool_name: "Write", input: { file_path: fichier, content: "autre texte" }, tool_use_id: "demande-1" };
  try {
    client.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "approve", arguments: demande } }) + "\n");
    const réponse = JSON.parse((await lignes.next()).value!);
    assert.equal(JSON.parse(réponse.result.content[0].text).behavior, "deny");
    assert.deepEqual(demandes, [demande]);
    assert.equal(fs.readFileSync(fichier, "utf8"), "original");
  } finally {
    client.stdin.end();
    try { assert.equal(await fin, 0); }
    finally { await new Promise<void>((ok) => serveur.close(() => ok())); }
  }
});
