import type { ToolInfo } from "./adapter.ts";
import { Refused, type AgentRef, type Contract } from "./types.ts";
import { inScope, isSecret, normalizeRelative } from "./paths.ts";
import { SKIP } from "./workspace.ts";
import { MAX_CHECKS, parseCommand } from "./checks.ts";
import { assign, readTeam, tuned, type Team } from "./team.ts";

/** Début du détail noté au journal quand le plan d'Atlas ne peut pas servir. */
export const BAD_PLAN = "Plan inutilisable. ";

export interface PlannedTask { taskId: string; contract: Contract }
/** Ce que X peut changer dans une tâche du plan. Les droits n'en font pas partie. */
export interface TaskChange { objective?: string; scope?: string[]; criteria?: string[]; dependencies?: string[]; tool?: string; risky?: boolean; tests?: string[]; isolated?: boolean }

const MAX_TASKS = 8;
const LIMITS = { objective: 1000, item: 500, items: 40 };
const no = (reason: string) => new Refused("incomplete", reason);
// Ce choix sert à l'affectation initiale et ne fait pas partie du contrat enregistré.
const explicitTools = new WeakSet<AgentRef>();

function sentence(v: unknown, what: string, max: number): string {
  if (typeof v !== "string" || v.trim() === "") throw no(`${what} manque`);
  if (v.trim().length > max) throw no(`${what} est trop long (${max} caractères au plus)`);
  return v.trim();
}

function items(v: unknown, what: string): unknown[] {
  if (!Array.isArray(v) || v.length === 0) throw no(`${what} : il en faut au moins un`);
  if (v.length > LIMITS.items) throw no(`${what} : ${LIMITS.items} au plus`);
  return v;
}

function scopeOf(v: unknown, who: string): string[] {
  const paths = items(v, `${who}, fichiers à modifier`).map((p) => {
    const given = sentence(p, `${who} : un fichier à modifier`, LIMITS.item);
    const clean = normalizeRelative(given.replace(/[\\/]\*{1,2}$/, ""));
    if (clean === null || /[*?"<>|]/.test(clean)) throw no(`${who} : « ${given} » n'est pas un fichier ou un dossier du projet`);
    if (isSecret(clean)) throw no(`${who} : « ${given} » ressemble à un secret, aucun agent ne peut le modifier`);
    if (clean.split("/").some((s) => SKIP.has(s))) throw no(`${who} : « ${given} » est un dossier technique que Relay ne suit pas`);
    return clean;
  });
  return paths.includes(".") ? ["."] : [...new Set(paths)];
}

const criteriaOf = (v: unknown, who: string) =>
  [...new Set(items(v, `${who}, critères de réussite`).map((c) => sentence(c, `${who} : un critère`, LIMITS.item)))];

/** Partie du contrat qui dépend de l'outil. Une tâche risquée est relue par un autre outil s'il y en a un. */
function agents(tool: ToolInfo, risky: boolean, tools: ToolInfo[]): Pick<Contract, "agent" | "reviewer" | "verification"> {
  const ref = (name: string, t: ToolInfo): AgentRef => ({ name, tool: t.tool, ...(t.model ? { model: t.model } : {}) });
  return {
    agent: ref("Nova", tool),
    ...(risky ? { reviewer: ref("Vega", tools.find((t) => t.tool !== tool.tool) ?? tool) } : {}),
    verification: risky ? "risky" : "normal",
  };
}

function findTool(v: unknown, tools: ToolInfo[], who: string): ToolInfo {
  const name = String(v).trim().toLowerCase();
  const found = tools.find((t) => t.tool.toLowerCase() === name || t.label.toLowerCase() === name);
  if (!found) throw no(`${who} : l'outil « ${String(v).slice(0, 50)} » n'est pas disponible`);
  return found;
}

function atlasTool(atlas: AgentRef, tools: ToolInfo[]): ToolInfo {
  return tools.find((t) => t.tool === atlas.tool) ?? { tool: atlas.tool, label: atlas.tool, ...(atlas.model ? { model: atlas.model } : {}) };
}

const manual = (criteria: string[]): Contract["proofs"] => criteria.map((description) => ({ kind: "manual", description }));

/** Commandes que Relay pourra lancer après le travail, chaque fois avec l'accord de X. */
function testsOf(v: unknown, who: string): Contract["proofs"] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > MAX_CHECKS) throw no(`${who} : ${MAX_CHECKS} tests au plus`);
  return [...new Set(v.map((c) => sentence(c, `${who} : un test`, LIMITS.item)))].map((line) => {
    try { return parseCommand(line); } catch (e: any) { throw no(`${who} : le test « ${line} » ne peut pas être lancé. ${e.message.replace(/\.$/, "")}`); }
  });
}

/**
 * Transforme la réponse d'Atlas en contrats, ou refuse avec une raison lisible par X.
 * `plan` vient d'un modèle : rien n'y est cru sur parole. Les droits sont fixés ici, jamais par Atlas.
 */
export function toContracts(plan: any, atlas: AgentRef, offset: number, tools: ToolInfo[] = []): { summary: string; tasks: PlannedTask[] } {
  const raw = plan?.taches;
  if (!Array.isArray(raw) || raw.length === 0) throw no("Atlas n'a donné aucune tâche");
  if (raw.length > MAX_TASKS) throw no(`Atlas a donné ${raw.length} tâches, le maximum est ${MAX_TASKS}`);
  const own = atlasTool(atlas, tools);
  const known = tools.length ? tools : [own];

  const drafts = raw.map((t: any, i: number) => {
    const who = `Tâche ${i + 1}`;
    const criteria = criteriaOf(t?.criteres, who);
    const after = t?.apres ?? [];
    if (!Array.isArray(after)) throw no(`${who} : l'ordre des tâches est illisible`);
    const numbers = after.map((n: unknown) => {
      const k = typeof n === "string" && /^\d+$/.test(n.trim()) ? Number(n) : n;
      if (!Number.isInteger(k) || (k as number) < 1 || (k as number) > raw.length || k === i + 1) throw no(`${who} : elle dépend d'une tâche qui n'existe pas`);
      return (k as number) - 1;
    });
    const tool = t?.outil;
    const explicit = tool !== undefined && tool !== null && tool !== "";
    const draft = {
      after: [...new Set<number>(numbers)], criteria, tests: testsOf(t?.tests, who),
      objective: sentence(t?.objectif, `${who} : l'objectif`, LIMITS.objective),
      scope: scopeOf(t?.perimetre, who),
      ...agents(explicit ? findTool(tool, known, who) : own, t?.risquee === true, known),
    };
    if (t?.simple === true && draft.verification === "normal") draft.verification = "small";
    if (explicit) explicitTools.add(draft.agent);
    return draft;
  });

  // Numéroter dans l'ordre de travail, en gardant l'ordre d'Atlas quand il est possible.
  const order: number[] = [];
  while (order.length < drafts.length) {
    const next = drafts.findIndex((d, i) => !order.includes(i) && d.after.every((n) => order.includes(n)));
    if (next < 0) throw no("Les tâches s'attendent entre elles : aucune ne pourrait commencer");
    order.push(next);
  }
  const id = (i: number) => `T${offset + order.indexOf(i) + 1}`;
  const tasks = order.map((i): PlannedTask => {
    const { after, tests, ...d } = drafts[i]!;
    return { taskId: id(i), contract: { ...d, rights: ["write"], proofs: [...manual(d.criteria), ...tests], dependencies: after.map(id), protection: "standard" } };
  });
  const summary = typeof plan.resume === "string" && plan.resume.trim() ? plan.resume.trim().slice(0, 2000) : tasks.map((t) => t.contract.objective).join(". ").slice(0, 2000);
  return { summary, tasks: separate(tasks) };
}

/** L'identifiant du rôle de départ reste le même si X le renomme. */
export function assignDefaultRole(tasks: PlannedTask[], dataDir: string, atlas: AgentRef, tools: ToolInfo[]): PlannedTask[] {
  const ordered = tools.length
    ? [...tools.filter((t) => t.tool === atlas.tool), ...tools.filter((t) => t.tool !== atlas.tool)]
    : [atlasTool(atlas, tools)];
  const team = readTeam(dataDir, ordered);
  return tasks.map((t) => {
    const chosen = explicitTools.has(t.contract.agent) ? t.contract.agent : undefined;
    return { ...t, contract: defaultReviewer(team, assign(team, t.contract, "nova", chosen)) };
  });
}

/** Le vérificateur ajouté par Relay est le rôle de départ de X, sur un autre outil que l'agent s'il y en a un. */
export function defaultReviewer(team: Team, contract: Contract): Contract {
  if (!contract.reviewer) return contract;
  const mine = team.roles.find((r) => r.id === "vega")!.tool;
  const others = team.tools.filter((t) => t.tool !== contract.agent.tool);
  const tool = others.find((t) => t.tool === mine) ?? others[0] ?? team.tools.find((t) => t.tool === contract.agent.tool);
  return tool ? assign(team, contract, "vega", tool) : contract;
}

/**
 * Chaque tâche travaille sur sa propre copie. Deux tâches qui touchent les mêmes fichiers doivent donc
 * se suivre, sinon la seconde serait en conflit. Ajoute l'ordre quand il manque.
 */
export function separate(tasks: PlannedTask[]): PlannedTask[] {
  const out = tasks.map((t) => ({ taskId: t.taskId, contract: { ...t.contract, dependencies: [...t.contract.dependencies] } }));
  const byId = new Map(out.map((t) => [t.taskId, t]));
  const waits = (a: string, b: string): boolean => (byId.get(a)?.contract.dependencies ?? []).some((d) => d === b || waits(d, b));
  // La plus proche d'abord : T3 attend T2, qui attend déjà T1.
  for (let j = 1; j < out.length; j++) for (let i = j - 1; i >= 0; i--) {
    const [a, b] = [out[i]!, out[j]!];
    if (overlap(a.contract.scope, b.contract.scope) && !waits(b.taskId, a.taskId) && !waits(a.taskId, b.taskId)) b.contract.dependencies.push(a.taskId);
  }
  return out;
}

export const overlap = (a: string[], b: string[]) => a.some((p) => inScope(p, b)) || b.some((p) => inScope(p, a));

/** Applique la modification de X à une tâche du plan. Renvoie toutes les tâches, dans un ordre encore valable. */
export function editPlan(tasks: PlannedTask[], taskId: string, change: TaskChange, tools: ToolInfo[], team?: Team): PlannedTask[] {
  const next = tasks.map((t) => {
    // X inverse l'ordre de deux tâches : son choix remplace l'ancien.
    if (t.taskId !== taskId) return change.dependencies?.includes(t.taskId)
      ? { ...t, contract: { ...t.contract, dependencies: t.contract.dependencies.filter((d) => d !== taskId) } } : t;
    const c = t.contract, who = t.taskId;
    const criteria = change.criteria === undefined ? c.criteria : criteriaOf(change.criteria, who);
    const scope = change.scope === undefined ? c.scope : scopeOf(change.scope, who);
    const objective = change.objective === undefined ? c.objective : sentence(change.objective, `${who} : l'objectif`, LIMITS.objective);
    const dependencies = change.dependencies === undefined ? c.dependencies : [...new Set(change.dependencies)];
    if (dependencies.some((d) => d === taskId || !tasks.some((x) => x.taskId === d))) throw no(`${who} : elle dépend d'une tâche qui n'est pas dans ce plan`);
    let people: Pick<Contract, "agent" | "reviewer" | "verification"> = c;
    if (change.tool !== undefined || change.risky !== undefined) {
      const current = tools.find((x) => x.tool === c.agent.tool) ?? { ...c.agent, label: c.agent.tool };
      const base = agents(change.tool === undefined ? current : findTool(change.tool, tools, who), change.risky ?? c.verification === "risky", tools);
      // Les rôles choisis par X gardent leur nom. Le vérificateur ne change que s'il partage maintenant l'outil de l'agent et qu'un autre existe.
      const moved = { ...base.agent, name: c.agent.name };
      const agent = base.agent.tool === c.agent.tool ? c.agent : team ? tuned(team, moved) : moved;
      const kept = c.reviewer && (c.reviewer.tool !== agent.tool || base.reviewer?.tool === agent.tool);
      const usual = team?.roles.find((r) => r.id === "vega")?.name ?? base.reviewer?.name;
      const added = base.reviewer && { ...base.reviewer, name: c.reviewer?.name ?? (agent.name === usual ? "Nova" : usual!) };
      const reviewer = added && (kept ? c.reviewer! : team ? tuned(team, added) : added);
      people = { agent, verification: change.risky === undefined ? c.verification : base.verification, ...(reviewer ? { reviewer } : {}) };
    }
    const { reviewer: _old, ...rest } = c;
    return { taskId, contract: {
      ...rest, objective, scope, criteria, dependencies, protection: change.isolated === undefined ? c.protection : change.isolated ? "isolated" : "standard", agent: people.agent, verification: people.verification,
      ...(people.reviewer ? { reviewer: people.reviewer } : {}),
      proofs: [
        ...(change.criteria === undefined ? c.proofs.filter((p) => p.kind !== "command") : manual(criteria)),
        ...(change.tests === undefined ? c.proofs.filter((p) => p.kind === "command") : testsOf(change.tests, who)),
      ],
    } };
  });
  const done = new Set<string>();
  while (done.size < next.length) {
    const t = next.find((x) => !done.has(x.taskId) && x.contract.dependencies.every((d) => done.has(d)));
    if (!t) throw no("Les tâches s'attendraient entre elles : aucune ne pourrait commencer");
    done.add(t.taskId);
  }
  return separate(next);
}

/** Retire une tâche. Celles qui l'attendaient attendent maintenant ce qu'elle attendait. */
export function withoutTask(tasks: PlannedTask[], taskId: string): PlannedTask[] {
  const gone = tasks.find((t) => t.taskId === taskId)!.contract.dependencies;
  return separate(tasks.filter((t) => t.taskId !== taskId).map((t) => {
    const d = t.contract.dependencies;
    return d.includes(taskId) ? { ...t, contract: { ...t.contract, dependencies: [...new Set([...d.filter((x) => x !== taskId), ...gone])] } } : t;
  }));
}
