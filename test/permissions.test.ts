import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { decide } from "../src/permissions.ts";
import { redact } from "../src/redact.ts";
import { contract, sandbox } from "./helpers.ts";
import { ACTION_KINDS, type ActionKind, type Mode, type Role } from "../src/types.ts";

const base = sandbox();
const workspace = path.join(base, "projet");
fs.symlinkSync(base, path.join(workspace, "src", "lien"), "junction");
const all = contract({ rights: ["write", "test", "commit"] });
const d = (kind: ActionKind, target: string, mode: Mode = "auto", role: Role = "work", safe = false, c = all) =>
  decide({ kind, target }, { contract: c, mode, role, workspace, protectionVerified: safe }).verdict;

test("fichiers", () => {
  assert.equal(d("read_file", "src/a.txt", "manual"), "allow");
  assert.equal(d("write_file", "src/a.txt"), "allow");
  assert.equal(d("write_file", "src/a.txt", "manual"), "ask");
  assert.equal(d("write_file", "autre.txt"), "deny");
  assert.equal(d("write_file", "src2/a.txt"), "deny", "« src » ne couvre pas « src2 »");
  assert.equal(d("write_file", "src/a.txt", "auto", "work", false, contract({ rights: [] })), "deny");
  assert.equal(d("read_file", ".env"), "ask");
  assert.equal(d("write_file", "src/a.txt", "auto", "review"), "deny");
});

test("sorties du dossier", () => {
  for (const p of ["../voisin.txt", "src/../../voisin.txt", path.join(base, "voisin.txt"), "src/lien/voisin.txt", "src/lien/nouveau.txt"]) {
    assert.equal(d("read_file", p), "ask", p);
    assert.equal(d("write_file", p), "ask", p);
  }
  assert.equal(d("write_file", "src/a.txt:cache"), "deny");
  assert.equal(d("read_file", ".env."), "deny");
});

test("programmes et actions sensibles", () => {
  assert.equal(d("run_check", "npm test"), "ask", "protection non vérifiée");
  assert.equal(d("run_check", "npm test", "auto", "work", true), "allow");
  for (const k of ["merge", "publish", "install", "use_secret", "spend"] as const) assert.equal(d(k, "x", "auto", "work", true), "ask", k);
  assert.equal(d("change_rights", "x"), "deny");
  assert.equal(d("inconnu" as ActionKind, "x"), "deny");
  for (const k of ACTION_KINDS) assert.notEqual(d(k, "x", "manual") === "allow" && k !== "read_file", true, k);
});

test("les secrets connus sont masqués", () => {
  const out = JSON.stringify(redact({ a: "clé sk-abcdefghijklmnopqrstuv", b: ["password=azerty", "Authorization: Bearer abc.def"], c: "texte normal" }));
  assert.ok(!/abcdefghij|azerty|abc\.def/.test(out), out);
  assert.match(out, /texte normal/);
});
