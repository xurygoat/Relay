
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { capStatus, ComputerSampler, groupComputer, measures } from "../src/measures.ts";
import type { ComputerSample, ProcessRoots } from "../src/measures.ts";
import { emptyState } from "../src/state.ts";
import type { Role, State } from "../src/types.ts";

function ended(state: State, id: string, startedAt: string, role: Role = "work", tool = "codex", minimum = false) {
  state.runs[id] = {
    id, startedAt, role, lastEventAt: startedAt, taskId: role === "plan" ? "" : "T1",
    agent: { tool, name: tool }, contractVersion: 1, protectionVerified: false,
    ended: { outcome: "done", workMs: 1_000, workMsIsMinimum: minimum },
  };
}

test("les mesures du jour changent à minuit local et ignorent les lancements futurs", () => {
  const state = emptyState();
  ended(state, "hier", "2026-12-21T23:59:59");
  ended(state, "minuit", "2026-12-22T00:00:00");
  ended(state, "futur", "2026-12-22T00:00:01");
  delete state.runs.hier!.ended;
  const live = { workMsByRun: new Map([["hier", 10_000]]) };
  assert.equal(measures(state, new Date("2026-12-21T23:59:59"), live).usage.workMs, 10_000);
  const apres = measures(state, new Date("2026-12-22T00:00:00"), live);
  assert.equal(apres.usage.launches, 1);
  assert.equal(apres.usage.workMs, 1_000);
  assert.equal(apres.dayStartedAt, new Date("2026-12-22T00:00:00").toISOString());
});

test("le changement d’heure conserve les deux occurrences d’une heure locale", () => {
  const ancienneZone = process.env.TZ;
  process.env.TZ = "America/Toronto";
  try {
    const state = emptyState();
    ended(state, "veille", "2026-11-01T03:59:59Z");
    ended(state, "premier", "2026-11-01T05:30:00Z");
    ended(state, "second", "2026-11-01T06:30:00Z");
    const relevé = measures(state, new Date("2026-11-01T06:31:00Z"));
    assert.equal(relevé.usage.launches, 2);
    assert.equal(relevé.dayStartedAt, "2026-11-01T04:00:00.000Z");
    assert.equal(measures(state, new Date("2026-11-02T04:59:59Z")).usage.launches, 2);
    assert.equal(measures(state, new Date("2026-11-02T05:00:00Z")).usage.launches, 0);
  } finally {
    if (ancienneZone === undefined) delete process.env.TZ;
    else process.env.TZ = ancienneZone;
  }
});

test("Atlas reste à part tandis que le plafond couvre tous les rôles", () => {
  const state = emptyState();
  const debut = "2026-12-22T10:00:00";
  ended(state, "atlas", debut, "plan", "codex", true);
  ended(state, "travail", debut);
  ended(state, "verification", debut, "review", "claude");
  ended(state, "actif", debut, "review", "claude");
  delete state.runs.actif!.ended;
  state.tokens.atlas = { input: 20, output: 6, cacheRead: 100, cacheWrite: 0 };
  state.tokens.travail = { input: 10, output: 3, cacheRead: 50, cacheWrite: 1 };
  state.tokens.verification = { input: 0, output: 5, cacheRead: 0, cacheWrite: 0 };
  state.cap = { launches: 4, workMs: 10_000 };
  const data = measures(state, new Date(debut), { workMsByRun: new Map([["actif", 200]]) });
  assert.deepEqual(data.atlas, { launches: 1, workMs: 1_000, workMsIsMinimum: true });
  assert.deepEqual(data.tasks, { launches: 3, workMs: 2_200, workMsIsMinimum: false });
  assert.deepEqual(data.usage, { launches: 4, workMs: 3_200, workMsIsMinimum: true });
  assert.equal(data.cap.status, "reached");
  assert.deepEqual(data.tokens.map((g) => [g.tool, g.role, g.categories[0]?.value, g.categories[0]?.reports]), [
    ["codex", "plan", 20, 1],
    ["codex", "work", 10, 1],
    ["claude", "review", 0, 1],
  ]);
  assert.equal(data.money, null);
});

test("la réponse d’un collègue est mesurée avec les agents, par outil et par modèle", () => {
  const state = emptyState();
  const at = "2026-12-22T10:00:00";
  ended(state, "atlas", at, "plan");
  ended(state, "collegue", at, "reply");
  state.runs.collegue!.agent.model = "faux-b";
  state.tokens.collegue = { input: 12, output: 3, cacheRead: 0, cacheWrite: 0 };
  const data = measures(state, new Date(at));
  assert.deepEqual(data.tasks, { launches: 1, workMs: 1_000, workMsIsMinimum: false });
  assert.deepEqual(data.project.tasks, data.tasks);
  for (const [outil] of [data.dayByTool, data.project.byTool]) {
    assert.equal(outil!.atlas.launches, 1);
    assert.equal(outil!.tasks.launches, 1);
    assert.deepEqual(outil!.models.find((m) => m.model === "faux-b")?.tasks.categories[0],
      { key: "input", value: 12, reports: 1 });
  }
  assert.ok(data.tokens.some((g) => g.role === "reply" && g.launches === 1));
});

test("des tokens ou un temps en cours absents restent non disponibles", () => {
  const state = emptyState();
  const debut = "2026-12-22T10:00:00";
  ended(state, "actif", debut);
  delete state.runs.actif!.ended;
  const data = measures(state, new Date(debut));
  assert.equal(data.usage.workMs, null);
  assert.equal(data.usage.workMsIsMinimum, true);
  assert.deepEqual(data.tokens[0]?.categories.map((c) => c.value), [null, null, null, null]);
  assert.deepEqual(data.quotas, [{ tool: "codex", at: null, ageMs: null, windows: [] }]);
  assert.equal(measures(state, new Date(debut), { workMsByRun: new Map([["actif", 0]]) }).usage.workMs, 0);
});

test("Atlas seul en cours est attribué au jour local de son lancement", () => {
  const state = emptyState();
  const debut = "2026-12-21T23:59:59";
  ended(state, "atlas", debut, "plan");
  delete state.runs.atlas!.ended;
  state.runs.atlas!.agent.model = "modèle A";
  const live = { workMsByRun: new Map([["atlas", 2_000]]) };
  const avant = measures(state, new Date(debut), live);
  assert.equal(avant.dayByTool[0]?.atlas.launches, 1);
  assert.equal(avant.dayByTool[0]?.tasks.launches, 0);
  const apres = measures(state, new Date("2026-12-22T00:00:01"), live);
  assert.equal(apres.atlas.launches, 0);
  assert.deepEqual(apres.dayByTool, []);
  assert.deepEqual(apres.project.atlas, { launches: 1, workMs: 2_000, workMsIsMinimum: false });
  assert.equal(apres.project.tasks.launches, 0);
  const modele = apres.project.byTool[0]?.models[0];
  assert.equal(modele?.model, "modèle A");
  assert.equal(modele?.atlas.workMs, 2_000);
  assert.deepEqual(modele?.atlas.categories.map((c) => c.value), [null, null, null, null]);
});

test("un ancien lancement sans rôle reste compté avec les agents", () => {
  const state = emptyState();
  const debut = "2026-12-22T10:00:00";
  ended(state, "ancien", debut);
  Reflect.deleteProperty(state.runs.ancien!, "role");
  state.tokens.ancien = { input: 0, output: 3, cacheRead: 0, cacheWrite: 0 };
  const data = measures(state, new Date(debut));
  assert.equal(data.project.atlas.launches, 0);
  assert.equal(data.project.tasks.launches, 1);
  assert.equal(data.dayByTool[0]?.tasks.categories[0]?.value, 0);
  assert.equal(data.dayByTool[0]?.models[0]?.model, null);
  assert.equal(data.project.byTool[0]?.models[0]?.tasks.categories[1]?.value, 3);
});

test("les relevés partiels restent séparés par rôle d’usage, outil et modèle", () => {
  const state = emptyState();
  const debut = "2026-12-22T10:00:00";
  ended(state, "atlas", debut, "plan");
  ended(state, "travail", debut);
  ended(state, "actif", debut, "review");
  ended(state, "sansModele", debut);
  ended(state, "claude", debut, "review", "claude");
  ended(state, "futur", "2026-12-22T10:00:01", "plan", "claude");
  for (const id of ["atlas", "travail", "actif", "claude"]) state.runs[id]!.agent.model = "commun";
  delete state.runs.actif!.ended;
  state.tokens.atlas = { input: 30, output: 2, cacheRead: 0, cacheWrite: 0 };
  state.tokens.travail = { input: 10, output: 3, cacheRead: 12, cacheWrite: 0 };
  Reflect.deleteProperty(state.tokens.travail, "output");
  state.tokens.actif = { input: 5, output: 4, cacheRead: 0, cacheWrite: 0 };
  state.tokens.claude = { input: 100, output: 60, cacheRead: 0, cacheWrite: 0 };
  const data = measures(state, new Date(debut));
  assert.deepEqual(data.dayByTool, data.project.byTool);
  const [codex, claude] = data.dayByTool;
  assert.equal(codex?.tool, "codex");
  assert.equal(claude?.tool, "claude");
  assert.equal(claude?.atlas.launches, 0);
  assert.equal(claude?.models[0]?.tasks.categories[0]?.value, 100);
  assert.equal(codex?.atlas.categories[0]?.value, 30);
  assert.equal(codex?.tasks.launches, 3);
  assert.equal(codex?.tasks.workMs, 2_000);
  assert.equal(codex?.tasks.workMsIsMinimum, true);
  assert.deepEqual(codex?.tasks.categories.slice(0, 2), [
    { key: "input", value: 15, reports: 2 },
    { key: "output", value: 4, reports: 1 },
  ]);
  const [commun, inconnu] = codex!.models;
  assert.equal(commun?.model, "commun");
  assert.equal(commun?.tasks.launches, 2);
  assert.deepEqual(commun?.tasks.categories[1], { key: "output", value: 4, reports: 1 });
  assert.equal(inconnu?.model, null);
  assert.equal(inconnu?.tasks.launches, 1);
  assert.equal(inconnu?.tasks.categories[0]?.value, null);
});

test("chaque fenêtre de quota expire à son heure de remise à zéro", () => {
  const state = emptyState();
  const reset = "2026-12-22T14:00:00Z";
  state.quotas.codex = { at: "2026-12-22T13:00:00Z", windows: [
    { name: "5 heures", usedPercent: 70, resetsAt: reset },
    { name: "semaine", usedPercent: 0, resetsAt: "2026-12-25T14:00:00Z" },
    { name: "date invalide", usedPercent: 40, resetsAt: "inconnue" },
  ] };
  assert.equal(measures(state, new Date(Date.parse(reset) - 1)).quotas[0]?.windows[0]?.usedPercent, 70);
  const quota = measures(state, new Date(reset)).quotas[0];
  assert.equal(quota?.ageMs, 3_600_000);
  assert.equal(quota?.at, state.quotas.codex.at);
  assert.deepEqual(quota?.windows.map((w) => [w.usedPercent, w.resetsAt]), [
    [null, reset], [0, "2026-12-25T14:00:00Z"], [null, null],
  ]);
});

test("les deux limites déclenchent les mêmes seuils exacts", () => {
  const cap = { launches: 10, workMs: 100 };
  assert.equal(capStatus({ launches: 7, workMs: 79 }, cap).status, "normal");
  assert.equal(capStatus({ launches: 8, workMs: 0 }, cap).status, "near");
  assert.equal(capStatus({ launches: 0, workMs: 80 }, cap).status, "near");
  assert.equal(capStatus({ launches: 9, workMs: 99 }, cap).status, "near");
  assert.equal(capStatus({ launches: 10, workMs: 0 }, cap).status, "reached");
  assert.equal(capStatus({ launches: 0, workMs: 100 }, cap).status, "reached");
  assert.equal(capStatus({ launches: 0, workMs: null }, { ...cap, workMs: 0 }).status, "reached");
  assert.equal(capStatus({ launches: 20, workMs: 0 }, cap).progress.launches, 1);
});

const roots: ProcessRoots = {
  relay: [{ pid: 1, createdFrom: 10, createdThrough: 10 }],
  agents: [{ pid: 2, createdFrom: 15, createdThrough: 20 }, { pid: 7, createdFrom: 10, createdThrough: 20 }],
  other: [{ pid: 4, createdFrom: 40, createdThrough: 40 }],
};
const row = (pid: number, parentPid: number, createdAt: number, workingSetBytes: number) =>
  ({ pid, parentPid, createdAt, workingSetBytes, cpuMs: 0 });
const previous: ComputerSample = {
  at: "2026-12-22T14:00:00Z", tickMs: 10_000, logicalProcessors: 2,
  memoryBytes: 1_000, totalMemoryBytes: 2_000, cpuPercent: 60, processes: [
    row(1, 0, 10, 10), row(2, 1, 20, 20), row(3, 2, 30, 30), row(4, 2, 40, 40), row(5, 4, 50, 50),
    row(7, 0, 15, 70), row(8, 7, 25, 80), row(9, 2, 35, 90),
  ],
};
const sample: ComputerSample = {
  ...previous, at: "2026-12-22T14:00:05Z", tickMs: 15_000,
  processes: previous.processes!.map((p) => ({
    ...p, createdAt: p.pid === 7 ? 60 : p.pid === 9 ? 70 : p.createdAt, cpuMs: 100,
  })),
};

test("les racines imbriquées sont distinctes et les PID réutilisés sont reconnus", () => {
  const data = groupComputer(sample, previous, roots);
  assert.deepEqual(data.pc, { memoryBytes: 1_000, totalMemoryBytes: 2_000, cpuPercent: 60 });
  assert.deepEqual(data.relay, { memoryBytes: 10, cpuPercent: 1 });
  assert.deepEqual(data.agents, { memoryBytes: 140, cpuPercent: null });
  assert.deepEqual(data.other, { memoryBytes: 90, cpuPercent: 2 });
  assert.equal(groupComputer(sample, null, roots).relay.cpuPercent, null);
  assert.equal(groupComputer({ ...sample, processes: null }, previous, roots).relay.memoryBytes, null);
});

test("une aide PowerShell absente laisse les mesures Windows indisponibles", async () => {
  const absent = fileURLToPath(new URL("./aide-mesures-absente.exe", import.meta.url));
  const sampler = new ComputerSampler([absent, []]);
  try {
    assert.equal(await sampler.sample(roots), null);
    const data = measures(emptyState(), new Date(), { computer: await sampler.sample(roots) });
    assert.equal(data.computer, null);
  } finally {
    sampler.close();
  }
});
