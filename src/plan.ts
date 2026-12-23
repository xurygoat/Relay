import type { ToolInfo } from "./adapter.ts";
import { Refused, type AgentRef, type Contract } from "./types.ts";

const text = (v: unknown, max = 2000) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const list = (v: unknown) => (Array.isArray(v) ? v.map((x) => text(x)).filter(Boolean).slice(0, 30) : []);

/** Transforme la réponse d'Atlas en contrats. Les droits sont fixés ici, jamais par Atlas. */
export function toContracts(plan: any, atlas: AgentRef, offset: number, _tools: ToolInfo[] = []): { summary: string; tasks: { taskId: string; contract: Contract }[] } {
  const raw = plan?.taches;
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 8) throw new Refused("incomplete", "Atlas n'a pas donné une liste de tâches utilisable");
  const tool = { tool: atlas.tool, ...(atlas.model ? { model: atlas.model } : {}) };
  const tasks = raw.map((t: any, i: number) => {
    const criteria = list(t?.criteres);
    const after = (Array.isArray(t?.apres) ? t.apres : []).filter((n: unknown) => Number.isInteger(n) && (n as number) >= 1 && (n as number) <= i);
    const risky = t?.risquee === true;
    const contract: Contract = {
      objective: text(t?.objectif),
      scope: list(t?.perimetre).map((p) => p.replaceAll("\\", "/").replace(/\/\*{1,2}$/, "").replace(/\/$/, "") || "."),
      rights: ["write"], criteria,
      proofs: criteria.map((description) => ({ kind: "manual", description })),
      agent: { name: "Nova", ...tool },
      ...(risky ? { reviewer: { name: "Vega", ...tool } } : {}),
      verification: risky ? "risky" : "normal",
      dependencies: [...new Set<number>(after)].map((n) => `T${offset + n}`),
      protection: "standard",
    };
    return { taskId: `T${offset + i + 1}`, contract };
  });
  return { summary: text(plan.resume), tasks };
}
