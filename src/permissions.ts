import path from "node:path";
import type { ActionRequest, Contract, Mode, Right, Role } from "./types.ts";
import type { TextCode } from "./texts.ts";
import { SKIP } from "./workspace.ts";
import { inScope, isSecret, realTarget, relativeInside } from "./paths.ts";

export interface Decision { verdict: "allow" | "ask" | "deny"; code: TextCode }

export interface Context {
  contract: Contract;
  mode: Mode;
  role: Role;
  workspace: string;
  protectionVerified: boolean;
}

/** Règle unique de la partie 4 des specs. Tout ce qui n'est pas prévu ici est refusé. */
export function decide(req: ActionRequest, ctx: Context): Decision {
  const { contract, mode, role } = ctx;
  const needs = (r: Right) => contract.rights.includes(r);
  const auto = (): Decision => mode === "auto" ? { verdict: "allow", code: "in_contract" } : { verdict: "ask", code: "manual_mode" };

  if (req.kind === "change_rights") return { verdict: "deny", code: "self_rights" };
  if (role !== "work" && req.kind !== "read_file") return { verdict: "deny", code: "review_read_only" };

  switch (req.kind) {
    case "read_file":
    case "write_file":
    case "delete_file": {
      let real: string;
      try {
        // Les flux NTFS et noms réservés ne sont jamais légitimes, dedans ou dehors.
        const parts = req.target.replace(/^[a-z]:/i, "").split(/[\\/]/).filter((s) => s && s !== "." && s !== "..");
        if (parts.some((s) => /[:\0]/.test(s) || /[. ]$/.test(s))) return { verdict: "deny", code: "bad_path" };
        real = realTarget(path.resolve(ctx.workspace, req.target));
      } catch {
        return { verdict: "deny", code: "bad_path" };
      }
      const write = req.kind !== "read_file";
      if (write && !needs("write")) return { verdict: "deny", code: "no_right" };
      const rel = relativeInside(ctx.workspace, real);
      if (rel === null) return { verdict: "ask", code: "outside" };
      if (write && rel.split("/").some((s) => SKIP.has(s))) return { verdict: "deny", code: "skipped_dir" };
      if (write && !inScope(rel, contract.scope)) return { verdict: "deny", code: "out_of_scope" };
      if (isSecret(rel) || isSecret(req.target)) return { verdict: "ask", code: "secret" };
      return write ? auto() : { verdict: "allow", code: "read_ok" };
    }
    case "run_check":
      if (!needs("test")) return { verdict: "deny", code: "no_right" };
      if (!ctx.protectionVerified) return { verdict: "ask", code: "unverified_protection" };
      return auto();
    case "commit":
      return needs("commit") ? auto() : { verdict: "deny", code: "no_right" };
    case "merge": case "publish": case "install": case "use_secret": case "spend":
      return { verdict: "ask", code: "always_ask" };
    default:
      return { verdict: "deny", code: "no_right" };
  }
}
