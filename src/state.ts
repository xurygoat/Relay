import type { Contract, EventRecord, State, Task } from "./types.ts";
import { canMove } from "./states.ts";

export const emptyState = (): State => ({
  projectDir: "", mode: "manual", paused: false, cap: { launches: 30, workMs: 2 * 60 * 60_000 },
  tasks: {}, runs: {}, actions: {}, tokens: {}, quotas: {}, plans: [], memory: [],
});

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
    case "contract.accepted": { const t = task(); t.acceptedVersion = d.version; t.failures = 0; break; }
    case "launch.refused": task().lastRefusal = d.code; break;
    case "run.starting": {
      s.runs[d.runId] = {
        id: d.runId, taskId: d.taskId, role: d.role, agent: d.agent, contractVersion: d.contractVersion,
        protectionVerified: d.protectionVerified, startedAt: e.time, lastEventAt: e.time,
      };
      if (d.role === "plan") { s.atlasRun = d.runId; break; }
      const t = task();
      t.activeRun = d.runId;
      delete t.lastRefusal;
      break;
    }
    case "run.spawned": s.runs[d.runId]!.pid = d.pid; break;
    case "run.ended": {
      s.runs[d.runId]!.ended = { outcome: d.outcome, workMs: d.workMs, workMsIsMinimum: d.workMsIsMinimum };
      if (s.runs[d.runId]!.role === "plan") { delete s.atlasRun; break; }
      const t = task();
      delete t.activeRun;
      if (d.outcome === "lost") t.failures++;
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
    case "evidence.added": task().evidence.push({ ...d.evidence, at: e.time }); break;
    case "check.started": task().checking = d.checkId; break;
    case "check.ended": delete task().checking; break;
    case "result.approved": { const t = task(); t.approvedFingerprint = d.fingerprint; if (t.applied) t.applied.done = true; break; }
    case "result.rejected": { const t = task(); t.comments.push(d.comment); t.failures = 0; break; }
    case "usage.reported": s.tokens[d.runId] = d.tokens; break;
    case "quota.reported": s.quotas[d.tool] = d.quota; break;
    case "run.session":
      if (s.runs[d.runId]!.role === "plan") s.atlasSession = { id: d.session, tool: s.runs[d.runId]!.agent.tool };
      else task().sessions[s.runs[d.runId]!.role] = d.session;
      break;
    case "workspace.reset": { const t = task(); t.sessions = {}; delete t.applied; break; }
    case "apply.started": task().applied = { files: d.files }; break;
    case "apply.undone": task().undone = true; break;
    // La copie n'est plus celle dont l'agent se souvient : il repart avec une consigne neuve.
    case "workspace.restored": task().sessions = {}; break;
    case "memory.proposed": s.memory.push(d.entry); break;
    case "memory.accepted": case "memory.refused": s.memory = s.memory.filter((m) => m.id !== d.id); break;
    // Gardés pour l'historique, sans effet sur l'état.
    case "engine.recovered": case "agent.message": case "agent.activity":
    case "chat.message": case "task.changed": case "apply.failed":
    case "task.due": case "task.due_signalled": break;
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
