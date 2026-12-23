// Relecture d'un commit : forfait respecté, consigne envoyée, avis rendu. Face à un faux Codex, sans quota.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { review } from "../outils/relire.ts";
import { sandbox } from "./helpers.ts";

const faux = String.raw`
  const [semaine, trace] = process.argv.slice(1), fs = require("node:fs");
  const send = (v) => console.log(JSON.stringify(v));
  require("node:readline").createInterface({ input: process.stdin }).on("line", (l) => {
    const { id, method, params } = JSON.parse(l), reply = (r) => send({ id, result: r });
    if (id !== undefined) fs.appendFileSync(trace, l + "\n");
    if (method === "account/read") return reply({ account: { type: "chatgpt" }, requiresOpenaiAuth: true });
    if (method === "account/rateLimits/read") return reply({ rateLimits: semaine === "?" ? {} : { secondary: { usedPercent: Number(semaine), windowDurationMins: 10080, resetsAt: 1 } } });
    if (method === "model/list") return reply({ data: [{ model: "gpt-6.2-sol", displayName: "Sol" }], nextCursor: null });
    if (method === "config/read") return reply({ config: {} });
    if (method === "thread/start") return reply({ model: params.model, thread: { id: "c" }, activePermissionProfile: { id: "relay-lecture" }, sandbox: { type: "readOnly", networkAccess: false }, approvalPolicy: "never" });
    if (method === "turn/start") {
      reply({ turn: { id: "t" } });
      const f = String.fromCharCode(96).repeat(3);
      send({ method: "item/completed", params: { item: { type: "agentMessage", text: "src/a.ts:1 perd le fichier.\n" + f + 'json\n{"ok":false,"detail":"fichier perdu."}\n' + f } } });
      return send({ method: "turn/completed", params: { turn: { status: "completed" } } });
    }
    if (id !== undefined) reply({});
  });`;

async function essai(semaine: string) {
  const base = sandbox(), trace = path.join(base, "trace.txt"), said: string[] = [];
  await review({
    env: {}, extra: () => ({ exe: process.execPath, args: ["-e", faux, "--", semaine, trace] }),
    command: () => ({ file: process.execPath, args: [fileURLToPath(new URL("../src/codex-agent.ts", import.meta.url))] }),
  }, "+const defaut = 1;", path.join(base, "projet"), (l) => said.push(l));
  return { said: said.join("\n"), asked: fs.readFileSync(trace, "utf8") };
}

test("relecture : la consigne et les changements arrivent à Codex, son avis avertit", async () => {
  const { said, asked } = await essai("40");
  assert.match(asked, /J'ai fait des erreurs dans ce code\. À toi de les trouver\./);
  assert.match(asked, /\+const defaut = 1;/);
  assert.match(asked, /"model":"gpt-6\.2-sol"/);
  assert.match(said, /src\/a\.ts:1 perd le fichier[\s\S]*ATTENTION, Codex signale : fichier perdu\. À/);
});

test("relecture : sautée à 70 % de la semaine ou si le forfait est illisible, sans conversation ouverte", async () => {
  for (const [semaine, raison] of [["70", /70 % de la semaine/], ["?", /illisible/]] as const) {
    const { said, asked } = await essai(semaine);
    assert.match(said, raison);
    assert.doesNotMatch(asked, /thread\/start|turn\/start/);
  }
});
