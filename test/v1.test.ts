// « La V1 est réussie si » (Relay-Specs-V0.2.md), rejouée sans modèle ni quota.
// Chaque clic passe par le vrai serveur local, et Relay tourne dans un autre programme, tué pour de vrai.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { fork, spawnSync, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { checksDir } from "../src/checks.ts";

const LIMIT = 20_000;
const open = new Set<ChildProcess>();
// Un test raté ne doit pas laisser Relay ouvert.
after(() => { for (const p of open) p.kill("SIGKILL"); });

/** Relay vu comme la page le voit : une adresse, une clé, des demandes. */
class Relay {
  private child!: ChildProcess;
  private gone!: Promise<unknown>;
  private origin = "";
  private key = "";
  id = "";
  root: string;
  received: string;
  constructor(base: string) { this.root = path.join(base, "relay"); this.received = path.join(base, "consignes.jsonl"); }

  async start() {
    const p = this.child = fork(fileURLToPath(new URL("./v1-relay.ts", import.meta.url)), [this.root, this.received], { stdio: ["ignore", "pipe", "inherit", "ipc"] });
    open.add(p);
    this.gone = new Promise((r) => p.once("exit", (code) => { open.delete(p); r(code); }));
    const url = await new Promise<string>((ok, ko) => {
      let text = "";
      p.stdout!.on("data", (d) => { text += d; if (text.includes("\n")) ok(text.trim()); });
      p.once("exit", (c) => ko(new Error(`Relay s'est fermé au démarrage (code ${c})`)));
    });
    this.origin = new URL(url).origin;
    this.key = new URL(url).searchParams.get("cle")!;
  }
  async kill() { this.child.kill("SIGKILL"); await this.gone; }
  async close() { this.child.send("fermer"); assert.equal(await this.gone, 0, "Relay se ferme proprement"); }

  private http(method: string, where: string, body?: object): Promise<{ code: number; json: any }> {
    return new Promise((ok, ko) => {
      const q = http.request(this.origin + where, { method, headers: { "x-relay-key": this.key, ...(body ? { origin: this.origin, "content-type": "application/json" } : {}) } }, (r) => {
        let text = "";
        r.setEncoding("utf8").on("data", (d) => { text += d; }).on("end", () => ok({ code: r.statusCode!, json: r.headers["content-type"]?.startsWith("application/json") ? JSON.parse(text) : null }));
      });
      q.on("error", ko);
      q.end(body && JSON.stringify(body));
    });
  }
  async view(): Promise<any> { return (await this.http("GET", `/api/view?project=${this.id}`)).json; }
  async raw(name: string, data: object = {}) { return this.http("POST", `/api/${name}`, { project: this.id, ...data }); }
  async act(name: string, data: object = {}): Promise<any> {
    const r = await this.raw(name, data);
    assert.equal(r.code, 200, `${name} : ${r.json?.error}`);
    return r.json;
  }
  async refused(name: string, data: object, why: RegExp) {
    const r = await this.raw(name, data);
    assert.equal(r.code, 409, `${name} aurait dû être refusé`);
    assert.match(r.json.error, why);
  }
  async wait(what: string, check: (v: any) => unknown): Promise<any> {
    const end = Date.now() + LIMIT;
    for (;;) {
      const v = await this.view();
      if (check(v)) return v;
      if (Date.now() > end) throw new Error(`Toujours pas : ${what}. Tâches : ${JSON.stringify(v.tasks?.map((t: any) => [t.id, t.state, t.reason]))}. Demandes : ${v.pending?.length}`);
      await sleep(25);
    }
  }
  /** Attend la demande d'un agent sur ce fichier, et y répond comme X. */
  async allow(target: string) {
    const v = await this.wait(`une demande pour ${target}`, (v) => v.pending.some((a: any) => a.target === target));
    await this.act("answer", { action: v.pending.find((a: any) => a.target === target).id, allow: true });
  }
  state(id: string, state: string) { return this.wait(`${id} ${state}`, (v) => task(v, id)?.state === state); }
  get data() { return path.join(this.root, "projets", this.id); }
  copy(id: string, file: string) { return path.join(this.data, "workspaces", id, file); }
  journal(): any[] { return fs.readFileSync(path.join(this.data, "journal.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)); }
  launches(id: string, role = "work") { return this.journal().filter((e) => e.type === "run.starting" && e.data.taskId === id && e.data.role === role); }
  briefings(id: string, role = "work") { return fs.readFileSync(this.received, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((x) => x.task === id && x.role === role); }
}
const task = (v: any, id: string) => v.tasks.find((t: any) => t.id === id);

/** Un projet déjà commencé par X, avec Git s'il est là, des fins de ligne Windows et un secret. */
function project() {
  // Comme chez X : les données de Relay sont dans AppData, le projet non. L'isolation ne lit pas un projet placé dans AppData.
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "relay-v1-")), home = fs.mkdtempSync(path.join(process.cwd(), ".test-v1-"));
  test.after(() => fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const dir = path.join(home, "projet été");
  fs.mkdirSync(path.join(dir, "src/menu"), { recursive: true });
  fs.writeFileSync(path.join(dir, "src/menu/menu.js"), "ouvrir();\r\n");
  fs.writeFileSync(path.join(dir, "notes de X.txt"), Buffer.from([0xff, 0, 13, 10, 0xe9]));
  fs.writeFileSync(path.join(dir, ".env"), "CLE=secret");
  // Le vrai test du projet. Le fichier « lent » le bloque, pour tuer Relay pendant qu'il tourne. Il salit exprès son dossier.
  // Isolé, ce test ne voit que sa copie et les dépendances du projet : « lent » est donc dans node_modules.
  fs.mkdirSync(path.join(dir, "node_modules/outil"), { recursive: true });
  fs.writeFileSync(path.join(dir, "node_modules/outil/package.json"), "{}");
  fs.writeFileSync(path.join(dir, "package.json"), "{}");
  fs.mkdirSync(path.join(dir, "test"));
  fs.writeFileSync(path.join(dir, "test/menu.mjs"), `import fs from "node:fs";
fs.writeFileSync("trace-du-test.txt", String(process.pid));
if (fs.existsSync("node_modules/lent")) setInterval(() => { if (!fs.existsSync("node_modules/lent")) process.exit(1); }, 100);
else if (!fs.readFileSync("src/menu/menu.js", "utf8").includes("375")) { console.log("le menu reste ouvert"); process.exit(1); }
`);
  spawnSync("git", ["init", "-q"], { cwd: dir });
  return { base, dir };
}
/** Empreinte de chaque fichier, .git compris. */
function photo(dir: string): Record<string, string> {
  return Object.fromEntries((fs.readdirSync(dir, { recursive: true, withFileTypes: true })).filter((f) => f.isFile())
    .map((f) => path.join(f.parentPath, f.name)).sort()
    .map((f) => [path.relative(dir, f).split(path.sep).join("/"), createHash("sha256").update(fs.readFileSync(f)).digest("hex")]));
}
/** Une étape des specs : son nom apparaît dans l'erreur, et elle ne peut pas durer sans fin. */
async function step(name: string, run: () => Promise<void>) {
  const stop = new AbortController();
  try {
    await Promise.race([run(), sleep(2 * LIMIT, undefined, { signal: stop.signal }).then(() => { throw new Error("étape trop longue"); })]);
  } catch (e: any) { e.message = `Étape « ${name} » : ${e.message}`; throw e; } finally { stop.abort(); }
}
const COMMENT = "Garde aussi la touche Échap";

test("La V1 est réussie si : le parcours de X, de la demande à la validation", { timeout: 120_000 }, async () => {
  const { base, dir } = project(), before = photo(dir);
  const untouched = (when: string) => assert.deepEqual(photo(dir), before, `le projet de X a changé ${when}`);
  const relay = new Relay(base);
  await relay.start();

  await step("1. X ouvre le projet et décrit une modification", async () => {
    relay.id = (await relay.act("addProject", { dir })).project;
    await relay.act("ask", { text: "Le menu reste ouvert sur mobile" });
    untouched("à l'ouverture");
  });

  await step("2. Atlas pose sa question, puis montre un plan de deux tâches", async () => {
    let v = await relay.wait("la question d'Atlas", (v) => !v.atlas && v.feed.some((f: any) => f.who === "Atlas"));
    assert.match(v.feed.at(-1).text, /quelle largeur/);
    assert.equal(v.plans.length, 0, "pas de plan avant la réponse");
    await relay.act("ask", { text: "À partir de 375 px" });
    v = await relay.wait("le plan", (v) => v.plans.length === 1 && !v.atlas);
    assert.deepEqual(v.tasks.map((t: any) => [t.id, t.state, t.agent.tool, t.reviewer?.tool]), [["T1", "draft", "claude", "codex"], ["T2", "draft", "codex", undefined]]);
    assert.notEqual(task(v, "T1").agent.name, task(v, "T1").reviewer.name);
    await relay.refused("launch", { task: "T1" }, /./);
    assert.equal(relay.launches("T1").length + relay.launches("T2").length, 0, "l'aperçu ne lance rien");
    untouched("pendant l'aperçu du plan");
  });

  await step("3. X accepte, les agents travaillent dans leur copie", async () => {
    await relay.act("acceptPlan", { plan: (await relay.view()).plans[0].id });
    // Deux clics de suite ne lancent pas deux agents.
    await relay.refused("launch", { task: "T1" }, /déjà/);
    await relay.allow("src/menu/menu.js");
    await relay.allow("src/menu/menu.css");
    await relay.act("launch", { task: "T2" });
    await relay.allow("docs/menu.md");
    const v = await relay.state("T2", "awaiting_approval");
    assert.equal(task(v, "T1").state, "running");
    untouched("pendant le travail");
  });

  const done = () => fs.readFileSync(relay.copy("T1", "src/menu/menu.js"), "utf8");
  await step("4. Relay est tué pendant le travail, puis rouvert", async () => {
    const events = relay.journal().length;
    assert.equal(relay.journal().filter((e) => e.type === "action.started" && e.data.taskId === "T1").length, 2);
    await relay.kill();
    await relay.start();
    const v = await relay.view();
    assert.equal(task(v, "T1").state, "interrupted", "le travail coupé est interrompu");
    assert.equal(task(v, "T2").state, "awaiting_approval", "le travail fini reste fini");
    assert.equal(done(), "fermer(375);\r\n", "le fichier déjà écrit est intact");
    const j = relay.journal();
    assert.deepEqual(j.filter((e) => e.type === "action.reconciled").map((e) => e.data.status), ["not_done"]);
    assert.equal(j[events].type === "action.reconciled" || j[events].type === "run.ended", true, "la suite du journal commence à la reprise");
    await sleep(300);
    assert.equal(relay.launches("T1").length + relay.launches("T2").length, 2, "rien n'est relancé sans X");
    await relay.act("launch", { task: "T1" });
    await relay.allow("src/menu/menu.css");
    await relay.wait("T1 à vérifier", (v) => task(v, "T1").checks.length);
    assert.equal(relay.launches("T1").length, 2);
    assert.equal(relay.journal().filter((e) => e.type === "action.finished" && e.data.ok && e.actor.name === "Nova").length, 3, "menu.js n'est écrit qu'une fois");
    untouched("après la coupure");
  });

  // Sans isolation prouvée, le clic sur « Lancer les tests » ne lance rien : X doit accepter de s'en passer.
  const runT1 = async () => {
    await relay.act("runChecks", { task: "T1" });
    const v = await relay.wait("l'isolation de T1 décidée", (v) => task(v, "T1").checkIsolation?.level === "isolé" || (!task(v, "T1").checking && task(v, "T1").checksWithoutIsolation.length));
    const [check] = task(v, "T1").checksWithoutIsolation;
    if (check) await relay.act("runCheckWithoutIsolation", { task: "T1", checkId: check.checkId });
  };
  const proofs = async () => (await relay.act("diff", { task: "T1" })).proofs.map((p: any) => [p.kind, p.status]);
  await step("4 bis. Relay est aussi tué pendant un test du projet", async () => {
    assert.equal(relay.journal().filter((e) => e.type === "check.started").length, 0, "aucun test sans l'accord de X");
    const slow = path.join(dir, "node_modules/lent"), root = checksDir(path.join(base, "relay/projets", relay.id));
    // Les dossiers de l'isolation apparaissent et disparaissent pendant la lecture.
    const trace = () => { try { return fs.readdirSync(root, { recursive: true, encoding: "utf8" }).find((f) => path.basename(f) === "trace-du-test.txt"); } catch { return undefined; } };
    let pid = 0;
    fs.writeFileSync(slow, "");
    await runT1();
    await relay.wait("le test commencé", () => { const f = trace(); pid = f ? Number(fs.readFileSync(path.join(root, f), "utf8")) : 0; return pid > 0; });
    await relay.kill();
    if (process.platform === "win32") {
      // Le groupe de Windows ferme le test avec Relay. Sous Linux, il continue : ce cas n'existe que pour le développement.
      const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
      for (let i = 0; i < 100 && alive(); i++) await sleep(50);
      assert.equal(alive(), false, "le test du projet est fermé avec Relay");
    }
    fs.rmSync(slow);
    await relay.start();
    const v = await relay.view();
    assert.deepEqual([task(v, "T1").state, task(v, "T1").checking, task(v, "T1").checks], ["to_verify", false, ["node test/menu.mjs"]], "le test coupé ne compte pas comme réussi");
    await sleep(300);
    assert.equal(relay.journal().filter((e) => e.type === "check.started").length, 1, "le test n'est pas relancé sans X");
    await runT1();
    await relay.wait("le test réussi", (v) => !task(v, "T1").checks.length && !task(v, "T1").checking);
    assert.deepEqual(await proofs(), [["manual", "non testé"], ["command", "réussi"]]);
    assert.ok(!fs.existsSync(relay.copy("T1", "trace-du-test.txt")), "le test ne salit pas la copie de l'agent");
    untouched("pendant les tests");
  });

  await step("3 bis. Le vérificateur contrôle avec l'autre outil", async () => {
    await relay.refused("approve", { task: "T1" }, /état/);
    await relay.act("launch", { task: "T1" });
    const v = await relay.state("T1", "awaiting_approval");
    const [review] = relay.launches("T1", "review");
    assert.deepEqual([review.data.agent.tool, review.data.agent.name], ["codex", "Vega"]);
    assert.equal(task(v, "T1").review.ok, true);
    assert.match(relay.briefings("T1", "review")[0].briefing, /\+fermer\(375\)/, "le vérificateur reçoit les changements");
  });

  await step("5. X refuse, l'agent corrige, l'ancienne preuve ne compte plus", async () => {
    await relay.refused("reject", { task: "T1", comment: "  " }, /corriger/);
    await relay.act("reject", { task: "T1", comment: COMMENT });
    await relay.allow("src/menu/menu.js");
    const v = await relay.wait("la correction à vérifier", (v) => task(v, "T1").state === "to_verify" && !task(v, "T1").active);
    const last = relay.briefings("T1").at(-1);
    assert.deepEqual(last.comments, [COMMENT]);
    assert.ok(last.briefing.includes(COMMENT), "la consigne contient le commentaire");
    assert.ok(done().includes(COMMENT));
    assert.equal(task(v, "T1").toReview, true, "l'ancien avis ne vaut plus pour cette version");
    assert.deepEqual(await proofs(), [["manual", "non testé"], ["command", "obsolète"]]);
    await relay.act("launch", { task: "T1" });
    await relay.wait("le second avis", (v) => !task(v, "T1").active && !task(v, "T1").toReview);
    assert.equal(task(await relay.view(), "T1").state, "to_verify", "l'avis ne remplace pas le test");
    await relay.refused("approve", { task: "T1" }, /état/);
    await runT1();
    await relay.state("T1", "awaiting_approval");
    const prints = relay.journal().filter((e) => e.type === "evidence.added" && e.data.taskId === "T1" && e.data.evidence.kind === "review").map((e) => e.data.evidence.fingerprint);
    assert.equal(new Set(prints).size, 2, "chaque avis porte sur sa version exacte");
    untouched("pendant la correction");
  });

  await step("6. X voit les changements, approuve, et eux seuls arrivent dans le projet", async () => {
    const { files, conflicts, vu } = await relay.act("diff", { task: "T1" });
    assert.deepEqual(files.map((f: any) => f.path).sort(), ["src/menu/menu.css", "src/menu/menu.js"]);
    assert.ok(files.some((f: any) => f.text.includes("-ouvrir();")) && files.some((f: any) => f.text.includes("+fermer(375);")));
    assert.deepEqual(conflicts, []);
    assert.deepEqual(await proofs(), [["manual", "non testé"], ["command", "réussi"]], "X voit ce qui est testé et ce qui ne l'est pas");
    const copies = ["src/menu/menu.js", "src/menu/menu.css"].map((f) => fs.readFileSync(relay.copy("T1", f)));
    await relay.refused("approve", { task: "T1" }, /lus/);
    await relay.act("approve", { task: "T1", vu });
    await relay.refused("approve", { task: "T1" }, /état/);
    const now = photo(dir);
    assert.deepEqual(["src/menu/menu.js", "src/menu/menu.css"].map((f) => fs.readFileSync(path.join(dir, f))), copies, "exactement les fichiers approuvés");
    const changed = (a: Record<string, string>) => [...new Set([...Object.keys(a), ...Object.keys(before)])].filter((f) => a[f] !== before[f]).sort();
    assert.deepEqual(changed(now), ["src/menu/menu.css", "src/menu/menu.js"]);
    await relay.act("approve", { task: "T2", vu: (await relay.act("diff", { task: "T2" })).vu });
    assert.deepEqual(changed(photo(dir)), ["docs/menu.md", "src/menu/menu.css", "src/menu/menu.js"]);
  });

  await step("7. Le journal retrouve chaque étape, dans l'ordre et avec son auteur", async () => {
    const { rows } = await relay.act("history", { parcours: "T1" });
    let at = -1;
    for (const [auteur, type, detail] of [
      ["Atlas", "plan.proposed"], ["X", "contract.accepted"], ["X", "run.starting", "travail"], ["X", "action.answered"],
      ["Relay", "run.ended", "crash"], ["X", "run.starting", "travail"], ["X", "check.started"], ["Relay", "check.ended"], ["X", "check.started"], ["Relay", "check.ended"], ["X", "run.starting", "vérification"], ["Vega", "evidence.added", "revue"],
      ["X", "result.rejected"], ["X", "run.starting", "travail"], ["X", "run.starting", "vérification"], ["Vega", "evidence.added", "revue"], ["X", "check.started"], ["Relay", "check.ended"],
      ["X", "apply.started"], ["X", "result.approved"],
    ] as [string, string, string?][]) {
      const next = rows.findIndex((r: any, i: number) => i > at && r.type === type && r.auteur === auteur && (!detail || r.detail.includes(detail)));
      assert.ok(next > at, `« ${type} » par ${auteur}${detail ? ` (${detail})` : ""} manque après la ligne ${at}`);
      at = next;
    }
    assert.ok(rows.some((r: any) => r.type === "result.rejected" && r.raison.includes(COMMENT)));
    const all = await relay.act("history", { filtres: {} });
    assert.equal(all.rows.filter((r: any) => r.type === "chat.message" && r.auteur === "X").length, 2);
    const { causes } = await relay.act("history", { seq: rows[at].seq });
    assert.match(causes.demande, /375/, "la validation remonte jusqu'à la demande");
    assert.ok(!JSON.stringify(all).includes("CLE=secret"));
  });

  await step("Mesures séparées, puis tout est retrouvé après une fermeture normale", async () => {
    const { usage } = await relay.view();
    assert.deepEqual([usage.launches, usage.atlasLaunches], [8, 2]);
    // Deux travaux de T1, celui de T2 et deux relectures. Le lancement tué n'a rien annoncé.
    assert.deepEqual(usage.tokens, { input: 340, output: 34, cacheRead: 0, cacheWrite: 0 });
    assert.equal(usage.workMsIsMinimum, true, "le temps du lancement tué est un minimum");
    const kept = await relay.view();
    await relay.close();
    await relay.start();
    const again = await relay.view();
    assert.deepEqual(again.tasks, kept.tasks);
    await relay.close();
  });
});

test("Relay tué avec trois tâches ouvertes : finie, interrompue et incertaine, puis reprise en automatique", { timeout: 90_000 }, async () => {
  const { base, dir } = project(), before = photo(dir), sent = path.join(base, "envois.txt");
  const relay = new Relay(base);
  await relay.start();
  await step("trois tâches en même temps", async () => {
    relay.id = (await relay.act("addProject", { dir })).project;
    await relay.act("ask", { text: `Essai de coupure\njournal : ${sent}` });
    await relay.act("acceptPlan", { plan: (await relay.wait("le plan", (v) => v.plans.length && !v.atlas)).plans[0].id });
    await relay.allow("src/menu/menu.js");
    await relay.allow("src/menu/menu.css");
    await relay.act("launch", { task: "T2" });
    await relay.allow("docs/menu.md");
    await relay.state("T2", "awaiting_approval");
    await relay.act("launch", { task: "T3" });
    await relay.allow(sent);
    await relay.wait("l'envoi", () => fs.existsSync(sent));
    await relay.act("mode", { mode: "auto" });
  });
  await step("trois classements au retour", async () => {
    await relay.kill();
    await relay.start();
    // En automatique, seule la tâche interrompue repart, une fois, jusqu'à la décision de X.
    // Un test du projet part seul si l'isolation est prouvée. Sinon il attend X, qui choisit ici de s'en passer.
    const ended = await relay.wait("T1 testée ou en attente de X", (v) => task(v, "T1").state === "awaiting_approval" || (!task(v, "T1").toReview && !task(v, "T1").active && task(v, "T1").checkIsolation?.level === "bloqué"));
    const alone = relay.journal().filter((e) => e.type === "check.started");
    assert.ok(alone.every((e) => e.data.level === "isolé"));
    if (process.env.RELAY_TEST_MXC === "1") assert.equal(alone.length, 1, "avec l'isolation, le test part seul");
    if (task(ended, "T1").state !== "awaiting_approval") await relay.act("skipChecks", { task: "T1" });
    const v = await relay.state("T1", "awaiting_approval");
    assert.deepEqual(v.tasks.map((t: any) => [t.id, t.state]), [["T1", "awaiting_approval"], ["T2", "awaiting_approval"], ["T3", "uncertain"]]);
    assert.deepEqual(relay.journal().filter((e) => e.type === "run.ended" && e.data.outcome === "crash").map((e) => [e.data.taskId, e.change.to]), [["T1", "interrupted"], ["T3", "uncertain"]]);
    assert.deepEqual(["T1", "T2", "T3"].map((t) => relay.launches(t).length), [2, 1, 1]);
    await relay.refused("launch", { task: "T3" }, /état/);
  });
  await step("une seconde coupure ne change rien, et X tranche", async () => {
    await relay.kill();
    await relay.start();
    const v = await relay.view();
    assert.deepEqual(v.tasks.map((t: any) => t.state), ["awaiting_approval", "awaiting_approval", "uncertain"]);
    await sleep(300);
    assert.deepEqual(["T1", "T2", "T3"].map((t) => relay.launches(t).length), [2, 1, 1]);
    await relay.refused("resolve", { task: "T3", answers: {} }, /état/);
    // Sans autre demande : mettre en pause d'abord, pour lire l'état avant la relance automatique.
    await relay.act("pause", { paused: true });
    await relay.act("resolve", { task: "T3", answers: { [task(v, "T3").uncertain[0].id]: "done" } });
    assert.equal(task(await relay.view(), "T3").state, "interrupted");
    await relay.act("pause", { paused: false });
    await relay.state("T3", "awaiting_approval");
    assert.equal(fs.readFileSync(sent, "utf8"), "envoi\n", "un seul envoi");
    assert.deepEqual(photo(dir), before, "rien dans le projet sans l'accord de X");
    await relay.close();
  });
});
