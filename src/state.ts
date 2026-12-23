import type { EventRecord, State, Task } from "./types.ts";
import { canMove } from "./states.ts";

export const emptyState = (): State => ({
  projectDir: "", mode: "manual", paused: false, cap: { launches: 20, workMs: 60 * 60_000 },
  tasks: {}, runs: {}, actions: {}, tokens: {},
});

/** L'état est toujours recalculé à partir du journal : même code en direct et à la reprise. */
export function apply(s: State, e: EventRecord): void {
  const d = e.data;
  const task = (): Task => {
    const t = s.tasks[d.taskId];
    if (!t) throw new Error(`Événement ${e.seq} : tâche inconnue`);
    return t;
  };
  if (d.runId && s.runs[d.runId]) s.runs[d.runId]!.lastEventAt = e.time;

  switch (e.type) {
    case "project.opened": s.projectDir = d.projectDir; break;
    case "settings.mode": s.mode = d.mode; break;
    case "settings.pause": s.paused = d.paused; break;
    case "settings.cap": s.cap = d.cap; break;
    case "task.created":
      s.tasks[d.taskId] = {
        id: d.taskId, state: "draft", reason: d.reason, contracts: [d.contract],
        acceptedVersion: 0, evidence: [], comments: [], failures: 0,
      };
      break;
    case "contract.proposed": task().contracts.push(d.contract); break;
    case "contract.accepted": { const t = task(); t.acceptedVersion = d.version; t.failures = 0; break; }
    case "launch.refused": task().lastRefusal = d.code; break;
    case "run.starting": {
      const t = task();
      s.runs[d.runId] = {
        id: d.runId, taskId: d.taskId, role: d.role, agent: d.agent, contractVersion: d.contractVersion,
        protectionVerified: d.protectionVerified, startedAt: e.time, lastEventAt: e.time,
      };
      t.activeRun = d.runId;
      delete t.lastRefusal;
      break;
    }
    case "run.spawned": s.runs[d.runId]!.pid = d.pid; break;
    case "run.ended": {
      const t = task();
      s.runs[d.runId]!.ended = { outcome: d.outcome, workMs: d.workMs, workMsIsMinimum: d.workMsIsMinimum };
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
    case "evidence.added": task().evidence.push(d.evidence); break;
    case "result.approved": task().approvedFingerprint = d.fingerprint; break;
    case "result.rejected": { const t = task(); t.comments.push(d.comment); t.failures = 0; break; }
    case "usage.reported": s.tokens[d.runId] = d.tokens; break;
    // Gardés pour l'historique, sans effet sur l'état.
    case "engine.recovered": case "agent.message": case "task.changed": break;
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
