// Deux projets peuvent avoir chacun leur T1. Une fenêtre agit dans le projet où X l'a ouverte, jamais dans celui affiché ensuite.
import test from "node:test";
import assert from "node:assert/strict";
// @ts-ignore : module de l'écran, sans types.
import { changesUi, pointsUi } from "../ui/points.js";
// @ts-ignore : module de l'écran, sans types.
import { planUi } from "../ui/plan.js";

const REPLY = { files: [], conflicts: [], proofs: [], points: [{ id: "p1", message: "début" }, { id: "p2", message: "fin" }], tests: [] };

/** Écran minimal : chaque élément garde ses enfants, chaque action est notée avec son projet. */
function screen() {
  const boxes: Record<string, any> = {}, calls: [string, string][] = [], s = { current: "A", during: () => {} };
  const el = (tag: string, props: any = {}, ...kids: any[]): any => ({ tag, value: "", dataset: {}, listeners: {}, ...props, kids: kids.flat(9),
    replaceChildren(...k: any[]) { this.kids = k.flat(9); }, addEventListener(name: string, f: any) { this.listeners[name] = f; },
    querySelector() { return (this.form ??= el("form")); }, showModal() { this.open = true; }, close() { this.open = false; } });
  const $ = (id: string) => (boxes[id] ??= el("div"));
  const call = async (name: string, data: any = {}) => { calls.push([name, data.project]); s.during(); return REPLY; };
  const act = (_: unknown, name: string, data: any) => call(name, data);
  const button = (text: string, name: string, data: any) => el("button", { textContent: text, on: () => act(null, name, data) });
  const find = (n: any, text: string): any => n?.textContent === text || n?.["aria-label"] === text ? n : (n?.kids ?? []).map((k: any) => find(k, text)).find(Boolean);
  const click = (id: string, text: string) => find($(id), text).on({ currentTarget: null });
  return { s, $, calls, click, find, ui: { el, act, call, $, button, pre: (t: string) => t, names: {}, projet: () => s.current } };
}
const task = { id: "T1", objective: "o", state: "awaiting_approval", scope: ["."], sameFiles: [], rights: [], criteria: [], tests: [], dependencies: [], agent: { tool: "claude" } };
const submit = { preventDefault() {}, submitter: null };

test("changements : approuver, corriger et recommencer restent dans le projet de la fenêtre", async () => {
  const { s, $, calls, click, ui } = screen(), open = changesUi(ui);
  await open(task);
  assert.equal($("d-diff").open, true);
  s.current = "B";
  await click("diff-actions", "Approuver et écrire dans mon projet");
  await click("diff-actions", "Recommencer à zéro");
  click("diff-actions", "Demander une correction");
  await $("d-reject").form.listeners.submit(submit);
  assert.deepEqual(calls, [["diff", "A"], ["approve", "A"], ["restart", "A"], ["reject", "A"]]);
});

test("points de retour : restaurer et enregistrer restent dans le projet de la fenêtre", async () => {
  const { s, calls, click, ui } = screen(), open = pointsUi(ui);
  await open(task);
  s.current = "B";
  await click("d-points", "Restaurer : début");
  await click("d-points", "Enregistrer un point");
  assert.deepEqual(calls, [["points", "A"], ["restorePoint", "A"], ["points", "A"], ["savePoint", "A"], ["points", "A"]]);
});

test("projet changé pendant l'attente : la fenêtre ne s'ouvre pas", async () => {
  for (const [make, box] of [[changesUi, "d-diff"], [pointsUi, "d-points"]] as const) {
    const { s, $, ui } = screen();
    s.during = () => { s.current = "B"; };
    await make(ui)(task);
    assert.notEqual($(box).open, true, box);
  }
});

test("plan : la tâche modifiée est celle du projet de la fenêtre", async () => {
  const { s, $, calls, find, ui } = screen();
  const card = planUi(ui).planCard({ plan: "P1", text: "", tasks: ["T1"] }, { tasks: [task], team: [] }, true);
  find(card, "Modifier T1").on();
  s.current = "B";
  await $("d-plan").kids[0].listeners.submit(submit);
  assert.deepEqual(calls, [["findChecks", "A"], ["editPlanTask", "A"]]);
});
