import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { App } from "../src/app.ts";
import { Engine, USER } from "../src/engine.ts";
import { redact } from "../src/redact.ts";
import { ready } from "./helpers.ts";

const pem = "-----BEGIN RSA PRIVATE KEY-----\r\nFAUXCORPS\r\n-----END RSA PRIVATE KEY-----";
const key = "sk-FAUXSECRETFAUXSECRET";

async function setup(t: TestContext, onDelta: (id: string, text: string) => void = () => {}) {
  const base = fs.mkdtempSync(path.resolve("test/essai secrets é-"));
  const projectDir = path.join(base, "projet");
  fs.mkdirSync(projectDir);
  const e = await Engine.open({ projectDir, dataDir: path.join(base, "data"), adapters: {}, onDelta });
  t.after(async () => { await e.close(); fs.rmSync(base, { recursive: true, force: true }); });
  return { e, base };
}

test("guillemets, échappements et code ordinaire", () => {
  for (const s of ['{"password":"FAUX MOT"}', "'token': 'FAUX'", '"api-key" = "mot\\" FAUX"', "Authorization: Bearer FAUX"]) {
    assert.doesNotMatch(redact(s), /FAUX/);
    assert.match(redact(s), /\[masqué\]/);
  }
  for (const s of ["DB_PASSWORD=FAUX", "accessToken: 'FAUX'", "password: Tre(9FAUX!", "secret = FAUX;", "token=FAUX.FAUX", 'const token = "FAUX";', "password: stringFAUX", "password=true-FAUX"]) assert.doesNotMatch(redact(s), /FAUX/, s);
  for (const code of ["password: string, token = getToken()", "secret: boolean;", "token: string | null", "const token = randomBytes(32).toString('base64url');",
    "if (token === given) return", "const token = await read();", "token = this.opt.token;", "password: process.env.PASS,", 'let secret = "";', "token => !!token", "`token=${token}`"]) assert.equal(redact(code), code);
});

test("direct immédiat et secrets coupés à chaque position", async (t) => {
  let out = "";
  const { e } = await setup(t, (_id: string, text: string) => { out += text; });
  const engine = e as any;
  engine.state.runs.R = { agent: { name: "Atlas" }, role: "plan" };
  for (const secret of [key, pem, '"password": "FAUX MOT"', "token=FAUX", "Authorization: Bearer FAUX",
    "mot de passe : FAUX", "ghp_FAUXSECRETFAUXSECRET", "eyJFAUXSECRET.FAUXSECRET.FAUX", "AKIAFAUXFAUXFAUXFAUX"]) {
    for (let i = 1; i < secret.length; i++) {
      const live = {};
      const send = (text: string) => engine.onLine("R", live, JSON.stringify({ t: "delta", text }));
      out = "";
      send("Bonjour ! ");
      assert.equal(out, "Bonjour ! ");
      send(secret.slice(0, i));
      send(secret.slice(i) + " fin ! ");
      assert.equal(out, "Bonjour ! " + redact(secret) + " fin ! ");
    }
  }
});

test("la clé entière disparaît avant extraction de la mémoire", async (t) => {
  const { e, base } = await setup(t);
  const engine = e as any;
  engine.state.runs.R = { id: "R", taskId: "", agent: { name: "Atlas" }, role: "plan" };
  engine.onLine("R", { remembered: 0 }, JSON.stringify({ t: "message", text: "MEMOIRE fait : " + pem + "\r\nSuite" }));
  assert.doesNotMatch(fs.readFileSync(path.join(base, "data/journal.jsonl"), "utf8"), /FAUXCORPS/);
  assert.equal(e.state.memory[0]?.texte, "[masqué]");
  assert.equal(e.events.at(-1)?.data.text, "Suite");
});

test("Atlas reçoit le message masqué et X est averti", async (t) => {
  const { e } = await setup(t);
  const engine = e as any;
  engine.opt.adapters.sim = {};
  engine.start = (_actor: unknown, ctx: { request: string }) => ctx.request;
  const request = await e.askAtlas(USER, "Voici " + key, { name: "Atlas", tool: "sim" });
  assert.equal(request, "Voici [masqué]");
  assert.match(e.events.find(x => x.type === "chat.message")!.data.text, /Relay.*secret/);
});

test("la carte et les arguments proposés ne gardent aucun secret", async (t) => {
  const { e, base } = await setup(t);
  const task = ready(e);
  const app = new App(base, {}) as any;
  app.engine = async () => e;
  try {
    await app.propose("p", { name: "reject", args: { task, comment: '{"password":"FAUX MOT"}' } });
    const card = app.card("p", e);
    assert.match(card.text, /\[masqué\]/);
    assert.doesNotMatch(JSON.stringify(app.cards.get("p")), /FAUX/);
  } finally { await app.close(); }
});

test("aperçu d’une demande déjà en attente", async t => {
  const { e, base } = await setup(t);
  const app = new App(base, {}) as any;
  app.engine = async () => e;
  app.config.projects.push({ id: "p", name: "Projet", dir: e.state.projectDir });
  const state = e.state as any;
  state.runs.R = { agent: { name: "Atlas" }, ended: {} };
  state.actions.A = { id: "A", taskId: "T1", runId: "R", status: "waiting",
    request: { kind: "write_file", target: "a.txt", preview: key } };
  try {
    assert.equal((await app.view("p")).pending[0].preview, "[masqué]");
  } finally { await app.close(); }
});

test("temps sur 200 Kio piégés", t => {
  for (const motif of ["password=" + " ".repeat(204791), 'token="\\', "-----BEGIN A ", "eyJ" + "a".repeat(1000) + ".", "eyJ-"]) {
    const s = motif.repeat(Math.ceil(204800 / motif.length)).slice(0, 204800);
    const start = performance.now();
    redact(s);
    const ms = performance.now() - start;
    t.diagnostic(motif.slice(0, 12) + " → " + ms.toFixed(2) + " ms");
    assert.ok(ms < 1000);
  }
});
