import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { Engine, USER, type Options } from "../src/engine.ts";
import { SimulatedAdapter, type Scenario } from "../src/simulated.ts";
import type { LaunchContext } from "../src/adapter.ts";
import type { Contract } from "../src/types.ts";

export function sandbox() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "relay-test-"));
  fs.mkdirSync(path.join(base, "projet", "src"), { recursive: true });
  fs.writeFileSync(path.join(base, "projet", "src", "a.txt"), "avant");
  fs.writeFileSync(path.join(base, "projet", ".env"), "CLE=secret");
  fs.writeFileSync(path.join(base, "voisin.txt"), "privé");
  return base;
}

export const contract = (over: Partial<Contract> = {}): Contract => ({
  objective: "Changer a.txt", scope: ["src"], rights: ["write"], criteria: ["a.txt contient après"],
  proofs: [{ kind: "file_contains", path: "src/a.txt", text: "après" }],
  agent: { name: "Nova", tool: "sim" }, verification: "normal", dependencies: [], protection: "standard", ...over,
});

export const good: Scenario = { steps: [{ kind: "write_file", target: "src/a.txt", content: "après" }] };

export function open(base: string, scenario: Scenario | ((c: LaunchContext) => Scenario) = good, isolated = false, over: Partial<Options> = {}) {
  return Engine.open({
    dataDir: path.join(base, "donnees"), projectDir: path.join(base, "projet"),
    adapters: { sim: new SimulatedAdapter(typeof scenario === "function" ? scenario : () => scenario, isolated) }, ...over,
  });
}

export function ready(e: Engine, over: Partial<Contract> = {}) {
  const id = e.createTask(USER, contract(over));
  e.acceptContract(USER, id, 1);
  return id;
}

/** Lance le test du projet. L'isolation n'est pas prouvée ici : Relay s'arrête, et X accepte de s'en passer. */
export async function runUnisolated(e: Engine, id: string) {
  e.runChecks(USER, id);
  await e.checksSettled(id);
  assert.ok(!e.state.tasks[id]!.checking, "rien ne tourne sans l'accord de X");
  const [check] = e.checksWithoutIsolation(e.state.tasks[id]!);
  assert.ok(check, e.state.tasks[id]!.checkIsolation?.reason);
  e.runChecks(USER, id, check.checkId);
}

export async function until(check: () => unknown, ms = 10_000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("délai dépassé");
    await sleep(10);
  }
}

export const events = (base: string): any[] => {
  const f = path.join(base, "donnees", "journal.jsonl");
  return fs.existsSync(f) ? fs.readFileSync(f, "utf8").split("\n").slice(0, -1).map((l) => JSON.parse(l)) : [];
};
