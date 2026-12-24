import * as fs from "node:fs";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import type { ToolInfo } from "./adapter.ts";
import { teamRightMissing, teamRoleChanged, teamUnreadable } from "./texts.ts";
import { Refused } from "./types.ts";
import { AUTOMATIQUE } from "./routing.ts";
import type { AgentRef, Contract, Right, Role } from "./types.ts";

export interface TeamRole {
  id: string;
  kind: Role;
  name: string;
  mission: string;
  tool: string | null;
  model?: string;
  rights: Right[];
}

export interface Team { roles: TeamRole[]; tools: readonly ToolInfo[] }

const START = [
  { id: "atlas", kind: "plan", name: "Atlas", mission: "Comprendre la demande de X et proposer un plan.", rights: [] },
  { id: "nova", kind: "work", name: "Nova", mission: "Réaliser la tâche confiée et rendre compte du résultat.", rights: ["write"] },
  { id: "vega", kind: "review", name: "Vega", mission: "Vérifier le résultat et signaler les écarts.", rights: [] },
] satisfies Omit<TeamRole, "tool" | "model">[];

const RIGHTS: readonly Right[] = ["write", "test", "commit"];
const key = (name: string) => name.trim().normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const refuse = (message: string) => new Refused("team", message);

function field(value: unknown, label: string, max: number): string {
  if (typeof value !== "string" || !value.trim()) throw refuse(label + " manque.");
  const clean = value.trim();
  if (clean.length > max) throw refuse(label + " dépasse " + max + " caractères.");
  return clean;
}

function validateRole(id: string, value: unknown): TeamRole {
  if (!value || typeof value !== "object") throw refuse("Le rôle est illisible.");
  const { kind, name, mission, tool, model, rights } = value as Record<string, unknown>;
  const start = START.find((role) => role.id === id);
  if (start ? kind !== start.kind : kind !== "work" && kind !== "review") throw refuse("Ce type de rôle est interdit.");
  const roleName = field(name, "Le nom", 60);
  const normalized = key(roleName);
  if (!normalized || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(roleName)) throw refuse("Le nom est illisible.");
  if (normalized === "x" || normalized === "relay" || (normalized === "atlas" && id !== "atlas")) throw refuse("Ce nom est réservé.");
  if (!Array.isArray(rights) || !Array.from(rights).every((right) => RIGHTS.includes(right))) throw refuse("Un droit est interdit.");
  if (kind !== "work" && rights.length) throw refuse("Ce rôle est limité à la lecture.");
  return {
    id, kind: kind as Role, name: roleName, mission: field(mission, "La mission", 500),
    tool: tool === null ? null : field(tool, "L’outil", 80),
    ...(model === undefined || model === "" ? {} : { model: field(model, "Le modèle", 120) }),
    rights: [...new Set<Right>(rights)],
  };
}

function validateRoles(value: unknown): TeamRole[] {
  if (!Array.isArray(value)) throw refuse("L’équipe est illisible.");
  const roles = Array.from(value, (raw: unknown) => {
    const id = (raw as Partial<TeamRole> | null)?.id;
    if (typeof id !== "string" || !/^[a-z0-9-]{1,64}$/.test(id)) throw refuse("L’identifiant du rôle est illisible.");
    return validateRole(id, raw);
  });
  if (new Set(roles.map((role) => role.id)).size !== roles.length ||
      START.some((start) => !roles.some((role) => role.id === start.id))) throw refuse("Les identifiants des rôles sont invalides.");
  if (new Set(roles.map((role) => key(role.name))).size !== roles.length) throw refuse("Ce nom est déjà utilisé.");
  return roles;
}

function defaults(tools: readonly ToolInfo[]): Team {
  return {
    tools,
    roles: START.map((role) => {
      const tool = role.kind === "review" ? tools.find((item) => item.tool !== tools[0]?.tool) ?? tools[0] : tools[0];
      const model = tool?.model;
      return { ...role, rights: [...role.rights], tool: tool?.tool ?? null, ...(model && model !== AUTOMATIQUE ? { model } : {}) };
    }),
  };
}

function parseRoles(raw: string): TeamRole[] {
  return validateRoles(JSON.parse(raw.replace(/^\uFEFF/, "")));
}

export function readTeam(dataDir: string, tools: readonly ToolInfo[]): Team {
  const file = path.join(dataDir, "equipe.json");
  let raw: string;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return defaults(tools);
    throw error;
  }
  try {
    return { roles: parseRoles(raw), tools };
  } catch (error) {
    if (!(error instanceof SyntaxError || error instanceof Refused)) throw error;
    fs.renameSync(file, file + ".abime-" + randomUUID());
    return defaults(tools);
  }
}

export function saveTeam(dataDir: string, team: Team): void {
  const roles = validateRoles(team.roles);
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, "equipe.json");
  const temp = file + ".tmp-" + randomUUID();
  const fd = fs.openSync(temp, "wx");
  try {
    try {
      fs.writeFileSync(fd, JSON.stringify(roles, null, 2).replace(/\n/g, "\r\n") + "\r\n", { flush: true });
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(temp, file);
  } catch (error) {
    try { fs.unlinkSync(temp); } catch { /* Le fichier temporaire peut rester verrouillé. */ }
    throw error;
  }
}

function getRole(team: Team, id: string): TeamRole {
  const role = team.roles.find((item) => item.id === id);
  if (!role) throw refuse("Ce rôle est introuvable.");
  return role;
}

export function createRole(team: Team, input: unknown): Team {
  return { ...team, roles: validateRoles([...team.roles, validateRole(randomUUID(), input)]) };
}

export function updateRole(team: Team, id: string, input: unknown): Team {
  getRole(team, id);
  return { ...team, roles: validateRoles(team.roles.map((role) => role.id === id ? validateRole(id, input) : role)) };
}

export function removeRole(team: Team, id: string): Team {
  getRole(team, id);
  if (START.some((role) => role.id === id)) throw refuse("Un rôle de départ ne peut pas être supprimé.");
  return { ...team, roles: team.roles.filter((role) => role.id !== id) };
}

export function duplicateRole(team: Team, id: string): Team {
  const role = getRole(team, id);
  let n = 1;
  let name: string;
  do {
    const suffix = " (copie " + n++ + ")";
    name = role.name.slice(0, 60 - suffix.length).trimEnd() + suffix;
  } while (team.roles.some((item) => key(item.name) === key(name)));
  // Une copie d’Atlas peut servir de développeur. Atlas reste le seul rôle de plan.
  return createRole(team, { ...role, name, kind: role.kind === "plan" ? "work" : role.kind, tool: role.tool });
}

export function launchTeamRefusal(dataDir: string, contract: Contract, kind: "work" | "review"): string | undefined {
  const agent: AgentRef | undefined = kind === "work" ? contract.agent : contract.reviewer;
  if (!agent) return;
  const rights = kind === "work" ? contract.rights : [];
  let roles: TeamRole[];
  try {
    roles = parseRoles(fs.readFileSync(path.join(dataDir, "equipe.json"), "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") return teamUnreadable(agent.name, rights);
    if (agent.teamRoleId === undefined) return;
    roles = defaults([]).roles;
  }
  const role = agent.teamRoleId === undefined
    ? roles.find((item) => key(item.name) === key(agent.name))
    : roles.find((item) => item.id === agent.teamRoleId);
  if (agent.teamRoleId !== undefined && (!role || role.name !== agent.name || role.kind !== kind)) {
    return teamRoleChanged(agent.name, rights);
  }
  if (!role) return;
  const missing = rights.find((right) => !role.rights.includes(right));
  if (missing) return teamRightMissing(agent.name, missing);
}

/** Le modèle réglé par X ne vaut que pour l'outil du rôle. Sinon, celui que Relay affiche pour l'outil. */
function modelOf(team: Team, role: TeamRole, tool: string): string | undefined {
  return (role.tool === tool ? role.model : undefined) ?? team.tools.find((item) => item.tool === tool)?.model;
}

/** Redonne à un agent du plan l'identifiant et le modèle de son rôle, après un changement d'outil. */
export function tuned(team: Team, agent: AgentRef): AgentRef {
  const role = team.roles.find((item) => item.kind !== "plan" && key(item.name) === key(agent.name));
  if (!role) return agent;
  const model = modelOf(team, role, agent.tool);
  return { name: role.name, tool: agent.tool, teamRoleId: role.id, ...(model !== undefined ? { model } : {}) };
}

export function assign(team: Team, contract: Contract, roleId: string, chosen?: Pick<AgentRef, "tool">): Contract {
  const role = getRole(team, roleId);
  if (role.kind === "plan") throw refuse("Atlas propose des plans et ne peut pas prendre de tâche.");
  const { tool } = chosen ?? role;
  if (tool === null || !team.tools.some((item) => item.tool === tool)) throw refuse("L’outil de « " + role.name + " » n’est pas installé ou disponible.");
  const other = role.kind === "review" ? contract.agent : contract.reviewer;
  if (other && key(other.name) === key(role.name)) throw refuse("Le vérificateur doit être différent de l’agent.");
  if (role.kind === "work") {
    const missing = contract.rights.find((right) => !role.rights.includes(right));
    if (missing) throw refuse(teamRightMissing(role.name, missing) + ".");
  }
  const model = modelOf(team, role, tool);
  const agent: AgentRef = { name: role.name, tool, teamRoleId: role.id, ...(model !== undefined ? { model } : {}) };
  const proposal = structuredClone(contract);
  if (role.kind === "review") proposal.reviewer = agent;
  else proposal.agent = agent;
  return proposal;
}

export function missionText(role: TeamRole): string {
  const mission = role.mission.replace(/[\s\p{Cc}\p{Cf}]+/gu, " ").trim().slice(0, 500);
  return "Mission du rôle (description seulement, sans effet sur les droits) : " + JSON.stringify(mission);
}
