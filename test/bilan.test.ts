import assert from "node:assert/strict";
import { test } from "node:test";
import { bilan } from "../src/bilan.ts";
import { measures } from "../src/measures.ts";
import { apply, emptyState } from "../src/state.ts";
import { TEXTS } from "../src/texts.ts";
import type { AgentRef, EventRecord, Role } from "../src/types.ts";

const lea = { name: "Léa", tool: "codex", model: "faux-a" };
const sam = { name: "Sam", tool: "claude", model: "faux-b" };
const date = "2025-12-23T16:30:00Z";

function projet() {
  const state = emptyState();
  const events: EventRecord[] = [];
  const taskId = "T1";
  function event(type: string, data: EventRecord["data"], kind: EventRecord["actor"]["kind"] = "engine") {
    const e = { seq: events.length + 1, time: date, type, actor: { kind, name: kind }, data, prev: "", sum: "" };
    apply(state, e);
    events.push(e);
  }
  function contrat(agent: AgentRef) {
    return { objective: "Corriger un exemple", scope: ["exemple.txt"], rights: ["write"], criteria: [],
      proofs: [], agent, verification: "small", dependencies: [], protection: "standard" };
  }
  event("task.created", { taskId, contract: contrat(lea) });
  event("contract.accepted", { taskId, version: 1 });
  function start(runId: string, agent: AgentRef = lea, role: Role = "work") {
    event("run.starting", { runId, taskId: role === "plan" ? "" : taskId, agent, role,
      contractVersion: state.tasks[taskId]!.acceptedVersion, protectionVerified: false });
  }
  function end(runId: string, outcome = "done", workMs = 500) {
    const run = state.runs[runId]!;
    event("run.ended", { runId, taskId: run.taskId, outcome, workMs, workMsIsMinimum: outcome === "crash" });
  }
  function action(runId: string, actionId: string, kind = "write_file") {
    event("action.requested", { taskId, runId, actionId, request: { kind, target: "exemple.txt" }, verdict: "ask" });
  }
  function ecrire(runId: string) {
    const actionId = runId + "-ecriture";
    action(runId, actionId);
    event("action.started", { taskId, runId, actionId });
    event("action.finished", { taskId, runId, actionId, ok: true });
  }
  function passer(runId: string) {
    event("run.ended", { taskId, runId, outcome: "done", workMs: 500, workMsIsMinimum: false,
      handover: { from: lea.name, to: sam.name, text: "À reprendre", status: "proposed" } });
    event("contract.proposed", { taskId, contract: contrat(sam) });
    event("contract.accepted", { taskId, version: 2, handover: true }, "user");
  }
  function decider(accord: boolean) {
    event(accord ? "result.approved" : "result.rejected", { taskId, comment: "À corriger" }, "user");
  }
  return { state, events, event, start, end, action, ecrire, passer, decider, lire: () => bilan(state, events) };
}

test("validation directe et refus d'action explicite, avec revue par un autre agent", () => {
  const p = projet();
  p.start("travail");
  p.event("task.note", { taskId: "T1", runId: "travail", noteId: "n", text: "Un détail" }, "user");
  p.event("note.read", { taskId: "T1", runId: "travail", noteId: "n" }, "agent");
  p.action("travail", "refus");
  p.event("action.answered", { taskId: "T1", runId: "travail", actionId: "refus", allow: false, reason: TEXTS.refused_by_user }, "user");
  p.action("travail", "automatique");
  p.event("action.answered", { taskId: "T1", runId: "travail", actionId: "automatique", allow: false, reason: "Chemin bloqué" }, "user");
  p.ecrire("travail");
  p.end("travail");
  p.start("revue", sam, "review");
  p.end("revue");
  p.decider(true);
  const [a, b] = p.lire().agents;
  assert.deepEqual([a?.approved, a?.rejected, a?.launches, a?.messages, a?.actionRefusals], [1, 0, 1, 1, 1]);
  assert.deepEqual([b?.approved, b?.launches], [0, 1]);
});

test("un refus puis une correction comptent une décision chacun et une seule correction", () => {
  const p = projet();
  p.start("premier");
  p.end("premier");
  p.decider(false);
  p.event("task.note", { taskId: "T1", noteId: "note", text: "Un détail" }, "user");
  p.start("correction");
  p.end("correction", "failed");
  p.start("relance");
  p.end("relance");
  p.decider(true);
  const a = p.lire().agents[0];
  assert.deepEqual([a?.launches, a?.approved, a?.rejected, a?.corrections, a?.failures, a?.messages], [3, 1, 1, 1, 1, 1]);
  assert.equal(p.lire().indetermine.messages, 0);
});

test("la passation attribue la décision à la dernière écriture établie", () => {
  const p = projet();
  p.start("premier");
  p.ecrire("premier");
  p.passer("premier");
  p.start("suivant", sam);
  p.ecrire("suivant");
  p.end("suivant");
  p.decider(true);
  assert.deepEqual(p.lire().agents.map((a) => [a.launches, a.approved]), [[1, 0], [1, 1]]);
});

test("une passation sans écriture du successeur et une restauration laissent l'attribution indéterminée", () => {
  const p = projet();
  p.start("premier");
  p.ecrire("premier");
  p.passer("premier");
  p.start("suivant", sam);
  p.end("suivant");
  p.decider(false);
  p.start("correction", sam);
  p.ecrire("correction");
  p.end("correction");
  p.event("workspace.restored", { taskId: "T1", point: "retour" }, "user");
  p.decider(true);
  const b = p.lire();
  assert.deepEqual(b.agents.map((a) => [a.approved, a.rejected, a.corrections]), [[0, 0, 0], [0, 0, 1]]);
  assert.deepEqual([b.indetermine.approved, b.indetermine.rejected], [1, 1]);
});

test("un lancement coupé garde sa durée minimale, un lancement actif n'invente aucune mesure", () => {
  const p = projet();
  p.start("coupe");
  p.end("coupe", "crash", 0);
  p.start("actif", { name: lea.name, tool: lea.tool });
  const [a, b] = p.lire().agents;
  assert.deepEqual([a?.interruptions, a?.failures, a?.workMs, a?.workMsIsMinimum], [1, 0, 0, true]);
  assert.deepEqual([b?.model, b?.workMs, b?.interruptions], [null, null, 0]);
  assert.ok(b?.tokens.every((t) => t.value === null));
});

test("les lancements du projet correspondent à Mesures, avec Atlas, consultations et simulations", () => {
  const p = projet();
  p.event("chat.message", { text: "Prépare un plan" }, "user");
  p.start("atlas", { name: "Atlas", tool: "codex" }, "plan");
  p.end("atlas");
  p.start("travail");
  p.end("travail");
  p.start("consultation", lea, "reply");
  p.end("consultation");
  p.start("simulation", { name: lea.name, tool: "simulation" });
  p.end("simulation");
  p.event("usage.reported", { runId: "travail", tokens: { input: 0, output: 9 } });
  const b = p.lire();
  const now = new Date();
  const m = measures(p.state, now).project;
  assert.equal([...b.agents, ...b.simulations].reduce((n, a) => n + a.launches, 0), m.atlas.launches + m.tasks.launches);
  for (const groupe of m.byTool) {
    const lignes = [...b.agents, ...b.simulations].filter((a) => a.tool === groupe.tool);
    assert.equal(lignes.reduce((n, a) => n + a.launches, 0), groupe.atlas.launches + groupe.tasks.launches);
  }
  assert.deepEqual(b.simulations.map((a) => a.launches), [1]);
  assert.equal(b.agents.find((a) => a.agent === "Atlas")?.messages, 1);
  assert.deepEqual(b.agents.find((a) => a.agent === lea.name)?.tokens.map((t) => [t.value, t.reports]),
    [[0, 1], [9, 1], [null, 0], [null, 0]]);
});

test("l'écran affiche les petits effectifs, les valeurs absentes et les simulations à part", async () => {
  class Noeud {
    childNodes: Noeud[] = [];
    textContent = "";
    append(...noeuds: Noeud[]) { this.childNodes.push(...noeuds); }
    insertBefore(noeud: Noeud, avant: Noeud) { this.childNodes.splice(this.childNodes.indexOf(avant), 0, noeud); }
    replaceChildren(...noeuds: Noeud[]) { this.childNodes = noeuds; }
    set innerHTML(_: string) { assert.fail("Insertion HTML"); }
    textes(): string[] { return [this.textContent, ...this.childNodes.flatMap((n) => n.textes())]; }
  }
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: { createElement: () => new Noeud(), createDocumentFragment: () => new Noeud() },
  });
  try {
    const { monter } = await import(new URL("../ui/bilan.js", import.meta.url).href);
    const p = projet();
    const nom = "<b>Exemple</b>";
    p.start("travail", { tool: "codex", name: nom });
    p.end("travail");
    p.decider(true);
    p.start("simulation", { tool: "simulation", name: "Agent fictif" }, "reply");
    const racine = new Noeud();
    monter(racine, {})(p.lire());
    const textes = racine.textes();
    for (const texte of [nom, "1 sur 1", "Codex · Modèle non disponible", "non disponible", "Simulations"]) {
      assert.ok(textes.includes(texte), texte);
    }
    assert.ok(textes.indexOf("Simulations") < textes.indexOf("Agent fictif"));
    assert.ok(textes.every((texte) => !texte.includes("%")));
  } finally {
    Reflect.deleteProperty(globalThis, "document");
  }
});
