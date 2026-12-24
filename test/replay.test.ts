import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { ATLAS, USER } from "../src/engine.ts";
import { Journal } from "../src/journal.ts";
import { causesReplay, rejouer } from "../src/replay.ts";
import type { EventRecord, State, TaskState } from "../src/types.ts";
import { contract, good, open, sandbox } from "./helpers.ts";

const etats = (s: State) => Object.fromEntries(Object.values(s.tasks).map((t) => [t.id, t.state]));
const secret = "ghp_" + "a".repeat(30);

function evenement(seq: number, type: string, data: EventRecord["data"] = {}, change?: EventRecord["change"]): EventRecord {
  return { seq, type, data, change, time: "2026-12-23T12:00:00Z", actor: USER, prev: "", sum: "" };
}

test("le Replay suit le moteur à chaque étape, du plan simulé à l’accord après correction", async () => {
  const base = sandbox();
  const observes = new Map<number, ReturnType<typeof etats>>();
  let lireEtat: (() => State) | undefined;
  const e = await open(base, (ctx) => ctx.role === "plan"
    ? { steps: [], plan: { taches: [{ objectif: "Changer le texte", perimetre: ["src/a.txt"], criteres: ["Texte changé"] }] } }
    : ctx.comments.length ? good : { steps: [{ kind: "write_file", target: "src/a.txt", content: "première version" }] },
  false, { onEvent: (event) => {
    const state = lireEtat?.();
    observes.set(event.seq, state ? etats(state) : {});
  } });

  try {
    lireEtat = () => e.state;
    e.setMode(USER, "auto");
    await e.askAtlas(USER, "Changer le texte", { name: "Atlas", tool: "sim" }, [{ tool: "sim", label: "Simulation" }]);
    await e.atlasSettled();
    const plan = e.state.plans[0]!;
    const id = plan.taskIds[0]!;
    e.acceptPlan(USER, plan.id);
    await e.launch(ATLAS, id);
    await e.settled(id);
    e.reject(USER, id, "À corriger, " + secret);
    await e.launch(ATLAS, id);
    await e.settled(id);
    e.approve(USER, id);

    const fichier = path.join(base, "donnees", "journal.jsonl");
    const avant = fs.readFileSync(fichier);
    const page = rejouer(e.events);
    assert.deepEqual(page.etapes.map(({ seq, etats }) => [seq, etats]), [...observes]);
    assert.deepEqual(page.etapes.at(-1)?.etats, etats(e.state));
    assert.equal(page.etapes.find((etape) => etape.titre === "Plan proposé")?.etats[id], "draft");

    const refuse = e.events.find((event) => event.type === "result.rejected")!;
    const refuseEtape = page.etapes.find((etape) => etape.seq === refuse.seq)!;
    assert.match(refuseEtape.raison, /À corriger, \[masqué\]/);
    assert.equal(refuseEtape.etats[id], "ready");
    assert.equal(page.etapes.at(-1)?.etats[id], "validated");
    assert.ok(rejouer(e.events, id).etapes.every((etape) => etape.etats[id]));
    assert.ok(page.etapes.some((etape) => etape.fichiers.includes("src/a.txt")));
    assert.equal(fs.readFileSync(path.join(base, "projet", "src", "a.txt"), "utf8"), "après");
    assert.deepEqual(fs.readFileSync(fichier), avant);
    assert.ok(!JSON.stringify(page).includes(secret));
  } finally {
    await e.close();
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("le filtre est appliqué après reconstruction et les pages restent chronologiques", () => {
  const c = contract();
  const events = [
    evenement(1, "plan.proposed", { planId: "P1", tasks: [{ taskId: "T1", contract: c }] }),
    evenement(2, "task.created", { taskId: "T2", contract: c }),
    ...Array.from({ length: 201 }, (_, i) => evenement(i + 3, "task.note", { taskId: "T1", noteId: i, text: "Suite" })),
  ];
  const page = rejouer(events, "T1");
  assert.deepEqual(page.taches, ["T1", "T2"]);
  assert.deepEqual(page.etapes.map((e) => e.seq), Array.from({ length: 200 }, (_, i) => i + 4));
  assert.deepEqual(page.etapes[0]?.etats, { T1: "draft", T2: "draft" });
  assert.equal(page.nextBefore, 4);
  const ancienne = rejouer(events, "T1", page.nextBefore!);
  assert.deepEqual(ancienne.etapes.map((e) => e.seq), [1, 3]);
  assert.deepEqual(ancienne.etapes[0]?.etats, { T1: "draft" });
  assert.equal(ancienne.nextBefore, null);
  assert.deepEqual(rejouer(events, "T99").etapes, []);
});

test("un journal de simulation rejoué par étapes donne le même résultat à la réouverture du moteur", async () => {
  const base = sandbox();
  const dataDir = path.join(base, "donnees");
  fs.mkdirSync(dataDir);
  const journal = new Journal(dataDir);
  const taskId = "T1";
  const attendus: TaskState[] = [];
  function noter(type: string, data: EventRecord["data"], etat: TaskState, transition = true) {
    journal.append(type, USER, { taskId, ...data }, transition ? { taskId, to: etat, reason: type } : undefined);
    attendus.push(etat);
  }
  try {
    journal.open();
    journal.append("project.opened", USER, { projectDir: fs.realpathSync.native(path.join(base, "projet")) });
    const c = contract();
    noter("plan.proposed", { planId: "P1", tasks: [{ taskId, contract: c }] }, "draft", false);
    noter("contract.accepted", { version: 1 }, "ready");
    noter("plan.decided", { planId: "P1", decision: "accepted" }, "ready", false);
    for (const runId of ["R1", "R2"]) {
      noter("run.starting", { runId, role: "work", agent: c.agent, contractVersion: 1 }, "running");
      noter("run.ended", { runId, outcome: "done", workMs: 1 }, "to_verify");
      noter("task.changed", {}, "awaiting_approval");
      if (runId === "R1") noter("result.rejected", { comment: "Revoir le texte" }, "ready");
    }
    noter("result.approved", { fingerprint: "simulation" }, "validated");
    journal.close();

    const e = await open(base);
    try {
      const fichier = path.join(dataDir, "journal.jsonl");
      const avant = fs.readFileSync(fichier);
      const { etapes } = rejouer(e.events);
      assert.deepEqual(etapes.slice(1, attendus.length + 1).map((etape) => etape.etats[taskId]), attendus);
      assert.deepEqual(etapes.at(-1)?.etats, etats(e.state));
      assert.deepEqual(fs.readFileSync(fichier), avant);
    } finally { await e.close(); }
  } finally {
    journal.close();
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("anciens événements, transition inconnue, causes liées et chemins attestés", () => {
  const id = "T-" + secret;
  const events = [
    evenement(1, "task.created", { taskId: id, contract: contract() }),
    evenement(2, "ancienne.extension", { taskId: id, files: ["fantome.txt"] }, { taskId: id, to: "ready", reason: secret }),
    { ...evenement(3, "handover.accepted", { taskId: id }), actor: undefined } as unknown as EventRecord,
    evenement(4, "action.requested", { taskId: id, actionId: "A1", request: { target: "src/" + secret + ".txt" } }),
    evenement(5, "action.answered", { actionId: "A1", allow: false }),
    evenement(6, "chat.message", { files: [{ path: "src/joint.txt" }, { path: "src/joint.txt" }] }),
    evenement(7, "type." + secret, { note: secret }),
  ];
  const avant = structuredClone(events);
  const page = rejouer(events);
  assert.deepEqual(events, avant);
  assert.deepEqual(page.etapes[1]?.etats, { "T-[masqué]": "ready" });
  assert.deepEqual(page.etapes[1]?.fichiers, []);
  assert.equal(page.etapes[2]?.auteur, "non disponible");
  assert.deepEqual(page.etapes[4]?.fichiers, ["src/[masqué].txt"]);
  assert.deepEqual(page.etapes[5]?.fichiers, ["src/joint.txt"]);
  assert.deepEqual(rejouer(events, page.taches[0]).etapes.map((e) => e.seq), [1, 2, 3, 4, 5]);
  const causes = causesReplay(events, 5);
  assert.deepEqual(causes?.["demandeAction"], { seq: 4, auteur: USER.name, titre: "Autorisation demandée" });
  assert.equal(causesReplay(events, 99), null);
  assert.ok(!JSON.stringify({ page, causes }).includes(secret));
});

test("l’écran sélectionne la tâche et traverse les pages avec les commandes natives", async () => {
  class Noeud {
    enfants: Noeud[] = [];
    attributs = new Map<string, string>();
    actions = new Map<string, () => void>();
    textContent = "";
    value = "";
    type = "";
    readonly nom: string;
    constructor(nom: string) { this.nom = nom; }
    set innerHTML(_: string) { assert.fail("Insertion HTML"); }
    append(...enfants: Noeud[]) { this.enfants.push(...enfants); }
    replaceChildren(...enfants: Noeud[]) { this.enfants = enfants; }
    setAttribute(nom: string, valeur: string) { this.attributs.set(nom, valeur); }
    getAttribute(nom: string) { return this.attributs.get(nom); }
    addEventListener(nom: string, action: () => void) { this.actions.set(nom, action); }
    tous(): Noeud[] { return [this, ...this.enfants.flatMap((e) => e.tous())]; }
  }
  const original = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", { configurable: true, value: { createElement: (nom: string) => new Noeud(nom) } });
  try {
    const { monter } = await import(new URL("../ui/replay.js", import.meta.url).href);
    const boite = new Noeud("div");
    const events = [
      evenement(1, "task.created", { taskId: "T1", contract: contract() }),
      ...Array.from({ length: 200 }, (_, i) => evenement(i + 2, "task.note", { taskId: "T1", text: "Suite" })),
    ];
    const demandes: unknown[] = [];
    monter(boite, {
      charger: async (options: { taskId: string; avant?: number }) => {
        demandes.push(options);
        return rejouer(events, options.taskId, options.avant);
      },
      chargerCauses: async (seq: number) => causesReplay(events, seq),
    });
    const attendre = () => new Promise((resolve) => setImmediate(resolve));
    await attendre();
    const cherche = (nom: string, texte?: string) => boite.tous()
      .find((n) => n.nom === nom && (texte === undefined || n.textContent === texte))!;
    const statut = () => boite.tous().find((n) => n.getAttribute("role") === "status")!.textContent;
    assert.match(statut(), /nº 201$/);
    const select = cherche("select");
    select.value = "T1";
    select.actions.get("change")!();
    await attendre();
    assert.deepEqual(demandes.at(-1), { taskId: "T1", avant: undefined });
    const curseur = cherche("input");
    assert.equal(curseur.type, "range");
    curseur.value = "1";
    curseur.actions.get("input")!();
    assert.match(statut(), /nº 2$/);
    cherche("button", "Précédent").actions.get("click")!();
    await attendre();
    assert.deepEqual(demandes.at(-1), { taskId: "T1", avant: 2 });
    assert.match(statut(), /nº 1$/);
    cherche("button", "Suivant").actions.get("click")!();
    await attendre();
    assert.deepEqual(demandes.at(-1), { taskId: "T1", avant: 202 });
    assert.match(statut(), /nº 2$/);
  } finally {
    if (original) Object.defineProperty(globalThis, "document", original);
    else Reflect.deleteProperty(globalThis, "document");
  }
});
