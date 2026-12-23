import type { TaskState } from "./types.ts";

/** Seuls ces passages existent. Le journal est relu avec la même table. */
const NEXT: Record<TaskState, TaskState[]> = {
  draft: ["ready", "cancelled"],
  ready: ["ready", "running", "cancelled"],
  running: ["to_verify", "blocked", "paused", "interrupted", "uncertain", "failed"],
  to_verify: ["awaiting_approval", "failed", "ready", "blocked", "cancelled"],
  awaiting_approval: ["validated", "ready", "to_verify", "cancelled"],
  validated: ["cancelled"],
  blocked: ["ready", "cancelled"],
  paused: ["running", "ready", "cancelled"],
  interrupted: ["running", "ready", "cancelled"],
  uncertain: ["interrupted", "cancelled"],
  failed: ["running", "ready", "to_verify", "cancelled"],
  cancelled: [],
};

export const canMove = (from: TaskState, to: TaskState) => NEXT[from].includes(to);
/** États depuis lesquels un agent peut (re)partir. « uncertain » n'y est pas, volontairement. */
export const LAUNCHABLE: TaskState[] = ["ready", "paused", "interrupted", "failed"];
