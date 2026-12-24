import type { Contract, EventRecord, State, Task } from "./types.ts";
import type { CheckIsolation } from "./checks.ts";
import { canMove } from "./states.ts";

declare module "./types.ts" {
  interface Task { correctionDemandee?: boolean; checkIsolation?: CheckIsolation }
}

export const emptyState = (): State => ({
  projectDir: "", mode: "manual", paused: false, cap: { launches: 30, workMs: 2 * 60 * 60_000 },
  tasks: {}, runs: {}, actions: {}, tokens: {}, quotas: {}, plans: [], memory: [], exchanges: [], exchangeCap: 4,
});

/** Une fois reçu, un message rejoint les remarques : le vérificateur et l'agent suivant le voient aussi. */
function noteRead(t: Task, ids: string[]) {
  t.comments.push(...(t.unread ?? []).filter((n) => ids.includes(n.id)).map((n) => n.text));
  t.unread = (t.unread ?? []).filter((n) => !ids.includes(n.id));
}

/** L'état est toujours recalculé à partir du journal : même code en direct et à la reprise. */
export function apply(s: State, e: EventRecord): void {
  const d = e.data;
  const task = (): Task => {
    const t = s.tasks[d.taskId];
    if (!t) throw new Error(`Événement ${e.seq} : tâche inconnue`);
    return t;
  };
  const newTask = (id: string, contract: Contract, reason: string) => {
    s.tasks[id] = {
      id, state: "draft", reason, contracts: [contract],
      acceptedVersion: 0, evidence: [], comments: [], failures: 0, sessions: {},
    };
  };
  const exchange = () => {
    const x = s.exchanges.find((o) => o.id === d.exchangeId);
    if (!x) throw new Error(`Événement ${e.seq} : échange inconnu`);
    return x;
  };
  if (d.runId && s.runs[d.runId]) s.runs[d.runId]!.lastEventAt = e.time;

  switch (e.type) {
    case "project.opened": s.projectDir = d.projectDir; break;
    case "project.relocated": s.projectDir = d.projectDir; break;
    case "settings.mode": s.mode = d.mode; break;
    case "settings.pause": s.paused = d.paused; break;
    case "settings.cap": s.cap = d.cap; break;
    case "task.created":
      newTask(d.taskId, d.contract, d.reason);
      break;
    case "plan.proposed":
      for (const t of d.tasks) newTask(t.taskId, t.contract, d.reason);
      s.plans.push({ id: d.planId, request: d.request, summary: d.summary, taskIds: d.tasks.map((t: any) => t.taskId) });
      break;
    case "plan.edited":
      for (const t of d.tasks) s.tasks[t.taskId]!.contracts.push(t.contract);
      if (d.removed) { const p = s.plans.find((x) => x.id === d.planId)!; p.taskIds = p.taskIds.filter((t) => t !== d.removed); }
      break;
    case "plan.decided": s.plans.find((p) => p.id === d.planId)!.decided = d.decision; break;
    case "atlas.report": s.plans.find((p) => p.id === d.planId)!.report = { text: d.text, runs: d.runs, complete: d.complete }; break;
    case "contract.proposed": task().contracts.push(d.contract); break;
    case "contract.accepted": {
      const t = task(), old = t.contracts[t.acceptedVersion - 1]?.agent;
      if (d.routingContract) t.contracts.push(d.routingContract);
      const now = t.contracts[d.version - 1]!.agent;
      // Un nouvel agent ne reprend jamais la conversation du précédent.
      if (old && (old.name !== now.name || old.tool !== now.tool ||
          (old.automatic || now.automatic) && (old.automatic !== now.automatic || old.model !== now.model || old.effort !== now.effort))) delete t.sessions.work;
      if (t.acceptedVersion !== d.version) {
        t.failures = 0;
        delete t.correctionDemandee;
      }
      t.acceptedVersion = d.version;
      if (d.handover) t.handover!.status = "accepted";
      break;
    }
    case "launch.refused": task().lastRefusal = d.code; break;
    case "run.starting": {
      s.runs[d.runId] = {
        id: d.runId, taskId: d.taskId, role: d.role, agent: d.agent, contractVersion: d.contractVersion,
        protectionVerified: d.protectionVerified, ...(d.protectionDetail ? { protectionDetail: d.protectionDetail } : {}), startedAt: e.time, lastEventAt: e.time,
        ...(d.exchangeId ? { exchangeId: d.exchangeId } : {}),
      };
      // Une réponse à un collègue n'est pas le travail de la tâche.
      if (d.role === "reply") break;
      if (d.role === "plan") { s.atlasRun = d.runId; break; }
      const t = task();
      t.activeRun = d.runId;
      delete t.lastRefusal;
      if (d.role === "work" && t.unread?.length) s.runs[d.runId]!.notes = t.unread.map((n) => n.id);
      // X a relancé sans répondre à la proposition : elle est abandonnée.
      if (d.role === "work" && t.handover?.status === "proposed") delete t.handover;
      break;
    }
    case "run.spawned": s.runs[d.runId]!.pid = d.pid; break;
    case "run.ended": {
      s.runs[d.runId]!.ended = { outcome: d.outcome, workMs: d.workMs, workMsIsMinimum: d.workMsIsMinimum };
      if (s.runs[d.runId]!.role === "plan") { delete s.atlasRun; break; }
      if (s.runs[d.runId]!.role === "reply") break;
      const t = task();
      delete t.activeRun;
      // La consigne de départ contenait ces messages. Après une coupure, ils sont redonnés.
      if (d.outcome === "done") noteRead(t, s.runs[d.runId]!.notes ?? []);
      if (e.change?.to === "interrupted") t.failures++;
      if (d.handover) t.handover = { ...d.handover, id: d.runId };
      // Après une coupure, la note de passation sert encore.
      else if (s.runs[d.runId]!.role === "work" && ["done", "failed"].includes(d.outcome)) delete t.handover;
      break;
    }
    case "action.requested":
      s.actions[d.actionId] = {
        id: d.actionId, runId: d.runId, taskId: d.taskId, request: d.request,
        status: d.verdict === "deny" ? "denied" : "waiting", reason: d.reason,
      };
      break;
    case "action.answered": {
      const a = s.actions[d.actionId]!;
      a.reason = d.reason;
      if (!d.allow) a.status = "denied";
      break;
    }
    case "action.started": { const a = s.actions[d.actionId]!; a.status = "started"; a.before = d.before; break; }
    case "action.finished": s.actions[d.actionId]!.status = d.ok ? "done" : "failed"; break;
    case "action.reconciled": { const a = s.actions[d.actionId]!; a.status = d.status; a.reason = d.reason; break; }
    case "evidence.added": {
      const t = task();
      t.evidence.push({ ...d.evidence, at: e.time });
      if (d.evidence.kind === "review" && d.evidence.ok && t.activeRun && s.runs[t.activeRun]?.contested) t.reviewFrom = t.evidence.length;
      break;
    }
    case "check.started": task().checking = d.checkId; break;
    case "check.ended": delete task().checking; break;
    case "check.isolation": {
      const t = task();
      t.checkIsolation = {
        index: d.index, label: d.label, level: d.level, reason: d.reason, address: d.address, contractVersion: d.contractVersion,
        ...(d.interruptedAttempt ? { interruptedAttempt: d.interruptedAttempt } : {}),
      };
      if (d.level === "sonde") t.checking = d.checkId;
      if (d.level === "bloqué") delete t.checking;
      break;
    }
    case "result.approved": { const t = task(); t.approvedFingerprint = d.fingerprint; if (t.applied) t.applied.done = true; break; }
    case "result.rejected": { const t = task(); t.comments.push(d.comment); t.correctionDemandee = true; break; }
    case "settings.exchanges": s.exchangeCap = d.perTask; break;
    // Anciens journaux : l'accord est maintenant dans « contract.accepted ».
    case "handover.accepted": task().handover!.status = "accepted"; break;
    case "handover.refused": task().handover!.status = "refused"; break;
    case "exchange.opened":
      s.exchanges.push({
        id: d.exchangeId, taskId: d.taskId, runId: d.runId, kind: d.kind, from: e.actor.name, to: d.to, text: d.text,
        ...(d.position ? { position: d.position } : {}), turns: [], next: d.next,
      });
      break;
    case "exchange.allowed": { const x = exchange(); x.next = "colleague"; x.allowed = true; break; }
    case "exchange.held": exchange().next = "allow"; break;
    case "exchange.said": {
      const x = exchange();
      x.turns.push({ by: e.actor.name, text: d.text, ...(d.accord !== undefined ? { accord: d.accord } : {}) });
      x.next = d.next;
      break;
    }
    case "exchange.waiting": { const x = exchange(); x.next = "x"; x.reason = d.reason; break; }
    case "exchange.closed": {
      const x = exchange();
      x.next = "closed";
      x.outcome = d.outcome;
      if (d.winner) x.winner = d.winner;
      if (d.text) x.result = d.text;
      // Son refus est remis en cause : le vérificateur doit relire. Lui seul peut changer son avis.
      const t = task(), c = t.contracts[t.acceptedVersion - 1], run = s.runs[x.runId];
      if (x.kind !== "debate" || !["agreed", "conceded", "atlas", "x"].includes(d.outcome)) break;
      if (run?.role === "work" && x.to === c?.reviewer?.name && d.winner !== "colleague") t.reviewFrom = t.evidence.length;
      if (run?.role === "review" && x.to === c?.agent.name && d.winner !== "opener") run.contested = true;
      break;
    }
    case "task.note": (task().unread ??= []).push({ id: d.noteId, text: d.text }); break;
    case "note.read": noteRead(task(), [d.noteId]); break;
    case "usage.reported": s.tokens[d.runId] = d.tokens; break;
    case "quota.reported": s.quotas[d.tool] = d.quota; break;
    case "run.session": {
      const run = s.runs[d.runId]!;
      const { tool, model, effort, automatic } = run.agent;
      if (run.role === "plan") s.atlasSession = { id: d.session, tool, ...(automatic ? { automatic, model, effort } : {}) };
      else task().sessions[run.role] = d.session;
      break;
    }
    case "workspace.reset": { const t = task(); t.sessions = {}; delete t.applied; break; }
    case "apply.started": task().applied = { files: d.files }; break;
    case "apply.undone": task().undone = true; break;
    case "result.committed": task().commit = { id: d.commit, branch: d.branch }; break;
    // La copie n'est plus celle dont l'agent se souvient : il repart avec une consigne neuve.
    case "workspace.restored": task().sessions = {}; break;
    case "memory.proposed": s.memory.push(d.entry); break;
    case "memory.accepted": case "memory.refused": s.memory = s.memory.filter((m) => m.id !== d.id); break;
    // Gardés pour l'historique, sans effet sur l'état.
    case "engine.recovered": case "agent.message": case "agent.activity":
    case "chat.message": case "task.changed": case "apply.failed":
    case "task.due": case "task.due_signalled": case "cap.noticed": break;
    default: throw new Error(`Événement inconnu : ${e.type}`);
  }

  if (e.change) {
    const t = s.tasks[e.change.taskId]!;
    if (!canMove(t.state, e.change.to)) throw new Error(`Passage interdit : ${t.state} vers ${e.change.to}`);
    t.state = e.change.to;
    t.reason = e.change.reason;
    if (t.state === "failed") t.failures++;
  }
}
