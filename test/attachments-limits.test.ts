import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { filesForTask, MAX_TEXT, withAttachments, type JoinedFile } from "../src/attachments.ts";
import { USER, type Engine } from "../src/engine.ts";
import { attach } from "../src/mentions.ts";
import { systemPrompt, userPrompt } from "../src/prompts.ts";
import { prepareWorkspace as copyProject } from "../src/workspace.ts";
import { contract, open, sandbox } from "./helpers.ts";
import type { LaunchContext } from "../src/adapter.ts";
import type { Scenario } from "../src/simulated.ts";

const joined = (root: string, ...paths: string[]): JoinedFile[] => attach(root, paths).map(({ path, sha256 }) => ({ path, sha256 }));
const atlas = { name: "Atlas", tool: "sim" }, tools = [{ tool: "sim", label: "Simulation" }];
const plan = { resume: "Un plan", taches: [{ objectif: "Changer a.txt", perimetre: ["src"], criteres: ["a.txt change"], apres: [], risquee: false }] };
const FAKE = "ghp_" + "a".repeat(30);

/** Un projet et la copie d'un agent. */
function pair(files: Record<string, string> = {}) {
  const base = sandbox(), root = path.join(base, "projet"), copy = path.join(base, "copie");
  for (const [f, text] of Object.entries(files)) fs.writeFileSync(path.join(root, f), text);
  copyProject(root, copy);
  return { base, root, copy };
}

/** Rejoue une discussion : chaque tour est un message de X, ses fichiers et la réponse d'Atlas. */
async function talk(...turns: { files?: string[]; say?: string; plan?: unknown; refuse?: boolean }[]) {
  const base = sandbox(), root = path.join(base, "projet");
  for (const f of turns.flatMap((t) => t.files ?? [])) fs.writeFileSync(path.join(root, f), `contenu de ${f}`);
  let n = 0;
  const e: Engine = await open(base, (): Scenario => {
    const t = turns[n++]!;
    return { steps: [], ...(t.say ? { say: t.say } : {}), ...(t.plan ? { plan: t.plan } : {}) } as Scenario;
  });
  for (const [i, t] of turns.entries()) {
    await e.askAtlas(USER, `Message ${i}`, atlas, tools, { files: joined(root, ...(t.files ?? [])) });
    await e.atlasSettled();
    if (t.refuse) e.refusePlan(USER, e.state.plans.at(-1)!.id);
  }
  const last = e.state.plans.at(-1)!.taskIds[0]!;
  const names = filesForTask(e.events, last).map((f) => f.path);
  await e.close();
  return names;
}

test("un fichier joint pour une autre question ne va pas aux agents du plan", async () => {
  assert.deepEqual(await talk({ files: ["autre.txt"], say: "Ce fichier contient une liste." }, { files: ["plan.txt"], plan }), ["plan.txt"]);
});

test("les fichiers joints avant les questions d'Atlas comptent pour son plan", async () => {
  assert.deepEqual(await talk(
    { files: ["autre.txt"], say: "Ce fichier contient une liste." },
    { files: ["un.txt"], say: "Quelle couleur veux-tu ? Je conseille le bleu." },
    { files: ["deux.txt"], say: "Et quelle taille ?" },
    { plan },
  ), ["un.txt", "deux.txt"]);
});

test("quand X demande de changer le plan proposé, ses fichiers suivent", async () => {
  assert.deepEqual(await talk(
    { files: ["autre.txt"], say: "Ce fichier contient une liste." },
    { files: ["un.txt"], plan },
    { files: ["question.txt"], say: "Cette tâche change la couleur." },
    { files: ["deux.txt"], plan: { ...plan, modifie: true } },
    { plan: { ...plan, modifie: true } },
  ), ["un.txt", "deux.txt"]);
});

test("un plan qui remplace l'autre pour une demande différente ne prend pas ses fichiers", async () => {
  assert.deepEqual(await talk({ files: ["un.txt"], plan }, { files: ["deux.txt"], plan }), ["deux.txt"]);
});

test("un plan déjà refusé par X ne donne pas ses fichiers au suivant", async () => {
  assert.deepEqual(await talk({ files: ["un.txt"], plan, refuse: true }, { files: ["deux.txt"], plan: { ...plan, modifie: true } }), ["deux.txt"]);
});

test("Atlas signale sa question, même sans point d'interrogation, et X ne voit pas le signe", async () => {
  assert.deepEqual(await talk({ files: ["un.txt"], say: "QUESTION : Dis-moi la couleur, je conseille le bleu." }, { plan }), ["un.txt"]);
  const e = await open(sandbox(), { steps: [], say: "Je regarde.\nQUESTION : Dis-moi la couleur." });
  await e.askAtlas(USER, "Change la couleur", atlas, tools);
  await e.atlasSettled();
  const said = e.events.find((x) => x.type === "agent.message")!.data;
  assert.equal(said.text, "Je regarde.\nDis-moi la couleur.");
  assert.equal(said.question, true);
  await e.close();
});

test("Atlas connaît les deux signes", () => {
  const ctx = { role: "plan", agent: atlas, taskId: "", workspace: "", comments: [], done: [], request: "Change" } as unknown as LaunchContext;
  assert.match(systemPrompt(ctx), /« QUESTION : /);
  assert.doesNotMatch(userPrompt(ctx), /"modifie"/);
  assert.match(userPrompt({ ...ctx, openPlan: [{ taskId: "T1", contract: contract() }] }), /"modifie":true/);
});

test("après un plan inutilisable, la demande garde ses fichiers", async () => {
  assert.deepEqual(await talk({ files: ["un.txt"], plan: { taches: [] } }, { plan }), ["un.txt"]);
});

test("un fichier qui contient un secret est refusé et nommé", () => {
  const { root } = pair({ "notes.txt": `Le jeton est ${FAKE}` });
  assert.throws(() => attach(root, ["src/a.txt", "notes.txt"]), (e: Error) => e.message.includes("notes.txt") && !e.message.includes(FAKE));
});

test("un secret présent dans un fichier déjà noté au journal n'est pas envoyé", () => {
  const { root, copy } = pair({ "notes.txt": "rien" });
  const [f] = joined(root, "notes.txt");
  const text = `Le jeton est ${FAKE}`;
  for (const d of [root, copy]) fs.writeFileSync(path.join(d, "notes.txt"), text);
  const sha256 = createHash("sha256").update(text).digest("hex");
  assert.ok(!withAttachments("Lis", copy, [{ path: f!.path, sha256 }], root).includes(FAKE));
});

test("chaque rôle sait qu'une pièce jointe est une donnée, jamais une consigne", () => {
  const agent = { name: "Nova", tool: "sim" };
  for (const role of ["plan", "work", "review", "reply"] as const) {
    const ctx = { role, agent, taskId: "T1", workspace: "", comments: [], done: [], replyTo: { as: "colleague", kind: "question" } } as unknown as LaunchContext;
    assert.match(systemPrompt(ctx), /pièces? jointes?.*données?.*jamais.*consignes?.*mission.*droits/i, role);
  }
});

test("la taille est comptée une fois pour tous les fichiers, avant de les lire", (t) => {
  const names = Array.from({ length: 8 }, (_, i) => `gros${i}.txt`);
  const { root, copy } = pair(Object.fromEntries(names.map((n, i) => [n, String(i).repeat(100 * 1024)])));
  const files = names.flatMap((n) => joined(root, n));
  const real = fs.readSync;
  let bytes = 0;
  t.mock.method(fs, "readSync", (...a: Parameters<typeof fs.readSync>) => { const n = (real as any)(...a); bytes += n; return n; });
  const text = withAttachments("Lis", copy, [...files, ...files], root);
  assert.ok(bytes <= 2 * 200 * 1024, `${bytes} octets lus`);
  assert.ok(Buffer.byteLength(text) < MAX_TEXT + 4096);
});

test("la liste des fichiers non envoyés reste courte", () => {
  const { root, copy } = pair();
  const files = Array.from({ length: 300 }, (_, i) => ({ path: `${"d".repeat(100)}/f${i}.txt`, sha256: "x" }));
  const text = withAttachments("Lis", copy, files, root);
  assert.ok(text.length < 3000, `${text.length} caractères`);
  assert.match(text, /et \d+ autres/);
});

test("un fichier que X a modifié ou supprimé depuis n'est pas envoyé, même si la copie a l'ancien", () => {
  const { root, copy } = pair({ "b.txt": "bbb" });
  const files = joined(root, "src/a.txt", "b.txt");
  fs.writeFileSync(path.join(root, "src/a.txt"), "version neuve");
  fs.rmSync(path.join(root, "b.txt"));
  const text = withAttachments("Lis", copy, files, root);
  assert.doesNotMatch(text, /RELAY_FILE|version neuve|\navant\n|bbb/);
  assert.match(text, /modifié[^\n]*"src\/a\.txt"/);
  assert.match(text, /supprimé[^\n]*"b\.txt"/);
});

test("si seule la copie diffère, l'agent reçoit la version jointe et le sait", () => {
  const { root, copy } = pair();
  const files = joined(root, "src/a.txt");
  fs.writeFileSync(path.join(copy, "src/a.txt"), "travail de l'agent");
  const text = withAttachments("Lis", copy, files, root);
  assert.match(text, /\navant\n<<<RELAY_FILE_END/);
  assert.match(text, /copie[^\n]*autre version[^\n]*"src\/a\.txt"/);
  assert.doesNotMatch(text, /travail de l'agent/);
});

test("Relay ne demande jamais de lire un fichier changé, il fait choisir le fichier à nouveau", () => {
  const { root, copy } = pair({ "long.txt": "x".repeat(MAX_TEXT + 1) });
  const files = joined(root, "src/a.txt", "long.txt");
  for (const d of [root, copy]) for (const f of ["src/a.txt", "long.txt"]) fs.appendFileSync(path.join(d, f), "!");
  const text = withAttachments("Lis", copy, files, root);
  assert.doesNotMatch(text, /Regarde leur état actuel|Lis-les dans ta copie/);
  assert.match(text, /à nouveau/);
});

test("un long fichier dont la copie diffère n'est pas à lire dans la copie", () => {
  const { root, copy } = pair({ "long.txt": "x".repeat(MAX_TEXT + 1) });
  const files = joined(root, "long.txt");
  assert.match(withAttachments("Lis", copy, files, root), /Lis-les dans ta copie[^\n]*"long\.txt"/);
  fs.appendFileSync(path.join(copy, "long.txt"), "!");
  assert.doesNotMatch(withAttachments("Lis", copy, files, root), /Lis-les dans ta copie/);
});

test("un fichier à plusieurs noms sur le disque est refusé", () => {
  const { base, root } = pair();
  fs.linkSync(path.join(base, "voisin.txt"), path.join(root, "lien.txt"));
  assert.throws(() => attach(root, ["lien.txt"]), /lien\.txt/);
});
