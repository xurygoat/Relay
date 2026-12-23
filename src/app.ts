import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { ATLAS, Engine, USER } from "./engine.ts";
import { Refused, type AgentRef, type EventRecord, type Mode } from "./types.ts";
import type { Adapter, ToolInfo } from "./adapter.ts";
import { STATES, TEXTS } from "./texts.ts";
import { checkSize } from "./workspace.ts";
import { overlap, type TaskChange } from "./plan.ts";

interface Project { id: string; dir: string; name: string }
interface Config { projects: Project[]; tool: string; model: string }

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
  }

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

  addProject(input: string): string {
    const given = String(input ?? "").trim().replace(/^"(.*)"$/, "$1");
    if (!path.isAbsolute(given)) throw new Refused("bad_path", "Donne le chemin complet du dossier, par exemple C:\\projets\\mon-site");
    let dir: string;
    try { dir = fs.realpathSync.native(given); } catch { throw new Refused("bad_path", "Ce dossier n'existe pas"); }
    if (!fs.statSync(dir).isDirectory()) throw new Refused("bad_path", "Ce n'est pas un dossier");
    const inside = (a: string, b: string) => { const r = path.relative(a, b); return r === "" || (!r.startsWith("..") && !path.isAbsolute(r)); };
    const root = fs.realpathSync.native(this.root);
    if (inside(dir, root) || inside(root, dir)) throw new Refused("bad_path", "Ce dossier contient les données de Relay. Choisis le dossier du projet lui-même.");
    try { checkSize(dir); } catch (e: any) { throw new Refused("bad_path", e.message); }
    const key = process.platform === "win32" ? dir.toLowerCase() : dir;
    const id = createHash("sha256").update(key).digest("hex").slice(0, 16);
    if (!this.config.projects.some((p) => p.id === id)) {
      this.config.projects.push({ id, dir, name: path.basename(dir) || dir });
      this.save();
    }
    this.notify({ t: "change" });
    return id;
  }

  /** Retire de la liste. Le dossier de X et l'historique de Relay restent sur le disque. */
  async removeProject(id: string) {
    const engine = this.engines.get(id);
    this.engines.delete(id);
    await (await engine)?.close();
    this.config.projects = this.config.projects.filter((p) => p.id !== id);
    this.save();
    this.notify({ t: "change" });
  }

  engine(id: string): Promise<Engine> {
    const p = this.config.projects.find((x) => x.id === id);
    if (!p) throw new Refused("unknown_task", "Projet inconnu");
    let e = this.engines.get(id);
    if (!e) {
      if (!fs.existsSync(p.dir)) throw new Refused("bad_path", `Le dossier ${p.dir} est introuvable`);
      e = Engine.open({
        dataDir: path.join(this.root, "projets", id), projectDir: p.dir, adapters: this.adapters,
        onEvent: (ev) => { this.notify({ t: "change", project: id }); this.after(id, ev); },
        onDelta: (run, text) => this.notify({ t: "delta", project: id, run, text }),
      });
      this.engines.set(id, e);
      e.then(() => this.tick(id), () => this.engines.delete(id));
    }
    return e;
  }

  async close() { for (const e of this.engines.values()) await (await e.catch(() => null))?.close(); }

  private agent(): AgentRef {
    return { name: ATLAS.name, tool: this.config.tool, ...(this.config.tool === "claude" ? { model: this.config.model } : {}) };
  }

  /** Les vrais outils installés. La simulation reste seule quand X la choisit. */
  private tools(): ToolInfo[] {
    if (this.config.tool === "simulation") return [{ tool: "simulation", label: LABELS.simulation! }];
    return Object.keys(this.adapters).filter((t) => t !== "simulation" && (t === this.config.tool || !this.disconnected.has(t)))
      .map((t) => ({ tool: t, label: LABELS[t] ?? t, ...(t === "claude" ? { model: this.config.model } : {}) }));
  }

  /** En mode automatique, lance la suite. En mode manuel, runReady ne fait rien. */
  private after(id: string, e: EventRecord) {
    if (["run.ended", "result.approved", "result.rejected", "settings.mode", "settings.pause", "settings.cap", "contract.accepted", "workspace.reset", "task.changed"].includes(e.type)) setImmediate(() => void this.tick(id));
  }
  private async tick(id: string) {
    if (this.ticking.has(id)) return;
    this.ticking.add(id);
    try { const e = await this.engines.get(id); await e?.runReady(); e?.reportPlans(); } catch (e: any) { this.notify({ t: "error", project: id, text: e.message }); }
    finally { this.ticking.delete(id); }
  }

  // --- Actions de X, toutes au même endroit ---------------------------------

  async act(id: string, name: string, a: any): Promise<unknown> {
    const e = await this.engine(id);
    const task = String(a.task ?? "");
    switch (name) {
      case "ask": await e.askAtlas(USER, String(a.text ?? ""), this.agent(), this.tools()); return;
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
          await Promise.all(Object.values(e.state.tasks).filter((t) => t.activeRun).map((t) => e.stop(USER, t.id).catch(() => {})));
        }
        return;
      }
      case "cap": e.setCap(USER, { launches: Number(a.launches), workMs: Number(a.minutes) * 60_000 }); return;
      case "diff": return { files: e.diff(task) };
      default: throw new Refused("unknown_action", "Action inconnue");
    }
  }

  // --- Ce que la page affiche -------------------------------------------------

  async view(id?: string) {
    const projects = this.config.projects.map((p) => ({ ...p }));
    const base = { projects, settings: this.settings(), team: this.tools() };
    if (!id || !projects.some((p) => p.id === id)) return base;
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
        notTested: t.evidence.filter((x) => x.ok === null).slice(-c.proofs.length).map((x) => x.detail),
        review: t.evidence.filter((x) => x.kind === "review").at(-1),
        uncertain: e.uncertainActions(t.id).map((a) => ({ id: a.id, kind: a.request.kind, target: a.request.target })),
        programMaybeAlive: t.state === "uncertain" && run?.ended?.outcome === "crash",
        outside: ["ready", "failed", "paused", "awaiting_approval", "interrupted"].includes(t.state) ? e.outsideWishes(t.id) : [],
        canUndo: t.state === "validated" && t.applied?.done === true && t.applied.files.length > 0,
        written: t.applied?.done && !t.undone ? t.applied.files.length : 0,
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
      plans: [...plans.values()].filter((p) => !p.decided), usage: e.usage(), cap: s.cap, quotas: s.quotas,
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
      case "chat.message": return line("user", d.text);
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

/** Garde seulement ce que X peut changer. Les valeurs sont contrôlées dans plan.ts. */
function change(c: any): TaskChange {
  const out: Record<string, unknown> = {};
  for (const k of ["objective", "scope", "criteria", "dependencies", "tool", "risky"]) if (c?.[k] !== undefined) out[k] = c[k];
  if (out.dependencies !== undefined && !Array.isArray(out.dependencies)) throw new Refused("incomplete", TEXTS.incomplete);
  if (out.risky !== undefined && typeof out.risky !== "boolean") throw new Refused("incomplete", TEXTS.incomplete);
  return out as TaskChange;
}
