import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { ATLAS, Engine, REASSIGNABLE, USER } from "./engine.ts";
import { Refused, type AgentRef, type EventRecord, type Mode } from "./types.ts";
import { openJobs, type Jobs } from "./job.ts";
import type { Adapter, ToolInfo } from "./adapter.ts";
import { STATES, TEXTS } from "./texts.ts";
import { checkSize } from "./workspace.ts";
import { overlap, type TaskChange } from "./plan.ts";
import { findFiles, listDir, readFile, searchText } from "./files.ts";
import { causes, exportText, history, taskStory, type Filtres } from "./history.ts";
import { ComputerSampler } from "./measures.ts";
import { ecrirePreferences, lirePreferences, preferencesPourProjet } from "./preferences.ts";
import { assign, createRole, duplicateRole, missionText, readTeam, removeRole, saveTeam, updateRole, type Team } from "./team.ts";
import { Terminals } from "./terminal.ts";
import type { SaisieMemoire } from "./memory.ts";
import { confirm, confirmation, parseIntent, toCall, type CommandView, type Confirmation } from "./commands.ts";
import { attach, parseMessage } from "./mentions.ts";
import { archiveProject, createProject, projectStatus, relocateProject, renameProject, restoreProject, type ProjectEntry } from "./projects.ts";
import { randomUUID } from "node:crypto";

interface Config { projects: ProjectEntry[]; tool: string; model: string }

export const MODELS = ["haiku", "sonnet", "opus"];
const LABELS: Record<string, string> = { claude: "Claude Code", codex: "Codex", simulation: "Simulation" };
const FEED = 400;

/** Relie la page aux moteurs : un moteur par projet, ouvert à la première visite. */
export class App {
  private root: string;
  private adapters: Record<string, Adapter>;
  private config: Config;
  private engines = new Map<string, Promise<Engine>>();
  private ticking = new Set<string>();
  /** Envoyé à la page. */
  notify: (m: object) => void = () => {};

  constructor(root: string, adapters: Record<string, Adapter>) {
    this.root = root;
    this.adapters = adapters;
    fs.mkdirSync(root, { recursive: true });
    this.config = { projects: [], tool: Object.hasOwn(adapters, "claude") ? "claude" : "simulation", model: "sonnet" };
    if (fs.existsSync(this.file())) this.config = { ...this.config, ...JSON.parse(fs.readFileSync(this.file(), "utf8")) };
    if (!Object.hasOwn(adapters, this.config.tool)) this.config.tool = "simulation";
    // La page vient lire la suite elle-même : la sortie reste dans l'ordre et ne remplit pas la mémoire.
    this.terminals.onData = (terminal) => { const t = this.terminal(terminal); if (t) this.notify({ t: "terminal", project: t, id: terminal }); };
    this.terminals.onExit = (i) => this.notify({ t: "terminal", project: i.project, id: i.id, etat: i.state === "finished" ? "fini" : "erreur" });
    // Une date peut être dépassée sans qu'aucune tâche ne bouge.
    this.clock = setInterval(() => { for (const id of this.engines.keys()) void this.tick(id); }, 10 * 60_000).unref();
  }

  private clock: NodeJS.Timeout;
  private terminals = new Terminals();
  private sampler?: ComputerSampler;
  private terminal(id: string) { return this.config.projects.find((p) => this.terminals.list(p.id).some((t) => t.id === id))?.id; }
  private closeTerminals(project: string) { for (const t of this.terminals.list(project)) this.terminals.close(t.id); }

  /** Outils installés mais pas connectés. Rempli par main.ts. */
  disconnected = new Set<string>();

  settings() { return { tool: this.config.tool, model: this.config.model, tools: Object.keys(this.adapters), models: MODELS }; }

  setTool(tool: string, model: string) {
    if (!Object.hasOwn(this.adapters, tool) || !MODELS.includes(model)) throw new Refused("no_adapter", TEXTS.no_adapter);
    this.config.tool = tool;
    this.config.model = model;
    this.save();
    this.notify({ t: "change" });
  }

  private checkFolder(dir: string) {
    const inside = (a: string, b: string) => { const r = path.relative(a, b); return r === "" || (!r.startsWith("..") && !path.isAbsolute(r)); };
    const root = fs.realpathSync.native(this.root);
    if (inside(dir, root) || inside(root, dir)) throw new Refused("bad_path", "Ce dossier contient les données de Relay. Choisis le dossier du projet lui-même.");
    try { checkSize(dir); } catch (e: any) { throw new Refused("bad_path", e.message); }
  }

  addProject(input: string): string {
    const given = String(input ?? "").trim().replace(/^"(.*)"$/, "$1");
    if (!path.isAbsolute(given)) throw new Refused("bad_path", "Donne le chemin complet du dossier, par exemple C:\\projets\\mon-site");
    let dir: string;
    try { dir = fs.realpathSync.native(given); } catch { throw new Refused("bad_path", "Ce dossier n'existe pas"); }
    if (!fs.statSync(dir).isDirectory()) throw new Refused("bad_path", "Ce n'est pas un dossier");
    this.checkFolder(dir);
    const key = (d: string) => (process.platform === "win32" ? d.toLowerCase() : d);
    const known = this.config.projects.find((p) => key(p.dir) === key(dir));
    let id = known?.id ?? createHash("sha256").update(key(dir)).digest("hex").slice(0, 16);
    if (known) this.config.projects = restoreProject(this.config.projects, id);
    else {
      // L'ancien projet de ce dossier a été déplacé : celui-ci est un autre projet.
      if (this.known(id)) id = randomUUID().replaceAll("-", "").slice(0, 16);
      this.config.projects.push({ id, dir, name: path.basename(dir) || dir });
    }
    this.save();
    this.notify({ t: "change" });
    return id;
  }

  /** Crée un dossier vide et l'ajoute. */
  createProject(parent: string, name: string): string {
    if (!path.isAbsolute(String(parent ?? "").trim())) throw new Refused("bad_path", "Donne le chemin complet du dossier où créer le projet");
    return this.addProject(createProject(parent.trim(), name));
  }

  /** Sort de la liste. Le dossier de X et l'historique de Relay restent sur le disque. */
  async archiveProject(id: string) {
    const engine = await this.engines.get(id)?.catch(() => undefined);
    const next = archiveProject(this.config.projects, id, engine?.busy());
    await this.closeProject(id);
    this.setProjects(next);
  }
  restoreProject(id: string) { this.setProjects(restoreProject(this.config.projects, id)); }
  renameProject(id: string, name: string) { this.setProjects(renameProject(this.config.projects, id, name.trim())); }

  /** X montre où se trouve maintenant le dossier. L'historique suit le projet. */
  async moveProject(id: string, input: string) {
    const given = String(input ?? "").trim().replace(/^"(.*)"$/, "$1");
    if (!path.isAbsolute(given)) throw new Refused("bad_path", "Donne le chemin complet du dossier");
    const next = relocateProject(this.config.projects, id, given);
    const engine = await this.engines.get(id)?.catch(() => undefined);
    if (engine?.busy()) throw new Refused("busy", "Arrête le travail en cours avant de changer le dossier");
    this.checkFolder(next.find((p) => p.id === id)!.dir);
    await this.closeProject(id);
    const before = this.config.projects;
    this.config.projects = next;
    // Le journal d'abord, la liste ensuite : une coupure entre les deux se termine en recommençant.
    try { await this.engine(id, before.find((p) => p.id === id)!.dir); } catch (e) { this.config.projects = before; throw e; }
    this.setProjects(next);
  }

  private async closeProject(id: string) {
    const engine = this.engines.get(id);
    this.engines.delete(id);
    this.cards.delete(id);
    this.closeTerminals(id);
    await (await engine?.catch(() => undefined))?.close();
  }
  private setProjects(projects: ProjectEntry[]) { this.config.projects = projects; this.save(); this.notify({ t: "change" }); }

  private dataDir(id: string) { return path.join(this.root, "projets", id); }

  engine(id: string, movedFrom?: string): Promise<Engine> {
    const p = this.config.projects.find((x) => x.id === id);
    if (!p) throw new Refused("unknown_task", "Projet inconnu");
    let e = this.engines.get(id);
    if (!e) {
      if (!fs.existsSync(p.dir)) throw new Refused("missing", `Le dossier ${p.dir} est introuvable. Indique où il est maintenant avec le bouton « … » du projet.`);
      e = Engine.open({
        dataDir: this.dataDir(id), projectDir: p.dir, adapters: this.adapters,
        // Sous Linux, le groupe de processus de l'agent suffit pour le développement.
        ...(process.platform === "win32" ? { attach: (pid: number, at: number) => this.attach(pid, at) } : {}),
        ...(movedFrom ? { movedFrom } : {}),
        onIntent: (raw) => void this.propose(id, raw),
        assign: (name, c) => { const team = this.team(id), r = team.roles.find((x) => x.name === name && x.kind === "work"); return r ? assign(team, c, r.id) : c; },
        mission: (name) => { const r = this.team(id).roles.find((x) => x.name === name); return r && missionText(r); },
        onEvent: (ev) => { this.notify({ t: "change", project: id }); this.after(id, ev); },
        onChecks: () => void this.tick(id),
        onDelta: (run, text) => this.notify({ t: "delta", project: id, run, text }),
      });
      this.engines.set(id, e);
      e.then(() => this.tick(id), () => this.engines.delete(id));
    }
    return e;
  }

  async close() {
    clearInterval(this.clock);
    this.sampler?.close();
    for (const p of this.config.projects) this.closeTerminals(p.id);
    for (const e of this.engines.values()) await (await e.catch(() => null))?.close();
    await this.jobs?.then((j) => j.close()).catch(() => {});
  }

  /** Une seule aide pour tous les projets, ouverte au premier agent et rouverte si elle s'arrête. */
  private jobs?: Promise<Jobs>;
  private async attach(pid: number, startedAt: number) {
    const jobs = this.jobs ??= openJobs();
    try { return await (await jobs).attach(pid, startedAt); } catch (e: any) {
      if (/^Aide des groupes/.test(e.message) && this.jobs === jobs) delete this.jobs;
      throw e;
    }
  }

  private agent(): AgentRef {
    return { name: ATLAS.name, tool: this.config.tool, ...(this.config.tool === "claude" ? { model: this.config.model } : {}) };
  }

  /** Les vrais outils installés. La simulation reste seule quand X la choisit. */
  private tools(): ToolInfo[] {
    if (this.config.tool === "simulation") return [{ tool: "simulation", label: LABELS.simulation! }];
    return Object.keys(this.adapters).filter((t) => t !== "simulation" && (t === this.config.tool || !this.disconnected.has(t)))
      .map((t) => ({ tool: t, label: LABELS[t] ?? t, ...(t === "claude" ? { model: this.config.model } : {}) }));
  }

  // --- Actions proposées par Atlas ------------------------------------------

  /** Au plus une carte par projet, gardée en mémoire seulement : elle disparaît avec Relay. */
  private cards = new Map<string, { id: string; card: Confirmation }>();
  private revisions = new Map<string, { key: string; n: number }>();

  /** Ce qu'une action peut viser. Le numéro change dès que l'une de ces données change. */
  private commandView(id: string, e: Engine): CommandView {
    const s = e.state;
    const data = {
      project: id, mode: s.mode,
      tasks: Object.values(s.tasks).filter((t) => t.state !== "cancelled").map((t) => ({ id: t.id, version: t.contracts.length, state: t.state, outside: t.activeRun ? [] : e.outsideWishes(t.id) })),
      plans: s.plans.filter((p) => !p.decided).map((p) => ({ id: p.id, taskIds: p.taskIds })),
      pending: e.pending().map((a) => ({ id: a.id, task: a.taskId, kind: a.request.kind, target: this.short(e, a.taskId, a.request.target) })),
      team: this.tools(),
    };
    const key = JSON.stringify([data, s.paused, s.cap]), old = this.revisions.get(id);
    const now = old?.key === key ? old : { key, n: (old?.n ?? 0) + 1 };
    this.revisions.set(id, now);
    return { ...data, revision: now.n };
  }

  private async propose(id: string, raw: unknown) {
    try {
      const view = this.commandView(id, await this.engine(id));
      this.cards.set(id, { id: randomUUID(), card: confirmation(parseIntent(raw, view), view) });
      this.notify({ t: "change", project: id });
    } catch (x: any) { this.notify({ t: "error", project: id, text: `L'action proposée par Atlas n'est pas possible : ${x.message}` }); }
  }

  private card(id: string, e: Engine) {
    const c = this.cards.get(id);
    if (!c) return null;
    if (c.card.intent.revision === this.commandView(id, e).revision) return { id: c.id, text: c.card.text, name: c.card.intent.name, task: c.card.intent.args.task };
    this.cards.delete(id);
    return null;
  }

  // --- Équipe ---------------------------------------------------------------

  /** L'outil d'Atlas se règle à un seul endroit : celui choisi dans la colonne de gauche. */
  private team(id: string): Team {
    const tools = this.tools(), first = tools.filter((t) => t.tool === this.config.tool);
    const team = readTeam(this.dataDir(id), [...first, ...tools.filter((t) => t.tool !== this.config.tool)]);
    const { tool, model } = this.agent();
    return { ...team, roles: team.roles.map((r) => { if (r.id !== "atlas") return r; const { model: _old, ...rest } = r; return { ...rest, tool, ...(model ? { model } : {}) }; }) };
  }

  private saveTeam(id: string, team: Team) { saveTeam(this.dataDir(id), team); this.notify({ t: "change", project: id }); }

  private updateRole(id: string, role: string, input: any) {
    const next = updateRole(this.team(id), role, input);
    if (role === "atlas") {
      const now = this.agent();
      if (input.tool !== now.tool || (input.tool === "claude" && input.model !== now.model)) this.setTool(String(input.tool), input.tool === "claude" ? String(input.model) : this.config.model);
    }
    this.saveTeam(id, next);
  }

  // --- Réglages d'apparence -------------------------------------------------

  readPreferences(id?: string) { return { preferences: lirePreferences(this.root), ...(this.known(id) ? { projet: id } : {}) }; }
  savePreferences(value: unknown, id?: string) {
    if (id !== undefined && !this.known(id)) throw new Refused("unknown_task", "Projet inconnu");
    ecrirePreferences(this.root, value, id);
    this.notify({ t: "change" });
  }
  private known(id?: string) { return this.config.projects.some((p) => p.id === id); }

  /** En mode automatique, lance la suite. En mode manuel, runReady ne fait rien. */
  private after(id: string, e: EventRecord) {
    if (["run.ended", "result.approved", "result.rejected", "settings.mode", "settings.pause", "settings.cap", "contract.accepted", "workspace.reset", "task.changed"].includes(e.type)) setImmediate(() => void this.tick(id));
  }
  private async tick(id: string) {
    if (this.ticking.has(id)) return;
    this.ticking.add(id);
    try { const e = await this.engines.get(id); await e?.runReady(); e?.reportPlans(); e?.signalDue(); } catch (e: any) { this.notify({ t: "error", project: id, text: e.message }); }
    finally { this.ticking.delete(id); }
  }

  // --- Actions de X, toutes au même endroit ---------------------------------

  async act(id: string, name: string, a: any, signal?: AbortSignal): Promise<unknown> {
    const e = await this.engine(id);
    const dir = e.state.projectDir;
    const task = String(a.task ?? "");
    switch (name) {
      case "ask": {
        const text = String(a.text ?? "");
        const { recipient } = parseMessage(text, this.team(id).roles.map((r) => r.name));
        const files = attach(dir, Array.isArray(a.files) ? a.files.map(String) : []).map((f) => ({ path: f.path, sha256: f.sha256 }));
        const { plans, pending } = this.commandView(id, e);
        const targets = plans.length || pending.length ? JSON.stringify({ plans, demandes: pending }) : undefined;
        this.cards.delete(id);
        await e.askAtlas(USER, text, this.agent(), this.tools(), { files, ...(recipient !== "Atlas" ? { to: recipient } : {}), ...(targets ? { targets } : {}) });
        return;
      }
      // Le clic de X sur la carte. La page n'envoie que le numéro : l'action vient de ce que X a lu.
      case "confirmCard": {
        const c = this.cards.get(id);
        if (!c || c.id !== a.card) throw new Refused("expired", "Cette proposition est périmée. Demande-la à nouveau.");
        this.cards.delete(id);
        const [, action, args] = toCall(confirm(c.card, this.commandView(id, e)));
        return this.act(id, action, args);
      }
      case "refuseCard": this.cards.delete(id); this.notify({ t: "change", project: id }); return;
      case "stopAtlas": e.stopAtlas(USER); return;
      case "acceptPlan": {
        const plan = e.state.plans.find((p) => p.id === a.plan);
        e.acceptPlan(USER, String(a.plan));
        // « Accepter et lancer » : X lance la première tâche possible. Les suivantes attendent selon le mode.
        const first = plan!.taskIds.find((t) => e.state.tasks[t]!.state === "ready" && e.state.tasks[t]!.contracts.at(-1)!.dependencies.every((d) => e.state.tasks[d]?.state === "validated"));
        if (first && e.state.mode === "manual") await e.launch(USER, first);
        return;
      }
      case "editPlanTask": e.editPlanTask(USER, String(a.plan), task, change(a.change), this.tools()); return;
      case "removePlanTask": e.removePlanTask(USER, String(a.plan), task); return;
      case "refusePlan": e.refusePlan(USER, String(a.plan)); return;
      case "launch": await e.launch(USER, task, e.state.tasks[task]?.state === "to_verify" ? "review" : "work"); return;
      case "stop": await e.stop(USER, task); return;
      case "cancel": e.cancel(USER, task); return;
      case "restart": e.restart(USER, task); return;
      case "widen": e.widenScope(USER, task, e.outsideWishes(task)); if (e.state.mode === "manual") await e.launch(USER, task); return;
      case "answer": e.answer(USER, String(a.action), a.allow === true); return;
      case "resolve": e.resolveUncertain(USER, task, a.answers ?? {}, { programClosed: a.programClosed === true }); return;
      case "verify": e.verify(task); return;
      case "runChecks": e.runChecks(USER, task); return;
      case "skipChecks": e.skipChecks(USER, task); return;
      case "stopChecks": await e.stopChecks(USER, task); return;
      case "approve": e.approve(USER, task); return;
      case "reject": {
        if (!String(a.comment ?? "").trim()) throw new Refused("incomplete", "Écris ce qu'il faut corriger");
        e.reject(USER, task, String(a.comment).trim().slice(0, 5000));
        if (e.state.mode === "manual") await e.launch(USER, task);
        return;
      }
      case "undo": e.undo(USER, task); return;
      case "mode": if (a.mode !== "auto" && a.mode !== "manual") throw new Refused("incomplete", TEXTS.incomplete); e.setMode(USER, a.mode as Mode); return;
      case "pause": {
        e.setPaused(USER, a.paused === true);
        if (a.paused === true) {
          e.stopAtlas(USER);
          await Promise.all(Object.keys(e.state.tasks).map((t) => e.stopChecks(USER, t)));
          await Promise.all(Object.values(e.state.tasks).filter((t) => t.activeRun).map((t) => e.stop(USER, t.id).catch(() => {})));
        }
        return;
      }
      case "cap": e.setCap(USER, { launches: Number(a.launches), workMs: Number(a.minutes) * 60_000 }); return;
      case "diff": return { files: e.diff(task), proofs: e.proofs(task), conflicts: e.state.tasks[task]?.state === "awaiting_approval" ? e.conflicts(task) : [] };
      case "points": return e.points(task);
      case "savePoint": e.savePoint(USER, task, String(a.message ?? "")); return;
      case "restorePoint": e.restorePoint(USER, task, String(a.point)); return;

      case "memory": return e.memoryView();
      case "memoryAdd": return e.addMemory(USER, String(a.version), entry(a.saisie));
      case "memoryFix": return e.fixMemory(USER, String(a.version), String(a.id), entry(a.saisie));
      case "memoryDrop": return e.dropMemory(USER, String(a.version), String(a.id));
      case "memoryAccept": return e.acceptMemory(USER, String(a.version), String(a.id));
      case "memoryRefuse": return e.refuseMemory(USER, String(a.id));

      case "timeline": return { plans: e.timeline().plans };
      case "setDue": e.setDue(USER, task, a.date ?? null); return;

      case "history": {
        if (a.seq !== undefined) return { causes: causes(e.events, Number(a.seq)) };
        if (a.parcours) return { rows: taskStory(e.events, String(a.parcours)) };
        const page = history(e.events, filters(a.filtres));
        return a.export === true ? { texte: exportText(page.rows) } : page;
      }

      case "measures": {
        const root = { pid: process.pid, createdFrom: 0, createdThrough: Date.now() };
        // Sous Windows seulement : ailleurs, la mémoire du PC est « non disponible ».
        if (process.platform === "win32") this.sampler ??= new ComputerSampler();
        const agents = (await Promise.all([...this.engines.values()].map((x) => x.catch(() => null)))).flatMap((x) => x?.agentRoots() ?? []);
        return e.measures(await this.sampler?.sample({ relay: [root], agents, other: [] }) ?? null);
      }

      // Lecture seule, et seulement dans le dossier du projet ouvert.
      case "fileList": return { entrees: await listDir(dir, String(a.chemin ?? ".")) };
      case "fileFind": return await findFiles(dir, String(a.texte ?? ""));
      case "fileSearch": return await searchText(dir, String(a.texte ?? ""), { majuscules: a.majuscules === true, ...(signal ? { signal } : {}) });
      case "fileRead": return await readFile(dir, String(a.chemin ?? ""));

      case "teamCreate": this.saveTeam(id, createRole(this.team(id), a.role)); return;
      case "teamUpdate": this.updateRole(id, String(a.id), a.role); return;
      case "teamRemove": this.saveTeam(id, removeRole(this.team(id), String(a.id))); return;
      case "teamDuplicate": this.saveTeam(id, duplicateRole(this.team(id), String(a.id))); return;
      case "teamAssign": {
        const contract = e.state.tasks[task]?.contracts.at(-1);
        if (!contract) throw new Refused("unknown_task", TEXTS.unknown_task);
        e.reassign(USER, task, assign(this.team(id), contract, String(a.id)));
        return;
      }

      // Terminal de X : aucun agent n'y a accès, et sa sortie n'est pas gardée dans le journal.
      case "terminalList": return { terminaux: this.terminals.list(id).map(sheet) };
      case "terminalOpen": {
        const t = this.terminals.open({ project: id, cwd: dir, cols: Number(a.cols), rows: Number(a.rows), origin: "user" });
        return sheet(this.terminals.list(id).find((x) => x.id === t)!);
      }
      case "terminalRead": case "terminalSend": case "terminalResize": case "terminalClose": {
        const t = String(a.id);
        if (name === "terminalClose" && !this.terminal(t)) return;
        if (this.terminal(t) !== id) throw new Refused("unknown_action", "Terminal inconnu");
        if (name === "terminalRead") return this.terminals.read(t, Number(a.depuis ?? 0));
        if (name === "terminalSend") this.terminals.write(t, String(a.texte ?? ""));
        if (name === "terminalResize") this.terminals.resize(t, Number(a.cols), Number(a.rows));
        if (name === "terminalClose") this.terminals.close(t);
        return;
      }
      default: throw new Refused("unknown_action", "Action inconnue");
    }
  }

  // --- Ce que la page affiche -------------------------------------------------

  async view(id?: string) {
    const projects = this.config.projects.map((p) => ({ id: p.id, dir: p.dir, name: p.name, archived: p.archived === true, missing: projectStatus(p) === "missing" }));
    const base = { projects, settings: this.settings(), team: this.tools(), preferences: preferencesPourProjet(lirePreferences(this.root), this.known(id) ? id : undefined) };
    if (!id || !projects.some((p) => p.id === id && !p.archived)) return base;
    const e = await this.engine(id);
    const s = e.state;
    const plans = new Map(s.plans.map((p) => [p.id, p]));
    const planned = new Set(s.plans.filter((p) => p.decided === "accepted").flatMap((p) => p.taskIds));
    const tasks = Object.values(s.tasks).map((t) => {
      const c = t.contracts.at(-1)!;
      const run = Object.values(s.runs).filter((r) => r.taskId === t.id).at(-1);
      return {
        id: t.id, state: t.state, label: STATES[t.state], reason: t.reason, objective: c.objective, scope: c.scope,
        criteria: c.criteria, risky: c.verification === "risky", toReview: t.state === "to_verify" && e.needsReview(t), dependencies: c.dependencies,
        sameFiles: c.dependencies.filter((d) => s.tasks[d] && overlap(s.tasks[d]!.contracts.at(-1)!.scope, c.scope)),
        waitsFor: c.dependencies.filter((d) => s.tasks[d]?.state !== "validated"),
        agent: c.agent, reviewer: c.reviewer, accepted: planned.has(t.id) || t.acceptedVersion > 0,
        active: t.activeRun ? { role: s.runs[t.activeRun]!.role, name: s.runs[t.activeRun]!.agent.name, since: s.runs[t.activeRun]!.startedAt } : null,
        tests: c.proofs.flatMap((p) => p.kind === "command" ? [p.label] : []),
        checking: e.isChecking(t.id), checks: e.pendingChecks(t).map((x) => x.proof.label),
        review: t.evidence.filter((x) => x.kind === "review").at(-1),
        uncertain: e.uncertainActions(t.id).map((a) => ({ id: a.id, kind: a.request.kind, target: a.request.target })),
        programMaybeAlive: t.state === "uncertain" && run?.ended?.outcome === "crash",
        outside: ["ready", "failed", "paused", "awaiting_approval", "interrupted"].includes(t.state) ? e.outsideWishes(t.id) : [],
        canUndo: t.state === "validated" && t.applied?.done === true && t.applied.files.length > 0,
        written: t.applied?.done && !t.undone ? t.applied.files.length : 0,
        points: e.hasPoints(t.id) && ["to_verify", "awaiting_approval", "blocked", "paused", "interrupted", "failed", "ready"].includes(t.state) && !t.activeRun && !t.applied,
        halfWritten: !!t.applied && !t.applied.done && t.state !== "validated",
      };
    });
    const pending = e.pending().map((a) => ({
      id: a.id, task: a.taskId, who: s.runs[a.runId]!.agent.name, kind: a.request.kind, reason: a.reason, preview: a.request.preview ?? "",
      target: this.short(e, a.taskId, a.request.target), again: e.alreadyTried(a),
    }));
    return {
      ...base, project: id, mode: s.mode, paused: s.paused, tasks, pending,
      atlas: s.atlasRun ? { run: s.atlasRun, since: s.runs[s.atlasRun]!.startedAt } : null,
      runs: Object.values(s.runs).filter((r) => !r.ended).map((r) => ({ id: r.id, name: r.agent.name })),
      plans: [...plans.values()].filter((p) => !p.decided), equipe: { roles: this.team(id).roles, tools: this.tools(), tasks: Object.values(s.tasks).filter((t) => REASSIGNABLE.includes(t.state) && !t.activeRun).map((t) => ({ id: t.id, objective: t.contracts.at(-1)!.objective })) },
      card: this.card(id, e), names: this.team(id).roles.map((r) => r.name), memories: s.memory.length, seq: e.events.length, usage: e.usage(), cap: s.cap, quotas: s.quotas,
      feed: e.events.flatMap((ev) => this.feed(e, ev)).slice(-FEED),
    };
  }

  private short(e: Engine, taskId: string, target: string) {
    const r = path.relative(e.workspace(taskId), path.resolve(e.workspace(taskId), target));
    return r.startsWith("..") || path.isAbsolute(r) ? target : r.split(path.sep).join("/");
  }

  private feed(e: Engine, ev: EventRecord) {
    const d = ev.data;
    const line = (kind: string, text: string, extra: object = {}) => [{ seq: ev.seq, time: ev.time, who: ev.actor.name, kind, text, task: d.taskId || undefined, ...extra }];
    switch (ev.type) {
      case "chat.message": return line("user", d.text, d.files ? { files: d.files.map((f: { path: string }) => f.path) } : {});
      case "agent.message": return line("agent", d.text);
      case "agent.activity": return line("note", d.text);
      case "plan.proposed": {
        const p = e.state.plans.find((x) => x.id === d.planId);
        return line("plan", d.summary, { plan: d.planId, decided: p?.decided, tasks: p?.taskIds ?? [] });
      }
      case "atlas.report": return line("agent", d.text);
      case "run.starting": return d.role === "plan" ? [] : line("note", d.role === "review" ? `${d.agent.name} vérifie ${d.taskId}` : `${d.agent.name} commence ${d.taskId}`);
      case "action.requested": {
        const target = this.short(e, d.taskId, d.request.target);
        if (d.verdict === "deny") return line("alert", `${ev.actor.name} n'a pas pu modifier ${target}. ${d.reason}.`);
        return line("note", `${ev.actor.name} veut ${VERBS[d.request.kind] ?? d.request.kind} ${target}`);
      }
      case "action.answered": return line("note", `Tu as ${d.allow ? "accepté" : "refusé"}`);
      case "evidence.added": return d.evidence.kind === "review" ? line("agent", d.evidence.ok ? `Vérification positive : ${d.evidence.detail}` : `À corriger : ${d.evidence.detail}`) : [];
      case "check.ended": {
        const s = d.durationMs === undefined ? "" : ` en ${Math.max(1, Math.round(d.durationMs / 1000))} s`;
        return d.ok === true ? line("done", `Test réussi${s} : ${d.label}`) : line("alert", `${d.ok === false ? `Test raté${s}` : "Pas de résultat"} : ${d.label ?? d.taskId}. ${d.detail}`);
      }
      case "run.ended":
        if (d.outcome === "crash") return line("alert", d.taskId ? `Relay s'était arrêté pendant ${d.taskId}. ${ev.change?.reason ?? "La vérification est à relancer"}.` : "Relay s'était arrêté pendant la réponse d'Atlas. Envoie ta demande à nouveau.");
        if (!d.taskId) return d.outcome === "stopped" ? line("note", "Réponse arrêtée") : d.outcome !== "done" || d.detail.startsWith("Plan inutilisable") ? line("alert", d.detail || "Atlas s'est arrêté sans répondre") : [];
        if (d.outcome === "failed" || d.outcome === "protocol" || d.outcome === "lost") return line("alert", `${d.taskId} : ${d.detail || ev.change?.reason || "l'agent s'est arrêté"}`);
        return ev.change ? line("note", `${d.taskId} : ${ev.change.reason}`) : [];
      case "result.approved": return line("done", `${d.taskId} validée. Les fichiers sont dans ton projet.`);
      case "result.rejected": return line("user", `${d.taskId} refusée : ${d.comment}`);
      case "apply.failed": return line("alert", `${d.taskId} : écriture arrêtée. ${d.detail}`);
      case "apply.undone": return line("done", `${d.taskId} annulée. Ton projet est revenu comme avant cette tâche.`);
      case "launch.refused": return line("alert", `${d.taskId} n'a pas été lancée. ${d.reason}.`);
      case "workspace.restored": return line("note", `${d.taskId} : ${TEXTS.restored.toLowerCase()}`);
      case "memory.proposed": return line("note", `${ev.actor.name} propose de retenir : ${d.entry.texte}`);
      case "task.due_signalled": return line("alert", `${d.taskId} : la date choisie (${d.date}) est dépassée.`);
      case "settings.pause": return line("note", d.paused ? "Relay est en pause" : "Relay reprend");
      default: return [];
    }
  }

  private file() { return path.join(this.root, "relay.json"); }
  private save() {
    fs.writeFileSync(this.file() + ".tmp", JSON.stringify(this.config, null, 2), { flush: true });
    fs.renameSync(this.file() + ".tmp", this.file());
  }
}

const VERBS: Record<string, string> = { read_file: "lire", write_file: "modifier", delete_file: "supprimer", run_check: "lancer", publish: "envoyer vers" };

const entry = (x: any): SaisieMemoire => ({ type: x?.type, texte: x?.texte });

/** Filtres du journal reçus de la page. */
function filters(f: any): Filtres {
  const out: Record<string, unknown> = {};
  for (const k of ["taskId", "auteur", "famille", "du", "au", "texte"]) if (typeof f?.[k] === "string" && f[k]) out[k] = f[k].slice(0, 200);
  if (Number.isSafeInteger(f?.avant) && f.avant > 0) out.avant = f.avant;
  return out;
}

/** Fiche d'un terminal pour la page. */
const sheet = (t: ReturnType<Terminals["list"]>[number]) => ({
  id: t.id, commande: t.command, etat: { active: "actif", finished: "fini", error: "erreur" }[t.state], origine: t.origin === "user" ? "toi" : "relay",
  ...(t.error ? { detail: t.error } : t.code !== undefined ? { detail: `Code de fin ${t.code}` } : {}),
});

/** Garde seulement ce que X peut changer. Les valeurs sont contrôlées dans plan.ts. */
function change(c: any): TaskChange {
  const out: Record<string, unknown> = {};
  for (const k of ["objective", "scope", "criteria", "dependencies", "tool", "risky", "tests"]) if (c?.[k] !== undefined) out[k] = c[k];
  if (out.dependencies !== undefined && !Array.isArray(out.dependencies)) throw new Refused("incomplete", TEXTS.incomplete);
  if (out.risky !== undefined && typeof out.risky !== "boolean") throw new Refused("incomplete", TEXTS.incomplete);
  return out as TaskChange;
}
