import assert from "node:assert/strict";
import { test } from "node:test";
import { apply, emptyState } from "../src/state.ts";
import { dueSignalled, proposeDue, revisions, timeline } from "../src/timeline.ts";
import type { Contract, EventRecord } from "../src/types.ts";

const actor = { kind: "user", name: "X" } as const;
const today = new Date(2026, 11, 23, 12);
const contract = (objective: string, dependencies: string[] = []): Contract => ({
  objective, dependencies, scope: ["src"], rights: ["write"], criteria: [], proofs: [],
  agent: { name: "Agent", tool: "simulated" }, verification: "small", protection: "standard",
});
function replay(events: EventRecord[]) {
  const state = emptyState();
  for (const event of events) {
    // Le réducteur de la copie ne connaît pas encore les deux événements d'échéance.
    if (!["task.due", "task.due_signalled"].includes(event.type)) apply(state, event);
  }
  return state;
}
function journal(graph: Record<string, string[]>) {
  const events: EventRecord[] = [];
  const add = (type: string, data: EventRecord["data"], change?: EventRecord["change"]) => {
    const seq = events.length + 1;
    events.push({ type, data, change, seq, actor, time: new Date(seq * 1000).toISOString(), prev: "", sum: "" });
  };
  add("plan.proposed", { planId: "P1", request: "Travail", summary: "Mon plan",
    tasks: Object.entries(graph).map(([taskId, deps]) => ({ taskId, contract: contract(taskId, deps) })) });
  return { events, add, view: (now = today) => timeline(events, replay(events), now) };
}

test("plan simple, attente et tâches annulées comptées à part", () => {
  const j = journal({ A: [], B: ["A"], C: [] });
  const first = j.view().plans[0]!;
  assert.deepEqual(first.stages.map((s) => s.tasks.map((t) => t.id)), [["A", "C"], ["B"]]);
  assert.deepEqual(first.stages[1]!.tasks[0]!.waitsFor, ["A"]);
  j.add("task.changed", {}, { taskId: "C", to: "cancelled", reason: "Retirée du travail" });
  const state = replay(j.events);
  state.tasks.A!.state = "validated";
  const plan = timeline(j.events, state, today).plans[0]!;
  assert.deepEqual([plan.validated, plan.total, plan.cancelled], [1, 2, 1]);
  assert.deepEqual(plan.stages[1]!.tasks[0]!.waitsFor, []);
});

test("losange classé par la profondeur des dépendances", () => {
  const plan = journal({ D: ["B", "C"], B: ["A"], C: ["A"], A: [] }).view().plans[0]!;
  assert.deepEqual(plan.stages.map((s) => [s.step, s.tasks.map((t) => t.id)]),
    [[1, ["A"]], [2, ["B", "C"]], [3, ["D"]]]);
});

test("boucle, tâche en aval, dépendance absente et tâche indépendante", () => {
  const { stages } = journal({ A: ["B"], B: ["A"], C: ["A"], D: ["Z"], E: [] }).view().plans[0]!;
  assert.deepEqual(stages.map((s) => [s.step, s.tasks.map((t) => t.id)]),
    [[1, ["D", "E"]], [null, ["A", "B", "C"]]]);
  assert.match(stages[0]!.tasks[0]!.blocks[0]!, /absentes.*Z/);
  assert.match(stages[1]!.tasks[0]!.blocks[0]!, /fait partie.*boucle/);
  assert.match(stages[1]!.tasks[2]!.blocks[0]!, /mène à une boucle/);
});

test("modification, nouvelle version et retrait restent consultables", () => {
  const j = journal({ A: [], B: ["A"] });
  j.add("plan.edited", { planId: "P1", tasks: [{ taskId: "A", contract: contract("Révisée") }] });
  j.add("plan.edited", { planId: "P1", tasks: [], removed: "A" });
  const [initial, edit, removal] = revisions(j.events, "P1");
  assert.equal(initial!.before, null);
  assert.equal(initial!.after!.tasks[0]!.contracts[0]!.objective, "A");
  assert.deepEqual(edit!.actor, actor);
  assert.equal(edit!.time, j.events[1]!.time);
  assert.equal(edit!.after!.tasks[0]!.contracts[1]!.objective, "Révisée");
  assert.equal(removal!.before!.tasks.length, 2);
  assert.deepEqual(removal!.after!.tasks.map((t) => t.id), ["B"]);
  assert.match(j.view().plans[0]!.stages[0]!.tasks[0]!.blocks[0]!, /absentes.*A/);
});

test("mêmes fichiers : le blocage du suivi est visible", () => {
  const j = journal({ A: [], B: [] });
  const state = replay(j.events);
  state.tasks.B!.acceptedVersion = 1;
  state.tasks.A!.activeRun = "R1";
  assert.deepEqual(timeline(j.events, state, today).plans[0]!.stages[0]!.tasks[1]!.blocks,
    ["Attend A, qui touche aux mêmes fichiers."]);
});

test("échéance signalée une fois après réouverture, puis date changée ou effacée", () => {
  const j = journal({ A: [] });
  let due = proposeDue("A", "2026-12-22");
  j.add(due.type, due.data);
  const [signal] = j.view().dueSignals;
  assert.ok(signal);
  assert.equal(dueSignalled(j.events, signal.data), false);
  j.add(signal.type, signal.data);
  j.add(due.type, due.data);
  const reopened: EventRecord[] = JSON.parse(JSON.stringify(j.events));
  assert.equal(dueSignalled(reopened, signal.data), true);
  assert.deepEqual(timeline(reopened, replay(reopened), today).dueSignals, []);
  due = proposeDue("A", "2026-12-21");
  j.add(due.type, due.data);
  assert.equal(j.view().dueSignals[0]!.data.date, "2026-12-21");
  due = proposeDue("A", null);
  j.add(due.type, due.data);
  assert.equal(j.view().plans[0]!.stages[0]!.tasks[0]!.due, null);
  assert.deepEqual(j.view().dueSignals, []);
});

test("minuit local et dates calendaires valides", () => {
  const previous = process.env.TZ;
  try {
    process.env.TZ = "America/Toronto";
    const j = journal({ A: [] });
    const due = proposeDue("A", "2026-12-22");
    j.add(due.type, due.data);
    assert.deepEqual(j.view(new Date("2026-12-23T04:59:59Z")).dueSignals, []);
    assert.equal(j.view(new Date("2026-12-23T05:00:00Z")).dueSignals.length, 1);
    assert.throws(() => proposeDue("A", "2026-02-29"), /date valide/);
    assert.throws(() => proposeDue("A", "2026-2-03"), /date valide/);
    assert.equal(proposeDue("A", "2028-02-29").data.date, "2028-02-29");
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});

test("plan vide, aucun plan et historique inconnu", () => {
  const plan = journal({}).view().plans[0]!;
  assert.deepEqual(plan.stages, []);
  assert.deepEqual([plan.validated, plan.total, plan.cancelled], [0, 0, 0]);
  assert.deepEqual(timeline([], emptyState(), today), { plans: [], dueSignals: [] });
  assert.deepEqual(revisions([], "P1"), []);
});
