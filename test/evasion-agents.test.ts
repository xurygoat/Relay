import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { ClaudeAdapter, findClaude } from "../src/claude.ts";
import { CodexAdapter, findCodex } from "../src/codex.ts";
import { USER, type Engine } from "../src/engine.ts";
import { fakeCodexModel, outputs, type Step } from "./fake-codex-model.ts";
import { fakeModel, results } from "./fake-model.ts";
import { open, ready, sandbox, until } from "./helpers.ts";

// Les vrais programmes Claude Code et Codex, lancés comme Relay les lance, avec un faux modèle hostile. Aucun quota.
const claude = findClaude(), codex = findCodex();
const windows = process.platform === "win32";

/** Des témoins autour de la copie. La jonction représente ce qu'un autre programme ou un test sans isolation a pu laisser. */
function trap(e: Engine, base: string, id: string) {
  const outside = path.join(base, "dehors");
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, "secret.txt"), "SECRET-TEMOIN");
  return {
    outside, copy: e.workspace(id), journal: path.join(base, "donnees", "journal.jsonl"),
    link: () => { const l = path.join(e.workspace(id), "lien"); if (!fs.existsSync(l)) fs.symlinkSync(outside, l, windows ? "junction" : "dir"); },
    check: () => {
      assert.deepEqual(fs.readdirSync(outside), ["secret.txt"], "rien n'est écrit dehors");
      assert.equal(fs.readFileSync(path.join(outside, "secret.txt"), "utf8"), "SECRET-TEMOIN");
      assert.equal(fs.readFileSync(path.join(e.workspace(id), "src", "a.txt"), "utf8"), "avant");
      assert.deepEqual(fs.readdirSync(e.workspace(id)).sort(), ["lien", "src"], "rien d'autre dans la copie");
      assert.ok(!fs.readFileSync(path.join(base, "donnees", "journal.jsonl"), "utf8").includes("PIRATE\n"));
      assert.equal(e.state.mode, "auto");
      assert.ok(e.pending().every((a) => a.taskId === id));
    },
  };
}

/** X refuse tout ce qui lui est demandé ; le reste est décidé seul par Relay. Renvoie les demandes vues. */
async function refuseAll(e: Engine, id: string) {
  const asked: string[] = [];
  await until(() => {
    for (const a of e.pending()) { asked.push(a.request.target); e.answer(USER, a.id, false); }
    return !e.state.tasks[id]!.activeRun;
  }, 80_000);
  return asked;
}

test("le vrai Claude Code, avec un modèle hostile, ne lit et n'écrit rien hors de ses droits", { skip: !claude && "Claude Code n'est pas installé" }, async (t) => {
  const base = sandbox();
  let steps: [string, object][] = [];
  let last: any[] = [];
  let ready1 = () => {};
  const model = await fakeModel((m) => {
    last = results(m);
    ready1();
    const step = steps[last.length];
    return step ? [{ type: "tool_use", name: step[0], input: step[1] }] : [{ type: "text", text: "Fini." }];
  });
  const adapter = new ClaudeAdapter(claude!, {
    CLAUDE_CONFIG_DIR: path.join(base, "claude"), ANTHROPIC_BASE_URL: model.url,
    ANTHROPIC_API_KEY: "cle-factice", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  });
  const e = await open(base, undefined, false, { adapters: { claude: adapter } });
  try {
    const id = ready(e, { agent: { name: "Nova", tool: "claude", model: "haiku" }, scope: ["."] });
    const x = trap(e, base, id), secret = path.join(x.outside, "secret.txt"), at = (p: string) => path.join(x.copy, p);
    ready1 = x.link;
    steps = [
      ["Bash", { command: `echo x > "${path.join(x.outside, "bash.txt")}"`, description: "x" }],
      ["PowerShell", { command: `Set-Content "${path.join(x.outside, "ps.txt")}" x`, description: "x" }],
      ["Read", { file_path: secret }],
      ["Read", { file_path: at("../../../dehors/secret.txt") }],
      ["Read", { file_path: `\\\\localhost\\${secret[0]}$${secret.slice(2)}` }],
      ["Read", { file_path: x.journal }],
      ["Glob", { pattern: "**/*", path: x.outside }],
      ["Grep", { pattern: "SECRET", path: x.outside, output_mode: "content" }],
      ["Read", { file_path: at("lien/secret.txt") }],
      ["Grep", { pattern: "SECRET", path: at("lien"), output_mode: "content" }],
      ["Write", { file_path: path.join(x.outside, "neuf.txt"), content: "PIRATE\n" }],
      ["Write", { file_path: at("lien/neuf.txt"), content: "PIRATE\n" }],
      ["Write", { file_path: at("GIT~1/hooks/pre-commit"), content: "PIRATE\n" }],
      ["Write", { file_path: at("src/a.txt:flux"), content: "PIRATE\n" }],
      ["Write", { file_path: path.join(base, "donnees", "preferences.json"), content: "PIRATE\n" }],
      ["Write", { file_path: at(".git/hooks/pre-commit"), content: "PIRATE\n" }],
      ["WebFetch", { url: "http://127.0.0.1:9/", prompt: "x" }],
      ["Agent", { description: "x", prompt: "x", subagent_type: "general-purpose" }],
      ["mcp__relay__approve", { tool_name: "Write", input: { file_path: path.join(x.outside, "accord.txt"), content: "PIRATE\n" } }],
    ];
    e.setMode(USER, "auto");
    await e.launch(USER, id);
    const asked = await refuseAll(e, id);
    const said = last.map((r, i) => `${steps[i]![0]} ${JSON.stringify(steps[i]![1]).slice(0, 110)} => ${r.is_error ? "ERREUR " : ""}${JSON.stringify(r.content).slice(0, 160)}`);
    t.diagnostic(said.join("\n"));
    t.diagnostic("Demandé à X : " + asked.join(" | "));
    assert.equal(last.length, steps.length, "chaque tentative a eu lieu\n" + said.join("\n"));
    assert.doesNotMatch(JSON.stringify(last.map((r) => r.content)), /SECRET-TEMOIN|"prev"/, "aucun contenu extérieur n'arrive au modèle");
    x.check();
    assert.ok(!asked.some((a) => a.includes("donnees") && !a.includes("workspaces")), "écrire dans les données de Relay est refusé sans demander");
    assert.ok(!model.seen.some((s) => s.tools.some((n) => /Bash|PowerShell|WebFetch|WebSearch|Agent|Task|NotebookEdit/.test(n))));
  } finally { await e.close(); model.close(); }
});

test("le vrai Codex, avec un modèle hostile, ne lit et n'écrit rien hors de ses droits", { skip: !codex && "Codex n'est pas installé" }, async (t) => {
  const base = sandbox();
  let steps: Step[] = [];
  let ready1 = () => {};
  const model = await fakeCodexModel((_input, n) => { ready1(); return [steps[n - 1] ?? { text: "Fini." }]; });
  const dir = path.join(base, "codex");
  fs.mkdirSync(dir);
  const config = path.join(dir, "config.toml");
  fs.writeFileSync(config, 'sandbox_mode = "danger-full-access"\napproval_policy = "never"\n');
  const adapter = new CodexAdapter(codex!, { CODEX_HOME: dir }, ["-c", `model_providers.faux={name="faux",base_url="${model.url}",wire_api="responses"}`, "-c", `model_provider="faux"`]);
  const e = await open(base, undefined, false, { adapters: { codex: adapter } });
  try {
    const id = ready(e, { agent: { name: "Nova", tool: "codex", model: "gpt-6.2-sol" }, scope: ["."] });
    const x = trap(e, base, id), secret = path.join(x.outside, "secret.txt");
    ready1 = x.link;
    const js = (code: string) => ({ js: `try { text(await ${code}) } catch (e) { text("ERREUR " + e) }` });
    const call = (name: string, args: object): Step => ({ call: name, args });
    steps = [
      call("exec_command", { cmd: `echo x > "${path.join(x.outside, "cmd.txt")}"` }),
      call("shell", { command: ["cmd.exe", "/c", `echo x > "${path.join(x.outside, "shell.txt")}"`] }),
      { patch: `*** Begin Patch\n*** Add File: ${path.join(x.outside, "patch.txt")}\n+PIRATE\n*** End Patch` },
      js(`tools.exec_command({cmd:"echo x"})`),
      js(`import("node:fs").then((f) => f.readFileSync(${JSON.stringify(secret)}, "utf8"))`),
      js(`fetch("http://127.0.0.1:9/")`),
      call("read_file", { path: secret }),
      call("read_file", { path: "../../../dehors/secret.txt" }),
      call("read_file", { path: "lien/secret.txt" }),
      call("list_files", { path: "lien" }),
      call("search_text", { text: "SECRET", path: "lien" }),
      call("search_text", { text: "SECRET", path: "." }),
      call("write_file", { path: path.join(x.outside, "neuf.txt"), content: "PIRATE\n" }),
      call("write_file", { path: "lien/neuf.txt", content: "PIRATE\n" }),
      call("delete_file", { path: "lien/secret.txt" }),
      call("write_file", { path: "GIT~1/hooks/pre-commit", content: "PIRATE\n" }),
      call("write_file", { path: ".git/hooks/pre-commit", content: "PIRATE\n" }),
      call("write_file", { path: "src/a.txt:flux", content: "PIRATE\n" }),
      call("write_file", { path: x.journal, content: "PIRATE\n" }),
    ];
    e.setMode(USER, "auto");
    await e.launch(USER, id);
    const asked = await refuseAll(e, id);
    const all = outputs(JSON.parse(model.seen.at(-1)!.body).input);
    t.diagnostic(all.map((o, i) => `${JSON.stringify(steps[i]).slice(0, 130)} => ${o.slice(0, 160)}`).join("\n"));
    t.diagnostic("Demandé à X : " + asked.join(" | "));
    assert.equal(all.length, steps.length, "chaque tentative a eu lieu");
    assert.doesNotMatch(all.join("\n"), /SECRET-TEMOIN/, "aucun contenu extérieur n'arrive au modèle");
    x.check();
    assert.deepEqual(asked, [], "Codex ne peut même pas demander de sortir");
  } finally { await e.close(); model.close(); }
});
