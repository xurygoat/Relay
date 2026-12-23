import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import test from "node:test";
import { causes, exportText, history, taskStory } from "../src/history.ts";
import type { EventRecord } from "../src/types.ts";

const auteur = { kind: "user", name: "Élodie" } as const;
const date = "2026-12-22T12:00:00.000Z";

function evenement(seq: number, type: string, data: EventRecord["data"] = {}, reste: Partial<EventRecord> = {}): EventRecord {
  return { seq, type, data, time: date, actor: auteur, prev: "", sum: "", ...reste };
}

test("une ligne lisible par type de state.ts, y compris les événements sans changement d’état", () => {
  const exemples: Record<string, EventRecord["data"]> = {
    "project.opened": { projectDir: "C:\\Projets locaux\\Été" },
    "settings.mode": { mode: "auto" },
    "settings.pause": { paused: true },
    "settings.cap": { cap: { launches: 2, workMs: 5000 } },
    "task.created": { taskId: "T2", contract: { objective: "Créer la page" } },
    "plan.proposed": { planId: "P1", request: "Une page", summary: "Créer la page", tasks: [{ taskId: "T1" }] },
    "plan.edited": {
      planId: "P1",
      tasks: [{ taskId: "T1", contract: { objective: "Réviser la page" } }],
      removed: "T2",
    },
    "plan.decided": { planId: "P1", decision: "accepted" },
    "atlas.report": { planId: "P1", text: "Le plan est complet", runs: ["R1"], complete: true },
    "contract.proposed": { taskId: "T1", contract: { objective: "Compléter la page" } },
    "contract.accepted": { taskId: "T1", version: 2 },
    "launch.refused": { taskId: "T1", code: "paused", reason: "En pause" },
    "run.starting": { runId: "R1", taskId: "T1", agent: { name: "Atlas" }, role: "work", contractVersion: 2 },
    "run.spawned": { runId: "R1", pid: 12 },
    "run.ended": { runId: "R1", outcome: "crash", workMs: 20, workMsIsMinimum: true },
    "action.requested": { actionId: "A1", runId: "R1", request: { kind: "write_file", target: "src/été.txt" } },
    "action.answered": { actionId: "A1", allow: true, reason: "Accord explicite" },
    "action.started": { actionId: "A1", before: null },
    "action.finished": { actionId: "A1", ok: true },
    "action.reconciled": { actionId: "A1", status: "uncertain", reason: "Vérification impossible" },
    "evidence.added": { taskId: "T1", evidence: { by: "Atlas", kind: "check", ok: null, detail: "Contrôle manuel" } },
    "result.approved": { taskId: "T1", fingerprint: "abc" },
    "result.rejected": { taskId: "T1", comment: "À revoir" },
    "usage.reported": { runId: "R1", tokens: { input: 3, output: 0, cacheRead: 2, cacheWrite: 1 } },
    "quota.reported": { tool: "codex", quota: { windows: [{ name: "5 heures", usedPercent: 22, resetsAt: date }], at: date } },
    "run.session": { runId: "R1", session: "S1" },
    "workspace.reset": { taskId: "T1" },
    "apply.started": { taskId: "T1", files: [{ path: "src/été.txt", before: null, after: "abc" }] },
    "apply.undone": { taskId: "T1" },
    "engine.recovered": { detail: "Après un arrêt" },
    "agent.message": { runId: "R1", text: "Terminé" },
    "agent.activity": { runId: "R1", text: "Lecture" },
    "chat.message": { text: "Une page" },
    "task.changed": { taskId: "T1" },
    "apply.failed": { taskId: "T1", detail: "Fichier verrouillé" },
  };
  const events = Object.entries(exemples).map(([type, data], i) => evenement(i + 1, type, data));
  const { rows } = history(events);
  assert.equal(rows.length, Object.keys(exemples).length);
  for (const row of rows) {
    assert.equal(row.auteur, "Élodie");
    assert.equal(row.date, date);
    assert.ok(!row.action.includes(row.type), row.type);
    assert.ok(row.raison);
    assert.ok(row.detail);
  }
  const parType = new Map(rows.map((row) => [row.type, row]));
  assert.deepEqual(parType.get("action.finished")?.taches, ["T1"]);
  assert.deepEqual(parType.get("plan.edited")?.taches, ["T1"]);
  assert.match(parType.get("plan.edited")!.detail, /Réviser la page/);
  assert.match(parType.get("plan.edited")!.detail, /Tâche retirée : T2/);
  assert.equal(parType.get("plan.edited")!.famille, "plans");
  assert.match(parType.get("atlas.report")!.detail, /Le plan est complet/);
  assert.equal(parType.get("atlas.report")!.famille, "plans");
  assert.deepEqual(parType.get("plan.decided")?.taches, ["T1"]);
  assert.equal(parType.get("run.ended")?.famille, "erreurs");
  assert.match(parType.get("evidence.added")!.detail, /non testé/);
  assert.match(parType.get("usage.reported")!.detail, /Sortie : 0/);
  assert.match(parType.get("quota.reported")!.detail, /"usedPercent":22/);
});

test("type inconnu, champs absents et état consigné", () => {
  const inconnus = [evenement(1, "constructor"), evenement(2, "nouveau.genre", { sujet: "Été" }, {
    change: { taskId: "T5", to: "blocked", reason: "Fichier verrouillé" },
  })];
  const { rows } = history(inconnus);
  assert.match(rows[0]!.action, /nouveau\.genre/);
  assert.match(rows[0]!.detail, /Été.*\nÉtat : blocked/);
  assert.deepEqual(rows[0]!.taches, ["T5"]);
  assert.equal(rows[0]!.raison, "Fichier verrouillé");
  assert.equal(rows[1]!.raison, "non disponible");
  assert.equal(causes(inconnus, 3), null);
  assert.equal(causes(inconnus, 2)!.demande, "non disponible");
});

test("filtres combinés, bornes de dates inclusives et recherche sans accents", () => {
  const events = [
    evenement(1, "result.rejected", { taskId: "T1", comment: "Corriger l’été" }, { time: "2026-12-21T23:59:59.999Z" }),
    evenement(2, "result.rejected", { taskId: "T1", comment: "Corriger l’été" }, { time: "2026-12-22T00:00:00.000Z" }),
    evenement(3, "result.rejected", { taskId: "T2", comment: "Corriger l’été" }),
    evenement(4, "apply.failed", { taskId: "T1", detail: "Corriger l’été" }),
    evenement(5, "result.rejected", { taskId: "T1", comment: "Corriger le printemps" }),
    evenement(6, "result.rejected", { taskId: "T1", comment: "Corriger l’été" }, { actor: { kind: "user", name: "Alex" } }),
    evenement(7, "result.rejected", { taskId: "T1", comment: "CORRIGER L’ÉTÉ" }, { time: "2026-12-22T23:59:59.999Z" }),
    evenement(8, "result.rejected", { taskId: "T1", comment: "Corriger l’été" }, { time: "2026-12-23T00:00:00.000Z" }),
  ];
  const filtres = { taskId: "T1", auteur: "ELODIE", famille: "validations" as const, du: "2026-12-22", au: "2026-12-22", texte: "L’ete" };
  assert.deepEqual(history(events, filtres).rows.map((row) => row.seq), [7, 2]);
  assert.deepEqual(history(events, { ...filtres, avant: 7 }).rows.map((row) => row.seq), [2]);
});

test("50 000 événements : pages par numéro et recherche complète en moins d’une seconde", () => {
  const events = Array.from({ length: 50_000 }, (_, i) =>
    evenement(2 * i + 1, "chat.message", { text: i ? "Message ordinaire" : "Demande précisée" }));
  const debut = performance.now();
  const premiere = history(events);
  const suivante = history(events, { avant: premiere.nextBefore! });
  const derniere = history(events, { avant: 400 });
  const trouve = history(events, { texte: "precisee" });
  const duree = performance.now() - debut;
  assert.equal(premiere.rows.length, 200);
  assert.equal(premiere.rows[0]!.seq, 99_999);
  assert.equal(premiere.nextBefore, 99_601);
  assert.equal(suivante.rows[0]!.seq, 99_599);
  assert.equal(derniere.rows.length, 200);
  assert.equal(derniere.nextBefore, null);
  assert.deepEqual(trouve.rows.map((row) => row.seq), [1]);
  assert.ok(duree < 1000, duree.toFixed(1) + " ms");
});

test("parcours d’une tâche refusée, corrigée et validée avec les seuls liens établis", () => {
  const events = [
    evenement(1, "chat.message", { text: "Autre demande" }),
    evenement(2, "plan.proposed", { planId: "P1", request: "Corriger la page", tasks: [{ taskId: "T1" }, { taskId: "T2" }] }),
    evenement(3, "plan.decided", { planId: "P1", decision: "accepted" }),
    evenement(4, "contract.accepted", { taskId: "T1", version: 1 }),
    evenement(5, "run.starting", { runId: "R1", taskId: "T1", contractVersion: 1 }),
    evenement(6, "result.rejected", { taskId: "T1", comment: "Corriger le titre" }, {
      change: { taskId: "T1", to: "ready", reason: "Correction demandée" },
    }),
    evenement(7, "contract.proposed", { taskId: "T1", contract: { objective: "Corriger le titre" } }),
    evenement(8, "contract.accepted", { taskId: "T1", version: 2 }),
    evenement(9, "run.starting", { runId: "R2", taskId: "T1", contractVersion: 2 }),
    evenement(10, "action.requested", { actionId: "A2", runId: "R2", request: { target: "index.html" } }),
    evenement(11, "action.answered", { actionId: "A2", allow: false }),
    evenement(12, "action.reconciled", { actionId: "A2", status: "denied" }),
    evenement(13, "action.requested", { actionId: "A3", runId: "R2", request: { target: "index.html" } }),
    evenement(14, "action.answered", { actionId: "A3", allow: true }),
    evenement(15, "action.started", { actionId: "A3" }),
    evenement(16, "action.finished", { actionId: "A3", ok: true }),
    evenement(17, "result.approved", { taskId: "T1" }, { change: { taskId: "T1", to: "validated", reason: "Accepté" } }),
  ];
  assert.deepEqual(taskStory(events, "T1").map((row) => row.seq), events.slice(1).map((e) => e.seq));
  assert.deepEqual(taskStory(events, "T2").map((row) => row.seq), [2, 3]);
  assert.deepEqual(taskStory(events, "T3"), []);
  assert.match(taskStory(events, "T1")[4]!.raison, /Corriger le titre/);
  const debut = causes(events, 5)!;
  assert.equal(debut.contrat?.seq, 2);
  assert.equal(debut.acceptation?.seq, 4);
  assert.equal(debut.lancement, null);
  const chaine = causes(events, 16)!;
  assert.equal(chaine.demande, "Corriger la page");
  assert.equal(chaine.plan?.seq, 2);
  assert.equal(chaine.decisionPlan?.seq, 3);
  assert.equal(chaine.contrat?.seq, 7);
  assert.equal(chaine.acceptation?.seq, 8);
  assert.equal(chaine.lancement?.seq, 9);
  assert.equal(chaine.demandeAction?.seq, 13);
  assert.equal(chaine.accord?.seq, 14);
  assert.equal(causes(events, 12)!.accord, null);
  assert.equal(causes(events, 14)!.accord, null);
  assert.equal(causes(events, 17)!.lancement, null);
  assert.equal(causes(events, 17)!.contrat, null);
});

test("le journal masque les secrets à l’affichage et de nouveau à l’export", () => {
  const secret = "ghp_" + "a".repeat(30);
  const texte = "<script>alert(1)</script>";
  const events = [evenement(1, "chat.message", { text: texte + "\n" + secret }),
    evenement(2, "extension", { password: "valeur-personnelle" })];
  const { rows } = history(events);
  assert.equal(rows[1]!.detail, texte + "\n[masqué]");
  assert.ok(!rows[0]!.detail.includes("valeur-personnelle"));
  assert.equal(history(events, { texte: secret }).rows.length, 0);
  const copie = exportText([{ ...rows[1]!, raison: "token=" + secret, detail: texte + "\n" + secret }]);
  assert.ok(copie.includes(texte + "\r\n[masqué]"));
  assert.ok(copie.includes("token=[masqué]"));
  assert.ok(!copie.includes(secret));
});

test("l’écran place le texte hostile dans le DOM et propose un détail et un lien natifs", async () => {
  class Noeud {
    nom: string;
    enfants: Noeud[] = [];
    textContent = "";
    href = "";
    type = "";
    constructor(nom: string) { this.nom = nom; }
    set innerHTML(_: string) { assert.fail("Insertion HTML"); }
    append(...noeuds: Noeud[]) { this.enfants.push(...noeuds); }
    replaceChildren(...noeuds: Noeud[]) { this.enfants = noeuds; }
    setAttribute() {}
    addEventListener() {}
    tous(): Noeud[] { return [this, ...this.enfants.flatMap((e) => e.tous())]; }
  }

  const original = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: { createElement: (nom: string) => new Noeud(nom) },
  });
  try {
    const url = new URL("../ui/journal.js", import.meta.url).href;
    const { monter } = await import(url);
    const texte = "<script>alert(1)</script>";
    const page = history([evenement(1, "agent.message", { taskId: "T été/1", text: texte })]);
    const racine = new Noeud("div");
    monter(racine, { charger: async () => page });
    await new Promise((r) => setImmediate(r));
    const noeuds = racine.tous();
    assert.ok(noeuds.some((n) => n.textContent === "Détail : " + texte));
    assert.ok(noeuds.some((n) => n.nom === "summary"));
    assert.ok(noeuds.some((n) => n.nom === "button" && n.type === "submit"));
    assert.equal(noeuds.find((n) => n.nom === "a")?.href, "#tache-T%20%C3%A9t%C3%A9%2F1");
    assert.ok(!noeuds.some((n) => n.nom === "script"));
  } finally {
    if (original) Object.defineProperty(globalThis, "document", original);
    else Reflect.deleteProperty(globalThis, "document");
  }
});
