import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";
import { AUTOMATIQUE, DEFAUT_OUTIL, choisir } from "../src/routing.ts";
import { modelPages, type CodexModel } from "../src/codex-models.ts";
import { Engine, ATLAS, USER } from "../src/engine.ts";
import { App } from "../src/app.ts";
import { history } from "../src/history.ts";
import { assign, readTeam, saveTeam, updateRole } from "../src/team.ts";
import { SimulatedAdapter } from "../src/simulated.ts";
import { Refused, type AgentRef, type Effort, type Quota } from "../src/types.ts";
import { contract, sandbox } from "./helpers.ts";

const now = new Date("2026-12-23T16:00:00Z");
const efforts: Effort[] = ["low", "medium", "high"];
const modeles: CodexModel[] = [
  { model: "fictif-mini", label: "Fictif Mini", efforts },
  { model: "fictif", label: "Fictif", isDefault: true, efforts },
  { model: "fictif-pro", label: "Fictif Pro", efforts },
];
const base = { role: "work", verification: "normal", echecs: 0, outil: "claude",
  modeles, quotas: {}, choixDeX: AUTOMATIQUE, maintenant: now } as const;
const decision = (change: Partial<Parameters<typeof choisir>[0]> = {}) => choisir({ ...base, ...change });
const chosen = ({ model, effort }: ReturnType<typeof choisir>) => [model, effort];

test("travail simple, courant, risqué, relecture simple et Atlas sur les deux outils", () => {
  for (const [outil, petit, courant, grand] of [
    ["claude", "haiku", "sonnet", "opus"], ["codex", "fictif-mini", "fictif", "fictif-pro"],
  ]) {
    assert.deepEqual(chosen(decision({ outil, verification: "small" })), [petit, "low"]);
    assert.deepEqual(chosen(decision({ outil, role: "review", verification: "small" })), [petit, "low"]);
    assert.deepEqual(chosen(decision({ outil, role: "review", verification: "normal" })), [petit, "low"]);
    assert.deepEqual(chosen(decision({ outil })), [courant, "medium"]);
    assert.deepEqual(chosen(decision({ outil, role: "plan", verification: "risky" })), [courant, "medium"]);
    assert.deepEqual(chosen(decision({ outil, verification: "risky" })), [grand, "medium"]);
    assert.deepEqual(chosen(decision({ outil, verification: "risky", echecs: 1 })), [grand, "high"]);
    assert.deepEqual(chosen(decision({ outil, verification: "small", echecs: 1 })), [petit, "medium"]);
  }
});

test("le choix de X prime, y compris le modèle par défaut et un modèle hors catalogue", () => {
  for (const outil of ["claude", "codex"]) {
    assert.deepEqual(chosen(decision({ outil, verification: "risky", echecs: 2, choixDeX: "réglé-par-X" })), ["réglé-par-X", undefined]);
    assert.deepEqual(chosen(decision({ outil, choixDeX: "" })), [undefined, undefined]);
    assert.deepEqual(chosen(decision({ outil, choixDeX: DEFAUT_OUTIL })), [undefined, undefined]);
  }
});

const quota = (usedPercent: number, resetsAt = "2026-12-23T17:00:00Z") => ({ claude: {
  at: now.toISOString(), windows: [{ name: "5 heures", usedPercent, resetsAt }],
} });

test("69, 70, 84 et 85 % se fondent sur la fenêtre active la plus consommée", () => {
  const precedent = { model: "sonnet", effort: "high" } as const;
  const monter = (n: number) => decision({ echecs: 1, quotas: quota(n), precedent });
  assert.deepEqual(chosen(monter(69)), ["opus", "high"]);
  for (const n of [70, 84]) {
    assert.deepEqual(chosen(monter(n)), ["sonnet", "high"]);
    assert.match(monter(n).raison, new RegExp(`${n} %`));
    assert.deepEqual(chosen(decision({ verification: "risky", quotas: quota(n) })), ["opus", "medium"]);
    assert.deepEqual(chosen(decision({ echecs: 1, quotas: quota(n) })), ["sonnet", "high"]);
  }
  const q = quota(69);
  q.claude.windows.push({ name: "7 jours", usedPercent: 85, resetsAt: "2026-12-25T17:00:00Z" });
  const stop = decision({ echecs: 1, quotas: q });
  assert.deepEqual(chosen(stop), ["sonnet", "medium"]);
  assert.match(stop.raison, /Attention.*85 %/);
  assert.match(decision({ choixDeX: "opus", quotas: q }).raison, /Attention.*85 %/);
});

test("une fenêtre périmée, à la limite ou d’un autre outil reste non disponible", () => {
  const cases: Record<string, Quota>[] = [{}, quota(100, now.toISOString()), quota(100, "2026-12-22T00:00:00Z"), { codex: quota(85).claude }];
  for (const quotas of cases) {
    const d = decision({ quotas, echecs: 1 });
    assert.deepEqual(chosen(d), ["sonnet", "high"]);
    assert.match(d.raison, /Quota non disponible/);
  }
});

test("le catalogue Codex conserve les efforts pris en charge et utilise son défaut si le modèle est inclassable", async () => {
  const models = await modelPages(async () => ({
    nextCursor: null,
    data: [{
      model: "nouveau", displayName: "Nouveau", isDefault: true, defaultReasoningEffort: "low",
      supportedReasoningEfforts: ["low", "medium", "max", "xhigh", "medium"].map((reasoningEffort) => ({ reasoningEffort })),
    }],
  }));
  assert.deepEqual(models, [{ model: "nouveau", label: "Nouveau", isDefault: true, defaultEffort: "low", efforts: ["low", "medium"] }]);
  assert.deepEqual(chosen(decision({ outil: "codex", modeles: models, verification: "risky" })), ["nouveau", "medium"]);
  assert.deepEqual(chosen(decision({ outil: "codex", modeles: models, verification: "small" })), ["nouveau", "low"]);
  assert.deepEqual(chosen(decision({ outil: "codex", modeles: models, echecs: 1 })), ["nouveau", "medium"]);
  assert.deepEqual(chosen(decision({ outil: "codex", modeles: null })), [undefined, undefined]);
});

test("Équipe distingue l’héritage de l’outil, son modèle par défaut et Automatique après réouverture", () => {
  const dir = sandbox(), tools = [{ tool: "claude", label: "Claude", model: "sonnet" }];
  try {
    const team = readTeam(dir, tools), nova = team.roles.find((r) => r.id === "nova")!;
    assert.equal(nova.model, "sonnet");
    assert.equal(assign(team, contract(), nova.id).agent.model, "sonnet");
    for (const model of [undefined, "", DEFAUT_OUTIL, AUTOMATIQUE, "opus"]) {
      saveTeam(dir, updateRole(team, nova.id, { ...nova, model }));
      const saved = readTeam(dir, tools);
      assert.equal(saved.roles.find((r) => r.id === nova.id)?.model, model || undefined);
      assert.equal(assign(saved, contract(), nova.id).agent.model, model || "sonnet");
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("le plan affiche le choix avant l’accord. Un échec ne change le contrat qu’après un accord de X", async () => {
  const dir = sandbox(), dataDir = path.join(dir, "données");
  const launches: AgentRef[] = [];
  const claude = new SimulatedAdapter((ctx) => {
    launches.push(ctx.agent);
    if (ctx.role === "plan") return { steps: [], plan: {
      resume: "Une tâche", taches: [{ objectif: "Lire a.txt", perimetre: ["src"], criteres: ["Fichier lu"], simple: true }],
    } };
    return { steps: [], end: "failed" };
  });
  const options = { dataDir, projectDir: path.join(dir, "projet"), adapters: { claude } };
  let e = await Engine.open(options);
  try {
    await e.askAtlas(USER, "Lis a.txt", { name: "Atlas", tool: "claude", model: AUTOMATIQUE }, [{ tool: "claude", label: "Claude", model: AUTOMATIQUE }]);
    await e.atlasSettled();
    const plan = e.state.plans[0]!;
    assert.deepEqual([launches[0]?.model, launches[0]?.effort], ["sonnet", "medium"]);
    const t = e.state.tasks.T1!;
    const first = t.contracts[0]!.agent;
    assert.deepEqual([t.state, first.model, first.effort], ["draft", "haiku", "low"]);
    assert.match(first.routingReason!, /simple/);
    e.editPlanTask(USER, plan.id, t.id, { objective: "Vérifier a.txt" }, [{ tool: "claude", label: "Claude" }]);
    assert.throws(() => e.acceptPlan(USER, plan.id, { T1: 1 }), Refused);
    e.acceptPlan(USER, plan.id, { T1: 2 });
    await e.launch(USER, t.id);
    await e.settled(t.id);
    assert.deepEqual(launches.at(-1), first);
    const retry = e.retryRouting(t.id)!;
    assert.deepEqual([retry.agent.model, retry.agent.effort], ["haiku", "medium"]);
    assert.equal(t.acceptedVersion, 2);
    e.setMode(USER, "auto");
    assert.deepEqual(await e.runReady(), []);
    assert.throws(() => e.acceptRoutingRetry(ATLAS, t.id, retry.token), Refused);
    assert.throws(() => e.acceptRoutingRetry(USER, t.id, "périmé"), Refused);
    assert.equal(e.acceptRoutingRetry(USER, t.id, retry.token), "work");
    assert.equal(t.acceptedVersion, 3);
    await e.close();
    e = await Engine.open(options);
    assert.deepEqual(e.state.tasks.T1!.contracts[2]?.agent, retry.agent);
    await e.launch(USER, t.id);
    await e.settled(t.id);
    assert.equal(launches.at(-1)?.effort, "medium");
    assert.equal(e.retryRouting(t.id), undefined);
    assert.match(JSON.stringify(history(e.events)), /effort augmenté/);
  } finally {
    await e.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("App propose à X le modèle d’une affectation automatique avant de remplacer le contrat", async () => {
  const dir = sandbox(), adapter = new SimulatedAdapter(() => ({ steps: [] }));
  const app = new App(path.join(dir, "relay"), { claude: adapter });
  try {
    const id = app.addProject(path.join(dir, "projet"));
    const e = await app.engine(id);
    const task = e.createTask(USER, contract({ agent: { name: "Nova", tool: "claude", model: "opus" } }));
    e.acceptContract(USER, task, 1);
    assert.equal(app.settings().model, "sonnet");
    assert.deepEqual(e.state.tasks[task]!.contracts[0]!.agent, { name: "Nova", tool: "claude", model: "opus" });
    assert.deepEqual(e.routeAgent({ name: "Nova", tool: "claude", model: DEFAUT_OUTIL }, "work"), { name: "Nova", tool: "claude" });
    const vue = await app.view(id);
    assert.ok("equipe" in vue);
    const nova = vue.equipe.roles.find((r) => r.id === "nova")!;
    await app.act(id, "teamUpdate", { id: nova.id, role: { ...nova, model: AUTOMATIQUE } });
    await assert.rejects(app.act(id, "teamAssign", { id: "nova", task }), Refused);
    const shown = await app.act(id, "teamAssignPreview", { id: "nova", task }) as { agent: AgentRef; token: string };
    assert.equal(shown.agent.model, "sonnet");
    await app.act(id, "teamAssign", { id: "nova", task, token: shown.token });
    assert.deepEqual(e.state.tasks[task]!.contracts.at(-1)?.agent, shown.agent);
  } finally {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("les traducteurs transmettent le modèle et l’effort à des processus factices, sans TCP", async () => {
  const dir = sandbox();
  const fake = path.join(dir, "faux.mjs");
  const preload = path.join(dir, "redirection.mjs");
  fs.writeFileSync(preload, `
    import child from "node:child_process";
    import { syncBuiltinESMExports } from "node:module";
    const spawn = child.spawn;
    child.spawn = (file, args, opts) => file === "faux-claude" ?
      spawn(process.execPath, [${JSON.stringify(fake)}, "claude", ...args], opts) : spawn(file, args, opts);
    syncBuiltinESMExports();
  `);
  fs.writeFileSync(fake, `
    import fs from "node:fs";
    import { createInterface } from "node:readline";
    const [,, tool, ...args] = process.argv;
    const log = (name, value) => fs.appendFileSync(name, JSON.stringify(value) + "\\n");
    const send = (value) => console.log(JSON.stringify(value));
    const input = createInterface({ input: process.stdin });
    if (tool === "claude") {
      log("claude.jsonl", args);
      input.once("line", () => send({ type: "result", subtype: "success" }));
    } else {
      input.on("line", (line) => {
        const { id, method, params } = JSON.parse(line);
        if (!id) return;
        log("codex.jsonl", { method, params });
        const replies = {
          "initialize": {}, "account/read": { account: null, requiresOpenaiAuth: false },
          "model/list": { data: [{ model: "fictif-pro", displayName: "Fictif Pro" }], nextCursor: null },
          "config/read": { config: {} },
          "thread/start": { model: params.model, thread: { id: "thread" }, activePermissionProfile: { id: "relay-lecture" },
            sandbox: { type: "readOnly", networkAccess: false }, approvalPolicy: "never" },
          "turn/start": { turn: { id: "turn" } },
        };
        send({ id, result: replies[method] });
        if (method === "turn/start") setImmediate(() => send({ method: "turn/completed", params: { turn: { id: "turn", status: "completed" } } }));
      });
    }
  `);
  try {
    for (const outil of ["claude", "codex"]) {
      const selected = decision({ outil, verification: "risky", echecs: 1 });
      const agent = { name: "Nova", tool: outil, model: selected.model, effort: selected.effort };
      const script = fileURLToPath(new URL(`../src/${outil}-agent.ts`, import.meta.url));
      const child = spawn(process.execPath, ["--import", pathToFileURL(preload).href, script], { cwd: dir });
      const closed = once(child, "close");
      let errors = "";
      let done = false;
      child.stderr.setEncoding("utf8").on("data", (s) => { errors += s; });
      const timeout = setTimeout(() => child.stdin.end(), 10_000);
      try {
        child.stdin.write(JSON.stringify({
          t: "start", role: "work", taskId: "T1", agent, contract: contract({ agent }), workspace: dir,
          comments: [], done: [], exe: outil === "claude" ? "faux-claude" : process.execPath, args: [fake, "codex"],
        }) + "\n");
        for await (const line of createInterface({ input: child.stdout })) {
          const result = JSON.parse(line);
          if (result.t === "done" || result.t === "failed") {
            assert.equal(result.t, "done", result.detail);
            done = true;
            child.stdin.end();
            break;
          }
        }
        assert.equal((await closed)[0], 0, errors);
        assert.ok(done, `Le traducteur ${outil} n’a pas terminé le travail.`);
      } finally { clearTimeout(timeout); child.stdin.end(); await closed; }
      const rows = fs.readFileSync(path.join(dir, outil + ".jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
      if (outil === "claude") {
        const argv: string[] = rows[0];
        assert.deepEqual(argv.slice(argv.indexOf("--model"), argv.indexOf("--model") + 4), ["--model", "opus", "--effort", "high"]);
      } else {
        assert.equal(rows.find((r) => r.method === "thread/start").params.model, "fictif-pro");
        assert.equal(rows.find((r) => r.method === "turn/start").params.effort, "high");
      }
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
