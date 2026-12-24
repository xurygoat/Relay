import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { ATLAS, Engine, REASSIGNABLE, USER } from "./engine.ts";
import { Refused, type AgentRef, type Contract, type EventRecord, type Mode } from "./types.ts";
import { openJobs, type Jobs } from "./job.ts";
import type { Adapter, ToolInfo } from "./adapter.ts";
import { STATES, TEXTS } from "./texts.ts";
import { checkSize } from "./workspace.ts";
import { overlap, type TaskChange } from "./plan.ts";
import { findFiles, listDir, readFile, searchText } from "./files.ts";
import { causes, exportText, history, taskStory, type Filtres } from "./history.ts";
import { findChecks } from "./find-checks.ts";
import { parseCommand } from "./checks.ts";
import { openIsolatedLaunch } from "./isolated-launch.ts";
import { compareScans, scanProject, type Scan } from "./project-changes.ts";
import { ComputerSampler } from "./measures.ts";
import { readDisplay, saveDisplay } from "./display.ts";
import { ecrirePreferences, lirePreferences, preferencesPourProjet } from "./preferences.ts";
import { assign, createRole, duplicateRole, missionText, readTeam, removeRole, saveTeam, updateRole, type Team } from "./team.ts";
import { type Colleagues } from "./exchange.ts";
import { Terminals } from "./terminal.ts";
import type { SaisieMemoire } from "./memory.ts";
import { confirm, confirmation, parseIntent, simplePhrase, toCall, type CommandView, type Confirmation } from "./commands.ts";
import { CodexAdapter, PROBE_ADDRESS, isAddress } from "./codex.ts";
import type { CodexModel } from "./codex-models.ts";
import { bilan } from "./bilan.ts";
import { causesReplay, rejouer } from "./replay.ts";
import { AUTOMATIQUE, DEFAUT_OUTIL } from "./routing.ts";
import { attach, parseMessage } from "./mentions.ts";
import { archiveProject, createProject, projectStatus, relocateProject, renameProject, restoreProject, type ProjectEntry } from "./projects.ts";
import { randomUUID } from "node:crypto";
import { redact } from "./redact.ts";

interface Config { projects: ProjectEntry[]; tool: string; model: string; address?: string }

export const MODELS = [AUTOMATIQUE, "haiku", "sonnet", "opus"];
const LABELS: Record<string, string> = { claude: "Claude Code", codex: "Codex", simulation: "Simulation" };
const FEED = 400;
/** États où une copie a des points de retour utilisables. */
const POINT_STATES = ["to_verify", "awaiting_approval", "blocked", "paused", "interrupted", "failed", "ready"];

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
    this.useAddress();
    // La page vient lire la suite elle-même : la sortie reste dans l'ordre et ne remplit pas la mémoire.
    this.terminals.onData = (terminal) => { const t = this.terminal(terminal); if (t) this.notify({ t: "terminal", project: t, id: terminal }); };
    this.terminals.onExit = (i) => this.notify({ t: "terminal", project: i.project, id: i.id, etat: i.state === "finished" ? "fini" : "erreur" });
    // Une date peut être dépassée sans qu'aucune tâche ne bouge.
    this.clock = setInterval(() => { for (const id of this.engines.keys()) void this.tick(id); }, 10 * 60_000).unref();
  }

  private clock: NodeJS.Timeout;
  private terminals = new Terminals();
  /** Fichiers du projet à l'ouverture de chaque terminal. */
  private scans = new Map<string, Scan>();
  private sampler?: ComputerSampler;
  private terminal(id: string) { return this.config.projects.find((p) => this.terminals.list(p.id).some((t) => t.id === id))?.id; }
  private closeTerminals(project: string) { for (const t of this.terminals.list(project)) { this.terminals.close(t.id); this.scans.delete(t.id); } }

  /** Outils installés mais pas connectés. Rempli par main.ts. */
  disconnected = new Set<string>();
  /** Premier programme de Relay : Relay.exe s'il a lancé ce moteur. Pour que Mesures compte aussi la fenêtre. */
  relayRoot = process.pid;
  /** Programmes au travail, tous projets compris : Atlas, les agents et les tests d'un projet. */
  async activeAgents() {
    const open = await Promise.all([...this.engines.values()].map((x) => x.catch(() => null)));
    return open.reduce((n, x) => n + (x?.agentRoots().length ?? 0) + (x?.checksRunning ?? 0), 0);
  }
  private async agentRoots() {
    return (await Promise.all([...this.engines.values()].map((x) => x.catch(() => null)))).flatMap((x) => x?.agentRoots() ?? []);
  }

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
        dataDir: this.dataDir(id), dataRoot: this.root, projectDir: p.dir, adapters: this.adapters,
        // Sous Linux, le groupe de processus de l'agent suffit pour le développement.
        ...(process.platform === "win32" ? {
          attach: (pid: number, at: number) => this.attach(pid, at),
          openCheckSandbox: async (dependencyDir) => openIsolatedLaunch(await (this.jobs ??= openJobs()), this.root, dependencyDir),
        } : {}),
        checkAddress: () => this.config.address ?? PROBE_ADDRESS,
        ...(movedFrom ? { movedFrom } : {}),
        onIntent: (raw) => void this.propose(id, raw),
        assign: (name, c) => { const team = this.team(id), r = team.roles.find((x) => x.name === name && x.kind === "work"); return r ? assign(team, c, r.id) : c; },
        colleagues: (c, agent) => this.colleagues(id, c, agent),
        arbiter: (agent) => this.arbiter(id, agent),
        modeles: () => this.disconnected.has("codex") ? null : this.shownModels,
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
    await Promise.all([...this.engines.values()].map(async (e) => (await e.catch(() => null))?.close()));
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

  private agent(id: string): AgentRef {
    const atlas = this.team(id).roles.find((r) => r.id === "atlas")!;
    return { name: ATLAS.name, tool: this.config.tool, ...(atlas.model !== undefined ? { model: atlas.model } : {}) };
  }

  /** Les vrais outils installés. La simulation reste seule quand X la choisit. */
  private tools(): ToolInfo[] {
    if (this.config.tool === "simulation") return [{ tool: "simulation", label: LABELS.simulation! }];
    return Object.keys(this.adapters).filter((t) => t !== "simulation" && (t === this.config.tool || !this.disconnected.has(t)))
      .map((t) => ({ tool: t, label: LABELS[t] ?? t, ...(t === "claude" ? { model: this.config.model } : {}) }));
  }

  // --- Actions proposées par Atlas ------------------------------------------

  /** Au plus une carte par projet, gardée en mémoire seulement : elle disparaît avec Relay. */
  private cards = new Map<string, { id: string; by: string; card: Confirmation; key: string }>();
  private revisions = new Map<string, { key: string; n: number }>();

  /** Ce qu'une action peut viser. Le numéro change dès que l'une de ces données change. */
  private commandView(id: string, e: Engine): CommandView {
    const s = e.state, look = lirePreferences(this.root);
    const data = {
      project: id, mode: s.mode,
      tasks: Object.values(s.tasks).filter((t) => t.state !== "cancelled").map((t) => ({ id: t.id, version: t.contracts.length, state: t.state, outside: t.activeRun ? [] : e.outsideWishes(t.id), checking: e.isChecking(t.id), checks: e.isChecking(t.id) ? [] : e.pendingChecks(t).map((x) => x.proof.label) })),
      plans: s.plans.filter((p) => !p.decided).map((p) => ({ id: p.id, taskIds: p.taskIds })),
      pending: e.pending().map((a) => ({ id: a.id, task: a.taskId, kind: a.request.kind, target: this.short(e, a.taskId, a.request.target) })),
      team: this.tools(), cap: { launches: s.cap.launches, minutes: s.cap.workMs / 60_000 },
      roles: this.team(id).roles, settings: this.settings(), memory: this.memoryFor(e),
      preferences: { general: look.general, project: look.projets[id] ?? {} },
    };
    const key = JSON.stringify([data, s.paused, this.config.projects.find((p) => p.id === id)?.name]), old = this.revisions.get(id);
    const now = old?.key === key ? old : { key, n: (old?.n ?? 0) + 1 };
    this.revisions.set(id, now);
    return { ...data, revision: now.n, points: (task) => this.hasPoints(e, task) ? e.points(task).points : [], commitPreview: (task) => e.commitPreview(task) };
  }

  private hasPoints(e: Engine, task: string) {
    const t = e.state.tasks[task];
    return !!t && e.hasPoints(task) && POINT_STATES.includes(t.state) && !t.activeRun && !t.applied;
  }

  private memoryFor(e: Engine): CommandView["memory"] {
    try { const { vue, propositions } = e.memoryView(); return { version: vue.version, entries: vue.entrees, proposals: propositions }; } catch { return null; }
  }

  /** Noms et identifiants dont Atlas a besoin pour proposer une action. Des données, courtes, jamais des droits. */
  private targets(id: string, e: Engine): string {
    const v = this.commandView(id, e);
    const short = (m: { id: string; texte: string }) => ({ id: m.id, texte: m.texte.slice(0, 60) });
    const points = v.tasks.filter((t) => this.hasPoints(e, t.id)).slice(-5)
      .map((t) => ({ tâche: t.id, points: v.points(t.id).slice(-5).map((p) => ({ point: p.id.slice(0, 8), message: p.message.slice(0, 60) })) }));
    const now = new Date(), tests = projectTests(e.state.projectDir);
    return JSON.stringify({
      aujourdhui: `${now.toLocaleDateString("fr-FR", { weekday: "long" })} ${now.toLocaleDateString("sv-SE")}`,
      ...(v.plans.length ? { plans: v.plans } : {}), ...(v.pending.length ? { demandes: v.pending } : {}),
      roles: v.roles.slice(0, 20).map((r) => r.name),
      ...(v.memory?.entries.length ? { memoire: v.memory.entries.slice(-20).map(short) } : {}),
      ...(v.memory?.proposals.length ? { souvenirsProposes: v.memory.proposals.slice(-10).map(short) } : {}),
      ...(points.length ? { points } : {}),
      ...(tests.length ? { testsDuProjet: tests } : {}),
    });
  }

  private async propose(id: string, raw: unknown) {
    try { this.showCard(id, await this.engine(id), raw, ATLAS.name); } catch (x: any) { this.notify({ t: "error", project: id, text: `L'action proposée par Atlas n'est pas possible : ${redact(x.message)}` }); }
  }

  private showCard(id: string, e: Engine, raw: unknown, by: string) {
    const view = this.commandView(id, e), intent = parseIntent(redact(raw), view);
    const card = confirmation(intent.name === "approve" ? parseIntent({ name: "diff", args: intent.args }, view) : intent, view);
    this.cards.set(id, { id: randomUUID(), by, card, key: this.cardKey(e, card, view) });
    this.notify({ t: "change", project: id });
  }

  private cardKey(e: Engine, card: Confirmation, view: CommandView): string {
    if (!card.tasks.length) return String(view.revision);
    const plan = view.plans.find((p) => p.id === card.intent.args.plan);
    const last = card.tasks.map(({ id }) => {
      const planId = e.state.plans.find((p) => p.taskIds.includes(id))?.id;
      return e.events.findLast(({ change, data, type }) =>
        change?.taskId === id || data.taskId === id ||
        ((type === "plan.proposed" || type === "plan.edited") && data.tasks.some((t: { taskId: string }) => t.taskId === id)) ||
        (type === "plan.decided" && data.planId === planId))?.seq;
    });
    return JSON.stringify([last, plan, view.mode, e.state.paused, e.state.cap]);
  }

  private currentCard(id: string, e: Engine) {
    const c = this.cards.get(id);
    if (!c) return null;
    const view = this.commandView(id, e);
    // Le catalogue vérifie la carte émise. Pour une tâche, sa fraîcheur dépend du journal de cette tâche.
    if (c.key === this.cardKey(e, c.card, view)) return { ...c, view: { ...view, revision: c.card.intent.revision } };
    this.cards.delete(id);
    return null;
  }

  private card(id: string, e: Engine) {
    const c = this.currentCard(id, e);
    return c && { id: c.id, by: c.by, text: redact(c.card.text), name: c.card.intent.name, task: c.card.intent.args.task };
  }

  // --- Équipe ---------------------------------------------------------------

  /** L'outil d'Atlas se règle à un seul endroit : celui choisi dans la colonne de gauche. */
  private team(id: string): Team {
    const tools = this.tools(), first = tools.filter((t) => t.tool === this.config.tool);
    const team = readTeam(this.dataDir(id), [...first, ...tools.filter((t) => t.tool !== this.config.tool)]);
    const { tool, model } = this.config;
    return { ...team, roles: team.roles.map((r) => {
      if (r.id !== "atlas") return r;
      const { model: saved, ...rest } = r;
      const chosen = tool === "claude" ? model : tool === "codex" && r.tool === tool ? saved : undefined;
      return { ...rest, tool, ...(chosen !== undefined ? { model: chosen } : {}) };
    }) };
  }

  private shownModels: CodexModel[] | null = null;
  private codexModels() {
    return this.disconnected.has("codex") ? null : this.adapters.codex?.models?.() ?? null;
  }

  /** La page n'attend jamais Codex : elle se met à jour quand la liste arrive. */
  private modelsNow(id: string) {
    const asked = this.codexModels();
    if (!asked) return null;
    void this.keepModels(id, asked);
    return this.shownModels;
  }

  private async keepModels(id: string, asked = this.codexModels()) {
    const m = await Promise.resolve(asked).catch(() => null);
    if (m === this.shownModels) return;
    this.shownModels = m;
    this.notify({ t: "change", project: id });
  }

  private async checkRoleModel(input: unknown) {
    const role = input as { tool?: unknown; model?: unknown } | null;
    if (role?.tool !== "codex" || typeof role.model !== "string" || !role.model.trim()) return;
    const model = role.model.trim();
    if (model === AUTOMATIQUE || model === DEFAUT_OUTIL) return;
    const models = await this.codexModels();
    if (!models?.some((m) => m.model === model)) {
      throw new Refused("team", models
        ? `Le modèle Codex « ${model} » est indisponible. Choisis un autre modèle ou le modèle par défaut.`
        : "Liste des modèles Codex non disponible. Choisis le modèle par défaut.");
    }
  }

  /** Une simulation ne parle qu'à des agents simulés, et un vrai agent qu'à de vrais agents : aucun quota ne part par surprise. */
  private toolsFor(agent: AgentRef): ToolInfo[] {
    return agent.tool === "simulation" ? [{ tool: "simulation", label: LABELS.simulation! }] : this.tools().filter((t) => t.tool !== "simulation");
  }

  /** Sans arbitre du même genre que l'agent, X tranche. */
  private arbiter(id: string, agent: AgentRef): AgentRef | undefined {
    if (agent.tool === "simulation") return { name: ATLAS.name, tool: "simulation" };
    return this.config.tool === "simulation" ? undefined : this.agent(id);
  }

  /** Collègues d'un agent : les autres rôles dont l'outil est prêt. Atlas ne fait que trancher. */
  private colleagues(id: string, c: Contract, agent: AgentRef): Colleagues {
    const saved = this.team(id), tools = this.toolsFor(agent), simulated = agent.tool === "simulation";
    const team: Team = { tools, roles: simulated ? saved.roles.map(({ model: _model, ...r }) => ({ ...r, tool: "simulation" })) : saved.roles };
    const ready = team.roles.filter((r) => r.kind !== "plan" && team.tools.some((t) => t.tool === r.tool));
    const helpers = ready.filter((r) => r.name !== agent.name).map((r) => {
      // Un rôle déjà nommé dans le contrat garde l'outil que X y a accepté.
      const named = [c.agent, c.reviewer].find((a) => a?.name === r.name);
      const inherited = team.tools.find((t) => t.tool === r.tool)?.model;
      const model = r.model ?? (inherited === AUTOMATIQUE ? inherited : undefined);
      return { name: r.name, mission: r.mission, agent: named ?? { name: r.name, tool: r.tool!, ...(model !== undefined ? { model } : {}) } };
    }).filter((h) => (h.agent.tool === "simulation") === simulated);
    const successors = ready.filter((r) => r.kind === "work" && r.name !== c.agent.name).flatMap((r) => {
      try { return [{ name: r.name, contract: assign(team, c, r.id) }]; } catch { return []; }
    });
    // Le même rôle peut aussi continuer avec un autre outil.
    const { model: _model, effort: _effort, routingReason: _reason, automatic: _auto, ...sameRole } = c.agent;
    const role = team.roles.find((r) => r.id === sameRole.teamRoleId);
    for (const t of team.tools) {
      if (t.tool === c.agent.tool) continue;
      const model = role?.tool === t.tool ? role.model ?? (t.model === AUTOMATIQUE ? t.model : undefined) : t.model;
      successors.push({ name: `${c.agent.name} avec ${t.label}`, contract: { ...c, agent: { ...sameRole, tool: t.tool, ...(model !== undefined ? { model } : {}) } } });
    }
    return { helpers, successors };
  }

  private saveTeam(id: string, team: Team) { saveTeam(this.dataDir(id), team); this.notify({ t: "change", project: id }); }

  private updateRole(id: string, role: string, input: any) {
    const next = updateRole(this.team(id), role, input);
    if (role === "atlas") {
      const model = input.tool === "claude" ? input.model || this.config.model : this.config.model;
      if (input.tool !== this.config.tool || model !== this.config.model) this.setTool(String(input.tool), model);
    }
    this.saveTeam(id, next);
  }

  // --- Réglages d'apparence -------------------------------------------------

  /** Adresse contactée par l'essai d'isolation. */
  private useAddress() { for (const a of Object.values(this.adapters)) if (a instanceof CodexAdapter) a.internet = this.config.address ?? PROBE_ADDRESS; }

  readPreferences(id?: string) { return { adresse: this.config.address ?? PROBE_ADDRESS, preferences: lirePreferences(this.root), ...(this.known(id) ? { projet: id } : {}) }; }
  savePreferences(value: unknown, id?: string) {
    if (id !== undefined && !this.known(id)) throw new Refused("unknown_task", "Projet inconnu");
    const address = (value as { adresse?: unknown } | null)?.adresse;
    if (id === undefined && address !== undefined) {
      if (typeof address !== "string" || (address !== "" && !isAddress(address))) throw new Refused("incomplete", `L'adresse d'essai doit avoir la forme ${PROBE_ADDRESS}`);
      this.config.address = address;
      this.save();
      this.useAddress();
      for (const id of this.engines.keys()) void this.tick(id);
    }
    ecrirePreferences(this.root, value, id);
    this.notify({ t: "change" });
  }
  /** Retient l'onglet et la tâche ouverts. La page les connaît déjà : rien à annoncer. */
  saveDisplay(id: string, value: unknown) {
    if (!this.known(id)) throw new Refused("unknown_task", "Projet inconnu");
    saveDisplay(this.root, id, value);
  }
  private known(id?: string) { return this.config.projects.some((p) => p.id === id); }

  /** En mode automatique, lance la suite. En mode manuel, runReady ne fait rien. */
  private after(id: string, e: EventRecord) {
    if (e.type === "run.starting") setImmediate(() => void this.engines.get(id)?.then((x) => x.noticeCap()).catch(() => {}));
    if (["run.ended", "result.approved", "result.rejected", "settings.mode", "settings.pause", "settings.cap", "contract.accepted", "workspace.reset", "task.changed"].includes(e.type)) setImmediate(() => void this.tick(id));
  }
  private async tick(id: string) {
    if (this.ticking.has(id)) return;
    this.ticking.add(id);
    try { const e = await this.engines.get(id); await e?.runReady(); e?.reportPlans(); e?.signalDue(); e?.noticeCap(); } catch (e: any) { this.notify({ t: "error", project: id, text: e.message }); }
    finally { this.ticking.delete(id); }
  }

  // --- Actions de X, toutes au même endroit ---------------------------------

  async act(id: string, name: string, a: any, signal?: AbortSignal): Promise<unknown> {
    const e = await this.engine(id);
    return this.run(id, e, name, a, signal);
  }

  private seen(id: string, e: Engine, task: string) {
    if (e.state.tasks[task]?.state !== "awaiting_approval") return;
    const changes = createHash("sha256").update(JSON.stringify(e.changes(task))).digest("hex");
    return `${id}:${task}:${e.seen(task)}:${changes}`;
  }

  private async run(id: string, e: Engine, name: string, a: any, signal?: AbortSignal): Promise<unknown> {
    const dir = e.state.projectDir;
    const task = String(a.task ?? "");
    switch (name) {
      case "ask": {
        const text = String(a.text ?? "");
        const { roles } = this.team(id);
        const { recipient } = parseMessage(text, roles.map((r) => r.name));
        const files = attach(dir, Array.isArray(a.files) ? a.files.map(String) : []).map((f) => ({ path: f.path, sha256: f.sha256 }));
        this.cards.delete(id);
        try {
          if (roles.some((r) => r.tool === "codex" && r.model === AUTOMATIQUE) && this.tools().some((t) => t.tool === "codex")) await this.keepModels(id);
          await e.askAtlas(USER, text, this.agent(id), this.tools(), { files, ...(recipient !== "Atlas" ? { to: recipient } : {}), targets: this.targets(id, e) });
        } catch (x) {
          // Atlas ne peut pas répondre : quelques phrases simples restent possibles, avec la même carte à confirmer.
          const said = x instanceof Refused && ["engine_paused", "atlas_busy", "cap"].includes(x.code) && !files.length ? simplePhrase(text) : null;
          if (!said) throw x;
          this.showCard(id, e, said, "Relay");
        }
        return;
      }
      // Le clic ne donne que le numéro. Relire la carte et exécuter son action, sans attendre entre les deux.
      case "confirmCard": {
        const c = this.currentCard(id, e);
        if (!c || c.id !== a.card) throw new Refused("expired", "Cette proposition est périmée. Demande-la à nouveau.");
        this.cards.delete(id);
        const [, action, args] = toCall(confirm(c.card, c.view));
        const done: any = await this.run(id, e, action, args, signal);
        // La mémoire répond sans erreur quand son fichier a changé entre-temps.
        if (done?.ok === false) throw new Refused("conflict", "La mémoire vient de changer. Demande-le à nouveau.");
        return done;
      }
      case "refuseCard": this.cards.delete(id); this.notify({ t: "change", project: id }); return;
      case "stopAtlas": e.stopAtlas(USER); return;
      case "acceptPlan": {
        const plan = e.state.plans.find((p) => p.id === a.plan);
        e.acceptPlan(USER, String(a.plan), a.versions);
        // « Accepter et lancer » : X lance la première tâche possible. Les suivantes attendent selon le mode.
        const first = plan!.taskIds.find((t) => e.state.tasks[t]!.state === "ready" && e.state.tasks[t]!.contracts.at(-1)!.dependencies.every((d) => e.state.tasks[d]?.state === "validated"));
        if (first && e.state.mode === "manual") await e.launch(USER, first);
        return;
      }
      case "editPlanTask": e.editPlanTask(USER, String(a.plan), task, change(a.change), this.tools()); return;
      case "removePlanTask": e.removePlanTask(USER, String(a.plan), task); return;
      case "refusePlan": e.refusePlan(USER, String(a.plan)); return;
      case "launch": await e.launch(USER, task, e.state.tasks[task]?.state === "to_verify" ? "review" : "work"); return;
      case "acceptRoutingRetry": {
        const role = e.acceptRoutingRetry(USER, task, String(a.token ?? ""));
        if (e.state.mode === "manual" && !e.state.paused && (role === "work" || e.state.tasks[task]?.state === "to_verify")) await e.launch(USER, task, role);
        return;
      }
      case "stop": await e.stop(USER, task); return;
      case "cancel": e.cancel(USER, task); return;
      case "restart": e.restart(USER, task); return;
      case "widen": e.widenScope(USER, task, e.outsideWishes(task)); if (e.state.mode === "manual") await e.launch(USER, task); return;
      case "answer":
        if (typeof a.action !== "string" || typeof a.allow !== "boolean") throw new Refused("incomplete", TEXTS.incomplete);
        e.answer(USER, a.action, a.allow);
        return;
      case "resolve": e.resolveUncertain(USER, task, a.answers ?? {}, { programClosed: a.programClosed === true }); return;
      case "verify": e.verify(task); return;
      case "runChecks": e.runChecks(USER, task); return;
      case "runCheckWithoutIsolation": e.runChecks(USER, task, String(a.checkId ?? "")); return;
      case "skipChecks": e.skipChecks(USER, task); return;
      case "stopChecks": await e.stopChecks(USER, task); return;
      case "approve": {
        const vu = this.seen(id, e, task);
        if (vu && a.vu !== vu) throw new Refused("stale", "Ces changements ne sont plus ceux que tu as lus. Ouvre-les à nouveau.");
        e.approve(USER, task);
        return;
      }
      case "reject": {
        if (!String(a.comment ?? "").trim()) throw new Refused("incomplete", "Écris ce qu'il faut corriger");
        e.reject(USER, task, String(a.comment).trim().slice(0, 5000));
        if (e.state.mode === "manual") await e.launch(USER, task);
        return;
      }
      case "undo": e.undo(USER, task); return;
      case "commitPreview": return e.commitPreview(task);
      case "commit": return e.commit(USER, task, String(a.message ?? ""), String(a.version ?? ""));
      case "mode": if (a.mode !== "auto" && a.mode !== "manual") throw new Refused("incomplete", TEXTS.incomplete); e.setMode(USER, a.mode as Mode); return;
      case "pause": {
        if (typeof a.paused !== "boolean") throw new Refused("incomplete", TEXTS.incomplete);
        e.setPaused(USER, a.paused);
        if (a.paused) {
          e.stopAtlas(USER);
          await Promise.all(Object.keys(e.state.tasks).map((t) => e.stopChecks(USER, t)));
          await Promise.all(Object.values(e.state.tasks).filter((t) => t.activeRun).map((t) => e.stop(USER, t.id).catch(() => {})));
        }
        return;
      }
      case "tell":
        if (this.config.projects.find((p) => p.id === id)?.archived) throw new Refused("bad_state", "Ce projet est archivé. Rouvre-le pour écrire à ses agents");
        e.tellAgent(USER, task, String(a.text ?? ""), { name: String(a.to), version: Number(a.version) }); return;
      case "exchangeAllow": e.allowExchange(USER, String(a.exchange)); return;
      case "exchangeStop": e.stopExchange(USER, String(a.exchange)); return;
      case "exchangeAnswer": e.answerExchange(USER, String(a.exchange), { text: String(a.text ?? ""), ...(a.winner === "opener" || a.winner === "colleague" ? { winner: a.winner } : {}) }); return;
      case "exchangeCap": e.setExchangeCap(USER, Number(a.perTask)); return;
      case "handoverAccept": case "handoverRefuse":
        if (name === "handoverAccept") e.acceptHandover(USER, task, String(a.handover), a.token); else e.refuseHandover(USER, task, String(a.handover));
        if (!e.state.paused) await e.launch(USER, task);
        return;
      case "cap": e.setCap(USER, { launches: Number(a.launches), workMs: Number(a.minutes) * 60_000 }); return;
      case "diff": return { vu: this.seen(id, e, task), files: e.diff(task), proofs: e.proofs(task), conflicts: e.state.tasks[task]?.state === "awaiting_approval" ? e.conflicts(task) : [] };
      case "openTab": return { onglet: String(a.tab) };
      case "setTool": this.setTool(String(a.tool), String(a.model)); return;
      case "savePreferences": this.savePreferences(a.valeur, a.ici === true ? id : undefined); return;
      case "renameProject": this.renameProject(id, String(a.name)); return;
      case "points": return e.points(task);
      case "savePoint": e.savePoint(USER, task, String(a.message ?? "")); return;
      case "restorePoint": e.restorePoint(USER, task, String(a.point)); return;

      case "memory": return e.memoryView();
      case "memoryAdd": return e.addMemory(USER, String(a.version), entry(a.saisie));
      case "memoryFix": return e.fixMemory(USER, String(a.version), String(a.id), { ...entry(a.saisie), ...(typeof a.saisie?.epinglee === "boolean" ? { epinglee: a.saisie.epinglee } : {}) });
      case "memoryDrop": return e.dropMemory(USER, String(a.version), String(a.id));
      case "memoryAccept": return e.acceptMemory(USER, String(a.version), String(a.id));
      case "memoryRefuse": return e.refuseMemory(USER, String(a.id));

      case "timeline": {
        const { plans } = e.timeline(), today = new Date().toLocaleDateString("sv-SE");
        return { plans, signaux: plans.flatMap((p) => p.stages.flatMap((s) => s.tasks))
          .filter((t) => t.due && t.due < today && t.state !== "validated" && t.state !== "cancelled").map((t) => ({ taskId: t.id, date: t.due })) };
      }
      case "findChecks": return { tests: projectTests(dir) };
      case "setDue": e.setDue(USER, task, a.date ?? null); return;

      case "history": {
        if (a.seq !== undefined) return { causes: causes(e.events, Number(a.seq)) };
        if (a.parcours) return { rows: taskStory(e.events, String(a.parcours)) };
        const page = history(e.events, filters(a.filtres));
        return a.export === true ? { texte: exportText(page.rows) } : page;
      }

      case "bilan": return bilan(e.state, e.events);
      case "replay":
        if (a.seq !== undefined) return { causes: causesReplay(e.events, Number(a.seq)) };
        return rejouer(e.events, typeof a.taskId === "string" && a.taskId ? a.taskId : undefined, Number.isSafeInteger(a.avant) && a.avant > 0 ? a.avant : undefined);
      case "measures": {
        const root = { pid: this.relayRoot, createdFrom: 0, createdThrough: Date.now() };
        // Sous Windows seulement : ailleurs, la mémoire du PC est « non disponible ».
        if (process.platform === "win32") this.sampler ??= new ComputerSampler();
        const agents = await this.agentRoots();
        // « Autres » : les tests en cours et les terminaux de X, avec ce qu'ils lancent.
        const tests = (await Promise.all([...this.engines.values()].map((x) => x.catch(() => null)))).flatMap((x) => x?.checkRoots() ?? []);
        const terminals = this.terminals.pids().map((pid) => ({ pid, createdFrom: 0, createdThrough: Date.now() }));
        return e.measures(await this.sampler?.sample({ relay: [root], agents, other: [...tests, ...terminals] }) ?? null);
      }

      // Lecture seule, et seulement dans le dossier du projet ouvert.
      case "fileList": return { entrees: await listDir(dir, String(a.chemin ?? ".")) };
      case "fileFind": return await findFiles(dir, String(a.texte ?? ""));
      case "fileSearch": return await searchText(dir, String(a.texte ?? ""), { majuscules: a.majuscules === true, ...(signal ? { signal } : {}) });
      case "fileRead": return await readFile(dir, String(a.chemin ?? ""));

      case "teamCreate": await this.checkRoleModel(a.role); this.saveTeam(id, createRole(this.team(id), a.role)); return;
      case "teamUpdate": await this.checkRoleModel(a.role); this.updateRole(id, String(a.id), a.role); return;
      case "teamRemove": this.saveTeam(id, removeRole(this.team(id), String(a.id))); return;
      case "teamDuplicate": this.saveTeam(id, duplicateRole(this.team(id), String(a.id))); return;
      case "teamAssignPreview": case "teamAssign": {
        const t = e.state.tasks[task];
        if (!t) throw new Refused("unknown_task", TEXTS.unknown_task);
        const version = t.acceptedVersion || (t.state === "draft" ? t.contracts.length : 0);
        if (!version) throw new Refused("bad_state", TEXTS.bad_state);
        const team = this.team(id), before = t.contracts[version - 1]!;
        const contract = e.routeContract(assign(team, before, String(a.id)));
        const agent = team.roles.find((r) => r.id === a.id)?.kind === "review" ? contract.reviewer! : contract.agent;
        const token = e.routingToken(task, contract);
        if (name === "teamAssignPreview") return { token, agent };
        if ((a.token !== undefined || agent.automatic && t.state !== "draft") && token !== a.token) throw new Refused("stale", TEXTS.stale);
        e.reassign(USER, task, contract);
        return;
      }

      // Terminal de X : aucun agent n'y a accès, et sa sortie n'est pas gardée dans le journal.
      case "terminalList": return { terminaux: this.terminals.list(id).map(sheet) };
      case "terminalOpen": {
        // Relevé fait avant l'ouverture : aucune commande de X n'y échappe. S'il échoue, le terminal s'ouvre quand même.
        const before = await scanProject(dir).catch(() => null);
        const t = this.terminals.open({ project: id, cwd: dir, cols: Number(a.cols), rows: Number(a.rows), origin: "user" });
        if (before) this.scans.set(t, before);
        return sheet(this.terminals.list(id).find((x) => x.id === t)!);
      }
      // Fichiers changés depuis l'ouverture du terminal, par X ou par Relay. Leur contenu n'est jamais lu.
      case "terminalChanges": {
        const t = String(a.id), before = this.scans.get(t);
        if (this.terminal(t) !== id) throw new Refused("unknown_action", "Terminal inconnu");
        if (!before) throw new Refused("incomplete", "Relay n'a pas pu relever les fichiers à l'ouverture de ce terminal");
        return compareScans(before, await scanProject(dir));
      }
      case "terminalRead": case "terminalSend": case "terminalResize": case "terminalClose": {
        const t = String(a.id);
        if (name === "terminalClose" && !this.terminal(t)) return;
        if (this.terminal(t) !== id) throw new Refused("unknown_action", "Terminal inconnu");
        if (name === "terminalRead") return this.terminals.read(t, Number(a.depuis ?? 0));
        if (name === "terminalSend") this.terminals.write(t, String(a.texte ?? ""));
        if (name === "terminalResize") this.terminals.resize(t, Number(a.cols), Number(a.rows));
        if (name === "terminalClose") { this.terminals.close(t); this.scans.delete(t); }
        return;
      }
      default: throw new Refused("unknown_action", "Action inconnue");
    }
  }

  // --- Ce que la page affiche -------------------------------------------------

  async view(id?: string) {
    const projects = this.config.projects.map((p) => ({ id: p.id, dir: p.dir, name: p.name, archived: p.archived === true, missing: projectStatus(p) === "missing" }));
    const display = readDisplay(this.root);
    const base = { display: { last: display.last, ...(id && Object.hasOwn(display.projects, id) ? display.projects[id] : {}) }, projects, settings: this.settings(), team: this.tools(), preferences: preferencesPourProjet(lirePreferences(this.root), this.known(id) ? id : undefined) };
    if (!id || !projects.some((p) => p.id === id && !p.archived)) return base;
    const e = await this.engine(id);
    const codexModels = this.tools().some((t) => t.tool === "codex") ? this.modelsNow(id) : null;
    const s = e.state;
    const plans = new Map(s.plans.map((p) => [p.id, p]));
    const planned = new Set(s.plans.filter((p) => p.decided === "accepted").flatMap((p) => p.taskIds));
    const exchanges = new Map(s.exchanges.filter((x) => x.next !== "closed").map((x) => [x.taskId, x]));
    const tasks = Object.values(s.tasks).map((t) => {
      const c = t.contracts.at(-1)!;
      const run = Object.values(s.runs).filter((r) => r.taskId === t.id && r.role !== "reply").at(-1);
      const handover = t.state === "paused" && t.handover?.status === "proposed" ? t.handover : null;
      const route = handover?.id ? e.handoverRouting(t.id, handover.id) : undefined;
      return {
        id: t.id, state: t.state, label: STATES[t.state], reason: t.reason, objective: c.objective, scope: c.scope, rights: c.rights,
        version: t.contracts.length, routingRetry: e.retryRouting(t.id),
        criteria: c.criteria, risky: c.verification === "risky", toReview: t.state === "to_verify" && e.needsReview(t), dependencies: c.dependencies,
        sameFiles: c.dependencies.filter((d) => s.tasks[d] && overlap(s.tasks[d]!.contracts.at(-1)!.scope, c.scope)),
        waitsFor: c.dependencies.filter((d) => s.tasks[d]?.state !== "validated"),
        agent: c.agent, reviewer: c.reviewer, accepted: planned.has(t.id) || t.acceptedVersion > 0,
        active: t.activeRun ? { role: s.runs[t.activeRun]!.role, name: s.runs[t.activeRun]!.agent.name, since: s.runs[t.activeRun]!.startedAt } : null,
        tests: c.proofs.flatMap((p) => p.kind === "command" ? [p.label] : []),
        isolated: c.protection === "isolated", protection: run && { ok: run.protectionVerified, detail: run.protectionDetail ?? "" },
        checking: e.isChecking(t.id), checks: e.pendingChecks(t).map((x) => x.proof.label),
        checkIsolation: t.checkIsolation?.contractVersion === t.acceptedVersion ? t.checkIsolation : undefined,
        checksWithoutIsolation: e.isChecking(t.id) ? [] : e.checksWithoutIsolation(t),
        review: t.evidence.filter((x) => x.kind === "review").at(-1),
        tell: e.tellable(t.id), exchange: exchanges.get(t.id) ?? null, talks: s.exchangeCap - e.talksLeft(t.id),
        handover: handover && { ...handover, ...(route ? { token: route.token, agent: route.contract.agent } : {}) },
        uncertain: e.uncertainActions(t.id).map((a) => ({ id: a.id, kind: a.request.kind, target: a.request.target })),
        programMaybeAlive: t.state === "uncertain" && run?.ended?.outcome === "crash",
        outside: ["ready", "failed", "paused", "awaiting_approval", "interrupted"].includes(t.state) ? e.outsideWishes(t.id) : [],
        canUndo: t.state === "validated" && t.applied?.done === true && t.applied.files.length > 0,
        written: t.applied?.done && !t.undone ? t.applied.files.length : 0,
        points: this.hasPoints(e, t.id),
        worked: Object.values(s.runs).some((r) => r.taskId === t.id && r.role === "work"),
        canCommit: t.state === "validated" && t.applied?.done === true && t.applied.files.length > 0 && !t.commit && inGit(s.projectDir),
        commit: t.commit?.id.slice(0, 8),
        halfWritten: !!t.applied && !t.applied.done && !["validated", "cancelled"].includes(t.state),
      };
    });
    const pending = e.pending().map((a) => ({
      id: a.id, task: a.taskId, who: s.runs[a.runId]!.agent.name, kind: a.request.kind, reason: a.reason, preview: redact(a.request.preview ?? ""),
      target: this.short(e, a.taskId, a.request.target), again: e.alreadyTried(a),
    }));
    return {
      ...base, project: id, mode: s.mode, paused: s.paused, tasks, pending,
      atlas: s.atlasRun ? { run: s.atlasRun, since: s.runs[s.atlasRun]!.startedAt } : null,
      runs: Object.values(s.runs).filter((r) => !r.ended).map((r) => ({ id: r.id, name: r.agent.name })),
      plans: [...plans.values()].filter((p) => !p.decided), equipe: { roles: this.team(id).roles, tools: this.tools(), codexModels, tasks: Object.values(s.tasks).filter((t) => REASSIGNABLE.includes(t.state) && !t.activeRun).map((t) => ({ id: t.id, objective: t.contracts.at(-1)!.objective })) },
      card: this.card(id, e), names: this.team(id).roles.map((r) => r.name), memories: s.memory.length, seq: e.events.length, usage: e.usage(), cap: s.cap, exchangeCap: s.exchangeCap, quotas: s.quotas,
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
      case "quota.reported": return d.warning ? line("alert", d.warning) : [];
      case "run.starting": return [
        ...(d.role === "plan" || d.role === "reply" ? [] : line("note", d.role === "review" ? `${d.agent.name} vérifie ${d.taskId}` : `${d.agent.name} commence ${d.taskId}`)),
        ...(d.quotaWarning ? line("alert", d.quotaWarning) : []),
      ];
      case "action.requested": {
        const target = this.short(e, d.taskId, d.request.target);
        if (d.verdict === "deny") return line("alert", `${ev.actor.name} n'a pas pu modifier ${target}. ${d.reason}.`);
        return line("note", `${ev.actor.name} veut ${VERBS[d.request.kind] ?? d.request.kind} ${target}`);
      }
      case "action.answered": return line("note", `Tu as ${d.allow ? "accepté" : "refusé"}`);
      case "evidence.added": return d.evidence.kind === "review" ? line("agent", d.evidence.ok ? `Vérification positive : ${d.evidence.detail}` : `À corriger : ${d.evidence.detail}`) : [];
      case "check.isolation": return d.level === "bloqué" ? line("alert", `${d.label}. ${d.reason}`) : [];
      case "check.ended": {
        const s = d.durationMs === undefined ? "" : ` en ${Math.max(1, Math.round(d.durationMs / 1000))} s`;
        return d.ok === true ? line("done", `Test réussi${s} : ${d.label}${d.level ? `. ${d.level}. ${d.reason}` : ""}`) : line("alert", `${d.ok === false ? `Test raté${s}` : "Pas de résultat"} : ${d.label ?? d.taskId}. ${d.detail}`);
      }
      case "run.ended":
        if (e.state.runs[d.runId]?.role === "reply") return [];
        if (d.outcome === "crash") return line("alert", d.taskId ? `Relay s'était arrêté pendant ${d.taskId}. ${ev.change?.reason ?? "La vérification est à relancer"}.` : "Relay s'était arrêté pendant la réponse d'Atlas. Envoie ta demande à nouveau.");
        if (!d.taskId) return d.outcome === "stopped" ? line("note", "Réponse arrêtée") : d.outcome !== "done" || d.detail.startsWith("Plan inutilisable") ? line("alert", d.detail || "Atlas s'est arrêté sans répondre") : [];
        if (d.outcome === "failed" || d.outcome === "protocol" || d.outcome === "lost") return line("alert", `${d.taskId} : ${d.detail || ev.change?.reason || "l'agent s'est arrêté"}`);
        return ev.change ? line("note", `${d.taskId} : ${ev.change.reason}`) : [];
      case "task.note": return line("user", d.text, { to: d.to });
      case "note.read": return line("note", `${ev.actor.name} a reçu ton message`);
      case "exchange.opened": return line("talk", d.position ? `${d.text}\n${d.position}` : d.text, { to: d.to, debate: d.kind === "debate" });
      case "exchange.said": {
        const x = e.state.exchanges.find((o) => o.id === d.exchangeId)!;
        return line("talk", d.text, { to: ev.actor.name === x.from ? x.to : x.from, debate: x.kind === "debate", ...(d.accord !== undefined ? { accord: d.accord } : {}) });
      }
      case "exchange.waiting": return line("alert", `${d.taskId} : à toi de trancher le débat. ${d.reason}.`);
      case "exchange.closed": return this.closing(e, ev);
      case "handover.refused": return line("note", `${d.taskId} : tu as gardé le même agent`);
      case "result.approved": return line("done", `${d.taskId} validée. Les fichiers sont dans ton projet.`);
      case "result.rejected": return line("user", `${d.taskId} refusée : ${d.comment}`);
      case "apply.failed": return line("alert", `${d.taskId} : écriture arrêtée. ${d.detail}`);
      case "apply.undone": return line("done", `${d.taskId} annulée. Ton projet est revenu comme avant cette tâche.${e.state.tasks[d.taskId]?.commit ? " Son commit reste dans Git : enregistre ce retour dans un nouveau commit si tu veux." : ""}`);
      case "result.committed": return line("done", `${d.taskId} enregistrée dans Git : commit ${d.commit.slice(0, 8)} sur ${d.branch}. Rien n'a été envoyé.`);
      case "launch.refused": return line("alert", `${d.taskId} n'a pas été lancée. ${d.reason}.`);
      case "workspace.restored": return line("note", `${d.taskId} : ${TEXTS.restored.toLowerCase()}`);
      case "memory.proposed": return line("note", `${ev.actor.name} propose de retenir : ${d.entry.texte}`);
      case "cap.noticed": return line("alert", d.text);
      case "task.due_signalled": return line("alert", `${d.taskId} : la date choisie (${d.date}) est dépassée.`);
      case "settings.pause": return line("note", d.paused ? "Relay est en pause" : "Relay reprend");
      default: return [];
    }
  }

  /** Fin d'un échange, en une ligne. */
  private closing(e: Engine, ev: EventRecord) {
    const d = ev.data, x = e.state.exchanges.find((o) => o.id === d.exchangeId)!;
    const kept = d.kept ? `avis de ${d.kept} retenu` : "", text = d.text ? ` ${d.text}` : "";
    const say: Partial<Record<string, string>> = {
      agreed: `Débat terminé : ${x.to} est d'accord avec ${x.from}`,
      conceded: `Débat terminé : ${x.from} suit l'avis de ${x.to}.${text}`,
      atlas: `Atlas a tranché : ${kept}.${text}`,
      x: `Tu as répondu${kept ? ` : ${kept}` : ""}.${text}`,
      stopped: "Tu as coupé l'échange. L'agent continue seul.",
      failed: `${x.to} n'a pas répondu : ${d.text ?? ""}. ${x.from} continue seul.`,
      cut: "Échange arrêté sans conclusion",
    };
    const out = say[d.outcome];
    return out ? [{ seq: ev.seq, time: ev.time, who: ev.actor.name, kind: "talk-end", text: out, task: d.taskId }] : [];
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

/** Le projet, ou un dossier au-dessus, contient « .git ». Sans appeler Git : la page le demande souvent. */
function inGit(dir: string): boolean {
  for (let d = dir; ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, ".git"))) return true;
    if (path.dirname(d) === d) return false;
  }
}

/** Commandes de test trouvées dans le projet, à accepter dans le plan. */
function projectTests(dir: string): string[] {
  return findChecks(dir).map((c) => [c.file, ...c.args].join(" ")).filter((c) => { try { parseCommand(c); return true; } catch { return false; } });
}

/** Fiche d'un terminal pour la page. */
const sheet = (t: ReturnType<Terminals["list"]>[number]) => ({
  id: t.id, commande: t.command, etat: { active: "actif", finished: "fini", error: "erreur" }[t.state], origine: t.origin === "user" ? "toi" : "relay",
  ...(t.error ? { detail: t.error } : t.code !== undefined ? { detail: `Code de fin ${t.code}` } : {}),
});

/** Garde seulement ce que X peut changer. Les valeurs sont contrôlées dans plan.ts. */
function change(c: any): TaskChange {
  const out: Record<string, unknown> = {};
  for (const k of ["objective", "scope", "criteria", "dependencies", "tool", "risky", "tests", "isolated"]) if (c?.[k] !== undefined) out[k] = c[k];
  if (out.dependencies !== undefined && !Array.isArray(out.dependencies)) throw new Refused("incomplete", TEXTS.incomplete);
  for (const k of ["risky", "isolated"]) if (out[k] !== undefined && typeof out[k] !== "boolean") throw new Refused("incomplete", TEXTS.incomplete);
  return out as TaskChange;
}
