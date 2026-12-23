import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { App } from "../src/app.ts";
import { Engine, USER } from "../src/engine.ts";
import { redact, redactDelta } from "../src/redact.ts";
import { ready } from "./helpers.ts";

const pem = "-----BE" + "GIN RSA PRIVATE KEY-----\r\nFAUXCORPS\r\n-----END RSA PRIVATE KEY-----";
const key = "s" + "k-FAUXSECRETFAUXSECRET";
const mask = "[masqué]";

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
    "mot de passe : FAUX", "gh" + "p_FAUXSECRETFAUXSECRET", "ey" + "JFAUXSECRET.FAUXSECRET.FAUX", "AK" + "IAFAUXFAUXFAUXFAUX"]) {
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

test("formes publiques, en bloc et à chaque coupure du direct", () => {
  const cases: [string, string][] = [
    ["AI" + "za" + "Aa-_123".repeat(5), mask],
    ...["a", "b", "e", "p", "r", "s"].map<[string, string]>(letter => ["xo" + "x" + letter + "-123-456-Faux", mask]),
    ["xa" + "pp-1-F123-456-Faux", mask],
    ["sk_" + "live_123Faux", mask],
    ["sk_" + "test_123Faux", mask],
    ["rk_" + "live_123Faux", mask],
    ["wh" + "sec_123Faux", mask],
    ["gl" + "pat-" + "Aa_1".repeat(5), mask],
    ["np" + "m_" + "Aa1".repeat(12), mask],
    ["h" + "f_" + "Ab".repeat(17), mask],
    ["AS" + "IA" + "A1".repeat(8), mask],
    ["Bea" + "rer\tFaux._~+/12==", "Bearer\t" + mask],
    ["BEA" + "RER Faux." + "sk_" + "test_Faux", "BEARER " + mask],
    ["https://nom:" + "FA%40UX" + "@hôte/chemin", "https://nom:" + mask + "@hôte/chemin"],
    ["postgres://nom:" + "FA:UX" + "@[::1]:5432/base", "postgres://nom:" + mask + "@[::1]:5432/base"],
    ["https://token:" + "FAUX" + "@hôte", "https://token:" + mask + "@hôte"],
    ['connectionString="postgres://nom:' + "FAUX" + '@hôte/base"', 'connectionString="postgres://nom:' + mask + '@hôte/base"'],
    ["client_secret=" + "FAUX", "client_secret=" + mask],
    ['"private_key": ' + '"FAUX MOT"', '"private_key": ' + mask],
    ["access_key: " + "FAUX", "access_key: " + mask],
    ['connectionString=' + '"Server=local;Password=FAUX"', 'connectionString=' + mask],
    ["Server=local;AccountKey=" + "FAUX==", "Server=local;AccountKey=" + mask],
    ["Server=local;Password=" + "'FAUX MOT'", "Server=local;Password=" + mask],
    ["Server=local;Password=" + "FAUX MOT" + ";Database=db", "Server=local;Password=" + mask + ";Database=db"],
    ["Server=local;Password=" + '"FAUX""MOT"' + ";Database=db", "Server=local;Password=" + mask + ";Database=db"],
    ["Server=local;Password=" + "{FAUX; MOT}}" + "S}" + ";Database=db", "Server=local;Password=" + mask + ";Database=db"],
    ["AccountKey=" + "FAUX==" + ";Password=" + "FAUX MOT" + ";Database=db",
      "AccountKey=" + mask + ";Password=" + mask + ";Database=db"],
  ];
  for (const [value, expected] of cases) {
    assert.equal(redact(value), expected);
    for (let i = 0; i <= value.length; i++) {
      const delta = redactDelta();
      assert.equal(delta("Bonjour ! "), "Bonjour ! ");
      const first = delta(value.slice(0, i));
      assert.ok(expected.startsWith(first), JSON.stringify({ expected, first, i }));
      assert.equal(first + delta(value.slice(i) + " fin ! "), expected + " fin ! ");
    }
    const delta = redactDelta();
    let output = "";
    for (const c of value) {
      output += delta(c);
      assert.ok(expected.startsWith(output), JSON.stringify({ expected, output }));
    }
    assert.equal(output + delta(" fin ! "), expected + " fin ! ");
  }
});

test("les identifiants, les chemins et les adresses sans mot de passe restent lisibles", () => {
  const plain = [
    "password: string", "private_key: boolean;", "function read(secret: string): void {}",
    "const connectionString = makeConnection();", "const AccountKey = process.env.KEY;",
    "sha256: " + "0123456789abcdef".repeat(4),
    "commit " + "0123456789abcdef".repeat(2) + "01234567",
    "123e4567-e89b-12d3-a456-426614174000",
    "C:\\Équipe locale\\npm_config_cache\\fichier.txt",
    "https://nom@hôte:443/doc", "https://hôte/doc", "postgres://[::1]/base", "npm_config_cache",
    "préfixe" + "npm_config_userconfig", "préfixeAI" + "za" + "Aa-_123".repeat(5),
  ];
  for (const value of plain) {
    assert.equal(redact(value), value);
    const delta = redactDelta();
    assert.equal([...(value + " ! ")].map(delta).join(""), value + " ! ");
  }
});

test("le direct reprend après une valeur masquée de plus de 20 000 caractères", () => {
  const delta = redactDelta();
  for (const part of ["Bea", "rer " + "F".repeat(25_000), "AUX"]) assert.equal(delta(part), "");
  assert.equal(delta(" puis la suite ! "), "Bearer " + mask + " puis la suite ! ");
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
  for (const motif of ["password=" + " ".repeat(204791), 'token="\\', "-----BEGIN A ", "ey" + "J" + "a".repeat(1000) + ".", "ey" + "J-",
    "Bea" + "rer " + " ".repeat(204793), "Bea" + "rer a\r\n", "https://nom:" + "F".repeat(204788),
    "AI" + "za-".repeat(3), "private_key:" + "F"]) {
    const s = motif.repeat(Math.ceil(204800 / motif.length)).slice(0, 204800);
    for (const [name, run] of [["bloc", redact], ["direct", redactDelta()]] as const) {
      const start = performance.now();
      run(s);
      const ms = performance.now() - start;
      t.diagnostic(name + " " + motif.slice(0, 12) + " → " + ms.toFixed(2) + " ms");
      assert.ok(ms < 100);
    }
  }
});
