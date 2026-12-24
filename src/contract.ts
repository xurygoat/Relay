import type { Contract } from "./types.ts";
import { normalizeRelative } from "./paths.ts";
import { validateCommand } from "./check-runner.ts";

const filled = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";
const agentOk = (a: any) => a && filled(a.name) && filled(a.tool) &&
  (a.effort === undefined || ["low", "medium", "high"].includes(a.effort));

/** Renvoie les champs manquants ou invalides. Une liste vide veut dire « complet ». */
export function missingFields(c: Contract): string[] {
  const bad: string[] = [];
  if (!filled(c.objective)) bad.push("objectif");
  if (!Array.isArray(c.scope) || c.scope.length === 0 || c.scope.some((p) => normalizeRelative(p) === null)) bad.push("périmètre");
  if (!Array.isArray(c.rights) || c.rights.some((r) => !["write", "test", "commit"].includes(r))) bad.push("droits");
  if (!Array.isArray(c.criteria) || c.criteria.length === 0 || !c.criteria.every(filled)) bad.push("critères de réussite");
  if (!Array.isArray(c.proofs) || c.proofs.length === 0 || !c.proofs.every(proofOk)) bad.push("preuves attendues");
  if (!agentOk(c.agent)) bad.push("agent");
  if (!["small", "normal", "risky"].includes(c.verification)) bad.push("niveau de vérification");
  if (!["standard", "isolated"].includes(c.protection)) bad.push("protection");
  if (!Array.isArray(c.dependencies)) bad.push("dépendances");
  if (c.reviewer !== undefined && !agentOk(c.reviewer)) bad.push("vérificateur");
  if (c.verification === "risky" ? !c.reviewer || c.reviewer.name === c.agent?.name : !!c.reviewer && c.reviewer.name === c.agent?.name) bad.push("second agent, différent du premier");
  return bad;
}

function proofOk(p: any): boolean {
  if (p?.kind === "command") { try { validateCommand(p); return true; } catch { return false; } }
  if (p?.kind === "manual") return filled(p.description);
  return p?.kind === "file_contains" && filled(p.text) && normalizeRelative(p.path) !== null;
}
