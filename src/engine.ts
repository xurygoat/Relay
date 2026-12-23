import fs from "node:fs";
import path from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
import {
  ACTION_KINDS, Refused,
  type Action, type ActionRequest, type AgentRef, type FileChange, type Actor, type Contract, type EventRecord, type Evidence,
  type Mode, type Role, type Run, type State, type StateChange, type Task, type TaskState,
} from "./types.ts";
import { TEXTS, type TextCode } from "./texts.ts";
import { Journal } from "./journal.ts";
import { lock } from "./lock.ts";
import { apply, emptyState } from "./state.ts";
import { canMove, LAUNCHABLE } from "./states.ts";
import { missingFields } from "./contract.ts";
import { decide } from "./permissions.ts";
import { inScope } from "./paths.ts";
import { changedFiles, fileHash, fingerprint, prepareWorkspace, snapshot, type Snapshot } from "./workspace.ts";
import { applyFiles, checkTargets, filesDiff, undoFiles, type FileDiff } from "./project.ts";
import { editPlan, toContracts, withoutTask, type PlannedTask, type TaskChange } from "./plan.ts";
import { briefing, problems } from "./briefing.ts";
import { heldBy, nextLaunches, report, situation, type Launch } from "./follow.ts";
import { cleanEnv, isAlive, killTree } from "./process.ts";
import type { Adapter, LaunchContext, ToolInfo } from "./adapter.ts";

export const USER: Actor = { kind: "user", name: "X" };
export const ATLAS: Actor = { kind: "atlas", name: "Atlas" };
const ENGINE: Actor = { kind: "engine", name: "Relay" };
const MAX_PARALLEL = 2;
const MAX_LINE = 1_000_000;
const BAD_PLAN = "Plan inutilisable. ";

interface Live {
  child: ChildProcess;
  t0: number;
  stopping: boolean;
  /** Temps passé à attendre X, retiré du temps de travail. */
  waitedMs: number;
  waitingSince?: number;
  plan?: unknown;
  /** Fin annoncée par l'agent, appliquée quand son programme est fermé. */
  result?: { outcome: "done" | "failed" | "protocol" | "stopped"; detail: string };
  verdict?: { ok: boolean; detail: string };
  finished: Promise<void>;
}

export interface Options {
  dataDir: string;
  projectDir: string;
  adapters: Record<string, Adapter>;
  onEvent?: (e: EventRecord) => void;
  /** Texte en direct, pas encore enregistré. */
  onDelta?: (runId: string, text: string) => void;
}

/** Seule autorité sur l'état. L'interface, Atlas et les agents passent tous par ces méthodes. */
export class Engine {
  readonly state: State = emptyState();
  readonly events: EventRecord[] = [];
  private opt: Options;
  private journal: Journal;
  private unlock: () => Promise<void> = async () => {};
  private live = new Map<string, Live>();
  private launching = new Set<string>();
  private closing = false;

  private constructor(opt: Options) {
    this.opt = opt;
    this.journal = new Journal(opt.dataDir);
  }

  static async open(opt: Options): Promise<Engine> {
    fs.mkdirSync(path.join(opt.dataDir, "runs"), { recursive: true });
    for (const d of ["workspaces", "bases", "sauvegardes"]) fs.mkdirSync(path.join(opt.dataDir, d), { recursive: true });
    const projectDir = fs.realpathSync.native(opt.projectDir);
    const data = fs.realpathSync.native(opt.dataDir);
    const rel = path.relative(projectDir, data);
    if (rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel))) throw new Error("Le dossier de données doit être hors du projet");
    const engine = new Engine({ ...opt, projectDir, dataDir: data });
    engine.unlock = await lock(data);
    try {
      const old = engine.journal.open();
      for (const e of old) { apply(engine.state, e); engine.events.push(e); }
      if (old.length === 0) engine.record("project.opened", USER, { projectDir });
      else if (engine.state.projectDir !== projectDir) throw new Error("Ce dossier de données appartient à un autre projet");
      if (old.length > 0) await engine.recover();
      return engine;
    } catch (e) {
      engine.journal.close();
      await engine.unlock();
      throw e;
    }
  }

  /** Fermeture normale : arrête les agents et classe leur travail avant de partir. */
  async close() {
    this.closing = true;
    for (const l of [...this.live.values()]) { l.stopping = true; killTree(l.child); await l.finished; }
    this.journal.close();
    await this.unlock();
  }

  workspace(taskId: string) { return path.join(this.opt.dataDir, "workspaces", taskId); }

  // --- Réglages -------------------------------------------------------------

  setMode(actor: Actor, mode: Mode) { this.userOnly(actor); this.record("settings.mode", actor, { mode }); }
  setPaused(actor: Actor, paused: boolean) { this.userOnly(actor); this.record("settings.pause", actor, { paused }); }
  setCap(actor: Actor, cap: State["cap"]) {
    this.userOnly(actor);
    if (![cap.launches, cap.workMs].every((n) => Number.isFinite(n) && n >= 0)) throw new Refused("incomplete", TEXTS.incomplete);
    this.record("settings.cap", actor, { cap });
  }

  /** Mesures du jour, séparées et jamais converties. undefined : non disponible. */
  usage() {
    const day = new Date();
    day.setHours(0, 0, 0, 0);
    const runs = Object.values(this.state.runs).filter((r) => Date.parse(r.startedAt) >= day.getTime());
    const tokens = runs.flatMap((r) => this.state.tokens[r.id] ?? []);
    const running = [...this.live.values()].reduce((n, l) => n + this.workMs(l), 0);
    return {
      launches: runs.length,
      workMs: Math.round(runs.reduce((n, r) => n + (r.ended?.workMs ?? 0), 0) + running),
      workMsIsMinimum: runs.some((r) => r.ended?.workMsIsMinimum),
      atlasLaunches: runs.filter((r) => r.role === "plan").length,
      tokens: tokens.length ? tokens.reduce((a, b) => ({
        input: a.input + b.input, output: a.output + b.output,
        cacheRead: a.cacheRead + b.cacheRead, cacheWrite: a.cacheWrite + b.cacheWrite,
      })) : undefined,
      money: undefined,
      officialQuota: undefined,
    };
  }

  private workMs(l: Live) {
    const now = performance.now();
    return now - l.t0 - l.waitedMs - (l.waitingSince !== undefined ? now - l.waitingSince : 0);
  }

  // --- Atlas et plans -------------------------------------------------------

  /** Outils proposés à Atlas lors de la dernière demande. */
  private atlasTools: ToolInfo[] = [];

  /** X écrit à Atlas. Il lit une copie du projet, sans les secrets, et répond ou propose un plan. */
  async askAtlas(actor: Actor, text: string, agent: AgentRef, tools: ToolInfo[] = []): Promise<string> {
    this.userOnly(actor);
    if (text.trim() === "") throw this.refuse("incomplete");
    const code = this.atlasRefusal(agent);
    if (code) throw this.refuse(code);
    this.atlasTools = tools;
    const dir = this.workspace("ATLAS");
    fs.rmSync(dir, { recursive: true, force: true });
    prepareWorkspace(this.opt.projectDir, dir);
    const open = this.state.plans.find((p) => !p.decided);
    const problem = this.planProblem();
    // Une conversation appartient à un outil. En changeant d'outil, Atlas repart avec les derniers messages.
    const session = this.state.atlasSession?.tool === agent.tool ? this.state.atlasSession.id : undefined;
    const past = this.recentChat();
    this.record("chat.message", actor, { text });
    const ctx: LaunchContext = {
      taskId: "", role: "plan", agent, workspace: dir, comments: [], done: [], request: text, tools,
      ...(open ? { openPlan: this.planTasks(open.id) } : {}),
      ...(problem ? { planProblem: problem } : {}),
      ...(Object.values(this.state.tasks).some((t) => t.acceptedVersion > 0) ? { situation: situation(this.state, this.followed()) } : {}),
      ...(session ? { session } : past.length ? { history: past } : {}),
    };
    return this.start(actor, ctx, this.opt.adapters[agent.tool]!, 0, false);
  }

  private recentChat(): string[] {
    return this.events.filter((e) => e.type === "chat.message" || (e.type === "agent.message" && this.state.runs[e.data.runId]?.role === "plan"))
      .slice(-10).map((e) => `${e.type === "chat.message" ? "X" : "Atlas"} : ${String(e.data.text).slice(0, 1000)}`);
  }

  private atlasRefusal(agent: AgentRef): TextCode | null {
    if (this.closing || this.state.paused) return "engine_paused";
    if (this.state.atlasRun) return "atlas_busy";
    if (!Object.hasOwn(this.opt.adapters, agent.tool)) return "no_adapter";
    const u = this.usage();
    return u.launches >= this.state.cap.launches || u.workMs >= this.state.cap.workMs ? "cap" : null;
  }

  /** Le plan d'Atlas devient des tâches en brouillon. Rien n'est lancé. */
  private receivePlan(run: Run, plan: unknown) {
    const made = toContracts(plan, run.agent, Object.keys(this.state.tasks).length, this.atlasTools);
    for (const t of made.tasks) {
      const bad = missingFields(t.contract);
      if (bad.length > 0) throw new Refused("incomplete", `${TEXTS.incomplete} : ${bad.join(", ")}`);
    }
    for (const p of this.state.plans) if (!p.decided) this.dropPlan(ATLAS, p.id, TEXTS.plan_replaced);
    const request = this.events.findLast((e) => e.type === "chat.message" && e.actor.kind === "user")?.data.text ?? "";
    this.record("plan.proposed", ATLAS, { planId: randomUUID(), runId: run.id, request, summary: made.summary, tasks: made.tasks, reason: TEXTS.created });
  }

  /** Raison du dernier refus, seulement si la toute dernière réponse d'Atlas était un plan inutilisable. */
  private planProblem(): string | undefined {
    const last = this.events.findLast((e) => e.type === "run.ended" && this.state.runs[e.data.runId]?.role === "plan");
    return last?.data.detail.startsWith(BAD_PLAN) ? last.data.detail.slice(BAD_PLAN.length) : undefined;
  }

  private planTasks(planId: string): PlannedTask[] {
    return this.openPlan(planId).taskIds.map((taskId) => ({ taskId, contract: this.task(taskId).contracts.at(-1)! }));
  }

  /** X modifie une tâche du plan avant de l'accepter. L'ancienne version reste dans le journal. */
  editPlanTask(actor: Actor, planId: string, taskId: string, change: TaskChange, tools: ToolInfo[]) {
    this.userOnly(actor);
    this.savePlan(actor, planId, taskId, (tasks) => editPlan(tasks, taskId, change, tools));
  }

  removePlanTask(actor: Actor, planId: string, taskId: string) {
    this.userOnly(actor);
    if (this.openPlan(planId).taskIds.length === 1) throw new Refused("bad_state", "C'est la seule tâche du plan : refuse plutôt le plan");
    this.savePlan(actor, planId, taskId, (tasks) => withoutTask(tasks, taskId), true);
  }

  /** Tout dans un seul enregistrement : un arrêt au milieu ne laisse pas un plan à moitié modifié. */
  private savePlan(actor: Actor, planId: string, taskId: string, make: (tasks: PlannedTask[]) => PlannedTask[], removed = false) {
    const before = this.planTasks(planId);
    if (!before.some((t) => t.taskId === taskId)) throw this.refuse("unknown_task");
    if (before.some((t) => this.task(t.taskId).state !== "draft")) throw this.refuse("bad_state");
    const tasks = make(before).filter((t) => JSON.stringify(t.contract) !== JSON.stringify(this.task(t.taskId).contracts.at(-1)));
    if (tasks.length === 0 && !removed) return;
    for (const t of tasks) {
      const bad = missingFields(t.contract);
      if (bad.length > 0) throw new Refused("incomplete", `${TEXTS.incomplete} : ${bad.join(", ")}`);
    }
    this.record("plan.edited", actor, { planId, tasks, ...(removed ? { removed: taskId } : {}) },
      removed ? { taskId, to: "cancelled", reason: TEXTS.plan_removed } : undefined);
  }

  acceptPlan(actor: Actor, planId: string) {
    this.userOnly(actor);
    const p = this.openPlan(planId);
    for (const id of p.taskIds) if (this.task(id).state === "draft") this.acceptContract(actor, id, this.task(id).contracts.length);
    this.record("plan.decided", actor, { planId, decision: "accepted" });
  }

  refusePlan(actor: Actor, planId: string) {
    this.userOnly(actor);
    this.openPlan(planId);
    this.dropPlan(actor, planId, TEXTS.plan_refused);
  }

  private openPlan(planId: string) {
    const p = this.state.plans.find((x) => x.id === planId);
    if (!p || p.decided) throw this.refuse("bad_state");
    return p;
  }

  private dropPlan(actor: Actor, planId: string, reason: string) {
    for (const taskId of this.state.plans.find((p) => p.id === planId)!.taskIds) {
      if (this.task(taskId).state === "draft") this.record("task.changed", actor, { taskId }, { taskId, to: "cancelled", reason });
    }
    this.record("plan.decided", actor, { planId, decision: "refused" });
  }

  /** X ajoute des fichiers au périmètre : nouvelle version du contrat, acceptée tout de suite. */
  widenScope(actor: Actor, taskId: string, paths: string[]) {
    this.userOnly(actor);
    const c = this.contract(this.task(taskId));
    if (this.task(taskId).activeRun) throw this.refuse("already_running");
    const version = this.proposeContract(actor, taskId, { ...c, scope: [...new Set([...c.scope, ...paths])] });
    this.acceptContract(actor, taskId, version);
  }

  /** Fichiers que l'agent voulait modifier hors du périmètre, pendant son dernier lancement. */
  outsideWishes(taskId: string): string[] {
    const run = Object.values(this.state.runs).filter((r) => r.taskId === taskId && r.role === "work").at(-1);
    const scope = this.contract(this.task(taskId)).scope;
    const wishes = Object.values(this.state.actions)
      .filter((a) => a.runId === run?.id && a.status === "denied" && a.reason === TEXTS.out_of_scope)
      .map((a) => path.relative(this.workspace(taskId), path.resolve(this.workspace(taskId), a.request.target)).split(path.sep).join("/"));
    return [...new Set(wishes)].filter((p) => !p.startsWith("..") && !path.isAbsolute(p) && !inScope(p, scope));
  }

  // --- Contrats -------------------------------------------------------------

  createTask(actor: Actor, contract: Contract): string {
    if (actor.kind === "agent") throw this.refuse("user_only");
    this.checkContract(contract);
    const taskId = "T" + (Object.keys(this.state.tasks).length + 1);
    this.record("task.created", actor, { taskId, contract, reason: TEXTS.created });
    return taskId;
  }

  proposeContract(actor: Actor, taskId: string, contract: Contract): number {
    const t = this.task(taskId);
    if (["validated", "cancelled"].includes(t.state)) throw this.refuse("bad_state");
    this.checkContract(contract, taskId);
    this.record("contract.proposed", actor, { taskId, contract, version: t.contracts.length + 1 });
    return t.contracts.length;
  }

  /** X accepte une version précise : une version arrivée entre-temps n'est pas acceptée par erreur. */
  acceptContract(actor: Actor, taskId: string, version: number) {
    this.userOnly(actor);
    const t = this.task(taskId);
    if (version !== t.contracts.length) throw this.refuse("not_accepted");
    if (t.activeRun || this.launching.has(taskId) || !canMove(t.state, "ready")) throw this.refuse("bad_state");
    this.record("contract.accepted", actor, { taskId, version }, { taskId, to: "ready", reason: TEXTS.accepted });
  }

  // --- Lancement ------------------------------------------------------------

  async launch(actor: Actor, taskId: string, role: "work" | "review" = "work"): Promise<string> {
    const t = this.task(taskId);
    const refusal = this.launchRefusal(actor, t, role);
    if (refusal) throw this.refuseLaunch(actor, t, refusal);
    this.launching.add(taskId);
    try {
      const contract = this.contract(t);
      const agent = role === "work" ? contract.agent : contract.reviewer!;
      const adapter = this.opt.adapters[agent.tool]!;
      const dir = this.workspace(taskId);
      prepareWorkspace(this.opt.projectDir, dir, this.baseFile(taskId));
      let safe = false;
      try { safe = (await adapter.probeProtection(dir)) === true; } catch { /* un essai raté ne protège pas */ }
      if (contract.protection === "isolated" && !safe) throw this.refuseLaunch(actor, t, "protection");
      // L'essai a pris du temps : tout revérifier avant de lancer.
      const late = this.closing ? "engine_paused" : this.launchRefusal(actor, t, role, true);
      if (late) throw this.refuseLaunch(actor, t, late);
      const past = Object.values(this.state.runs).filter((r) => r.taskId === taskId && r.role === role);
      // Reprendre la conversation seulement après une coupure. Une correction repart avec une consigne courte.
      const resume = role === "work" && ["paused", "interrupted"].includes(t.state) && past.at(-1)?.agent.tool === agent.tool;
      const session = resume ? t.sessions[role] : undefined;
      const ctx: LaunchContext = {
        taskId, role, agent, contract, workspace: dir, comments: t.comments,
        done: Object.values(this.state.actions).filter((a) => a.taskId === taskId && a.status === "done")
          .map((a) => ({ kind: a.request.kind, target: a.request.target })),
        ...(session ? { session } : {}),
        handoffs: contract.dependencies.map((d) => {
          const dep = this.task(d);
          const last = this.events.findLast((x) => x.type === "agent.message" && x.data.taskId === d && this.state.runs[x.data.runId]?.role === "work");
          return { taskId: d, objective: this.contract(dep).objective, summary: String(last?.data.text ?? "").slice(0, 2000), files: dep.applied?.files.map((f) => f.path) ?? [] };
        }),
        ...(role === "review" ? { diff: this.diff(taskId).map((f) => f.text).join("\n") } : {}),
      };
      const goal = this.state.plans.find((p) => p.taskIds.includes(taskId) && p.taskIds.length > 1)?.summary;
      ctx.briefing = briefing({
        role, contract, comments: t.comments, problems: problems(t, role, this.lastWork(taskId)), started: past.length > 0,
        ...(goal ? { goal } : {}), ...(ctx.handoffs ? { handoffs: ctx.handoffs } : {}), ...(ctx.diff !== undefined ? { diff: ctx.diff } : {}),
      });
      return this.start(actor, ctx, adapter, t.acceptedVersion, safe);
    } finally {
      this.launching.delete(taskId);
    }
  }

  /** Mode automatique : lance ce qui peut l'être. Ne touche jamais à une tâche incertaine. */
  async runReady(): Promise<string[]> {
    const started: string[] = [];
    if (this.state.mode !== "auto" || this.state.paused) return started;
    const tried = new Set<string>();
    while (this.live.size < MAX_PARALLEL) {
      // Recalculé après chaque lancement : une tâche partie peut en retenir une autre.
      const next: Launch | undefined = nextLaunches(this.state, this.followed()).find((n) => !tried.has(n.taskId));
      if (!next) break;
      tried.add(next.taskId);
      try {
        started.push(await this.launch(ATLAS, next.taskId, next.role));
      } catch (e) {
        if (!(e instanceof Refused)) throw e;
      }
    }
    return started;
  }

  /** Atlas fait le point avec X quand un plan n'avance plus sans lui. Aucun quota. */
  reportPlans() {
    if (this.closing) return;
    for (const p of this.state.plans) {
      const r = report(this.state, p, this.followed());
      if (r) this.record("atlas.report", ATLAS, { planId: p.id, ...r });
    }
  }

  private followed() { return { launching: this.launching, needsReview: (t: Task) => this.needsReview(t) }; }

  private lastWork(taskId: string) {
    const run = Object.values(this.state.runs).filter((r) => r.taskId === taskId && r.role === "work").at(-1);
    const end = run && this.events.findLast((e) => e.type === "run.ended" && e.data.runId === run.id);
    return run && { run, detail: String(end?.data.detail ?? "") };
  }

  private launchRefusal(actor: Actor, t: Task, role: "work" | "review", mine = false): TextCode | null {
    if (actor.kind === "agent") return "user_only";
    if (this.state.paused) return "engine_paused";
    if (actor.kind !== "user" && this.state.mode === "manual") return "manual_launch";
    if (t.activeRun || (!mine && this.launching.has(t.id))) return "already_running";
    if (role === "work" ? !LAUNCHABLE.includes(t.state) : !(t.state === "to_verify" && this.needsReview(t))) return "bad_state";
    if (t.acceptedVersion === 0 || t.acceptedVersion !== t.contracts.length) return "not_accepted";
    const c = this.contract(t);
    if (c.dependencies.some((d) => this.state.tasks[d]?.state !== "validated")) return "deps";
    if (role === "work" && heldBy(this.state, t, this.launching)) return "overlap";
    if (!Object.hasOwn(this.opt.adapters, (role === "work" ? c.agent : c.reviewer!).tool)) return "no_adapter";
    const u = this.usage();
    if (u.launches >= this.state.cap.launches || u.workMs >= this.state.cap.workMs) return "cap";
    return null;
  }

  private start(actor: Actor, ctx: LaunchContext, adapter: Adapter, contractVersion: number, safe: boolean): string {
    const { taskId, role, agent, workspace: dir } = ctx;
    const runId = randomUUID();
    const command = adapter.command();
    const extra = adapter.extra(ctx);
    fs.writeFileSync(this.runFile(runId), JSON.stringify(snapshot(dir)), { flush: true });

    this.record("run.starting", actor,
      { runId, taskId, role, agent, contractVersion, protectionVerified: safe },
      role === "work" ? { taskId, to: "running", reason: TEXTS.launched } : undefined);

    const child = spawn(command.file, command.args, {
      cwd: dir, env: { ...cleanEnv(), ...adapter.env }, stdio: ["pipe", "pipe", "ignore"],
      windowsHide: true, detached: process.platform !== "win32",
    });
    let finish!: () => void;
    const live: Live = { child, t0: performance.now(), stopping: false, waitedMs: 0, finished: new Promise((r) => { finish = r; }) };
    this.live.set(runId, live);

    const out = createInterface({ input: child.stdout! });
    out.on("line", (line) => {
      if (live.result) return;
      try {
        this.onLine(runId, live, line);
      } catch (e) {
        // Sans journal, plus rien ne doit être autorisé.
        killTree(child);
        throw e;
      }
    });
    child.stdin!.on("error", () => { /* l'agent est parti : « close » s'en occupe */ });
    let ended = false;
    const end = () => {
      if (ended) return;
      ended = true;
      this.live.delete(runId);
      try { this.finishRun(runId, live); } finally { finish(); }
    };
    child.on("error", end);
    child.on("close", end);

    if (child.pid) {
      this.record("run.spawned", ENGINE, { runId, taskId, pid: child.pid });
      this.send(live, { t: "start", ...ctx, ...extra });
    }
    return runId;
  }

  // --- Messages de l'agent --------------------------------------------------

  private onLine(runId: string, live: Live, line: string) {
    const run = this.state.runs[runId]!;
    const { taskId } = run;
    const me: Actor = { kind: "agent", name: run.agent.name };
    const violation = (detail: string) => {
      live.result = { outcome: "protocol", detail };
      killTree(live.child);
    };
    let m: any;
    try { m = line.length > MAX_LINE ? null : JSON.parse(line); } catch { m = null; }
    if (!m || typeof m !== "object") return violation("ligne illisible");

    switch (m.t) {
      case "message":
        this.record("agent.message", me, { runId, taskId, text: String(m.text).slice(0, 20_000) });
        return;
      case "delta": this.opt.onDelta?.(runId, String(m.text)); return;
      case "activity":
        this.record("agent.activity", me, { runId, taskId, text: String(m.text).slice(0, 500) });
        return;
      case "session":
        if (typeof m.session === "string" && /^[\w-]{1,100}$/.test(m.session)) this.record("run.session", me, { runId, taskId, session: m.session });
        return;
      case "usage": {
        const k = m.tokens ?? {};
        const n = (v: unknown) => (Number.isFinite(v) && (v as number) >= 0 ? v as number : 0);
        this.record("usage.reported", me, { runId, taskId, tokens: { input: n(k.input), output: n(k.output), cacheRead: n(k.cacheRead), cacheWrite: n(k.cacheWrite) } });
        return;
      }
      case "quota": {
        const windows = (Array.isArray(m.windows) ? m.windows : [])
          .filter((w: any) => typeof w?.name === "string" && Number.isFinite(w.usedPercent) && typeof w.resetsAt === "string").slice(0, 5)
          .map((w: any) => ({ name: w.name, usedPercent: w.usedPercent, resetsAt: w.resetsAt }));
        if (windows.length) this.record("quota.reported", me, { runId, taskId, tool: run.agent.tool, quota: { windows, at: new Date().toISOString() } });
        return;
      }
      case "plan":
        if (run.role !== "plan") return violation("plan hors rôle");
        live.plan = m.plan;
        return;
      case "request": {
        if (run.role === "plan") return violation("Atlas ne peut pas agir");
        const r = m.action;
        if (typeof m.id !== "string" || !ACTION_KINDS.includes(r?.kind) || typeof r.target !== "string") return violation("demande invalide");
        const actionId = `${runId}:${m.id}`;
        if (Object.hasOwn(this.state.actions, actionId)) return violation("demande en double");
        const request: ActionRequest = { kind: r.kind, target: r.target };
        if (typeof r.sha256 === "string") request.sha256 = r.sha256;
        if (typeof r.preview === "string") request.preview = r.preview.slice(0, 50_000);
        return this.onRequest(run, live, actionId, request, me);
      }
      case "finished": {
        const a = this.state.actions[`${runId}:${m.id}`];
        if (a?.status !== "started") return violation("fin d'une action non autorisée");
        this.record("action.finished", me, { runId, taskId, actionId: a.id, ok: m.ok === true, detail: String(m.detail ?? "").slice(0, 10_000) });
        this.stopIfSafe(runId, live);
        return;
      }
      case "propose_contract":
        try {
          this.proposeContract(me, taskId, m.contract);
        } catch (e) {
          if (!(e instanceof Refused)) throw e;
          this.record("agent.message", me, { runId, taskId, text: `Proposition de contrat refusée : ${e.message}` });
        }
        return;
      case "verdict":
        if (run.role !== "review") return violation("verdict hors vérification");
        live.verdict = { ok: m.ok === true, detail: String(m.detail ?? "") };
        return;
      case "done":
      case "failed":
        live.result = { outcome: m.t, detail: String(m.detail ?? "").slice(0, 10_000) };
        killTree(live.child);
        return;
      default:
        return violation("message inconnu");
    }
  }

  private onRequest(run: Run, live: Live, actionId: string, request: ActionRequest, me: Actor) {
    const t = this.task(run.taskId);
    const d = live.stopping
      ? { verdict: "deny" as const, code: "stopping" as const }
      : decide(request, {
        contract: t.contracts[run.contractVersion - 1]!, mode: this.state.mode, role: run.role,
        workspace: this.workspace(run.taskId), protectionVerified: run.protectionVerified,
      });
    this.record("action.requested", me, { runId: run.id, taskId: run.taskId, actionId, request, verdict: d.verdict, code: d.code, reason: TEXTS[d.code] });
    if (d.verdict === "ask") live.waitingSince ??= performance.now();
    if (d.verdict === "allow") this.startAction(live, this.state.actions[actionId]!);
    else if (d.verdict === "deny") this.send(live, { t: "answer", id: this.localId(actionId), allow: false, reason: TEXTS[d.code] });
    this.stopIfSafe(run.id, live);
  }

  /** « Commencée » est écrit sur le disque AVANT que l'agent reçoive l'accord. */
  private startAction(live: Live, a: Action) {
    const file = ["write_file", "delete_file"].includes(a.request.kind);
    const before = file ? fileHash(path.resolve(this.workspace(a.taskId), a.request.target)) : undefined;
    this.record("action.started", ENGINE, { runId: a.runId, taskId: a.taskId, actionId: a.id, before });
    this.send(live, { t: "answer", id: this.localId(a.id), allow: true });
  }

  pending(): Action[] { return Object.values(this.state.actions).filter((a) => a.status === "waiting"); }

  /** La même opération a-t-elle déjà été faite, ou peut-être faite, pour cette tâche ? */
  alreadyTried(a: Action): boolean {
    return Object.values(this.state.actions).some((o) => o.id !== a.id && o.taskId === a.taskId
      && o.request.kind === a.request.kind && o.request.target === a.request.target && ["done", "uncertain"].includes(o.status));
  }

  answer(actor: Actor, actionId: string, allow: boolean) {
    this.userOnly(actor);
    const a = Object.hasOwn(this.state.actions, actionId) ? this.state.actions[actionId] : undefined;
    const live = a && this.live.get(a.runId);
    if (a?.status !== "waiting" || !live || live.result) throw this.refuse("unknown_action");
    const reason = allow ? TEXTS.accepted_by_user : TEXTS.refused_by_user;
    this.record("action.answered", actor, { runId: a.runId, taskId: a.taskId, actionId, allow, reason });
    if (live.waitingSince !== undefined && !this.pending().some((p) => p.runId === a.runId)) {
      live.waitedMs += performance.now() - live.waitingSince;
      delete live.waitingSince;
    }
    if (allow) this.startAction(live, a);
    else this.send(live, { t: "answer", id: this.localId(actionId), allow: false, reason });
  }

  // --- Arrêt et fin ---------------------------------------------------------

  /** Par défaut, attend la fin de l'action en cours. « force » coupe tout de suite. */
  async stop(actor: Actor, taskId: string, opts: { force?: boolean } = {}) {
    this.userOnly(actor);
    const runId = this.task(taskId).activeRun;
    const live = runId ? this.live.get(runId) : undefined;
    if (!runId || !live) throw this.refuse("bad_state");
    live.stopping = true;
    if (opts.force) killTree(live.child);
    else this.stopIfSafe(runId, live);
    await live.finished;
  }

  private stopIfSafe(runId: string, live: Live) {
    if (!live.stopping || live.result || this.openActions(runId).length > 0) return;
    live.result = { outcome: "stopped", detail: "" };
    killTree(live.child);
  }

  stopAtlas(actor: Actor) {
    this.userOnly(actor);
    const live = this.state.atlasRun ? this.live.get(this.state.atlasRun) : undefined;
    if (live) { live.stopping = true; this.stopIfSafe(this.state.atlasRun!, live); }
  }

  /** Attend la fin de la réponse d'Atlas. */
  async atlasSettled() { if (this.state.atlasRun) await this.live.get(this.state.atlasRun)?.finished; }

  /** Attend la fin du travail de l'agent sur cette tâche. */
  async settled(taskId: string) {
    const id = this.task(taskId).activeRun;
    if (id) await this.live.get(id)?.finished;
  }

  private finishRun(runId: string, live: Live) {
    const run = this.state.runs[runId]!;
    const workMs = Math.round(this.workMs(live));
    const outcome = live.result?.outcome ?? "lost";
    if (run.role === "plan") {
      let detail = live.result?.detail ?? "";
      if (outcome === "done" && live.plan !== undefined) {
        try { this.receivePlan(run, live.plan); } catch (e) {
          if (!(e instanceof Refused)) throw e;
          detail = BAD_PLAN + e.message;
        }
      }
      this.record("run.ended", ENGINE, { runId, taskId: "", outcome, detail, workMs, workMsIsMinimum: false });
      return;
    }
    this.settleRun(run, outcome, { workMs, workMsIsMinimum: false, alive: false, detail: live.result?.detail ?? "", verdict: live.verdict });
    if (run.role === "work" && this.task(run.taskId).state === "to_verify") this.verify(run.taskId);
  }

  /** Classe une exécution terminée, normalement ou non. Même règle en direct et après un crash. */
  private settleRun(run: Run, outcome: string, x: {
    workMs: number; workMsIsMinimum: boolean; alive: boolean; detail: string; verdict?: Live["verdict"];
  }) {
    const { taskId } = run;
    for (const a of Object.values(this.state.actions)) {
      if (a.runId === run.id && a.status === "waiting") {
        this.record("action.reconciled", ENGINE, { runId: run.id, taskId, actionId: a.id, status: "expired", reason: TEXTS.interrupted });
      }
    }
    for (const a of this.openActions(run.id)) this.reconcile(run, a, x.alive);
    const doubt = x.alive || Object.values(this.state.actions).some((a) => a.runId === run.id && a.status === "uncertain");
    const data = { runId: run.id, taskId, outcome, detail: x.detail, workMs: x.workMs, workMsIsMinimum: x.workMsIsMinimum };

    if (run.role === "review") {
      if (outcome === "done" && x.verdict) {
        this.addEvidence(taskId, run.agent.name, "review", x.verdict.ok, x.verdict.detail, run.contractVersion, this.savedSnapshot(run.id));
      }
      this.record("run.ended", ENGINE, data);
      if (outcome === "done") this.conclude(taskId);
      return;
    }

    const broken = this.outOfScope(run);
    let to: TaskState, reason: string;
    if (doubt) [to, reason] = ["uncertain", x.alive ? TEXTS.program_alive : TEXTS.uncertain];
    else if (broken.length > 0) [to, reason] = ["blocked", `${TEXTS.scope_broken} : ${broken.join(", ")}`];
    else if (outcome === "done") [to, reason] = ["to_verify", TEXTS.work_done];
    else if (outcome === "failed") [to, reason] = ["failed", TEXTS.agent_failed];
    else if (outcome === "protocol") [to, reason] = ["blocked", `${TEXTS.protocol} : ${x.detail}`];
    else if (outcome === "stopped") [to, reason] = ["paused", TEXTS.stopped];
    else [to, reason] = ["interrupted", TEXTS.interrupted];
    this.record("run.ended", ENGINE, data, { taskId, to, reason });
  }

  /** Cherche une preuve pour une action commencée dont la fin n'est jamais arrivée. */
  private reconcile(run: Run, a: Action, alive: boolean) {
    let status: "done" | "not_done" | "uncertain" = "uncertain";
    let reason: string = TEXTS.uncertain;
    if (!alive) {
      const kind = a.request.kind;
      if (kind === "read_file") [status, reason] = ["not_done", "Une lecture peut être refaite sans risque"];
      else if (kind === "run_check" && run.protectionVerified) [status, reason] = ["not_done", "Test isolé, il peut être refait sans risque"];
      else if (kind === "write_file" || kind === "delete_file") {
        let now: string | null | undefined;
        try { now = fileHash(path.resolve(this.workspace(a.taskId), a.request.target)); } catch { now = undefined; }
        const wanted = kind === "delete_file" ? null : a.request.sha256;
        if (now !== undefined && now === wanted) [status, reason] = ["done", "Le fichier a exactement le contenu prévu"];
        else if (now !== undefined && now === a.before) [status, reason] = ["not_done", "Le fichier n'a pas changé"];
      }
    }
    this.record("action.reconciled", ENGINE, { runId: run.id, taskId: a.taskId, actionId: a.id, status, reason });
  }

  // --- Reprise --------------------------------------------------------------

  private async recover() {
    const lost = Object.values(this.state.runs).filter((r) => !r.ended);
    // Un agent se ferme quand Relay disparaît : lui laisser un court délai.
    const deadline = Date.now() + 2000;
    const alive = (r: Run) => r.pid !== undefined && isAlive(r.pid, r.startedAt);
    while (lost.some(alive) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
    for (const run of lost) {
      // Seul un minimum est connu : le temps jusqu'au dernier événement enregistré.
      const workMs = Math.max(0, Date.parse(run.lastEventAt) - Date.parse(run.startedAt));
      if (run.role === "plan") {
        this.record("run.ended", ENGINE, { runId: run.id, taskId: "", outcome: "crash", detail: "", workMs, workMsIsMinimum: true });
        continue;
      }
      this.settleRun(run, "crash", { workMs, workMsIsMinimum: true, alive: alive(run), detail: "" });
    }
    this.record("engine.recovered", ENGINE, { runs: lost.map((r) => r.id), repaired: this.journal.repaired });
    // Travail fini mais pas vérifié : seule la vérification est relancée.
    for (const t of Object.values(this.state.tasks)) if (t.state === "to_verify") this.verify(t.id);
  }

  uncertainActions(taskId: string): Action[] {
    return Object.values(this.state.actions).filter((a) => a.taskId === taskId && a.status === "uncertain");
  }

  /**
   * X dit ce qui s'est passé pour chaque action incertaine. Rien n'est relancé ici.
   * « programClosed » : X confirme que le programme signalé comme actif est bien fermé.
   */
  resolveUncertain(actor: Actor, taskId: string, answers: Record<string, "done" | "not_done">, opts: { programClosed?: boolean } = {}) {
    this.userOnly(actor);
    const t = this.task(taskId);
    const open = this.uncertainActions(taskId);
    if (t.state !== "uncertain" || open.some((a) => !["done", "not_done"].includes(answers[a.id]!))) throw this.refuse("bad_state");
    const runs = Object.values(this.state.runs).filter((r) => r.taskId === taskId);
    if (!opts.programClosed && runs.some((r) => r.pid !== undefined && r.ended?.outcome === "crash" && isAlive(r.pid, r.startedAt))) throw this.refuse("program_alive");
    for (const a of open) this.record("action.reconciled", actor, { runId: a.runId, taskId, actionId: a.id, status: answers[a.id], reason: TEXTS.resolved });
    this.record("task.changed", actor, { taskId }, { taskId, to: "interrupted", reason: TEXTS.resolved });
  }

  // --- Preuves et validation ------------------------------------------------

  /** Seules des vérifications en lecture, faites par le moteur : elles peuvent être refaites sans risque. */
  verify(taskId: string) {
    const t = this.task(taskId);
    if (t.state !== "to_verify" || t.activeRun) throw this.refuse("bad_state");
    const dir = this.workspace(taskId);
    const snap = snapshot(dir);
    let ok = true;
    for (const p of this.contract(t).proofs) {
      if (p.kind === "manual") {
        this.addEvidence(taskId, ENGINE.name, "check", null, p.description, t.acceptedVersion, snap);
        continue;
      }
      let found = false;
      // Un lien pourrait mener hors de la copie : seul un vrai fichier compte.
      const key = Object.keys(snap).find((k) => k === p.path.replaceAll("\\", "/").replace(/^\.\//, ""));
      if (key && !snap[key]!.startsWith("lien:")) found = fs.readFileSync(path.join(dir, key), "utf8").includes(p.text);
      ok &&= found;
      this.addEvidence(taskId, ENGINE.name, "check", found, `${p.path} contient « ${p.text} »`, t.acceptedVersion, snap);
    }
    if (!ok) this.record("task.changed", ENGINE, { taskId }, { taskId, to: "failed", reason: TEXTS.check_failed });
    else this.conclude(taskId);
  }

  isStale(t: Task, e: Evidence): boolean {
    return e.contractVersion !== t.acceptedVersion || e.fingerprint !== fingerprint(snapshot(this.workspace(t.id)));
  }

  approve(actor: Actor, taskId: string) {
    this.userOnly(actor);
    const t = this.task(taskId);
    if (t.state !== "awaiting_approval") throw this.refuse("bad_state");
    const fresh = this.freshEvidence(t);
    if (!this.enough(t, fresh)) {
      this.record("task.changed", ENGINE, { taskId }, { taskId, to: "to_verify", reason: TEXTS.stale });
      throw this.refuse("stale");
    }
    // X accepte : les fichiers vont dans le projet. Tout est contrôlé avant la première écriture.
    const files = this.changes(taskId);
    const problem = checkTargets(this.opt.projectDir, files);
    if (problem) throw new Refused(problem.code, `${TEXTS[problem.code]} : ${problem.paths.join(", ")}`);
    this.record("apply.started", actor, { taskId, files });
    try {
      applyFiles(this.opt.projectDir, this.workspace(taskId), this.backupDir(taskId), files);
    } catch (e: any) {
      this.record("apply.failed", ENGINE, { taskId, detail: String(e.message) });
      throw new Refused("not_applicable", `Écriture arrêtée : ${e.message}. Tu peux réessayer, Relay continuera sans rien perdre.`);
    }
    this.record("result.approved", actor, { taskId, fingerprint: fresh[0]!.fingerprint, contractVersion: t.acceptedVersion },
      { taskId, to: "validated", reason: TEXTS.approved });
  }

  /** Remet le projet comme avant cette tâche, si ses fichiers n'ont pas encore changé. */
  undo(actor: Actor, taskId: string) {
    this.userOnly(actor);
    const t = this.task(taskId);
    if (t.state !== "validated" || !t.applied?.done) throw this.refuse("bad_state");
    const problem = undoFiles(this.opt.projectDir, this.backupDir(taskId), t.applied.files);
    if (problem.length) throw new Refused("no_undo", `${TEXTS.no_undo} : ${problem.join(", ")}`);
    this.record("apply.undone", actor, { taskId }, { taskId, to: "cancelled", reason: TEXTS.undone });
  }

  /** Repart du projet actuel. L'ancienne copie est gardée à côté. */
  restart(actor: Actor, taskId: string) {
    this.userOnly(actor);
    const t = this.task(taskId);
    if (t.activeRun || this.launching.has(taskId) || t.acceptedVersion === 0 || t.state === "ready" || !canMove(t.state, "ready")) throw this.refuse("bad_state");
    if (t.applied && !t.applied.done && t.applied.files.some((f) => fileHash(path.join(this.opt.projectDir, f.path)) !== f.before)) {
      throw new Refused("bad_state", "Une écriture dans le projet n'est pas finie : approuve encore pour la terminer.");
    }
    const dir = this.workspace(taskId);
    if (fs.existsSync(dir)) fs.renameSync(dir, `${dir}.ancienne-${Date.now()}`);
    this.record("workspace.reset", actor, { taskId }, { taskId, to: "ready", reason: TEXTS.restarted });
  }

  /** Ce que la tâche change par rapport au projet tel qu'il était au départ. */
  changes(taskId: string): FileChange[] {
    this.task(taskId);
    if (!fs.existsSync(this.workspace(taskId))) return [];
    const base: Snapshot = JSON.parse(fs.readFileSync(this.baseFile(taskId), "utf8"));
    const now = snapshot(this.workspace(taskId));
    return changedFiles(base, now).map((p) => ({ path: p, before: base[p] ?? null, after: now[p] ?? null }));
  }

  diff(taskId: string): FileDiff[] {
    const t = this.task(taskId);
    const files = t.applied?.done ? t.applied.files : this.changes(taskId);
    return filesDiff(t.applied ? [this.backupDir(taskId), this.opt.projectDir] : [this.opt.projectDir], this.workspace(taskId), files);
  }

  reject(actor: Actor, taskId: string, comment: string) {
    this.userOnly(actor);
    if (this.task(taskId).state !== "awaiting_approval") throw this.refuse("bad_state");
    this.record("result.rejected", actor, { taskId, comment }, { taskId, to: "ready", reason: TEXTS.rejected });
  }

  cancel(actor: Actor, taskId: string) {
    this.userOnly(actor);
    const t = this.task(taskId);
    if (t.activeRun || this.launching.has(taskId) || !canMove(t.state, "cancelled")) throw this.refuse("bad_state");
    this.record("task.changed", actor, { taskId }, { taskId, to: "cancelled", reason: TEXTS.cancelled });
  }

  /** Passe à la validation de X si les preuves suffisent. */
  private conclude(taskId: string) {
    const t = this.task(taskId);
    const fresh = this.freshEvidence(t);
    const review = fresh.filter((e) => e.kind === "review").at(-1);
    if (review?.ok === false) {
      this.record("task.changed", ENGINE, { taskId }, { taskId, to: "failed", reason: `${TEXTS.review_failed} : ${review.detail}` });
    } else if (this.enough(t, fresh)) {
      this.record("task.changed", ENGINE, { taskId }, { taskId, to: "awaiting_approval", reason: TEXTS.verified });
    }
  }

  private freshEvidence(t: Task): Evidence[] {
    const now = fingerprint(snapshot(this.workspace(t.id)));
    return t.evidence.filter((e) => e.contractVersion === t.acceptedVersion && e.fingerprint === now);
  }

  private enough(t: Task, fresh: Evidence[]): boolean {
    const checks = fresh.filter((e) => e.kind === "check");
    return checks.length > 0 && checks.every((e) => e.ok !== false)
      && (!this.contract(t).reviewer || fresh.filter((e) => e.kind === "review").at(-1)?.ok === true);
  }

  /** Un second agent est nommé et n'a pas encore vérifié cette version. */
  needsReview(t: Task): boolean {
    return !!this.contract(t).reviewer && !this.freshEvidence(t).some((e) => e.kind === "review");
  }

  private addEvidence(taskId: string, by: string, kind: Evidence["kind"], ok: boolean | null, detail: string, contractVersion: number, snap: Snapshot) {
    this.record("evidence.added", { kind: kind === "review" ? "agent" : "engine", name: by },
      { taskId, evidence: { by, kind, ok, detail, fingerprint: fingerprint(snap), contractVersion } satisfies Evidence });
  }

  // --- Outils internes ------------------------------------------------------

  private record(type: string, actor: Actor, data: Record<string, any>, change?: StateChange) {
    const from = change && this.state.tasks[change.taskId]?.state;
    if (change && (!from || !canMove(from, change.to))) throw new Error(`Passage interdit : ${from} vers ${change.to}`);
    const e = this.journal.append(type, actor, data, change);
    apply(this.state, e);
    this.events.push(e);
    this.opt.onEvent?.(e);
  }

  private outOfScope(run: Run): string[] {
    const scope = this.task(run.taskId).contracts[run.contractVersion - 1]!.scope;
    return changedFiles(this.savedSnapshot(run.id), snapshot(this.workspace(run.taskId))).filter((f) => !inScope(f, scope));
  }

  private checkContract(c: Contract, taskId?: string) {
    const bad = c && typeof c === "object" ? missingFields(c) : ["contrat"];
    if (bad.length > 0) throw new Refused("incomplete", `${TEXTS.incomplete} : ${bad.join(", ")}`);
    if (c.dependencies.some((d) => !Object.hasOwn(this.state.tasks, d))) throw this.refuse("unknown_task");
    const reaches = (id: string): boolean => id === taskId || this.state.tasks[id]!.contracts.at(-1)!.dependencies.some(reaches);
    if (taskId && c.dependencies.some(reaches)) throw this.refuse("cycle");
  }

  private refuseLaunch(actor: Actor, t: Task, code: TextCode) {
    // Le mode automatique réessaie souvent : ne noter que les nouveaux refus.
    if (t.lastRefusal !== code) this.record("launch.refused", actor, { taskId: t.id, code, reason: TEXTS[code] });
    return this.refuse(code);
  }

  private refuse(code: TextCode) { return new Refused(code, TEXTS[code]); }
  private userOnly(actor: Actor) { if (actor.kind !== "user") throw this.refuse("user_only"); }
  private task(id: string): Task {
    if (!Object.hasOwn(this.state.tasks, id)) throw this.refuse("unknown_task");
    return this.state.tasks[id]!;
  }
  private contract(t: Task): Contract { return t.contracts[(t.acceptedVersion || t.contracts.length) - 1]!; }
  private openActions(runId: string) { return Object.values(this.state.actions).filter((a) => a.runId === runId && a.status === "started"); }
  private localId(actionId: string) { return actionId.slice(actionId.indexOf(":") + 1); }
  private send(live: Live, m: object) { live.child.stdin!.write(JSON.stringify(m) + "\n"); }
  private baseFile(taskId: string) { return path.join(this.opt.dataDir, "bases", taskId + ".json"); }
  private backupDir(taskId: string) { return path.join(this.opt.dataDir, "sauvegardes", taskId); }
  private runFile(runId: string) { return path.join(this.opt.dataDir, "runs", runId + ".json"); }
  private savedSnapshot(runId: string): Snapshot { return JSON.parse(fs.readFileSync(this.runFile(runId), "utf8")); }
}
