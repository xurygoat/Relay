
import { spawn } from "node:child_process";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { performance } from "node:perf_hooks";
import { createInterface } from "node:readline";
import { helperCommand } from "./aide.ts";
import type { Role, Run, State, Tokens } from "./types.ts";

const tokenKeys = ["input", "output", "cacheRead", "cacheWrite"] as const;
const isMeasure = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;

export function capStatus(usage: { launches: number; workMs: number | null }, cap: State["cap"]) {
  const ratio = (value: number, limit: number) => (limit === 0 ? 1 : value / limit);
  const launches = ratio(usage.launches, cap.launches);
  const work = ratio(usage.workMs ?? 0, cap.workMs);
  const highest = Math.max(launches, work);
  const status = highest >= 1 ? "reached" : highest >= 0.8 ? "near" : "normal";
  const text = {
    reached: "Plafond local atteint. Les nouveaux lancements sont bloqués. Le travail en cours peut finir.",
    near: "Plafond local bientôt atteint.",
    normal: "Plafond local disponible.",
  }[status];
  return { status, text, progress: { launches: Math.min(1, launches), work: Math.min(1, work) } };
}

interface LiveMeasures {
  workMsByRun?: ReadonlyMap<string, number>;
  computer?: ComputerMeasures | null;
}

function workTotal(values: { workMs?: number; minimum: boolean }[]) {
  const known = values.flatMap(({ workMs }) => isMeasure(workMs) ? [workMs] : []);
  return {
    launches: values.length,
    workMs: values.length > 0 && known.length === 0 ? null : Math.round(known.reduce((a, b) => a + b, 0)),
    workMsIsMinimum: known.length < values.length || values.some(({ minimum }) => minimum),
  };
}

function tokenTotals(reports: (Tokens | undefined)[]) {
  return tokenKeys.map((key) => {
    const known = reports.map((report) => report?.[key]).filter(isMeasure);
    return { key, value: known.length ? known.reduce((a, b) => a + b, 0) : null, reports: known.length };
  });
}

export function measures(state: State, now: Date, live: LiveMeasures = {}) {
  const at = now.toISOString();
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  const atlas: { workMs?: number; minimum: boolean }[] = [];
  const tasks: typeof atlas = [];
  const byTool = new Map<string, Map<Role, (Tokens | undefined)[]>>();
  const tools = new Set([...Object.keys(state.quotas), ...Object.values(state.runs).map((run) => run.agent.tool)]);
  const projectRuns = Object.values(state.runs).filter((run) => Date.parse(run.startedAt) <= now.getTime());
  const dayRuns = projectRuns.filter((run) => Date.parse(run.startedAt) >= day.getTime());
  const report = (run: Run) => Object.hasOwn(state.tokens, run.id) ? state.tokens[run.id] : undefined;
  const work = (run: Run) => ({
    workMs: run.ended ? run.ended.workMs : live.workMsByRun?.get(run.id),
    minimum: run.ended?.workMsIsMinimum ?? false,
  });
  const summarize = (runs: Run[]) => ({
    ...workTotal(runs.map(work)),
    categories: tokenTotals(runs.map(report)),
  });
  const split = (runs: Run[]) => ({
    atlas: summarize(runs.filter((run) => run.role === "plan")),
    tasks: summarize(runs.filter((run) => run.role !== "plan")),
  });
  const breakdown = (runs: Run[]) => {
    const grouped = new Map<string, Run[]>();
    for (const run of runs) {
      let group = grouped.get(run.agent.tool);
      if (!group) grouped.set(run.agent.tool, group = []);
      group.push(run);
    }
    return [...grouped].map(([tool, group]) => {
      const models = new Map<string | null, Run[]>();
      for (const run of group) {
        const model = run.agent.model || null;
        let modelRuns = models.get(model);
        if (!modelRuns) models.set(model, modelRuns = []);
        modelRuns.push(run);
      }
      return {
        tool, ...split(group),
        models: [...models].map(([model, modelRuns]) => ({ model, ...split(modelRuns) })),
      };
    });
  };

  for (const run of dayRuns) {
    const group = run.role === "plan" ? atlas : tasks;
    group.push(work(run));
    let roles = byTool.get(run.agent.tool);
    if (!roles) byTool.set(run.agent.tool, roles = new Map());
    let reports = roles.get(run.role);
    if (!reports) roles.set(run.role, reports = []);
    reports.push(report(run));
  }

  const tokens = [...byTool].flatMap(([tool, roles]) => [...roles].map(([role, reports]) => ({
    tool, role, launches: reports.length,
    categories: tokenTotals(reports),
  })));
  const quotas = [...tools].map((tool) => {
    const quota = Object.hasOwn(state.quotas, tool) ? state.quotas[tool] : undefined;
    const reportedAt = Date.parse(quota?.at ?? "");
    const ageMs = reportedAt <= now.getTime() ? now.getTime() - reportedAt : null;
    return {
      tool, at: ageMs === null ? null : quota!.at, ageMs,
      windows: (quota?.windows ?? []).map((window) => {
        const reset = Date.parse(window.resetsAt);
        return {
          name: window.name,
          resetsAt: Number.isFinite(reset) ? window.resetsAt : null,
          usedPercent: ageMs !== null && reset > now.getTime() &&
            isMeasure(window.usedPercent) && window.usedPercent <= 100 ? window.usedPercent : null,
        };
      }),
    };
  });
  const usage = workTotal([...tasks, ...atlas]);
  return {
    at, dayStartedAt: day.toISOString(), usage, tasks: workTotal(tasks), atlas: workTotal(atlas),
    dayByTool: breakdown(dayRuns),
    project: {
      atlas: workTotal(projectRuns.filter((run) => run.role === "plan").map(work)),
      tasks: workTotal(projectRuns.filter((run) => run.role !== "plan").map(work)),
      byTool: breakdown(projectRuns),
    },
    cap: { ...state.cap, ...capStatus(usage, state.cap) },
    tokens, money: null, quotas, computer: live.computer ?? null,
  };
}

export interface ProcessRoot {
  pid: number;
  // Bornes inclusives, en millisecondes Unix, relevées lors du lancement.
  createdFrom: number;
  createdThrough: number;
}

export interface ProcessRoots {
  relay: readonly ProcessRoot[];
  agents: readonly ProcessRoot[];
  other: readonly ProcessRoot[];
}

interface ProcessRow {
  pid: number;
  parentPid: number;
  createdAt: number;
  workingSetBytes: number | null;
  cpuMs: number | null;
}

export interface ComputerSample {
  at: string;
  tickMs: number;
  logicalProcessors: number;
  memoryBytes: number | null;
  totalMemoryBytes: number | null;
  cpuPercent: number | null;
  processes: ProcessRow[] | null;
}

export function groupComputer(sample: ComputerSample, previous: ComputerSample | null, roots: ProcessRoots) {
  const pc = { memoryBytes: sample.memoryBytes, totalMemoryBytes: sample.totalMemoryBytes, cpuPercent: sample.cpuPercent };
  const groups = ["relay", "agents", "other"] as const;
  type Group = (typeof groups)[number];
  const members: Record<Group, ProcessRow[]> = { relay: [], agents: [], other: [] };
  const rows = new Map((sample.processes ?? []).map((row) => [row.pid, row]));
  const owners = new Map<number, Group>();
  for (const group of groups) {
    for (const root of roots[group]) {
      const row = rows.get(root.pid);
      if (row && row.createdAt >= root.createdFrom && row.createdAt <= root.createdThrough) {
        owners.set(root.pid, group);
      }
    }
  }
  for (const row of rows.values()) {
    let current: ProcessRow | undefined = row;
    const visited = new Set<number>();
    while (current && !visited.has(current.pid)) {
      const owner = owners.get(current.pid);
      if (owner) {
        members[owner].push(row);
        break;
      }
      visited.add(current.pid);
      const parent: ProcessRow | undefined = rows.get(current.parentPid);
      current = parent && parent.createdAt <= current.createdAt ? parent : undefined;
    }
  }

  const oldRows = new Map((previous?.processes ?? []).map((row) => [row.pid, row]));
  const capacityMs = previous ? (sample.tickMs - previous.tickMs) * sample.logicalProcessors : 0;
  const sum = (values: (number | null)[]) => sample.processes === null || values.some((n) => n === null)
    ? null : values.reduce<number>((total, n) => total + (n ?? 0), 0);
  const summarize = (rows: ProcessRow[]) => ({
    memoryBytes: sum(rows.map((row) => row.workingSetBytes)),
    cpuPercent: sum(rows.map((row) => {
      const old = oldRows.get(row.pid);
      if (!old || old.createdAt !== row.createdAt || old.cpuMs === null || row.cpuMs === null ||
          capacityMs <= 0 || row.cpuMs < old.cpuMs) return null;
      return (row.cpuMs - old.cpuMs) / capacityMs * 100;
    })),
  });
  return { at: sample.at, pc, relay: summarize(members.relay), agents: summarize(members.agents), other: summarize(members.other) };
}

type ComputerMeasures = ReturnType<typeof groupComputer>;
const intervalMs = 5_000;

export class ComputerSampler {
  private command: [string, string[]];
  private child?: ChildProcessWithoutNullStreams;
  private stopping = false;
  private pending?: Promise<void>;
  private latest: ComputerSample | null = null;
  private previous: ComputerSample | null = null;
  private requestedAt = -Infinity;
  private closed = false;

  constructor(command = helperCommand("mesures", "memory-usage.ps1")) {
    this.command = command;
  }

  async sample(roots: ProcessRoots): Promise<ComputerMeasures | null> {
    if (this.closed) return null;
    if (!this.pending && performance.now() - this.requestedAt >= intervalMs) {
      this.requestedAt = performance.now();
      this.pending = this.readSample().then((sample) => {
        this.previous = sample && this.latest && sample.tickMs - this.latest.tickMs < 2 * intervalMs
          ? this.latest : null;
        this.latest = sample;
        this.pending = undefined;
      });
    }
    await this.pending;
    return !this.closed && this.latest ? groupComputer(this.latest, this.previous, roots) : null;
  }

  close() {
    this.closed = true;
    this.child?.stdin.end();
  }

  private async readSample(): Promise<ComputerSample | null> {
    if (this.stopping) return null;
    try {
      if (!this.child) {
        const child = spawn(...this.command, { windowsHide: true, shell: false });
        this.child = child;
        child.stderr.resume();
        child.on("error", () => {});
        child.stdin.on("error", () => {});
        child.on("close", () => {
          this.child = undefined;
          this.stopping = false;
        });
      }
      const child = this.child;
      return await new Promise<ComputerSample | null>((resolve) => {
        const lines = createInterface({ input: child.stdout });
        const finish = (sample: ComputerSample | null) => {
          clearTimeout(timeout);
          lines.removeListener("close", failed);
          lines.close();
          resolve(sample);
        };
        const failed = () => finish(null);
        const timeout = setTimeout(() => {
          this.stopping = true;
          child.stdin.end();
          child.kill();
          failed();
        }, intervalMs);
        lines.once("close", failed);
        lines.once("line", (line) => {
          try {
            const sample = JSON.parse(line) as ComputerSample | null;
            finish(sample && Number.isFinite(Date.parse(sample.at)) &&
              isMeasure(sample.tickMs) && isMeasure(sample.logicalProcessors) &&
              (sample.processes === null || Array.isArray(sample.processes)) ? sample : null);
          } catch {
            failed();
          }
        });
        child.stdin.write("sample\n", (error) => { if (error) failed(); });
      });
    } catch {
      return null;
    }
  }
}
