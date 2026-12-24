import fs from "node:fs";
import path from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import { createHash, randomUUID } from "node:crypto";
import { redact, redactDelta } from "./redact.ts";
import {
  ACTION_KINDS, Refused,
  type Action, type ActionRequest, type AgentRef, type Exchange, type FileChange, type Handover, type Actor, type Contract, type EventRecord, type Evidence,
  type Level, type Mode, type Role, type Run, type State, type StateChange, type Task, type TaskState,
} from "./types.ts";
import { TEXTS, type TextCode } from "./texts.ts";
import { Journal } from "./journal.ts";
import { lock } from "./lock.ts";
import { apply, emptyState } from "./state.ts";
import { canMove, LAUNCHABLE } from "./states.ts";
import { missingFields } from "./contract.ts";
import { decide } from "./permissions.ts";
import { inScope, realTarget, relativeInside } from "./paths.ts";
import { changedFiles, fileHash, fingerprint, listPoints, prepareWorkspace, restorePoint, savePoint, snapshot, type Snapshot } from "./git-workspace.ts";
import { prepareWorkspace as copyProject } from "./workspace.ts";
import { conflicts } from "./git-diff.ts";
import { commitMessage, commitPreview, commitTask } from "./git-commit.ts";
import { Memoire, forPrompt, proposer, type ResultatMemoire, type CorrectionMemoire, type SaisieMemoire } from "./memory.ts";
import { measures, type groupComputer, type ProcessRoot } from "./measures.ts";
import { proposeDue, timeline } from "./timeline.ts";
import { applyFiles, checkTargets, clearWriteReceipts, filesDiff, undoFiles, type FileDiff } from "./project.ts";
import { assignDefaultRole, BAD_PLAN, defaultReviewer, editPlan, toContracts, withoutTask, type PlannedTask, type TaskChange } from "./plan.ts";
import { filesForTask, withAttachments } from "./attachments.ts";
import { capNotice } from "./cap-notice.ts";
import { briefing, problems } from "./briefing.ts";
import { launchTeamRefusal, readTeam } from "./team.ts";
import { heldBy, nextLaunches, report, situation, type Launch } from "./follow.ts";
import { lastJson } from "./prompts.ts";
import { readCall, readOpinion, readRuling, noteText, replyBriefing, REPLY_MS, ROUNDS, TALK, toAgent, type Colleagues, type ReplyAs } from "./exchange.ts";
import { cleanEnv, isAlive, killTree } from "./process.ts";
import type { Job } from "./job.ts";
import { appDataNote, checkCopy, checksDir, dropCheckCopy, launcher, probeCheckIsolation, tidyChecksDir, type CheckIsolation, type CheckSandbox } from "./checks.ts";
import { runCheck, type CheckLaunch } from "./check-runner.ts";
import { PROBE_ADDRESS } from "./codex.ts";
import { evidenceView, type CommandProof } from "./evidence.ts";
import type { Adapter, LaunchContext, ToolInfo } from "./adapter.ts";
import type { CodexModel } from "./codex-models.ts";
import { AUTOMATIQUE, DEFAUT_OUTIL, choisir, quotaUtilise } from "./routing.ts";

export const USER: Actor = { kind: "user", name: "X" };
export const ATLAS: Actor = { kind: "atlas", name: "Atlas" };
const ENGINE: Actor = { kind: "engine", name: "Relay" };
const MAX_PARALLEL = 2;
const MAX_LINE = 1_000_000;
const MAX_MEMORY = 3;
const PROTECTED_DATA = "Relay protège ses fichiers de données";
/** Signe d'Atlas devant une question à X. Relay le note au journal et ne le montre pas. */
const ASKS = /^[ \t]*(?:\*\*)?QUESTION[ \t]*(?:\*\*)?[ \t]*:[ \t]*(?:\*\*)?[ \t]*(?=\S)/mu;

/** États où X peut confier la tâche à quelqu'un d'autre. */
export const REASSIGNABLE: TaskState[] = ["draft", "ready", "paused", "interrupted", "failed"];

const MAX_NOTE = 5000, PASS_MS = 60_000;
/** États où une remarque de X sera lue au prochain lancement. */
const REMARKS: TaskState[] = ["ready", "paused", "interrupted", "failed"];

interface Live {
  child: ChildProcess;
  /** Heures juste avant et juste après le lancement, pour reconnaître le programme dans les mesures. */
  root?: ProcessRoot;
  remembered: number;
  delta?: ReturnType<typeof redactDelta>;
  t0: number;
  stopping: boolean;
  /** Temps passé à attendre X, retiré du temps de travail. */
  waitedMs: number;
  waitingSince?: number;
  plan?: unknown;
  intent?: unknown;
  /** Fin annoncée par l'agent, appliquée quand son programme est fermé. */
  result?: { outcome: "done" | "failed" | "protocol" | "stopped"; detail: string };
  verdict?: { ok: boolean; detail: string };
  /** Numéro de la demande d'échange qui attend une réponse. */
  talking?: string;
  handover?: Handover;
  /** Messages de X que l'agent n'a pas encore reçus. */
  unread: Set<string>;
  /** Texte d'un agent qui répond à un autre. */
  reply?: string;
  finished: Promise<void>;
  /** Groupe qui contient l'agent et tout ce qu'il lance. */
  group?: Promise<Job>;
  halted?: Promise<void>;
  haltUnconfirmed?: boolean;
}

export interface Options {
  dataDir: string;
  /** Dossier commun de Relay, quand les données sont réparties par projet. */
  dataRoot?: string;
  projectDir: string;
  adapters: Record<string, Adapter>;
  onEvent?: (e: EventRecord) => void;
  /** Fragment masqué en direct. Une chaîne vide efface le texte de cette exécution. */
  onDelta?: (runId: string, text: string) => void;
  /** Place un agent dans un groupe fermé avec Relay. Sans cela, l'arrêt reste approximatif. */
  attach?: (pid: number, startedAt: number) => Promise<Job>;
  /** Mission choisie par X pour un rôle de l'équipe, relue à chaque lancement. */
  mission?: (name: string) => string | undefined;
  /** Confie une tâche du plan au rôle que X a nommé dans sa demande. */
  assign?: (name: string, contract: Contract) => Contract;
  modeles?: () => readonly CodexModel[] | null;
  /** Qui peut être consulté ou prendre la suite. Sans cette option, les agents travaillent seuls. */
  colleagues?: (contract: Contract, agent: AgentRef) => Colleagues;
  /** Atlas, pour trancher un débat. Sans lui, X tranche. */
  arbiter?: (agent: AgentRef) => AgentRef | undefined;
  /** Temps laissé à un agent pour répondre à un autre. */
  replyMs?: number;
  /** Temps laissé à un agent pour s'arrêter après avoir proposé de passer la main. */
  passMs?: number;
  /** Action proposée par Atlas. Elle ne fait rien sans un clic de X. */
  onIntent?: (raw: unknown) => void;
  /** La suite peut partir après un test du projet ou la fermeture d'un ancien collègue. */
  onChecks?: () => void;
  checkAddress?: () => string;
  openCheckSandbox?: (dependencyDir?: string) => CheckSandbox | Promise<CheckSandbox>;
  checkLauncher?: CheckLaunch;
  /** X a indiqué où se trouve maintenant un dossier déplacé. */
  movedFrom?: string;
}

/** Ce que X ajoute à une demande. */
export interface Asked { to?: string; files?: { path: string; sha256: string }[]; targets?: string }

/** Seule autorité sur l'état. L'interface, Atlas et les agents passent tous par ces méthodes. */
export class Engine {
  readonly state: State = emptyState();
  readonly events: EventRecord[] = [];
  private opt: Options;
  private journal: Journal;
  private unlock: () => Promise<void> = async () => {};
  private live = new Map<string, Live>();
  private launching = new Set<string>();
  /** Collègues encore actifs après une coupure de Relay. */
  private ghosts: Run[] = [];
  private ghostTimer?: ReturnType<typeof setTimeout>;
  private closing = false;
  private testRoots = new Set<ProcessRoot>();
  /** Tests du projet en cours, par tâche. */
  private checking = new Map<string, { abort: AbortController; finished: Promise<void>; automatic: boolean }>();
  private attemptedChecks = new Map<string, string>();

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
    const dataRoot = opt.dataRoot === undefined ? data : fs.realpathSync.native(opt.dataRoot);
    const engine = new Engine({ ...opt, projectDir, dataDir: data, dataRoot });
    engine.unlock = await lock(data);
    try {
      const old = engine.journal.open();
      for (const e of old) { apply(engine.state, e); engine.events.push(e); }
      if (old.length === 0) engine.record("project.opened", USER, { projectDir });
      else if (engine.state.projectDir !== projectDir && engine.state.projectDir === opt.movedFrom) engine.record("project.relocated", USER, { from: opt.movedFrom, projectDir });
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
    clearTimeout(this.ghostTimer);
    const checks = [...this.checking.values()];
    for (const c of checks) c.abort.abort();
    await Promise.all(checks.map((c) => c.finished));
    for (const l of [...this.live.values()]) { l.stopping = true; void this.halt(l); await l.finished; }
    this.journal.close();
    await this.unlock();
  }

  workspace(taskId: string) { return path.join(this.opt.dataDir, "workspaces", taskId); }

  // --- Réglages -------------------------------------------------------------

  setMode(actor: Actor, mode: Mode) {
    this.userOnly(actor);
    this.record("settings.mode", actor, { mode });
    if (mode === "manual") for (const c of this.checking.values()) if (c.automatic) c.abort.abort();
  }
  setPaused(actor: Actor, paused: boolean) {
    this.userOnly(actor);
    this.record("settings.pause", actor, { paused });
    if (paused) for (const c of this.checking.values()) c.abort.abort();
  }
  setCap(actor: Actor, cap: State["cap"]) {
    this.userOnly(actor);
    if (!Number.isSafeInteger(cap.launches) || ![cap.launches, cap.workMs].every((n) => Number.isFinite(n) && n >= 0)) throw new Refused("incomplete", TEXTS.incomplete);
    this.record("settings.cap", actor, { cap });
  }

  /** Réponses de collègues permises par tâche. 0 : les agents ne se consultent pas. */
  setExchangeCap(actor: Actor, perTask: number) {
    this.userOnly(actor);
    if (!Number.isSafeInteger(perTask) || perTask < 0) throw new Refused("incomplete", TEXTS.incomplete);
    this.record("settings.exchanges", actor, { perTask });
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

  /** Détail pour l'écran Mesures. « computer » vient de Windows, s'il a répondu. */
  measures(computer: ReturnType<typeof groupComputer> | null = null) {
    return measures(this.state, new Date(), { workMsByRun: new Map([...this.live].map(([id, l]) => [id, this.workMs(l)])), computer });
  }

  agentRoots(): ProcessRoot[] { return [...this.live.values()].flatMap((l) => l.root ?? []); }
  /** Programmes de test en cours, mesurés à part de Relay et des agents. */
  checkRoots(): ProcessRoot[] { return [...this.testRoots]; }

  private workMs(l: Live) {
    const now = performance.now();
    return now - l.t0 - l.waitedMs - (l.waitingSince !== undefined ? now - l.waitingSince : 0);
  }

  // --- Atlas et plans -------------------------------------------------------

  /** Outils proposés à Atlas lors de la dernière demande. */
  private atlasTools: ToolInfo[] = [];

  routeAgent(agent: AgentRef, role: Role, verification?: Level): AgentRef {
    if (agent.model !== AUTOMATIQUE && agent.model !== DEFAUT_OUTIL) return agent;
    const { model: choixDeX, ...ref } = agent;
    if (choixDeX === DEFAUT_OUTIL || !["claude", "codex"].includes(agent.tool)) return ref;
    const { raison, ...choice } = choisir({
      role, verification, echecs: 0, outil: agent.tool, modeles: this.opt.modeles?.(),
      quotas: this.state.quotas, choixDeX, maintenant: new Date(),
    });
    return { ...ref, ...choice, routingReason: raison, automatic: true };
  }

  routeContract(c: Contract): Contract {
    return { ...c, agent: this.routeAgent(c.agent, "work", c.verification),
      ...(c.reviewer ? { reviewer: this.routeAgent(c.reviewer, "review", c.verification) } : {}) };
  }

  /** X écrit à Atlas. Il lit une copie du projet, sans les secrets, et répond ou propose un plan. */
  async askAtlas(actor: Actor, text: string, agent: AgentRef, tools: ToolInfo[] = [], asked: Asked = {}): Promise<string> {
    this.userOnly(actor);
    if (text.trim() === "") throw this.refuse("incomplete");
    const code = this.atlasRefusal(agent);
    if (code) throw this.refuse(code);
    this.atlasTools = tools.length ? tools : [{ tool: agent.tool, label: agent.tool, ...(agent.model !== undefined ? { model: agent.model } : {}) }];
    agent = this.routeAgent(agent, "plan");
    const dir = this.workspace("ATLAS");
    fs.rmSync(dir, { recursive: true, force: true });
    // Cette copie est refaite à chaque question : pas besoin de points de retour.
    copyProject(this.opt.projectDir, dir);
    const open = this.state.plans.find((p) => !p.decided);
    const problem = this.planProblem();
    // Une conversation appartient à un outil. En changeant d'outil, Atlas repart avec les derniers messages.
    const previous = this.state.atlasSession;
    const sameChoice = previous?.automatic === agent.automatic && previous?.model === agent.model && previous?.effort === agent.effort;
    const session = previous?.tool === agent.tool && ((!previous.automatic && !agent.automatic) || sameChoice) ? previous.id : undefined;
    const past = this.recentChat();
    const { to, files = [], targets } = asked;
    const safe = redact(text);
    const shown = safe === text ? text : safe + "\n\nRelay a retiré un secret avant l’envoi.";
    this.record("chat.message", actor, { text: shown, ...(to ? { to } : {}), ...(files.length ? { files } : {}) });
    const ctx: LaunchContext = {
      taskId: "", role: "plan", agent, workspace: dir, comments: [], done: [], 
      request: withAttachments([safe, to && `(Note de Relay : X s'adresse à ${to}. Relay lui confiera les tâches de ton plan.)`].filter(Boolean).join("\n\n"), dir, files, this.opt.projectDir), tools,
      ...(targets ? { targets } : {}),
      ...(open ? { openPlan: this.planTasks(open.id) } : {}),
      ...(problem ? { planProblem: problem } : {}),
      ...(Object.values(this.state.tasks).some((t) => t.acceptedVersion > 0) ? { situation: situation(this.state, this.followed()) } : {}),
      ...(session ? { session } : past.length ? { history: past } : {}),
    };
    const notes = this.notes(agent.name, safe);
    if (notes) ctx.notes = notes;
    return this.start(actor, ctx, this.opt.adapters[agent.tool]!, 0, { ok: false, detail: "" });
  }

  /** Mission et mémoire du projet, ajoutées à la demande. Elles ne changent aucun droit. */
  private notes(agent: string, sujet?: string): string {
    let memory = "";
    try { memory = forPrompt(this.memory().lire().entrees, 2000, sujet); } catch { /* mémoire illisible : l'agent travaille sans elle */ }
    return [this.opt.mission?.(agent), memory].filter(Boolean).join("\n\n");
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
    const said = this.events.findLast((e) => e.type === "chat.message" && e.actor.kind === "user")?.data;
    let tasks: PlannedTask[];
    try {
      tasks = said?.to
        ? made.tasks.map((t) => ({ ...t, contract: defaultReviewer(readTeam(this.opt.dataDir, this.atlasTools), this.opt.assign?.(said.to, t.contract) ?? t.contract) }))
        : assignDefaultRole(made.tasks, this.opt.dataDir, run.agent, this.atlasTools);
      tasks = tasks.map((t) => ({ ...t, contract: this.routeContract(t.contract) }));
    } catch (e) {
      if (e instanceof Refused && e.code === "team") {
        throw new Refused(e.code, `${e.message} Vérifie ses droits et son outil dans Équipe, ou adresse ta demande à un autre rôle de travail.`);
      }
      throw e;
    }
    for (const t of tasks) {
      const bad = missingFields(t.contract);
      if (bad.length > 0) throw new Refused("incomplete", `${TEXTS.incomplete} : ${bad.join(", ")}`);
    }
    // Atlas dit si son plan change celui que X avait sous les yeux. Relay vérifie seulement que ce plan attendait encore.
    const changes = (plan as any).modifie === true ? this.state.plans.find((p) => !p.decided)?.id : undefined;
    for (const p of this.state.plans) if (!p.decided) this.dropPlan(ATLAS, p.id, TEXTS.plan_replaced);
    const request = said?.text ?? "";
    this.record("plan.proposed", ATLAS, { planId: randomUUID(), runId: run.id, request, summary: made.summary, tasks, ...(changes ? { changes } : {}), reason: TEXTS.created });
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
    this.savePlan(actor, planId, taskId, (tasks) => editPlan(tasks, taskId, change, tools, readTeam(this.opt.dataDir, tools)).map((t) => {
      if (t.taskId !== taskId) return t;
      const before = tasks.find((old) => old.taskId === taskId)!.contract;
      const c = t.contract;
      const reroute = (a: AgentRef): AgentRef => {
        if (!a.automatic || before.verification === c.verification) return a;
        const { effort: _effort, routingReason: _reason, ...ref } = a;
        return { ...ref, model: AUTOMATIQUE };
      };
      return { ...t, contract: this.routeContract({ ...c, agent: reroute(c.agent), ...(c.reviewer ? { reviewer: reroute(c.reviewer) } : {}) }) };
    }));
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

  acceptPlan(actor: Actor, planId: string, versions?: Record<string, number>) {
    this.userOnly(actor);
    const p = this.openPlan(planId);
    if (versions && (p.taskIds.some((id) => versions[id] !== this.task(id).contracts.length) ||
        Object.keys(versions).length !== p.taskIds.length)) throw this.refuse("stale");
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

  /** X confie la tâche à un autre rôle. La copie et ce qui est déjà fait restent. */
  reassign(actor: Actor, taskId: string, contract: Contract, handover = false) {
    this.userOnly(actor);
    const t = this.task(taskId);
    if (t.activeRun || this.launching.has(taskId) || !REASSIGNABLE.includes(t.state)) throw this.refuse("bad_state");
    const version = this.proposeContract(actor, taskId, contract);
    // Un brouillon attend encore l'accord de X sur son plan.
    if (t.state !== "draft") this.acceptContract(actor, taskId, version, handover);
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
    this.record("task.created", actor, { taskId, contract: this.routeContract(contract), reason: TEXTS.created });
    return taskId;
  }

  proposeContract(actor: Actor, taskId: string, contract: Contract): number {
    const t = this.task(taskId);
    if (["validated", "cancelled"].includes(t.state)) throw this.refuse("bad_state");
    this.checkContract(contract, taskId);
    this.record("contract.proposed", actor, { taskId, contract: this.routeContract(contract), version: t.contracts.length + 1 });
    return t.contracts.length;
  }

  /** X accepte une version précise : une version arrivée entre-temps n'est pas acceptée par erreur. */
  acceptContract(actor: Actor, taskId: string, version: number, handover = false) {
    this.userOnly(actor);
    const t = this.task(taskId);
    if (version !== t.contracts.length) throw this.refuse("not_accepted");
    if (this.checking.has(taskId)) throw this.refuse("checking");
    if (t.activeRun || this.launching.has(taskId) || !canMove(t.state, "ready")) throw this.refuse("bad_state");
    this.record("contract.accepted", actor, { taskId, version, ...(handover ? { handover } : {}) }, { taskId, to: "ready", reason: TEXTS.accepted });
  }

  // --- Lancement ------------------------------------------------------------

  /** Calcule une proposition visible. Elle ne modifie ni le contrat ni le journal. */
  retryRouting(taskId: string) {
    const t = this.task(taskId), c = this.contract(t);
    const role: "work" | "review" = t.state === "to_verify" ? "review" : "work";
    const agent = role === "review" ? c.reviewer : c.agent;
    if (!agent?.automatic || (role === "work" && !["failed", "interrupted"].includes(t.state)) ||
        !t.acceptedVersion || t.acceptedVersion !== t.contracts.length || t.activeRun ||
        this.launching.has(taskId) || this.checking.has(taskId) || this.restoring(taskId) || this.haunted().includes(taskId) ||
        (role === "review" && !this.needsReview(t))) return;
    if (this.events.some((e) => e.type === "contract.accepted" && e.data.taskId === taskId && e.data.routingRole === role)) return;
    const last = Object.values(this.state.runs).findLast((r) => r.taskId === taskId && r.role === role && r.contractVersion === t.acceptedVersion);
    const failed = last?.ended?.outcome === "failed" || (role === "work" && t.state === "failed" && t.reason.startsWith(TEXTS.review_failed));
    if (!last || !failed) return;
    const choice = choisir({ role, verification: c.verification, echecs: 1, outil: agent.tool,
      modeles: this.opt.modeles?.(), quotas: this.state.quotas, choixDeX: AUTOMATIQUE, maintenant: new Date(), precedent: agent });
    if (choice.model === agent.model && choice.effort === agent.effort) return;
    const { model: _model, effort: _effort, ...ref } = agent;
    const next = { ...ref, ...(choice.model ? { model: choice.model } : {}), ...(choice.effort ? { effort: choice.effort } : {}), routingReason: choice.raison };
    const token = createHash("sha256").update(JSON.stringify([last.id, t.acceptedVersion, role, next])).digest("hex");
    return { token, role, agent: next };
  }

  /** Les confirmations portent sur le contrat et le choix affichés à X. */
  routingToken(taskId: string, contract: Contract): string {
    const t = this.task(taskId);
    return createHash("sha256").update(JSON.stringify([taskId, t.contracts.length, t.state, contract])).digest("hex");
  }

  acceptRoutingRetry(actor: Actor, taskId: string, token: string) {
    this.userOnly(actor);
    const next = this.retryRouting(taskId);
    if (!next || token !== next.token) throw this.refuse("stale");
    const t = this.task(taskId), c = this.contract(t);
    const routingContract = next.role === "review" ? { ...c, reviewer: next.agent } : { ...c, agent: next.agent };
    this.record("contract.accepted", actor, { taskId, version: t.acceptedVersion + 1, routingContract, routingRole: next.role },
      next.role === "work" ? { taskId, to: "ready", reason: TEXTS.accepted } : undefined);
    if (next.role === "review") this.verify(taskId);
    return next.role;
  }


  async launch(actor: Actor, taskId: string, role: "work" | "review" = "work", retry?: true): Promise<string> {
    const t = this.task(taskId);
    const refusal = this.launchRefusal(actor, t, role);
    if (refusal) throw this.refuseLaunch(actor, t, refusal);
    this.launching.add(taskId);
    try {
      const contract = this.contract(t);
      const version = t.acceptedVersion;
      const agent = role === "work" ? contract.agent : contract.reviewer!;
      const adapter = this.opt.adapters[agent.tool]!;
      const dir = this.workspace(taskId);
      prepareWorkspace(this.opt.projectDir, dir, this.baseFile(taskId));
      let safe = { ok: false, detail: "L'essai de protection n'a pas pu finir" };
      try { safe = await adapter.probeProtection(dir); } catch { /* un essai raté ne protège pas */ }
      // L'essai a pris du temps : tout revérifier avant de lancer.
      const late = this.closing ? "engine_paused" : this.launchRefusal(actor, t, role, true);
      if (late) throw this.refuseLaunch(actor, t, late);
      if (version !== t.acceptedVersion) throw this.refuseLaunch(actor, t, "not_accepted");
      if (contract.protection === "isolated" && safe.ok !== true) throw this.refuseLaunch(actor, t, "protection", safe.detail);
      const past = Object.values(this.state.runs).filter((r) => r.taskId === taskId && r.role === role);
      // Reprendre la conversation seulement après une coupure. Une correction repart avec une consigne courte.
      const previous = past.at(-1)?.agent;
      const sameChoice = previous?.automatic === agent.automatic && previous?.model === agent.model && previous?.effort === agent.effort;
      const resume = role === "work" && ["paused", "interrupted"].includes(t.state) && previous?.tool === agent.tool &&
        previous.name === agent.name && ((!previous.automatic && !agent.automatic) || sameChoice);
      const session = resume ? t.sessions[role] : undefined;
      const notes = role === "work" ? (t.unread ?? []).map((n) => n.text) : [];
      const ctx: LaunchContext = {
        taskId, role, agent, contract, workspace: dir, comments: [...t.comments, ...notes],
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
      const team = this.opt.colleagues?.(contract, agent);
      const left = this.talksLeft(taskId);
      if (team?.helpers.length && left > 0) Object.assign(ctx, { colleagues: team.helpers.map(({ name, mission }) => ({ name, ...(mission ? { mission } : {}) })), talksLeft: left });
      if (role === "work" && team?.successors.length) ctx.successors = team.successors.map((s) => s.name);
      const goal = this.state.plans.find((p) => p.taskIds.includes(taskId) && p.taskIds.length > 1)?.summary;
      ctx.briefing = briefing({
        role, contract, comments: t.comments, notes, problems: problems(t, role, this.lastWork(taskId)), started: past.length > 0,
        ...(role === "work" ? this.takeover(taskId, agent) : {}),
        exchanges: this.state.exchanges.filter((x) => x.taskId === taskId),
        ...(role === "work" && t.handover && t.handover.status !== "proposed" ? { handover: t.handover } : {}),
        ...(goal ? { goal } : {}), ...(ctx.handoffs ? { handoffs: ctx.handoffs } : {}), ...(ctx.diff !== undefined ? { diff: ctx.diff } : {}),
      });
      const known = this.notes(agent.name, [contract.objective, ...contract.scope].join("\n"));
      if (known) ctx.briefing += `\n\n${known}`;
      ctx.briefing = withAttachments(ctx.briefing, dir, filesForTask(this.events, taskId), this.opt.projectDir);
      return this.start(actor, ctx, adapter, t.acceptedVersion, safe, undefined, retry);
    } finally {
      this.launching.delete(taskId);
    }
  }

  /** Mode automatique : lance ce qui peut l'être. Ne touche jamais à une tâche incertaine. */
  async runReady(): Promise<string[]> {
    const started: string[] = [];
    if (this.state.mode !== "auto" || this.state.paused || this.closing) return started;
    const haunted = this.haunted();
    for (const t of Object.values(this.state.tasks)) {
      if (t.state !== "to_verify" || t.activeRun || haunted.includes(t.id) || this.isChecking(t.id) || this.launching.has(t.id) || this.restoring(t.id)) continue;
      const checks = this.pendingChecks(t);
      if (!checks.length) continue;
      const attempt = this.checkAttempt(t);
      if (this.attemptedChecks.get(t.id) !== attempt && t.checkIsolation?.interruptedAttempt !== attempt) this.startChecks(t, checks, ENGINE);
    }
    const tried = new Set<string>();
    // Un agent attend pendant que son collègue répond : à deux, ils comptent pour un.
    while ([...this.live.keys()].filter((id) => this.state.runs[id]?.role !== "reply").length < MAX_PARALLEL) {
      // Recalculé après chaque lancement : une tâche partie peut en retenir une autre.
      const next: Launch | undefined = nextLaunches(this.state, this.followed()).find((n) => {
        const t = this.task(n.taskId);
        return !tried.has(n.taskId) && (t.lastRefusal !== "team_rights" || !this.teamRefusal(t, n.role)) &&
          !(n.retry && this.retryRouting(t.id));
      });
      if (!next) break;
      tried.add(next.taskId);
      try {
        started.push(await this.launch(ATLAS, next.taskId, next.role, next.retry));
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
      // Le bilan voit les refus de lancement comme des blocages tant que les droits manquent.
      const live = this.followed();
      const tasks = { ...this.state.tasks };
      let teamBlocked = false;
      for (const id of p.taskIds) {
        const t = tasks[id]!;
        if (t.lastRefusal !== "team_rights" || t.activeRun || (!LAUNCHABLE.includes(t.state) && t.state !== "to_verify")) continue;
        const reason = this.teamRefusal(t, t.state === "to_verify" ? "review" : "work");
        if (!reason) continue;
        tasks[id] = { ...t, state: "blocked", reason };
        teamBlocked = true;
      }
      // Un refus peut arrêter le plan avant même la première exécution.
      const r = teamBlocked && !p.report?.complete
        ? report({ ...this.state, tasks }, { ...p, report: { runs: -1, text: "", complete: false } }, live)
        : report(this.state, p, live);
      if (teamBlocked && r?.text === p.report?.text && r?.runs === p.report?.runs) continue;
      if (r) this.record("atlas.report", ATLAS, { planId: p.id, ...r });
    }
  }

  private followed() { return { launching: new Set([...this.launching, ...this.checking.keys(), ...this.haunted()]), needsReview: (t: Task) => this.needsReview(t), needsChecks: (t: Task) => this.pendingChecks(t).length > 0 }; }

  /** Tâches dont un ancien agent en lecture n'est pas encore fermé. */
  private haunted(): string[] {
    return this.ghosts.filter((r) => isAlive(r.pid!, r.startedAt)).map((r) => r.taskId);
  }

  private watchGhosts() {
    if (!this.ghosts.length) return;
    this.ghostTimer = setTimeout(() => {
      const before = new Set(this.ghosts.map((r) => r.taskId));
      this.ghosts = this.ghosts.filter((r) => isAlive(r.pid!, r.startedAt));
      for (const r of this.ghosts) before.delete(r.taskId);
      for (const taskId of before) {
        if (this.task(taskId).state !== "to_verify") continue;
        try { this.verify(taskId); }
        catch (e) { console.error(`Vérification de la tâche ${taskId} impossible :`, e); }
      }
      this.watchGhosts();
      if (before.size) this.opt.onChecks?.();
    }, 1000).unref();
  }

  private lastWork(taskId: string) {
    const run = Object.values(this.state.runs).filter((r) => r.taskId === taskId && r.role === "work").at(-1);
    const end = run && this.events.findLast((e) => e.type === "run.ended" && e.data.runId === run.id);
    return run && { run, detail: String(end?.data.detail ?? "") };
  }

  private teamRefusal(t: Task, role: "work" | "review") {
    return launchTeamRefusal(this.opt.dataDir, this.contract(t), role);
  }

  private launchRefusal(actor: Actor, t: Task, role: "work" | "review", mine = false): TextCode | Refused | null {
    if (actor.kind === "agent") return "user_only";
    if (this.state.paused) return "engine_paused";
    if (actor.kind !== "user" && this.state.mode === "manual") return "manual_launch";
    if (t.activeRun || (!mine && this.launching.has(t.id))) return "already_running";
    if (this.checking.has(t.id)) return "checking";
    if (this.restoring(t.id)) return "restoring";
    if (this.haunted().includes(t.id)) return "program_alive";
    if (role === "work" ? !LAUNCHABLE.includes(t.state) : !(t.state === "to_verify" && this.needsReview(t))) return "bad_state";
    if (t.acceptedVersion === 0 || t.acceptedVersion !== t.contracts.length) return "not_accepted";
    const c = this.contract(t);
    if (c.dependencies.some((d) => this.state.tasks[d]?.state !== "validated")) return "deps";
    if (role === "work" && heldBy(this.state, t, this.launching)) return "overlap";
    const reason = this.teamRefusal(t, role);
    if (reason) return new Refused("team_rights", reason);
    if (!Object.hasOwn(this.opt.adapters, (role === "work" ? c.agent : c.reviewer!).tool)) return "no_adapter";
    const u = this.usage();
    if (u.launches >= this.state.cap.launches || u.workMs >= this.state.cap.workMs) return "cap";
    return null;
  }

  private start(actor: Actor, ctx: LaunchContext, adapter: Adapter, contractVersion: number, safe: { ok: boolean; detail: string }, exchangeId?: string, retry?: true): string {
    // Le journal masque les secrets : l'agent ne doit pas recevoir plus que ce que X peut relire.
    ctx = { ...redact(ctx), workspace: ctx.workspace };
    const { taskId, role, agent, workspace: dir } = ctx;
    const runId = randomUUID();
    const command = adapter.command();
    const extra = adapter.extra(ctx);
    const quota = quotaUtilise(this.state.quotas, agent.tool, new Date());
    const quotaWarning = agent.automatic && quota >= 85 ? `Attention, quota à ${quota} % pour ${agent.tool}.` : undefined;
    fs.writeFileSync(this.runFile(runId), JSON.stringify(snapshot(dir)), { flush: true });

    this.record("run.starting", actor,
      { runId, taskId, role, agent, contractVersion, protectionVerified: safe.ok, ...(safe.detail ? { protectionDetail: safe.detail.slice(0, 500) } : {}), ...(exchangeId ? { exchangeId } : {}), ...(retry ? { retry } : {}), ...(quotaWarning ? { quotaWarning } : {}) },
      role === "work" ? { taskId, to: "running", reason: TEXTS.launched } : undefined);

    const born = Date.now();
    const child = spawn(command.file, command.args, {
      cwd: dir, env: { ...cleanEnv(), ...adapter.env }, stdio: ["pipe", "pipe", "ignore"],
      windowsHide: true, detached: process.platform !== "win32",
    });
    let finish!: () => void;
    const live: Live = { child, t0: performance.now(), stopping: false, waitedMs: 0, remembered: 0, unread: new Set(), finished: new Promise((r) => { finish = r; }) };
    this.live.set(runId, live);

    const out = createInterface({ input: child.stdout! });
    out.on("line", (line) => {
      if (live.result) return;
      try {
        this.onLine(runId, live, line);
      } catch (e) {
        // Sans journal, plus rien ne doit être autorisé.
        void this.halt(live);
        throw e;
      }
    });
    child.stdin!.on("error", () => { /* l'agent est parti : « close » s'en occupe */ });
    let ended = false;
    const end = () => {
      if (ended) return;
      ended = true;
      const close = () => {
        this.live.delete(runId);
        try {
          if (live.delta) this.opt.onDelta?.(runId, "");
          this.finishRun(runId, live);
        } finally { finish(); }
      };
      // L'agent est parti, mais un programme qu'il a lancé peut rester : attendre que le groupe soit vide.
      if (live.group) void this.halt(live).then(close); else close();
    };
    child.on("error", end);
    child.on("close", end);

    if (child.pid) {
      live.root = { pid: child.pid, createdFrom: born, createdThrough: Date.now() };
      this.record("run.spawned", ENGINE, { runId, taskId, pid: child.pid });
      const begin = () => this.send(live, { t: "start", ...ctx, ...extra });
      if (!this.opt.attach) begin();
      else {
        // L'agent attend « start » : il ne peut rien lancer avant d'être dans son groupe.
        live.group = this.opt.attach(child.pid, born);
        live.group.then(() => { if (!live.halted) begin(); }, (e) => {
          live.result ??= { outcome: "failed", detail: `Relay n'a pas pu garantir la fermeture de l'agent, il ne l'a donc pas lancé. ${e.message}` };
          void this.halt(live);
        });
      }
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
      void this.halt(live);
    };
    let m: any;
    try { m = line.length > MAX_LINE ? null : JSON.parse(line); } catch { m = null; }
    if (!m || typeof m !== "object") return violation("ligne illisible");

    switch (m.t) {
      case "message": {
        if (live.delta) this.opt.onDelta?.(runId, "");
        delete live.delta;
        // Seule la réponse finale compte, dans l'échange.
        if (run.role === "reply") return;
        const said = run.role === "review" ? String(m.text) : this.takeMemory(run, live, String(m.text), me);
        const text = run.role === "plan" ? said.replace(ASKS, "") : said;
        if (text) this.record("agent.message", me, { runId, taskId, text: text.slice(0, 20_000), ...(text !== said ? { question: true } : {}) });
        return;
      }
      case "delta": {
        const text = (live.delta ??= redactDelta())(String(m.text));
        if (text) this.opt.onDelta?.(runId, text);
        return;
      }
      case "activity":
        this.record("agent.activity", me, { runId, taskId, text: String(m.text).slice(0, 500) });
        return;
      case "session":
        if (run.role !== "reply" && typeof m.session === "string" && /^[\w-]{1,100}$/.test(m.session)) this.record("run.session", me, { runId, taskId, session: m.session });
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
        if (windows.length) {
          const tool = run.agent.tool, now = new Date(), quota = { windows, at: now.toISOString() };
          const used = quotaUtilise({ [tool]: quota }, tool, now);
          const warning = run.agent.automatic && used >= 85 && quotaUtilise(this.state.quotas, tool, now) < 85 ? `Attention, quota à ${used} % pour ${tool}.` : undefined;
          this.record("quota.reported", me, { runId, taskId, tool, quota, ...(warning ? { warning } : {}) });
        }
        return;
      }
      case "plan":
        if (run.role !== "plan") return violation("plan hors rôle");
        live.plan = m.plan;
        return;
      case "intent":
        if (run.role !== "plan") return violation("action hors rôle");
        live.intent = m.intent;
        return;
      case "request": {
        if (run.role === "plan") return violation("Atlas ne peut pas agir");
        if (run.role === "reply") return violation("un agent consulté ne peut pas agir");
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
        if (run.role === "reply") return violation("contrat hors rôle");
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
      case "exchange":
        if (run.role !== "work" && run.role !== "review") return violation("échange hors rôle");
        if (typeof m.id !== "string") return violation("demande invalide");
        return this.onExchange(run, live, m.id, m.tool, m.args);
      case "noted":
        if (!live.unread.delete(m.id)) return violation("message de X inconnu");
        this.record("note.read", me, { runId, taskId, noteId: m.id });
        return;
      case "reply":
        if (run.role !== "reply") return violation("réponse hors rôle");
        live.reply = String(m.text ?? "").trim();
        return;
      case "done":
      case "failed":
        live.result = { outcome: m.t, detail: String(m.detail ?? "").slice(0, 10_000) };
        void this.halt(live);
        return;
      default:
        return violation("message inconnu");
    }
  }

  /** Retire du message les lignes « MEMOIRE … » et les propose à X. Rien n'est retenu sans son accord. */
  private takeMemory(run: Run, live: Live, text: string, me: Actor): string {
    return redact(text).replace(/^[ \t]*M[EÉ]MOIRE[ \t]+(décision|fait)[ \t]*:[ \t]*(\S.*)$/gimu, (_line, type: string, texte: string) => {
      const same = (e: { texte: string }) => e.texte === texte.trim();
      if (live.remembered < MAX_MEMORY && !this.state.memory.some(same)) {
        live.remembered++;
        const entry = proposer(run.agent.name, run.taskId || "plan", { type: type.toLowerCase() as SaisieMemoire["type"], texte: texte.trim().slice(0, 500) });
        this.record("memory.proposed", me, { runId: run.id, taskId: run.taskId, entry });
      }
      return "";
    }).trim();
  }

  private dataWriteRefusal(taskId: string, request: ActionRequest): string | undefined {
    if (request.kind !== "write_file" && request.kind !== "delete_file") return;
    const workspace = this.workspace(taskId);
    const target = path.resolve(workspace, request.target);
    const protectedPath = (file: string) => {
      const rel = path.relative(workspace, file);
      const insideCopy = rel !== "" && !path.isAbsolute(rel) && rel.split(path.sep)[0] !== "..";
      return !insideCopy && (relativeInside(this.opt.dataDir, file) !== null
        || relativeInside(this.opt.dataRoot ?? this.opt.dataDir, file) !== null);
    };
    try {
      if (protectedPath(target) || protectedPath(realTarget(target))) return PROTECTED_DATA;
    } catch { return TEXTS.bad_path; }
  }

  private onRequest(run: Run, live: Live, actionId: string, request: ActionRequest, me: Actor) {
    const t = this.task(run.taskId);
    const d = live.stopping
      ? { verdict: "deny" as const, code: "stopping" as const }
      : live.handover ? { verdict: "deny" as const, code: "passed_on" as const }
      : decide(request, {
        contract: t.contracts[run.contractVersion - 1]!, mode: this.state.mode, role: run.role,
        workspace: this.workspace(run.taskId), protectionVerified: run.protectionVerified,
      });
    const refusal = d.verdict === "deny" ? undefined : this.dataWriteRefusal(run.taskId, request);
    const verdict = refusal ? "deny" : d.verdict;
    const reason = refusal ?? TEXTS[d.code];
    this.record("action.requested", me, { runId: run.id, taskId: run.taskId, actionId, request, verdict, code: refusal ? "bad_path" : d.code, reason });
    if (verdict === "ask") live.waitingSince ??= performance.now();
    if (verdict === "allow") this.startAction(live, this.state.actions[actionId]!);
    else if (verdict === "deny") this.send(live, { t: "answer", id: this.localId(actionId), allow: false, reason });
    this.stopIfSafe(run.id, live);
  }

  /** « Commencée » est écrit sur le disque AVANT que l'agent reçoive l'accord. */
  private startAction(live: Live, a: Action) {
    const file = ["write_file", "delete_file"].includes(a.request.kind);
    const before = file ? fileHash(path.resolve(this.workspace(a.taskId), a.request.target)) : undefined;
    this.record("action.started", ENGINE, { runId: a.runId, taskId: a.taskId, actionId: a.id, before });
    this.send(live, { t: "answer", id: this.localId(a.id), allow: true });
  }

  /** Un agent travaille, ou va commencer. */
  busy() { return this.live.size > 0 || this.launching.size > 0; }

  pending(): Action[] { return Object.values(this.state.actions).filter((a) => a.status === "waiting"); }

  /** La même opération a-t-elle déjà été faite, ou peut-être faite, pour cette tâche ? */
  alreadyTried(a: Action): boolean {
    // Un agent récrit souvent le même fichier de sa copie : une écriture réussie n'est pas un risque.
    return Object.values(this.state.actions).some((o) => o.id !== a.id && o.taskId === a.taskId
      && o.request.kind === a.request.kind && o.request.target === a.request.target
      && (o.status === "uncertain" || o.status === "done" && a.request.kind !== "write_file"));
  }

  answer(actor: Actor, actionId: string, allow: boolean) {
    this.userOnly(actor);
    const a = Object.hasOwn(this.state.actions, actionId) ? this.state.actions[actionId] : undefined;
    const live = a && this.live.get(a.runId);
    if (a?.status !== "waiting" || !live || live.result) throw this.refuse("unknown_action");
    const refusal = allow ? this.dataWriteRefusal(a.taskId, a.request) : undefined;
    if (refusal) allow = false;
    const reason = refusal ?? (allow ? TEXTS.accepted_by_user : TEXTS.refused_by_user);
    this.record("action.answered", actor, { runId: a.runId, taskId: a.taskId, actionId, allow, reason });
    this.resumed(a.runId, live);
    if (allow) this.startAction(live, a);
    else this.send(live, { t: "answer", id: this.localId(actionId), allow: false, reason });
  }

  /** L'attente est finie, s'il ne reste ni accord de X ni réponse d'un collègue à attendre. */
  private resumed(runId: string, live: Live) {
    if (live.waitingSince === undefined || live.talking !== undefined || this.pending().some((p) => p.runId === runId)) return;
    live.waitedMs += performance.now() - live.waitingSince;
    delete live.waitingSince;
  }

  // --- Échanges entre agents ------------------------------------------------

  talksLeft(taskId: string) {
    return Math.max(0, this.state.exchangeCap - Object.values(this.state.runs).filter((r) => r.taskId === taskId && r.role === "reply").length);
  }

  /** Échange en cours de cette tâche. */
  openExchange(taskId: string): Exchange | undefined { return this.state.exchanges.find((x) => x.taskId === taskId && x.next !== "closed"); }

  private onExchange(run: Run, live: Live, id: string, tool: unknown, args: unknown) {
    const say = (text: string) => this.send(live, { t: "exchange_answer", id, text });
    const { taskId } = run, me: Actor = { kind: "agent", name: run.agent.name };
    const team = this.opt.colleagues?.(this.task(taskId).contracts[run.contractVersion - 1]!, run.agent);
    const call = readCall(tool, args);
    if (live.talking !== undefined) return say("Un échange attend déjà une réponse. Un seul à la fois.");
    if (live.stopping) return say(TEXTS.stopping);
    if (live.handover) return say(toAgent.passed(live.handover.to));
    if (typeof call === "string") return say(call);
    const open = this.openExchange(taskId);

    if (call.tool === "pass_on") {
      const names = run.role === "work" ? team?.successors.map((s) => s.name) ?? [] : [];
      if (!names.includes(call.to)) return say(names.length ? `Choisis parmi : ${names.join(", ")}.` : "Personne ne peut prendre la suite. Continue.");
      if (this.openActions(run.id).length || this.pending().some((a) => a.runId === run.id)) return say(TEXTS.talk_open);
      // Il a un court délai pour finir sa phrase, puis Relay l'arrête : son travail est déjà fini.
      const timer = setTimeout(() => { if (live.result) return; live.result = { outcome: "done", detail: "" }; void this.halt(live); }, this.opt.passMs ?? PASS_MS);
      void live.finished.finally(() => clearTimeout(timer));
      live.handover = { id: run.id, from: run.agent.name, to: call.to, text: call.text, status: "proposed" };
      return say(toAgent.passed(call.to));
    }
    if (call.tool === "answer_debate") {
      if (!open || open.next !== "opener") return say("Aucun débat n'attend ta réponse.");
      live.talking = id;
      if (call.accept) return this.closeExchange(open, me, "conceded", toAgent.conceded(open), { winner: "colleague", ...(call.text ? { text: call.text } : {}) });
      live.waitingSince ??= performance.now();
      this.record("exchange.said", me, { exchangeId: open.id, runId: run.id, taskId, text: call.text, next: "colleague" });
      return this.speak(open, "debate");
    }
    if (open) return say("Un débat est ouvert. Réponds d'abord avec answer_debate.");
    const names = team?.helpers.map((h) => h.name) ?? [];
    if (!names.includes(call.to)) return say(names.length ? `Collègue inconnu. Choisis parmi : ${names.join(", ")}.` : "Tu n'as pas de collègue à consulter. Continue seul.");
    const refusal = this.talkRefusal(taskId);
    if (refusal) return say(toAgent.failed(TEXTS[refusal]));
    live.talking = id;
    live.waitingSince ??= performance.now();
    const exchangeId = randomUUID();
    // En mode manuel, X accepte chaque lancement, donc aussi celui d'un collègue.
    this.record("exchange.opened", me, {
      exchangeId, runId: run.id, taskId, kind: call.tool === "open_debate" ? "debate" : "question", to: call.to, text: call.text,
      ...(call.position ? { position: call.position } : {}), next: this.state.mode === "auto" ? "colleague" : "allow",
    });
    const x = this.exchange(exchangeId);
    if (x.next === "colleague") this.speak(x, x.kind);
  }

  private talkRefusal(taskId: string): TextCode | null {
    if (this.closing || this.state.paused) return "engine_paused";
    if (this.restoring(taskId)) return "restoring";
    if (this.checking.has(taskId)) return "checking";
    if (this.talksLeft(taskId) === 0) return "exchange_cap";
    const u = this.usage();
    return u.launches >= this.state.cap.launches || u.workMs >= this.state.cap.workMs ? "cap" : null;
  }

  /** Lance l'agent consulté, en lecture seule, sur la copie de la tâche. Un plafond atteint laisse la main à X ou à l'agent. */
  private speak(x: Exchange, as: ReplyAs, tested?: { key: string; ok: boolean; detail: string }) {
    const parent = this.state.runs[x.runId]!, { taskId } = x, asker = this.live.get(x.runId);
    // X arrête la tâche : la fermeture de l'agent coupe l'échange.
    if (!asker || asker.stopping || asker.result) return;
    // X est passé en mode manuel depuis : plus aucun lancement sans son accord.
    if (this.state.mode === "manual" && !x.allowed) {
      if (as === "arbiter") return this.askUser(x, TEXTS.exchange_manual);
      return void this.record("exchange.held", ENGINE, { exchangeId: x.id, runId: x.runId, taskId });
    }
    const contract = this.task(taskId).contracts[parent.contractVersion - 1]!;
    const chosen = as === "arbiter" ? this.opt.arbiter?.(parent.agent) : this.opt.colleagues?.(contract, parent.agent).helpers.find((h) => h.name === x.to)?.agent;
    const agent = chosen && this.routeAgent(chosen, as === "arbiter" ? "plan" : "reply", contract.verification);
    const adapter = agent && Object.hasOwn(this.opt.adapters, agent.tool) ? this.opt.adapters[agent.tool] : undefined;
    const isolated = contract.protection === "isolated";
    // Un essai ne vaut que pour l'agent exact qui l'a passé. X a pu changer son outil entre-temps.
    const key = JSON.stringify([agent?.name, agent?.tool, agent?.model, agent?.effort]), safe = tested?.key === key ? tested : undefined;
    const refusal = this.talkRefusal(taskId) ?? (!adapter ? "no_adapter" : isolated && safe && safe.ok !== true ? "protection" : null);
    if (!refusal && isolated && !safe) {
      // Le collègue doit avoir la même protection que la tâche. L'essai prend du temps : X a pu répondre entre-temps.
      const doubt = { ok: false, detail: "L'essai de protection n'a pas pu finir" };
      void adapter!.probeProtection(this.workspace(taskId)).catch(() => doubt).then((r) => {
        if (x.next !== "closed" && !this.closing) this.speak(x, as, { ...r, key });
      });
      return;
    }
    if (refusal) {
      if (x.turns.length) this.askUser(x, TEXTS[refusal]);
      else this.closeExchange(x, ENGINE, "failed", toAgent.failed(TEXTS[refusal]), { text: TEXTS[refusal] });
      return;
    }
    const remark = this.task(taskId).evidence.filter((e) => e.kind === "review").at(-1);
    const notes = this.notes(agent!.name, [contract.objective, ...contract.scope].join("\n"));
    const ctx: LaunchContext = {
      taskId, role: "reply", agent: agent!, contract, workspace: this.workspace(taskId), done: [], comments: [],
      replyTo: { as, from: x.from, to: x.to },
      briefing: [replyBriefing(x, contract, this.changes(taskId).map((f) => f.path), remark?.ok === false ? `${remark.by} : ${remark.detail}` : undefined), notes].filter(Boolean).join("\n\n"),
    };
    const id = this.start(ENGINE, ctx, adapter!, parent.contractVersion, safe ?? { ok: false, detail: "" }, x.id);
    const live = this.live.get(id);
    if (!live) return;
    const timer = setTimeout(() => { live.result ??= { outcome: "failed", detail: "il n'a pas répondu à temps" }; void this.halt(live); }, this.opt.replyMs ?? REPLY_MS);
    void live.finished.finally(() => clearTimeout(timer));
  }

  /** L'agent consulté a fini : la réponse avance l'échange, sauf si X ou un arrêt l'a déjà fermé. */
  private onReply(run: Run, live: Live, outcome: string) {
    const x = this.exchange(run.exchangeId!);
    if (x.next === "closed" || !this.live.has(x.runId)) return;
    const me: Actor = { kind: run.agent.name === ATLAS.name ? "atlas" : "agent", name: run.agent.name };
    const ids = { exchangeId: x.id, runId: x.runId, taskId: x.taskId };
    const arbiter = x.next === "arbiter";
    // Le demandeur reçoit exactement ce que le journal garde.
    if (live.reply) live.reply = redact(live.reply);
    if (outcome !== "done" || !live.reply) {
      const why = redact(live.result?.detail || "il s'est arrêté avant de répondre");
      if (arbiter || x.turns.length) return this.askUser(x, `${run.agent.name} : ${why}`);
      return this.closeExchange(x, ENGINE, "failed", toAgent.failed(why), { text: why });
    }
    if (arbiter) {
      const r = readRuling(x, lastJson(live.reply));
      if (!r.winner) return this.askUser(x, `Atlas : ${r.text}`);
      return this.closeExchange(x, ATLAS, "atlas", toAgent.ruled(x, r.winner, r.text), r);
    }
    if (x.kind === "question") {
      const text = live.reply.slice(0, TALK.reply);
      this.record("exchange.said", me, { ...ids, text, next: "opener" });
      return this.closeExchange(x, ENGINE, "answered", toAgent.answered(x, text));
    }
    const o = readOpinion(live.reply, lastJson(live.reply));
    const last = x.turns.filter((t) => t.by === x.to).length + 1 >= ROUNDS;
    this.record("exchange.said", me, { ...ids, text: o.text, accord: o.accord, next: o.accord || !last ? "opener" : "arbiter" });
    if (o.accord) return this.closeExchange(x, ENGINE, "agreed", toAgent.agreed(x, o.text), { winner: "opener" });
    if (!last) return this.deliver(x, toAgent.disagrees(x, o.text));
    // Une tâche risquée ou l'absence d'Atlas : X tranche.
    if (this.task(x.taskId).contracts[this.state.runs[x.runId]!.contractVersion - 1]!.verification === "risky") return this.askUser(x, TEXTS.exchange_risky);
    if (!this.opt.arbiter?.(this.state.runs[x.runId]!.agent)) return this.askUser(x, TEXTS.exchange_open);
    this.speak(x, "arbiter");
  }

  private askUser(x: Exchange, reason: string) {
    this.record("exchange.waiting", ENGINE, { exchangeId: x.id, runId: x.runId, taskId: x.taskId, reason });
  }

  private deliver(x: Exchange, text: string) {
    const live = this.live.get(x.runId);
    if (live?.talking === undefined) return;
    if (!live.result) this.send(live, { t: "exchange_answer", id: live.talking, text });
    delete live.talking;
    this.resumed(x.runId, live);
  }

  private closeExchange(x: Exchange, actor: Actor, outcome: NonNullable<Exchange["outcome"]>, answer: string, more: { winner?: "opener" | "colleague"; text?: string } = {}) {
    this.record("exchange.closed", actor, {
      exchangeId: x.id, runId: x.runId, taskId: x.taskId, outcome, ...more,
      ...(more.winner ? { kept: more.winner === "opener" ? x.from : x.to } : {}),
    });
    this.hush(x.id);
    this.deliver(x, answer);
  }

  /** Arrête l'agent qui préparait une réponse devenue inutile. */
  private hush(exchangeId: string) {
    for (const [id, live] of this.live) {
      if (this.state.runs[id]?.exchangeId !== exchangeId || live.result) continue;
      live.result = { outcome: "stopped", detail: "" };
      void this.halt(live);
    }
  }

  private exchange(id: string): Exchange {
    const x = this.state.exchanges.find((o) => o.id === id);
    if (!x) throw this.refuse("unknown_action");
    return x;
  }

  /** Agent à qui X peut écrire maintenant : celui du contrat accepté, jamais celui d'une proposition. */
  tellable(taskId: string): { name: string; version: number } | null {
    const t = this.task(taskId), run = t.activeRun ? this.state.runs[t.activeRun] : undefined, live = run && this.live.get(run.id);
    if (!t.acceptedVersion || this.launching.has(taskId)) return null;
    if (run ? run.role !== "work" || !live || live.result || live.stopping : !REMARKS.includes(t.state)) return null;
    return { name: this.contract(t).agent.name, version: t.acceptedVersion };
  }

  /** X écrit à l'agent de cette tâche. S'il travaille, il le reçoit pendant son travail, sinon au prochain lancement. */
  tellAgent(actor: Actor, taskId: string, input: string, to: { name: string; version: number }) {
    this.userOnly(actor);
    // Le modèle reçoit exactement ce que le journal garde.
    const text = redact(input.trim()), t = this.task(taskId), now = this.tellable(taskId);
    if (!text) throw new Refused("incomplete", "Écris ton message");
    if (text.length > MAX_NOTE) throw new Refused("incomplete", `Ton message est trop long : ${text.length} caractères, ${MAX_NOTE} au plus`);
    if ((t.unread ?? []).reduce((n, x) => n + x.text.length, text.length) > 4 * MAX_NOTE) throw new Refused("incomplete", "Trop de texte attend déjà cet agent. Laisse-le d'abord lire tes messages");
    if (!now) throw this.refuse("bad_state");
    if (now.name !== to.name || now.version !== to.version) throw this.refuse("note_moved");
    const live = t.activeRun ? this.live.get(t.activeRun) : undefined;
    const noteId = randomUUID();
    this.record("task.note", actor, { taskId, noteId, text, to: now.name, ...(t.activeRun ? { runId: t.activeRun } : {}) });
    if (!live) return;
    live.unread.add(noteId);
    this.send(live, { t: "note", id: noteId, text: noteText(text) });
  }

  /** L'échange attend une réponse, et X peut la donner ou l'arrêter. */
  private waitingExchange(actor: Actor, id: string): Exchange {
    this.userOnly(actor);
    const x = this.exchange(id);
    if (x.next === "closed" || this.live.get(x.runId)?.talking === undefined) throw this.refuse("unknown_action");
    return x;
  }

  /** En mode manuel : X laisse le collègue répondre. L'accord vaut pour tout ce débat, dans la limite du plafond. */
  allowExchange(actor: Actor, id: string) {
    const x = this.waitingExchange(actor, id);
    if (x.next !== "allow") throw this.refuse("unknown_action");
    this.record("exchange.allowed", actor, { exchangeId: id, runId: x.runId, taskId: x.taskId });
    this.speak(x, x.kind);
  }

  /** X répond à la place du collègue, ou tranche un débat. Cela n'accorde aucun droit. */
  answerExchange(actor: Actor, id: string, input: { text?: string; winner?: "opener" | "colleague" }) {
    const x = this.waitingExchange(actor, id);
    const text = redact((input.text ?? "").trim().slice(0, 5000)), { winner } = input;
    if (!text && !winner) throw new Refused("incomplete", "Écris ta réponse");
    if (winner && (x.kind !== "debate" || !x.turns.length)) throw this.refuse("bad_state");
    this.closeExchange(x, actor, "x", toAgent.byX(x, winner, text), { ...(winner ? { winner } : {}), ...(text ? { text } : {}) });
  }

  stopExchange(actor: Actor, id: string) { this.closeExchange(this.waitingExchange(actor, id), actor, "stopped", toAgent.stopped()); }

  /** L'agent qui avait ouvert l'échange n'est plus là. */
  private cutExchanges(gone: (runId: string) => boolean) {
    for (const x of this.state.exchanges) if (x.next !== "closed" && gone(x.runId)) this.closeExchange(x, ENGINE, "cut", "");
  }

  /** Ce que laisse l'agent précédent, quand X a changé d'agent ou d'outil. Même format pour tous les outils. */
  private takeover(taskId: string, agent: AgentRef) {
    const last = this.lastWork(taskId)?.run;
    if (!last || (last.agent.name === agent.name && last.agent.tool === agent.tool)) return {};
    const said = this.events.findLast((e) => e.type === "agent.message" && e.data.runId === last.id);
    return { takeover: { from: `${last.agent.name} (${last.agent.tool})`, files: this.changes(taskId).map((f) => f.path), last: String(said?.data.text ?? "") } };
  }

  /** Une carte restée ouverte ailleurs ne décide jamais d'une autre proposition. */
  private proposedHandover(actor: Actor, taskId: string, id: string): Handover {
    this.userOnly(actor);
    const h = this.task(taskId).handover;
    if (h?.status !== "proposed" || h.id !== id) throw this.refuse("unknown_action");
    return h;
  }

  /** X confie la suite à l'agent proposé, avec le même périmètre et les mêmes droits. */
  handoverRouting(taskId: string, id: string) {
    const c = this.contract(this.task(taskId)), h = this.task(taskId).handover;
    if (h?.status !== "proposed" || h.id !== id) return;
    const next = this.opt.colleagues?.(c, c.agent).successors.find((s) => s.name === h.to);
    if (!next) return;
    const contract = this.routeContract({ ...c, agent: next.contract.agent });
    return { contract, token: this.routingToken(taskId, contract) };
  }

  acceptHandover(actor: Actor, taskId: string, id: string, token?: string) {
    const h = this.proposedHandover(actor, taskId, id);
    const next = this.handoverRouting(taskId, id);
    if (!next) throw new Refused("no_adapter", `${h.to} n'est plus disponible`);
    if ((token !== undefined || next.contract.agent.automatic) && next.token !== token) throw this.refuse("stale");
    // Un seul événement accepte le contrat et la passation : une coupure ne peut pas perdre la note.
    this.reassign(actor, taskId, next.contract, true);
  }

  refuseHandover(actor: Actor, taskId: string, id: string) {
    this.proposedHandover(actor, taskId, id);
    this.record("handover.refused", actor, { taskId });
  }

  // --- Arrêt et fin ---------------------------------------------------------

  /** Par défaut, attend la fin de l'action en cours. « force » coupe tout de suite. */
  async stop(actor: Actor, taskId: string, opts: { force?: boolean } = {}) {
    this.userOnly(actor);
    if (this.isChecking(taskId)) return this.stopChecks(actor, taskId);
    const runId = this.task(taskId).activeRun;
    const live = runId ? this.live.get(runId) : undefined;
    if (!runId || !live) throw this.refuse("bad_state");
    live.stopping = true;
    if (opts.force) {
      live.result = { outcome: "stopped", detail: "" };
      void this.halt(live);
    } else this.stopIfSafe(runId, live);
    await live.finished;
  }

  private stopIfSafe(runId: string, live: Live) {
    if (!live.stopping || live.result || this.openActions(runId).length > 0) return;
    live.result = { outcome: "stopped", detail: "" };
    void this.halt(live);
  }

  /** Ferme l'agent et tout ce qu'il a lancé. Avec un groupe, l'arrêt est confirmé par le système. */
  private halt(live: Live): Promise<void> {
    return live.halted ??= (async () => {
      if (!live.group) killTree(live.child);
      else {
        const group = await live.group;
        try { await group.kill(); } catch { await group.kill(); }
      }
      live.haltUnconfirmed = false;
    })().catch(() => {
      if (live.group) try { killTree(live.child); } catch { /* l'arrêt reste incertain */ }
      live.haltUnconfirmed = true;
      live.halted = undefined;
    });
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
    // Un programme oublié pourrait encore écrire dans la copie.
    if (live.haltUnconfirmed && (!live.result || live.result.outcome === "done" || live.result.outcome === "stopped")) {
      live.result = { outcome: "failed", detail: "L'arrêt de tous les programmes de l'agent n'est pas confirmé" };
    }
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
      if (outcome === "done" && live.intent !== undefined && live.plan === undefined) this.opt.onIntent?.(live.intent);
      return;
    }
    if (run.role === "reply") {
      this.record("run.ended", ENGINE, { runId, taskId: run.taskId, outcome, detail: live.result?.detail ?? "", workMs, workMsIsMinimum: false });
      this.onReply(run, live, outcome);
      return;
    }
    this.cutExchanges((id) => id === runId);
    this.settleRun(run, outcome, { ...(live.handover ? { handover: live.handover } : {}), late: live.unread.size > 0, workMs, workMsIsMinimum: false, alive: false, detail: live.result?.detail ?? "", verdict: live.verdict });
    if (run.role === "work") this.autoPoint(run);
    if (run.role === "work" && this.task(run.taskId).state === "to_verify") this.verify(run.taskId);
  }

  /** Classe une exécution terminée, normalement ou non. Même règle en direct et après un crash. */
  private settleRun(run: Run, outcome: string, x: {
    workMs: number; workMsIsMinimum: boolean; alive: boolean; detail: string; verdict?: Live["verdict"]; handover?: Handover; late?: boolean;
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
    const pass = outcome === "done" && !doubt && broken.length === 0 ? x.handover : undefined;
    if (doubt) [to, reason] = ["uncertain", x.alive ? TEXTS.program_alive : TEXTS.uncertain];
    else if (broken.length > 0) [to, reason] = ["blocked", `${TEXTS.scope_broken} : ${broken.join(", ")}`];
    else if (pass) [to, reason] = ["paused", `${pass.from} propose de confier la suite à ${pass.to}`];
    else if (outcome === "done" && x.late) [to, reason] = ["paused", TEXTS.note_late];
    else if (outcome === "done") [to, reason] = ["to_verify", TEXTS.work_done];
    else if (outcome === "failed") [to, reason] = ["failed", TEXTS.agent_failed];
    else if (outcome === "protocol") [to, reason] = ["blocked", `${TEXTS.protocol} : ${x.detail}`];
    else if (outcome === "stopped") [to, reason] = ["paused", TEXTS.stopped];
    else [to, reason] = ["interrupted", TEXTS.interrupted];
    this.record("run.ended", ENGINE, { ...data, ...(pass ? { handover: pass } : {}) }, { taskId, to, reason });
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
      if (run.role === "plan" || run.role === "reply") {
        this.record("run.ended", ENGINE, { runId: run.id, taskId: run.taskId, outcome: "crash", detail: "", workMs, workMsIsMinimum: true });
        continue;
      }
      try { this.settleRun(run, "crash", { workMs, workMsIsMinimum: true, alive: alive(run), detail: "" }); }
      catch (e) { console.error(`Reprise de la tâche ${run.taskId} impossible :`, e); }
    }
    this.cutExchanges(() => true);
    // Un agent en lecture peut encore utiliser la copie : la tâche attend sa fin.
    this.ghosts = Object.values(this.state.runs).filter((r) =>
      (r.role === "reply" || r.role === "review") && r.ended?.outcome === "crash" && alive(r));
    this.record("engine.recovered", ENGINE, { runs: lost.map((r) => r.id), repaired: this.journal.repaired });
    for (const t of Object.values(this.state.tasks)) if (t.checking) {
      const detail = "Relay s’est arrêté pendant la vérification. Relance le test pour reprendre.";
      const checkId = t.checking;
      const attempt = fs.existsSync(this.workspace(t.id)) ? this.checkAttempt(t) : undefined;
      if (t.checkIsolation?.level !== "sonde") {
        this.record("check.ended", ENGINE, { taskId: t.id, checkId, ok: null, code: null, detail });
      }
      if (t.checkIsolation) this.record("check.isolation", ENGINE, {
        ...t.checkIsolation, taskId: t.id, checkId, level: "bloqué", reason: detail, interruptedAttempt: attempt,
      });
      if (attempt) this.attemptedChecks.set(t.id, attempt);
    }
    // Un ancien test encore ouvert peut retenir sa copie : elle sera retirée au prochain démarrage.
    for (const left of new Set([checksDir(this.opt.dataDir), path.join(this.opt.dataDir, "essais")])) if (fs.existsSync(left)) for (const d of fs.readdirSync(left)) try { dropCheckCopy(path.join(left, d)); } catch { /* sans effet sur le travail */ }
    tidyChecksDir(this.opt.dataDir);
    // Travail fini mais pas vérifié : seule la vérification est relancée.
    for (const t of Object.values(this.state.tasks)) {
      if (t.state !== "to_verify" || this.restoring(t.id) || this.haunted().includes(t.id)) continue;
      try { this.verify(t.id); }
      catch (e) { console.error(`Vérification de la tâche ${t.id} impossible :`, e); }
    }
    this.watchGhosts();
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
    if (this.haunted().includes(taskId)) throw this.refuse("program_alive");
    if (t.state !== "to_verify" || t.activeRun) throw this.refuse("bad_state");
    if (this.checking.has(taskId)) throw this.refuse("checking");
    if (this.restoring(taskId)) throw this.refuse("restoring");
    const dir = this.workspace(taskId);
    const snap = snapshot(dir);
    let ok = true;
    for (const [i, p] of this.contract(t).proofs.entries()) {
      // Les commandes passent par la copie jetable et sa sonde d’isolation.
      if (p.kind === "command") continue;
      if (p.kind === "manual") {
        this.addEvidence(taskId, ENGINE.name, "check", null, p.description, t.acceptedVersion, snap, { proofIndex: i });
        continue;
      }
      let found = false;
      // Un lien pourrait mener hors de la copie : seul un vrai fichier compte.
      const key = Object.keys(snap).find((k) => k === p.path.replaceAll("\\", "/").replace(/^\.\//, ""));
      if (key && !snap[key]!.startsWith("lien:")) found = fs.readFileSync(path.join(dir, key), "utf8").includes(p.text);
      ok &&= found;
      this.addEvidence(taskId, ENGINE.name, "check", found, `${p.path} contient « ${p.text} »`, t.acceptedVersion, snap, { proofIndex: i });
    }
    if (!ok) this.record("task.changed", ENGINE, { taskId }, { taskId, to: "failed", reason: TEXTS.check_failed });
    else this.conclude(taskId);
  }

  /** Tests du contrat qui n'ont pas encore réussi sur cette version, et que X n'a pas écartés. */
  pendingChecks(t: Task): { index: number; proof: CommandProof }[] {
    if (!t.acceptedVersion || !["to_verify", "failed"].includes(t.state)) return [];
    const all = this.contract(t).proofs.flatMap((proof, index) => proof.kind === "command" ? [{ index, proof }] : []);
    if (!all.length) return [];
    const fresh = this.freshEvidence(t);
    const last = (i: number) => fresh.findLast((e) => e.kind === "check" && e.proofIndex === i);
    // Après un échec, seul un test raté peut être refait ou écarté : sinon c'est l'agent qui doit reprendre.
    if (t.state === "failed" && !all.some((c) => last(c.index)?.ok === false)) return [];
    return all.filter((c) => !last(c.index)?.ok && !last(c.index)?.skipped);
  }

  get checksRunning() { return this.checking.size; }
  isChecking(taskId: string) { return this.checking.has(taskId); }
  async checksSettled(taskId: string) { await this.checking.get(taskId)?.finished; }

  /** X lance les tests manuellement ou redemande un test isolé qui a échoué. */
  runChecks(actor: Actor, taskId: string, withoutIsolation?: string) {
    const { t, checks } = this.checkable(actor, taskId);
    if (this.state.paused || this.closing) throw this.refuse("engine_paused");
    if (withoutIsolation !== undefined) {
      if (this.contract(t).protection === "isolated") throw this.refuse("protection");
      const retry = this.checksWithoutIsolation(t).find((c) => c.checkId === withoutIsolation);
      if (!retry) throw this.refuse("stale");
      this.startChecks(t, checks.filter((c) => c.index === retry.index), actor, true);
    } else this.startChecks(t, checks, actor);
  }

  checksWithoutIsolation(t: Task) {
    const pending = this.pendingChecks(t);
    if (!pending.length || this.contract(t).protection === "isolated") return [];
    const fresh = this.freshEvidence(t);
    return pending.flatMap(({ index, proof }) => {
      const probe = this.events.findLast((e) => e.type === "check.isolation" && e.data.taskId === t.id
        && e.data.index === index && e.data.contractVersion === t.acceptedVersion);
      if (probe?.data.confirmWithoutIsolation && probe.data.confirmWithoutIsolation === this.checkAttempt(t)) {
        return [{ index, checkId: probe.data.checkId as string, label: proof.label }];
      }
      // Un test qui attend le réseau peut aussi finir par dépasser son délai, sans résultat.
      const found = fresh.findLast((e) => e.kind === "check" && e.proofIndex === index);
      if (!found || found.ok) return [];
      const last = this.events.findLast((e) => e.type === "check.ended" && e.data.taskId === t.id
        && e.data.index === index && e.data.contractVersion === t.acceptedVersion);
      return last?.data.level === "isolé" && !last.data.ok && !last.data.stopped ? [{ index, checkId: last.data.checkId as string, label: proof.label }] : [];
    });
  }

  private checkAddress() { return this.opt.checkAddress?.() ?? PROBE_ADDRESS; }
  private checkAttempt(t: Task) {
    return JSON.stringify([this.checkAddress(), this.seen(t.id), this.lastWork(t.id)?.run.id]);
  }

  private startChecks(t: Task, checks: { index: number; proof: CommandProof }[], actor: Actor, withoutIsolation = false) {
    const address = this.checkAddress(), automatic = actor.kind === "engine";
    const attempt = this.checkAttempt(t);
    this.attemptedChecks.set(t.id, attempt);
    const abort = new AbortController();
    const finished = Promise.resolve().then(() => this.doChecks(t, checks, actor, address, attempt, abort.signal, withoutIsolation)).catch((e) => console.error(e));
    this.checking.set(t.id, { abort, finished, automatic });
  }

  /** X décide sans ces tests. Ils restent affichés « non testé ». */
  skipChecks(actor: Actor, taskId: string) {
    const { t, checks } = this.checkable(actor, taskId);
    const snap = snapshot(this.workspace(taskId));
    for (const { index, proof } of checks) {
      this.addEvidence(taskId, USER.name, "check", null, `${proof.label} : tu as choisi de continuer sans ce test`, t.acceptedVersion, snap, { proofIndex: index, skipped: true });
    }
    if (t.state === "failed") this.record("task.changed", actor, { taskId }, { taskId, to: "to_verify", reason: TEXTS.checks_again });
    this.conclude(taskId);
  }

  async stopChecks(actor: Actor, taskId: string) {
    this.userOnly(actor);
    const c = this.checking.get(taskId);
    c?.abort.abort();
    await c?.finished;
  }

  private checkable(actor: Actor, taskId: string) {
    this.userOnly(actor);
    const t = this.task(taskId);
    if (this.haunted().includes(taskId)) throw this.refuse("program_alive");
    if (this.checking.has(taskId)) throw this.refuse("checking");
    if (t.activeRun || this.launching.has(taskId)) throw this.refuse("already_running");
    if (this.restoring(taskId)) throw this.refuse("restoring");
    const checks = this.pendingChecks(t);
    if (!checks.length) throw this.refuse("bad_state");
    return { t, checks };
  }

  private async doChecks(
    t: Task, checks: { index: number; proof: CommandProof }[], actor: Actor, address: string, attempt: string,
    signal: AbortSignal, withoutIsolation: boolean,
  ) {
    const taskId = t.id, dir = this.workspace(taskId);
    const normal = this.opt.checkLauncher ?? launcher(this.opt.attach);
    const required = this.contract(t).protection === "isolated";
    let failed = false;
    try {
      for (const { index, proof } of checks) {
        if (signal.aborted) break;
        const checkId = randomUUID(), copy = path.join(checksDir(this.opt.dataDir), checkId);
        const { label } = proof, snap = snapshot(dir);
        const data = { taskId, checkId, index, label, contractVersion: t.acceptedVersion, address };
        const isolation = (level: CheckIsolation["level"], reason: string, needsConsent?: true) => this.record("check.isolation", ENGINE, {
          ...data, level, reason, ...(signal.aborted ? { interruptedAttempt: attempt } : {}),
          ...(needsConsent ? { confirmWithoutIsolation: attempt } : {}),
        });
        let ran = false;
        try {
          isolation("sonde", withoutIsolation ? "Relance demandée sans isolation." : "Vérification de l’isolation en cours.");
          signal.throwIfAborted();
          checkCopy(dir, this.opt.projectDir, copy);
          const verdict = withoutIsolation ? { reason: "Relance sans isolation demandée par X." }
            : await probeCheckIsolation(proof, copy, address, signal, normal, this.opt.openCheckSandbox, this.opt.projectDir);
          signal.throwIfAborted();
          if (address !== this.checkAddress()) {
            isolation("bloqué", "L’adresse d’essai a changé pendant la vérification.");
            break;
          }
          // Le code testé vient d'un agent : sans isolation, il aurait tous les droits de X. Seul un accord exprès le permet.
          if (!verdict.launch && !withoutIsolation) {
            isolation("bloqué", `${verdict.reason}${appDataNote(this.opt.projectDir)} ${required ? "Ce contrat exige l’isolation." : "Sans isolation, il aurait tous tes droits sur ce PC. À toi de lancer ce test sans isolation."}`, required ? undefined : true);
            continue;
          }
          const level = verdict.launch ? "isolé" : "sans isolation";
          isolation(level, verdict.reason);
          signal.throwIfAborted();
          if (t.state === "failed") this.record("task.changed", actor, { taskId }, { taskId, to: "to_verify", reason: TEXTS.checks_again });
          this.record("check.started", actor, { ...data, level, reason: verdict.reason });
          ran = true;
          const root: ProcessRoot = { pid: 0, createdFrom: Date.now(), createdThrough: 0 };
          const launch: CheckLaunch = (file, args, options) => {
            const started = (verdict.launch ?? normal)(file, args, options);
            if (started.child.pid) this.testRoots.add(Object.assign(root, { pid: started.child.pid, createdThrough: Date.now() }));
            return started;
          };
          let r: Awaited<ReturnType<typeof runCheck>>;
          try { r = await runCheck(proof, { workspace: copy, launch, signal, disposable: true, isolated: !!verdict.launch }); }
          finally { this.testRoots.delete(root); }
          if (fingerprint(snapshot(dir)) !== fingerprint(snap)) r = { ...r, ok: null, detail: "La copie de la tâche a changé pendant ce test, son résultat ne compte pas." };
          const output = r.output.trim().slice(-4000);
          const detail = `${level}. ${verdict.reason} ${r.detail}`;
          this.record("check.ended", ENGINE, { ...data, level, reason: verdict.reason, ok: r.ok, code: r.code, durationMs: r.durationMs, detail, output, ...(signal.aborted ? { stopped: true } : {}) });
          if (signal.aborted) {
            this.addEvidence(taskId, ENGINE.name, "check", null, `${label} : ${detail}`, t.acceptedVersion, snap, { proofIndex: index });
            isolation("bloqué", "Vérification arrêtée.");
          } else {
            this.addEvidence(taskId, ENGINE.name, "check", r.ok, `${label} : ${detail}${r.ok === false && output ? `\n${output.slice(-1500)}` : ""}`, t.acceptedVersion, snap, { proofIndex: index });
            failed ||= r.ok === false;
          }
        } catch (e: any) {
          const reason = signal.aborted ? "Vérification arrêtée." : `Vérification impossible. ${e.message}`;
          if (ran) this.record("check.ended", ENGINE, { ...data, ok: null, code: null, detail: reason });
          if (!ran || signal.aborted) isolation("bloqué", reason);
          break;
        } finally {
          try { dropCheckCopy(copy); tidyChecksDir(this.opt.dataDir); } catch {
            isolation("bloqué", "La copie jetable n’a pas pu être retirée. Relay réessaiera à la réouverture.");
          }
        }
      }
    } finally {
      this.checking.delete(taskId);
    }
    if (failed) this.record("task.changed", ENGINE, { taskId }, { taskId, to: "failed", reason: TEXTS.check_failed });
    else if (!signal.aborted && t.state === "to_verify") this.conclude(taskId);
    if (!this.closing) this.opt.onChecks?.();
  }

  /** Chaque preuve du contrat, avec son dernier résultat. */
  proofs(taskId: string) {
    const t = this.task(taskId), dir = this.workspace(taskId);
    return evidenceView(t, fs.existsSync(dir) ? fingerprint(snapshot(dir)) : "");
  }

  isStale(t: Task, e: Evidence): boolean {
    return e.contractVersion !== t.acceptedVersion || e.fingerprint !== fingerprint(snapshot(this.workspace(t.id)));
  }

  /** Ce que X a sous les yeux : la version du contrat et l'état exact des fichiers. */
  seen(taskId: string) { return `${this.task(taskId).acceptedVersion}:${fingerprint(snapshot(this.workspace(taskId)))}`; }

  approve(actor: Actor, taskId: string) {
    this.userOnly(actor);
    const t = this.task(taskId);
    if (this.haunted().includes(taskId)) throw this.refuse("program_alive");
    if (t.state !== "awaiting_approval") throw this.refuse("bad_state");
    if (this.restoring(taskId)) throw this.refuse("restoring");
    const fresh = this.freshEvidence(t);
    if (!this.enough(t, fresh)) {
      this.record("task.changed", ENGINE, { taskId }, { taskId, to: "to_verify", reason: TEXTS.stale });
      throw this.refuse("stale");
    }
    // X accepte : les fichiers vont dans le projet. Tout est contrôlé avant la première écriture.
    const files = this.changes(taskId);
    // Un point de retour peut ramener un fichier écrit hors du périmètre.
    const outside = this.outside(taskId);
    if (outside.length) throw new Refused("scope_broken", `${TEXTS.scope_broken} : ${outside.join(", ")}`);
    const problem = checkTargets(this.opt.projectDir, files);
    if (problem) throw new Refused(problem.code, `${TEXTS[problem.code]} : ${problem.paths.join(", ")}`);
    this.record("apply.started", actor, { taskId, files });
    let written: FileChange[];
    try {
      written = applyFiles(this.opt.projectDir, this.workspace(taskId), this.backupDir(taskId), files);
    } catch (e: any) {
      this.record("apply.failed", ENGINE, { taskId, detail: String(e.message) });
      throw new Refused("not_applicable", `Écriture arrêtée : ${e.message}. Tu peux réessayer, Relay continuera sans rien perdre.`);
    }
    if (written.length !== files.length) this.record("apply.started", actor, { taskId, files: written });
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

  /** Ce que le commit local de cette tâche prendrait. Lecture seule. */
  commitPreview(taskId: string) {
    const t = this.committable(taskId);
    return { ...commitPreview(this.opt.projectDir, t.applied!.files), message: commitMessage(this.contract(t).objective) };
  }

  /** Commit local après l'accord de X. « version » : l'empreinte de l'aperçu que X a lu. Jamais de push. */
  commit(actor: Actor, taskId: string, message: string, version?: string) {
    this.userOnly(actor);
    const done = commitTask(this.opt.projectDir, this.committable(taskId).applied!.files, message, version);
    this.record("result.committed", actor, { taskId, commit: done.id, branch: done.branch, files: done.files, message: message.trim() });
    return done;
  }

  private committable(taskId: string): Task {
    const t = this.task(taskId);
    if (t.state !== "validated" || !t.applied?.done || !t.applied.files.length || t.commit) throw this.refuse("bad_state");
    return t;
  }

  /** Une coupure pendant l'approbation a pu laisser une partie des fichiers dans le projet. La tâche ne les oublie jamais en silence. */
  private halfApplied(t: Task) {
    if (!t.applied || t.applied.done || !t.applied.files.some((f) => fileHash(path.join(this.opt.projectDir, f.path)) !== f.before)) return;
    throw new Refused("bad_state", checkTargets(this.opt.projectDir, this.changes(t.id))
      ? "Une écriture dans le projet n'est pas finie, et un fichier a changé depuis. Tu peux seulement abandonner la tâche : Relay te dira quels fichiers restent dans ton projet."
      : "Une écriture dans le projet n'est pas finie : approuve encore pour la terminer.");
  }

  /** Repart du projet actuel. L'ancienne copie est gardée à côté. */
  restart(actor: Actor, taskId: string) {
    this.userOnly(actor);
    const t = this.task(taskId);
    if (this.checking.has(taskId)) throw this.refuse("checking");
    if (this.restoring(taskId)) throw this.refuse("restoring");
    if (t.activeRun || this.launching.has(taskId) || t.acceptedVersion === 0 || t.state === "ready" || !canMove(t.state, "ready")) throw this.refuse("bad_state");
    this.halfApplied(t);
    const kept = t.applied && !t.applied.done
      ? clearWriteReceipts(this.opt.projectDir, this.backupDir(taskId), t.applied.files) : [];
    const dir = this.workspace(taskId);
    if (fs.existsSync(dir)) fs.renameSync(dir, `${dir}.ancienne-${Date.now()}`);
    const reason = kept.length
      ? `${TEXTS.restarted} Fichiers conservés après l’écriture interrompue. Tu peux les retrouver ici : ${kept.join(", ")}.`
      : TEXTS.restarted;
    this.record("workspace.reset", actor, { taskId }, { taskId, to: "ready", reason });
  }

  // --- Points de retour -----------------------------------------------------

  /** Une restauration coupée doit être terminée avant tout autre travail dans la copie. */
  private restoring(taskId: string) { return fs.existsSync(this.workspace(taskId) + ".relay-git/restauration.json"); }
  private outside(taskId: string) { const { scope } = this.contract(this.task(taskId)); return this.changes(taskId).map((f) => f.path).filter((p) => !inScope(p, scope)); }

  /** Sans appeler Git : la page le demande souvent. */
  hasPoints(taskId: string) { const db = this.workspace(taskId) + ".relay-git"; return fs.existsSync(path.join(db, "relay-workspace")) && !fs.existsSync(path.join(db, "sans-git")); }

  /** Du plus ancien au plus récent. */
  points(taskId: string) { this.task(taskId); return { points: listPoints(this.workspace(taskId)), restoring: this.restoring(taskId) }; }

  savePoint(actor: Actor, taskId: string, message: string) {
    this.userOnly(actor);
    this.quiet(taskId);
    savePoint(this.workspace(taskId), message.replace(/\s+/g, " ").trim().slice(0, 200) || "Point de X");
  }

  /** Remet la copie comme à ce point, puis refait les vérifications. Le projet de X n'est pas touché. */
  restorePoint(actor: Actor, taskId: string, id: string) {
    this.userOnly(actor);
    const t = this.quiet(taskId);
    restorePoint(this.workspace(taskId), id);
    const to: TaskState | undefined = t.state === "awaiting_approval" ? "to_verify" : t.state === "blocked" && !this.outside(taskId).length ? "ready" : undefined;
    this.record("workspace.restored", actor, { taskId, point: id }, to && { taskId, to, reason: TEXTS.restored });
    if (t.state === "to_verify") this.verify(taskId);
  }

  private quiet(taskId: string): Task {
    const t = this.task(taskId);
    if (this.haunted().includes(taskId)) throw this.refuse("program_alive");
    if (this.checking.has(taskId)) throw this.refuse("checking");
    if (t.activeRun || this.launching.has(taskId) || t.applied || ["draft", "uncertain", "validated", "cancelled"].includes(t.state)) throw this.refuse("bad_state");
    return t;
  }

  private autoPoint(run: Run) {
    try {
      const dir = this.workspace(run.taskId);
      if (!this.hasPoints(run.taskId) || this.restoring(run.taskId) || !changedFiles(this.savedSnapshot(run.id), snapshot(dir)).length) return;
      savePoint(dir, `Après le travail de ${run.agent.name}`);
    } catch { /* le travail reste dans la copie, sans point */ }
  }

  /** Fichiers changés à la fois par la tâche et dans le projet de X. */
  conflicts(taskId: string): string[] {
    const dir = this.workspace(taskId);
    return this.task(taskId).applied || !fs.existsSync(dir) ? [] : (conflicts(this.opt.projectDir, dir, this.baseFile(taskId)) ?? []).map((c) => c.path);
  }

  // --- Mémoire du projet ----------------------------------------------------

  private memoire?: Memoire;
  private memory() { return this.memoire ??= new Memoire(this.opt.dataDir, this.opt.projectDir); }
  memoryView() { return { vue: this.memory().lire(), propositions: this.state.memory }; }

  addMemory(actor: Actor, version: string, input: SaisieMemoire) { this.userOnly(actor); return this.remembered(this.memory().ajouter(version, input)); }
  fixMemory(actor: Actor, version: string, id: string, input: CorrectionMemoire) { this.userOnly(actor); return this.remembered(this.memory().corriger(version, id, input)); }
  dropMemory(actor: Actor, version: string, id: string) { this.userOnly(actor); return this.remembered(this.memory().supprimer(version, id)); }

  acceptMemory(actor: Actor, version: string, id: string) {
    this.userOnly(actor);
    const r = this.memory().accepter(version, this.proposal(id));
    if (r.ok) this.record("memory.accepted", actor, { id });
    return this.remembered(r);
  }

  refuseMemory(actor: Actor, id: string) {
    this.userOnly(actor);
    this.proposal(id);
    this.record("memory.refused", actor, { id });
    return { ok: true, donnees: this.memoryView() };
  }

  private proposal(id: string) {
    const entry = this.state.memory.find((e) => e.id === id);
    if (!entry) throw this.refuse("unknown_action");
    return entry;
  }
  private remembered(r: ResultatMemoire) { return { ok: r.ok, donnees: { vue: r.vue, propositions: this.state.memory } }; }

  // --- Suivi et dates -------------------------------------------------------

  timeline() { return timeline(this.events, this.state, new Date()); }

  setDue(actor: Actor, taskId: string, date: string | null) {
    this.userOnly(actor);
    this.task(taskId);
    const e = proposeDue(taskId, date);
    this.record(e.type, actor, e.data);
  }

  /** Signale une seule fois chaque date dépassée. */
  /** Un seul avis par jour, même après une réouverture. Changer le plafond en permet un nouveau. */
  noticeCap() {
    if (this.closing) return;
    const last = this.events.findLast((e) => e.type === "cap.noticed" || e.type === "settings.cap");
    const notice = capNotice({ usage: this.usage(), cap: this.state.cap, running: this.live.size, ...(last?.type === "cap.noticed" ? { lastDay: last.data.day } : {}) });
    if (notice) this.record("cap.noticed", ENGINE, notice);
  }

  signalDue() {
    if (this.closing || !this.events.some((e) => e.type === "task.due")) return;
    for (const s of this.timeline().dueSignals) this.record(s.type, ENGINE, s.data);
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
    this.halfApplied(this.task(taskId));
    this.record("result.rejected", actor, { taskId, comment }, { taskId, to: "ready", reason: TEXTS.rejected });
  }

  cancel(actor: Actor, taskId: string) {
    this.userOnly(actor);
    const t = this.task(taskId);
    if (this.checking.has(taskId)) throw this.refuse("checking");
    if (t.activeRun || this.launching.has(taskId) || !canMove(t.state, "cancelled")) throw this.refuse("bad_state");
    // Si l'écriture ne peut plus être terminée, annuler reste la seule sortie : X sait alors ce qui reste.
    const stuck = !!t.applied && !t.applied.done && !!checkTargets(this.opt.projectDir, this.changes(taskId));
    if (!stuck) this.halfApplied(t);
    const left = stuck ? t.applied!.files.filter((f) => fileHash(path.join(this.opt.projectDir, f.path)) !== f.before).map((f) => f.path) : [];
    const reason = left.length ? `${TEXTS.cancelled}. L'écriture n'était pas finie : ces fichiers ne sont plus comme avant la tâche dans ton projet : ${left.join(", ")}.` : TEXTS.cancelled;
    this.record("task.changed", actor, { taskId }, { taskId, to: "cancelled", reason });
  }

  /** Passe à la validation de X si les preuves suffisent. */
  private conclude(taskId: string) {
    const t = this.task(taskId);
    // Rien n'arrive à la validation tant que l'agent n'a pas reçu ce que X lui a écrit.
    if (t.unread?.length) return void this.record("task.changed", ENGINE, { taskId }, { taskId, to: "ready", reason: TEXTS.note_unread });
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
    return t.evidence.filter((e, i) => e.contractVersion === t.acceptedVersion && e.fingerprint === now && (e.kind !== "review" || i >= (t.reviewFrom ?? 0)));
  }

  private enough(t: Task, fresh: Evidence[]): boolean {
    // Seul le dernier résultat de chaque preuve compte.
    const checks = new Map(fresh.filter((e) => e.kind === "check").map((e) => [e.proofIndex ?? e.detail, e]));
    return checks.size > 0 && [...checks.values()].every((e) => e.ok !== false)
      && this.contract(t).proofs.every((p, i) => p.kind !== "command" || checks.get(i)?.ok === true || checks.get(i)?.skipped === true)
      && (!this.contract(t).reviewer || fresh.filter((e) => e.kind === "review").at(-1)?.ok === true);
  }

  /** Un second agent est nommé et n'a pas encore vérifié cette version. */
  needsReview(t: Task): boolean {
    return !!this.contract(t).reviewer && !this.freshEvidence(t).some((e) => e.kind === "review");
  }

  private addEvidence(taskId: string, by: string, kind: Evidence["kind"], ok: boolean | null, detail: string, contractVersion: number, snap: Snapshot, more: Pick<Evidence, "proofIndex" | "skipped"> = {}) {
    this.record("evidence.added", more.skipped ? USER : { kind: kind === "review" ? "agent" : "engine", name: by },
      { taskId, evidence: { by, kind, ok, detail, fingerprint: fingerprint(snap), contractVersion, ...more } satisfies Evidence });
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

  private refuseLaunch(actor: Actor, t: Task, refusal: TextCode | Refused, detail = "") {
    const error = typeof refusal === "string" ? new Refused(refusal, TEXTS[refusal] + (detail ? " : " + detail.slice(0, 500) : "")) : refusal;
    const { code, message: reason } = error;
    // Le mode automatique réessaie souvent : ne noter que les nouveaux refus.
    const previous = t.lastRefusal === code && this.events.findLast((e) => e.type === "launch.refused" && e.data.taskId === t.id);
    if (!previous || previous.data.reason !== reason) this.record("launch.refused", actor, { taskId: t.id, code, reason });
    return error;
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
