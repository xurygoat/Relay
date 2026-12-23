import { heldBy } from "./follow.ts";
import { STATES } from "./texts.ts";
import { Refused } from "./types.ts";
import type { Contract, EventRecord, State } from "./types.ts";

type DueSignal = { taskId: string; date: string; dueSeq: number };

export function proposeDue(taskId: string, date: string | null) {
  if (date !== null && (typeof date !== "string" || !/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(date)
    || date.length !== 10 || !Number.isFinite(Date.parse(date))
    || new Date(date).toISOString().slice(0, 10) !== date)) {
    throw new Refused("incomplete", "Choisissez une date valide au format AAAA-MM-JJ.");
  }
  return { type: "task.due" as const, data: { taskId, date } };
}

export function dueSignalled(events: readonly EventRecord[], due: DueSignal): boolean {
  return events.some(({ type, data }) => type === "task.due_signalled"
    && data.taskId === due.taskId && data.date === due.date && data.dueSeq === due.dueSeq);
}

export function timeline(events: readonly EventRecord[], state: State, now: Date) {
  const today = [String(now.getFullYear()).padStart(4, "0"),
    String(now.getMonth() + 1).padStart(2, "0"), String(now.getDate()).padStart(2, "0")].join("-");
  const dates = new Map<string, DueSignal>();
  const removed = new Set<string>();
  for (const { type, seq, data } of events) {
    if (type === "plan.edited" && data.removed) removed.add(data.removed);
    if (type !== "task.due") continue;
    if (data.date === null) dates.delete(data.taskId);
    else if (dates.get(data.taskId)?.date !== data.date) {
      dates.set(data.taskId, { taskId: data.taskId, date: data.date, dueSeq: seq });
    }
  }

  const graph = new Map(Object.values(state.tasks).filter((t) => !removed.has(t.id)).map((t) => {
    const contract = t.contracts[(t.acceptedVersion || t.contracts.length) - 1]!;
    return [t.id, [...new Set(contract.dependencies)]] as const;
  }));
  const steps = new Map<string, number>();
  const waiting = new Map<string, number>();
  const followers = new Map<string, string[]>();
  const ready: string[] = [];
  for (const [id, deps] of graph) {
    waiting.set(id, deps.filter((dep) => graph.has(dep)).length);
    if (!waiting.get(id)) ready.push(id);
    for (const dep of deps) {
      if (!followers.has(dep)) followers.set(dep, []);
      followers.get(dep)!.push(id);
    }
  }
  for (const id of ready) {
    const step = Math.max(0, ...graph.get(id)!.map((dep) => steps.get(dep) ?? 0)) + 1;
    steps.set(id, step);
    for (const next of followers.get(id) ?? []) {
      const left = waiting.get(next)! - 1;
      waiting.set(next, left);
      if (!left) ready.push(next);
    }
  }

  const inCycle = (id: string) => {
    const seen = new Set<string>();
    const pending = [...graph.get(id)!];
    while (pending.length) {
      const dep = pending.pop()!;
      if (dep === id) return true;
      if (seen.has(dep) || steps.has(dep)) continue;
      seen.add(dep);
      for (const next of graph.get(dep) ?? []) pending.push(next);
    }
    return false;
  };

  const dueSignals: { type: "task.due_signalled"; data: DueSignal }[] = [];
  const launching = new Set<string>();
  const plans = state.plans.map((plan) => {
    const tasks = plan.taskIds.map((id) => {
      const task = Object.hasOwn(state.tasks, id) ? state.tasks[id] : undefined;
      const contract = task?.contracts[(task.acceptedVersion || task.contracts.length) - 1];
      const dependencies = graph.get(id) ?? [];
      const missing = dependencies.filter((dep) => !graph.has(dep));
      const step = steps.get(id) ?? null;
      const waitsFor = dependencies.filter((dep) => graph.has(dep) && state.tasks[dep]!.state !== "validated");
      const due = dates.get(id);
      const finished = task?.state === "validated" || task?.state === "cancelled";
      if (due && task && !finished && due.date < today && !dueSignalled(events, due)) {
        dueSignals.push({ type: "task.due_signalled", data: due });
      }
      const held = task && !finished && task.acceptedVersion && !task.activeRun
        ? heldBy(state, task, launching) : undefined;
      const blocks: string[] = [];
      if (!task) blocks.push("Tâche absente du journal.");
      if (missing.length) blocks.push(`Dépendances absentes du plan de travail : ${missing.join(", ")}.`);
      if (task && step === null) blocks.push(inCycle(id)
        ? "Cette tâche fait partie d'une boucle de dépendances."
        : "Une dépendance mène à une boucle.");
      if (held) blocks.push(`Attend ${held}, qui touche aux mêmes fichiers.`);
      return { id, step, objective: contract?.objective ?? null, state: task?.state ?? null,
        stateLabel: task ? STATES[task.state] : null, reason: task?.reason || null, dependencies, waitsFor,
        blocks, due: due?.date ?? null };
    });
    const groups = new Map<number | null, typeof tasks>();
    for (const task of tasks) {
      if (!groups.has(task.step)) groups.set(task.step, []);
      groups.get(task.step)!.push(task);
    }
    const stages = [...groups].sort(([a], [b]) => (a ?? Infinity) - (b ?? Infinity))
      .map(([step, tasks]) => ({ step, tasks }));
    const cancelled = tasks.filter((t) => t.state === "cancelled").length;
    return { id: plan.id, summary: plan.summary, stages, cancelled, total: tasks.length - cancelled,
      validated: tasks.filter((t) => t.state === "validated").length, revisions: revisions(events, plan.id) };
  });
  return { plans, dueSignals };
}

export function revisions(events: readonly EventRecord[], planId: string) {
  const tasks = new Map<string, { contracts: Contract[]; acceptedVersion: number; due: string | null }>();
  let plan: { request: string; summary: string; decision: string | null } | null = null;
  const snapshot = () => plan && structuredClone({
    ...plan, tasks: [...tasks].map(([id, task]) => ({ id, ...task })),
  });
  type Snapshot = ReturnType<typeof snapshot>;
  const history: (Pick<EventRecord, "seq" | "type" | "actor" | "time"> &
    { before: Snapshot; after: Snapshot })[] = [];
  for (const { type, data, actor, time, seq } of events) {
    const task = tasks.get(data.taskId);
    if (type === "plan.proposed" && data.planId === planId) {
      plan = { request: data.request, summary: data.summary, decision: null };
      for (const t of data.tasks) tasks.set(t.taskId, { contracts: [t.contract], acceptedVersion: 0, due: null });
    } else if (type === "plan.edited" && data.planId === planId && plan) {
      for (const t of data.tasks) tasks.get(t.taskId)?.contracts.push(t.contract);
      if (data.removed) tasks.delete(data.removed);
    } else if (type === "plan.decided" && data.planId === planId && plan) {
      plan.decision = data.decision;
    } else if (task && type === "contract.proposed") task.contracts.push(data.contract);
    else if (task && type === "contract.accepted") task.acceptedVersion = data.version;
    else if (task && type === "task.due") task.due = data.date;
    else continue;
    history.push({ seq, type, actor: { ...actor }, time, before: history.at(-1)?.after ?? null, after: snapshot() });
  }
  return history;
}
