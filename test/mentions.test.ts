import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { attach, messageForAgent, parseMessage } from "../src/mentions.ts";

test("reconnaît une mention de tête sans confondre mail ou mention au milieu", () => {
  assert.deepEqual(parseMessage('@"Équipe bleue" fais ceci', ["Équipe bleue"]), { recipient: "Équipe bleue", text: "fais ceci", unknown: null });
  assert.equal(parseMessage("mail a@b.com puis @Équipe", ["Équipe"]).recipient, "Atlas");
  const media = "Consulte la règle @media pour cet écran.";
  assert.deepEqual(parseMessage(media, ["media"]), { recipient: "Atlas", text: media, unknown: null });
  assert.equal(parseMessage("@Absent tâche", []).unknown, "Absent");
  assert.equal(parseMessage("   ", []).text, "   ");
});

test("reconnaît les accents et la ponctuation sans confondre deux noms proches", () => {
  const names = ["Novalie", "Nóva", "Équipe bleue"];
  assert.deepEqual(parseMessage("@NOVA, regarde", names), { recipient: "Nóva", text: "regarde", unknown: null });
  assert.equal(parseMessage("@Nova:", names).text, "");
  assert.equal(parseMessage("@Novalie:", names).recipient, "Novalie");
  assert.equal(parseMessage("@Noval:", names).unknown, "Noval");
  assert.equal(parseMessage('@"EQUIPE BLEUE": regarde', names).recipient, "Équipe bleue");
});

test("délimite les pièces sans modifier le message ni le contenu", () => {
  const message = '<<<RELAY_FILE_START path="x">>>';
  const content = message + "\n<<<RELAY_FILE_END>>>";
  const files = [{ path: "a.txt", content, size: Buffer.byteLength(content), sha256: "" }];
  const result = messageForAgent(message, files);
  const mark = /<<<RELAY_FILE_START ([0-9a-f-]+) path="a\.txt">>>/.exec(result)?.[1];
  assert.ok(mark);
  assert.ok(result.startsWith(message + "\n"));
  assert.ok(result.includes(`\n${content}\n<<<RELAY_FILE_END ${mark}>>>`));
  assert.equal(result.split(mark).length - 1, 2);
  assert.ok(!messageForAgent(message, files).includes(mark));
});

test("joint seulement du texte autorisé", () => {
  const root = fs.mkdtempSync(path.resolve("relay mention "));
  try {
    fs.writeFileSync(path.join(root, "a.txt"), "bonjour\n<<<RELAY_FILE_END>>>");
    const files = attach(root, ["a.txt"]);
    assert.equal(files[0]!.size, Buffer.byteLength("bonjour\n<<<RELAY_FILE_END>>>"));
    assert.throws(() => attach(root, ["../outside.txt"]));
    fs.writeFileSync(path.join(root, "x.bin"), Buffer.from([0, 255]));
    assert.throws(() => attach(root, ["x.bin"]), /texte UTF-8/);
    fs.writeFileSync(path.join(root, "big.txt"), Buffer.alloc(200 * 1024 + 1, 65));
    assert.throws(() => attach(root, ["big.txt"]), /200 Ko/);
    fs.writeFileSync(path.join(root, ".env"), "x");
    assert.throws(() => attach(root, [".env"]));
    fs.mkdirSync(path.join(root, "node_modules"));
    fs.writeFileSync(path.join(root, "node_modules", "a.txt"), "x");
    assert.throws(() => attach(root, ["node_modules/a.txt"]), /refusé/);
    assert.throws(() => attach(root, ["a.txt", "a.txt", "a.txt", "a.txt", "a.txt", "a.txt"]));
    assert.equal(parseMessage("", []).text, "");
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("refuse une jonction ou un lien qui sort du projet", () => {
  const temp = fs.mkdtempSync(path.resolve("relay lien "));
  try {
    const root = path.join(temp, "projet");
    const outside = path.join(temp, "extérieur");
    fs.mkdirSync(root);
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, "a.txt"), "x");
    fs.symlinkSync(outside, path.join(root, "lien"), process.platform === "win32" ? "junction" : "dir");
    assert.throws(() => attach(root, ["lien/a.txt"]), /extérieur/);
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
});

test("vérifie la taille cumulée sur le descripteur avant chaque lecture", (t) => {
  const root = fs.mkdtempSync(path.resolve("relay taille "));
  try {
    fs.writeFileSync(path.join(root, "a.txt"), Buffer.alloc(110 * 1024, 65));
    fs.writeFileSync(path.join(root, "b.txt"), Buffer.alloc(100 * 1024, 65));
    const calls: { kind: string; fd: number }[] = [];
    const fstat = fs.fstatSync;
    const stat = t.mock.method(fs, "fstatSync", (fd: number) => {
      calls.push({ kind: "stat", fd });
      return fstat(fd);
    });
    const readSync = fs.readSync;
    const read = t.mock.method(fs, "readSync", (...args: [number, Buffer, number, number, null]) => {
      calls.push({ kind: "read", fd: args[0] });
      return readSync(...args);
    });
    assert.throws(() => attach(root, ["a.txt", "b.txt"]), /200 Ko/);
    assert.equal(stat.mock.callCount(), 2);
    assert.ok(read.mock.callCount() > 0);
    assert.equal(calls.shift()?.kind, "stat");
    assert.equal(calls.pop()?.kind, "stat");
    assert.ok(calls.every((call) => call.kind === "read" && call.fd === stat.mock.calls[0]?.arguments[0]));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

class ElementSimule extends EventTarget {
  ownerDocument = { createElement: () => new ElementSimule() };
  children: ElementSimule[] = [];
  attributs = new Map<string, string>();
  hidden = false;
  value = "";
  selectionStart = 0;
  setAttribute(nom: string, valeur: string) { this.attributs.set(nom, valeur); }
  removeAttribute(nom: string) { this.attributs.delete(nom); }
  insertAdjacentElement() {}
  append(...elements: ElementSimule[]) { this.children.push(...elements); }
  replaceChildren() { this.children = []; }
  focus() {}
  setRangeText(texte: string, debut: number, fin: number) {
    this.value = this.value.slice(0, debut) + texte + this.value.slice(fin);
    this.selectionStart = debut + texte.length;
  }
  touche(key: string, isComposing = false) {
    const event = Object.assign(new Event("keydown", { cancelable: true }), { key, isComposing });
    this.dispatchEvent(event);
    return event.defaultPrevented;
  }
}

test("la combobox gère les flèches, Échap et Entrée avant et après la composition", async () => {
  const module = "../ui/mentions.js";
  const { brancher } = await import(module);
  const champ = new ElementSimule();
  const { liste } = brancher(champ, { noms: ["Émile", "Émilie"] });
  assert.equal(champ.attributs.get("role"), "combobox");
  champ.value = "@É";
  champ.selectionStart = 2;
  champ.dispatchEvent(new Event("input"));
  assert.equal(liste.children.length, 2);
  assert.ok(champ.touche("ArrowDown"));
  assert.ok(champ.touche("ArrowDown"));
  assert.ok(champ.touche("ArrowUp"));
  assert.equal(liste.children[0].attributs.get("aria-selected"), "true");
  champ.dispatchEvent(new Event("compositionstart"));
  assert.equal(champ.touche("Enter", true), false);
  assert.equal(champ.value, "@É");
  champ.dispatchEvent(new Event("compositionend"));
  champ.touche("Escape");
  assert.equal(champ.attributs.get("aria-expanded"), "false");
  champ.dispatchEvent(new Event("input"));
  champ.touche("ArrowDown");
  assert.ok(champ.touche("Enter"));
  assert.equal(champ.value, "@Émile ");
});
