// Traducteur entre le moteur et le programme officiel Codex (« codex app-server »). Aucune décision n'est prise ici.
import fs from "node:fs";
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import type { LaunchContext } from "./adapter.ts";
import { PROFILE } from "./codex.ts";
import { modelDeadline, modelPages } from "./codex-models.ts";
import { isWrite, prepare, read, ToolError, toolsFor, TOOL_RULES } from "./codex-tools.ts";
import { isTalk, lateResult } from "./exchange.ts";
import { lastJson, systemPrompt, userPrompt } from "./prompts.ts";

type Start = LaunchContext & { exe: string; args: string[]; parkMs?: number; briefing?: string };

const send = (m: object) => {
  const line = Buffer.from(JSON.stringify(m) + "\n");
  for (let i = 0; i < line.length;) {
    try { i += fs.writeSync(1, line, i); } catch (e: any) { if (e.code !== "EAGAIN") throw e; }
  }
};
const minus = (a: Record<string, number>, b: Record<string, number>) => Object.fromEntries(Object.keys(a).map((k) => [k, a[k]! - (b[k] ?? 0)]));
const answers = new Map<string, (a: { allow: boolean; reason?: string }) => void>();
const talks = new Map<string, (text: string) => void>();
/** Messages de X pas encore donnés à Codex. */
let notes: { id: string; text: string }[] = [];
let tell = () => {};
let codex: ChildProcess | undefined;

const input = createInterface({ input: process.stdin });
input.on("line", (line) => {
  const m = JSON.parse(line);
  if (m.t === "start") void main(m);
  if (m.t === "answer") { answers.get(m.id)?.(m); answers.delete(m.id); }
  if (m.t === "note") { notes.push(m); tell(); }
  if (m.t === "exchange_answer") { talks.get(m.id)?.(m.text); talks.delete(m.id); }
});
// Relay a disparu : fermer Codex aussi.
input.on("close", () => { codex?.kill("SIGKILL"); process.exit(0); });

async function main(m: Start) {
  let end: { t: "done" | "failed"; detail: string };
  try { await run(m); end = { t: "done", detail: "" }; } catch (e: any) { end = { t: "failed", detail: e.message }; }
  if (codex && codex.exitCode === null && codex.signalCode === null) {
    const gone = new Promise((r) => codex!.once("exit", r));
    codex.stdin!.end();
    await Promise.race([gone, new Promise((r) => setTimeout(r, 4000))]);
    codex.kill("SIGKILL");
  }
  send(end);
}

async function run(m: Start) {
  const p = spawn(m.exe, [...m.args, "app-server"], { cwd: m.workspace, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  codex = p;
  p.stdin.on("error", () => {});
  let errors = "";
  p.stderr.on("data", (d) => { errors = (errors + d).slice(-1000); });

  let stop!: (e: Error) => void;
  /** Rompu dès que le travail ne doit plus continuer. */
  const broken = new Promise<never>((_r, ko) => { stop = ko; });
  broken.catch(() => {});
  p.once("error", (e) => stop(e));
  p.once("close", (c) => stop(new Error(`Codex s'est fermé (code ${c}). ${errors.trim()}`.trim())));

  let next = 0;
  const calls = new Map<number, (r: any) => void>();
  const write = (o: object) => p.stdin.write(JSON.stringify(o) + "\n");
  const ask = (method: string, params: object): Promise<{ result?: any; error?: any }> =>
    Promise.race([broken, new Promise<any>((r) => { calls.set(++next, r); write({ id: next, method, params }); })]);
  const need = async (method: string, params: object) => {
    const r = await ask(method, params);
    if (r.error) throw new Error(`Codex a refusé ${method} : ${r.error.message}`);
    return r.result;
  };

  const limits = async () => {
    const late = new Promise<{ result?: any }>((r) => setTimeout(() => r({}), 10_000).unref());
    return quota((await Promise.race([ask("account/rateLimits/read", {}), late])).result?.rateLimits);
  };

  // --- Un tour de Codex -------------------------------------------------------
  let thread = "", turn = "", round = 0, live = "", hidden = false, lastText = "";
  let running = false;
  let steering: Promise<unknown> = Promise.resolve();
  let turnDone: (t: any) => void = () => {};
  /** Modification en cours, et sa réponse pour Codex. */
  let pending: Promise<string> | undefined, pendingTool = "";
  let queue: Promise<unknown> = Promise.resolve();
  let before: Record<string, number> | undefined, total: Record<string, number> | undefined;

  /** Demande l'accord du moteur, puis écrit. Le résultat dit toujours clairement ce qui s'est passé. */
  async function change(id: string, name: string, args: any): Promise<{ ok: boolean; text: string }> {
    const c = prepare(m.workspace, name, args);
    const answer = new Promise<{ allow: boolean; reason?: string }>((r) => answers.set(id, r));
    send({ t: "request", id, action: c.action });
    const a = await answer;
    if (!a.allow) return { ok: false, text: `Modification de ${c.rel} refusée : ${a.reason ?? "refusée par X"}. N'essaie pas de contourner ce refus.` };
    try { c.apply(); } catch (e: any) {
      send({ t: "finished", id, ok: false, detail: e.message });
      return { ok: false, text: `Modification de ${c.rel} acceptée, mais l'écriture a échoué : ${e.message}` };
    }
    send({ t: "finished", id, ok: true, detail: "" });
    return { ok: true, text: `Modification de ${c.rel} acceptée et faite.` };
  }

  /** Le moteur transmet au collègue et renvoie sa réponse. */
  async function talk(id: string, name: string, args: unknown): Promise<{ ok: boolean; text: string }> {
    const answer = new Promise<string>((r) => talks.set(id, r));
    send({ t: "exchange", id, tool: name, args });
    return { ok: true, text: await answer };
  }

  function useTool(rpcId: unknown, q: any) {
    const reply = (ok: boolean, text: string) => write({ id: rpcId, result: { contentItems: [{ type: "inputText", text }], success: ok } });
    const failed = (e: any) => { if (e instanceof ToolError) return e.message; throw e; };
    if (!toolsFor(m).some((t) => t.name === q.tool)) return reply(false, "Outil inconnu.");
    if (!isWrite(q.tool) && !isTalk(q.tool)) {
      try { const r = read(m.workspace, q.tool, q.arguments); send({ t: "activity", text: r.activity }); reply(true, r.text); } catch (e) { reply(false, failed(e)); }
      return;
    }
    const mine = round;
    // Une modification ou un échange à la fois : la suivante part toujours du vrai contenu.
    queue = queue.then(async () => {
      if (mine !== round || pending) return;
      let parked: Promise<boolean> | undefined;
      const work = (isTalk(q.tool) ? talk : change)(q.callId, q.tool, q.arguments).catch((e) => ({ ok: false, text: failed(e) }));
      pending = work.then((r) => r.text);
      pendingTool = q.tool;
      // Pendant une longue attente, Codex rappellerait son modèle sans arrêt : on l'arrête, et il reprendra avec la réponse.
      const timer = setTimeout(() => { parked = ask("turn/interrupt", { threadId: thread, turnId: turn }).then((x) => !x.error, () => false); }, m.parkMs ?? 20_000);
      const r = await work;
      clearTimeout(timer);
      if ((await parked) || mine !== round) return;
      pending = undefined;
      // Un message de X arrivé pendant l'attente passe avant la suite.
      tell();
      await steering;
      reply(r.ok, r.text);
    }).catch(stop);
  }

  const shown = (text: string) => (m.role === "work" ? text : text.replace(/```(?:json)?\s*\n[\s\S]*?(```|$)/g, "")).trim();
  const quota = (r: any) => {
    const windows = [r?.primary, r?.secondary].filter((w) => Number.isFinite(w?.usedPercent) && Number.isFinite(w?.resetsAt)).map((w) => ({
      name: w.windowDurationMins === 300 ? "5 heures" : w.windowDurationMins === 10_080 ? "7 jours" : w.windowDurationMins ? `${Math.round(w.windowDurationMins / 60)} heures` : "Codex",
      usedPercent: Math.round(w.usedPercent), resetsAt: new Date(w.resetsAt * 1000).toISOString(),
    }));
    if (windows.length) send({ t: "quota", windows });
    return windows;
  };

  function onEvent(method: string, d: any) {
    if (method === "configWarning") return stop(new Error(`Codex a ignoré un réglage de protection ou de configuration : ${d.summary}. Relay ne le lance pas.`));
    if (d?.threadId && thread && d.threadId !== thread) return;
    if (method === "turn/started") turn = d.turn.id;
    if (method === "turn/completed") turnDone(d.turn);
    if (method === "thread/tokenUsage/updated") {
      // À la reprise d'une session, Codex redonne d'abord l'ancien total.
      if (!turn) before = d.tokenUsage.total;
      else { before ??= minus(d.tokenUsage.total, d.tokenUsage.last); total = d.tokenUsage.total; }
    }
    if (method === "item/started") {
      if (d.item.type === "agentMessage") { live = ""; hidden = false; }
      // Codex n'a normalement aucun de ces outils : leur présence veut dire que les verrous n'ont pas marché.
      if (["commandExecution", "mcpToolCall", "webSearch", "collabAgentToolCall"].includes(d.item.type)) stop(new Error("Codex a utilisé un outil que Relay avait retiré. Il a été arrêté."));
    }
    if (method === "item/agentMessage/delta") {
      live += d.delta;
      if (m.role !== "work" && /```|^\s*\{/m.test(live)) hidden = true;
      if (!hidden) send({ t: "delta", text: d.delta });
    }
    if (method === "item/completed" && d.item.type === "agentMessage") {
      lastText = d.item.text;
      const text = shown(lastText);
      if (text && !(m.role !== "work" && text.startsWith("{"))) send({ t: "message", text });
    }
  }

  createInterface({ input: p.stdout }).on("line", (line) => {
    try {
      let e: any;
      try { e = JSON.parse(line); } catch { return; }
      if (e.method === undefined) { calls.get(e.id)?.(e); calls.delete(e.id); }
      else if (e.id === undefined) onEvent(e.method, e.params);
      else if (e.method === "item/tool/call" && e.params.threadId === thread) useTool(e.id, e.params);
      else if (/requestApproval$/.test(e.method)) write({ id: e.id, result: { decision: "decline" } });
      else write({ id: e.id, error: { code: -32601, message: "Relay ne permet pas cette demande." } });
    } catch (x: any) { stop(x); }
  });

  // --- Préparation --------------------------------------------------------------
  await need("initialize", { clientInfo: { name: "relay", title: "Relay", version: "0.0.1" }, capabilities: { experimentalApi: true } });
  write({ method: "initialized" });
  const { account, requiresOpenaiAuth } = await need("account/read", { refreshToken: false });
  if (requiresOpenaiAuth && !account) throw new Error("Codex n'est pas connecté. Ouvre un terminal et lance « codex login ».");
  if (account?.type === "apiKey") throw new Error("Codex est connecté avec une clé API, qui serait facturée. Connecte-le avec ton compte ChatGPT.");
  const model = m.agent.model;
  if (model) {
    const models = await modelDeadline(modelPages(need)).catch(() => {
      throw new Error("Liste des modèles Codex non disponible. Choisis le modèle par défaut pour continuer.");
    });
    if (!models.some((item) => item.model === model)) {
      throw new Error(`Le modèle Codex « ${model} » n'est plus disponible. Choisis un autre modèle ou le modèle par défaut.`);
    }
  }
  if (account) {
    const full = (await limits()).find((w) => w.usedPercent >= 100);
    if (full) throw new Error(`Le quota Codex (${full.name}) est épuisé jusqu'au ${new Date(full.resetsAt).toLocaleString("fr-CA", { dateStyle: "long", timeStyle: "short" })}.`);
  }
  // Les serveurs MCP de X sont des programmes : ils ne sont pas lancés par Relay.
  const { config } = await need("config/read", { cwd: m.workspace });
  const mcp = Object.fromEntries(Object.keys(config.mcp_servers ?? {}).map((k) => [k, { enabled: false }]));
  const common = {
    cwd: m.workspace, permissions: PROFILE, approvalPolicy: "never", approvalsReviewer: "user",
    developerInstructions: `${systemPrompt(m)}\n${TOOL_RULES}`, config: { mcp_servers: mcp },
    ...(model ? { model } : {}),
  };
  let opened = m.session ? (await ask("thread/resume", { ...common, threadId: m.session, excludeTurns: true })).result : undefined;
  // Une session peut être ancienne ou avoir été ouverte avec un autre modèle.
  if (!opened || (model && opened.model !== model)) {
    opened = await need("thread/start", { ...common, environments: [], dynamicTools: toolsFor(m) });
  }
  if (opened.activePermissionProfile?.id !== PROFILE || opened.sandbox?.type !== "readOnly" || opened.sandbox.networkAccess !== false || opened.approvalPolicy !== "never") {
    throw new Error("Codex n'a pas activé la protection demandée. Relay ne le lance pas.");
  }
  if (model && opened.model !== model) throw new Error(`Codex n'a pas ouvert la conversation avec le modèle « ${model} ».`);
  thread = opened.thread.id;
  send({ t: "session", session: thread });

  // --- Travail ------------------------------------------------------------------
  let text = m.briefing ?? userPrompt(m);
  /** Donne le message pendant le tour, jamais pendant une attente qui peut arrêter le tour. Sinon, il ouvrira le suivant. */
  tell = () => {
    steering = steering.then(async () => {
      while (notes[0] && running && !pending) {
        const n = notes[0];
        const r = await ask("turn/steer", { threadId: thread, expectedTurnId: turn, input: [{ type: "text", text: n.text }] });
        if (r.error) return;
        notes.shift();
        send({ t: "noted", id: n.id });
      }
    }).catch(() => {});
  };
  /** Messages restés sans tour : ils ouvrent le suivant, et ne sont annoncés reçus qu'une fois ce tour parti. */
  let carried: string[] = [];
  const left = () => { const all = notes; notes = []; carried = all.map((n) => n.id); return all.map((n) => n.text); };
  try {
    for (;;) {
      round++;
      lastText = "";
      const ended = new Promise<any>((r) => { turnDone = r; });
      // Sans environnement, Codex n'a ni terminal ni fichiers, même si un réglage plus haut n'était pas suivi.
      turn = (await need("turn/start", {
        threadId: thread, input: [{ type: "text", text }], environments: [],
        ...(m.agent.effort ? { effort: m.agent.effort } : {}),
      })).turn.id;
      for (const id of carried) send({ t: "noted", id });
      carried = [];
      running = true;
      tell();
      const t = await Promise.race([broken, ended]);
      running = false;
      await steering;
      if (pending) {
        // Codex s'est arrêté pendant qu'une modification attendait X.
        const result = await Promise.race([broken, pending]);
        pending = undefined;
        text = `${[...left(), lateResult(pendingTool, result, `[resultat ${randomUUID()}]`)].join("\n\n")}\nContinue la tâche. Si tu avais demandé d'autres modifications en même temps, elles n'ont pas été faites.`;
        continue;
      }
      if (t.status !== "completed") {
        const why = t.error?.codexErrorInfo === "usageLimitExceeded" ? "Le quota Codex est épuisé." : t.error?.message ?? "";
        throw new Error(`Codex s'est arrêté avant la fin. ${why}`.trim());
      }
      if (notes.length) { text = left().join("\n\n"); continue; }
      break;
    }
  } finally {
    if (total) {
      // Une session reprise compte aussi l'ancien travail : on ne garde que celui-ci. « input » exclut le cache, comme pour Claude.
      const spent = minus(total, before!);
      const used = (k: string) => Math.max(0, spent[k] ?? 0);
      const [cacheRead, cacheWrite] = [used("cachedInputTokens"), used("cacheWriteInputTokens")];
      send({ t: "usage", tokens: { input: Math.max(0, used("inputTokens") - cacheRead - cacheWrite), output: used("outputTokens"), cacheRead, cacheWrite } });
    }
  }
  if (account) await limits();
  const json = m.role === "work" ? undefined : lastJson(lastText);
  if (m.role === "plan" && (json?.taches || json?.questions)) send({ t: "plan", plan: json });
  else if (m.role === "plan" && typeof json?.name === "string" && json.args) send({ t: "intent", intent: json });
  if (m.role === "reply") send({ t: "reply", text: lastText });
  if (m.role === "review") {
    if (typeof json?.ok !== "boolean") throw new Error("Le vérificateur n'a pas donné d'avis clair");
    send({ t: "verdict", ok: json.ok, detail: json.detail });
  }
}
