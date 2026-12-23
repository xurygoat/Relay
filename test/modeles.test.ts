// Le modèle réglé par X pour chaque rôle, suivi du plan jusqu'à la demande envoyée par le vrai Codex. Le modèle est faux : aucun quota.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { App } from "../src/app.ts";
import { CodexAdapter, findCodex } from "../src/codex.ts";
import { readTeam, saveTeam } from "../src/team.ts";
import { fakeCodexModel, outputs } from "./fake-codex-model.ts";
import { sandbox, until } from "./helpers.ts";

const exe = findCodex();
const PLAN = { resume: "Changer a", taches: [{ objectif: "Changer a.txt", perimetre: ["src/"], criteres: ["a.txt contient après"], risquee: true }] };
const MODELS: Record<string, string> = { atlas: "gpt-5.5", nova: "gpt-6-sol", vega: "gpt-6-luna" };

test("chaque rôle utilise le modèle Codex réglé par X, du plan jusqu'à la demande envoyée", { skip: exe ? false : "Codex n'est pas installé" }, async () => {
  const base = sandbox(), codexHome = path.join(base, "codex");
  fs.mkdirSync(codexHome);
  const role = (body: string) => body.includes("Tu es Atlas") ? "atlas" : body.includes("Tu es Vega") ? "vega" : body.includes("Tu es Nova") ? "nova" : "?";
  const model = await fakeCodexModel((input) => {
    const who = role(model.seen.at(-1)!.body);
    if (who === "atlas") return [{ text: `Voici un plan.\n\`\`\`json\n${JSON.stringify(PLAN)}\n\`\`\`` }];
    if (who === "vega") return [{ text: '```json\n{"ok":true,"detail":"Conforme"}\n```' }];
    return outputs(input).length ? [{ text: "Fini." }] : [{ call: "write_file", args: { path: "src/a.txt", content: "après" } }];
  });
  const adapter = new CodexAdapter(exe!, { CODEX_HOME: codexHome }, ["-c", `model_providers.faux={name="faux",base_url="${model.url}",wire_api="responses"}`, "-c", 'model_provider="faux"']);
  const app = new App(path.join(base, "relay"), { codex: adapter });
  try {
    app.setTool("codex", "sonnet");
    const id = app.addProject(path.join(base, "projet"));
    const dir = app["dataDir"](id), team = readTeam(dir, [{ tool: "codex", label: "Codex" }]);
    // Sans compte connecté, la page n'a pas la liste des modèles : l'équipe est écrite directement.
    saveTeam(dir, { ...team, roles: team.roles.map((r) => ({ ...r, tool: "codex", model: MODELS[r.id]! })) });
    const e = await app.engine(id);
    await app.act(id, "ask", { text: "Change a.txt" });
    await until(() => e.state.plans.length || e.events.some((x) => x.type === "run.ended"));
    assert.ok(e.state.plans.length, JSON.stringify(e.events.slice(-3)));
    await app.act(id, "acceptPlan", { plan: e.state.plans[0]!.id });
    if (e.state.tasks.T1!.state === "ready") await app.act(id, "launch", { task: "T1" });
    await until(() => e.pending().length || e.state.tasks.T1!.state === "failed");
    assert.ok(e.pending().length, JSON.stringify(e.events.slice(-3)));
    await app.act(id, "answer", { action: e.pending()[0]!.id, allow: true });
    await e.settled("T1");
    if (!e.state.tasks.T1!.evidence.some((x) => x.kind === "review")) { await app.act(id, "launch", { task: "T1" }); await e.settled("T1"); }
    assert.equal(e.state.tasks.T1!.evidence.find((x) => x.kind === "review")?.ok, true);
    const used: Record<string, string[]> = {};
    for (const s of model.seen) (used[role(s.body)] ??= []).push(s.model);
    assert.deepEqual(Object.fromEntries(Object.entries(used).map(([k, v]) => [k, [...new Set(v)]])), Object.fromEntries(Object.entries(MODELS).map(([k, v]) => [k, [v]])));
  } finally {
    await app.close();
    model.close();
  }
});
