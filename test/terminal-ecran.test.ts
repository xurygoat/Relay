
import assert from "node:assert/strict";
import { test } from "node:test";
// @ts-expect-error Le JavaScript de la page est chargé directement, sans déclaration TypeScript.
import { Ecran, texteColle, texteLigne, touche } from "../ui/terminal-ecran.js";

const ESC = "\x1b";
const CSI = ESC + "[";
const OSC = ESC + "]";
const ST = ESC + "\\";
const texte = (e: Ecran) => e.lignes.map(texteLigne);

const flux = [
  "prêt\r\n", CSI + "2;4H", CSI + "1;3;4;7;38;5;202;48;2;12;34;56m",
  "中e\u0301🙂👩🏽‍💻", CSI + "0m", CSI + "D", CSI + "2@", CSI + "P", CSI + "X",
  CSI + "2;5r", CSI + "5;1H", "étape\r\n", CSI + "2L", CSI + "M",
  CSI + "?1049h", "autre", CSI + "?1049l", CSI + "?25l", CSI + "?1;2004h",
  OSC + "2;Titre é" + ST, OSC + "0;Titre final\x07", CSI + "6n",
  OSC + "52;c;YQ==" + ST, OSC + "8;;https://example.invalid" + ST + "lien" + OSC + "8;;" + ST,
  ESC + "P" + "données" + ST, ESC + "(B", CSI + ">5c", CSI + "42z", CSI + "5n", "fin",
].join("");

function image(e: Ecran, reponses: string[]) {
  return {
    lignes: e.lignes, historique: e.historique, curseur: e.curseur,
    titre: e.titre, application: e.application, collage: e.collage, reponses,
  };
}

test("le même flux à chaque coupure, y compris entre deux unités UTF-16", () => {
  const lire = (fragments: string[]) => {
    const e = new Ecran(20, 6);
    return image(e, fragments.flatMap((s) => e.ecrire(s)));
  };
  // Les versions de lignes comptent les mutations par fragment, pas leur contenu.
  const contenu = (i: ReturnType<typeof lire>) => ({
    ...i, lignes: i.lignes.map((l: unknown[]) => [...l]), historique: i.historique.map((l: unknown[]) => [...l]),
  });
  const attendu = contenu(lire([flux]));
  for (let n = 0; n <= flux.length; n++) {
    assert.deepEqual(contenu(lire([flux.slice(0, n), flux.slice(n)])), attendu, "coupure " + n);
  }
  assert.deepEqual(contenu(lire(flux.split(""))), attendu);
  assert.equal(attendu.titre, "Titre final");
  assert.equal(attendu.curseur.visible, false);
  assert.equal(attendu.application && attendu.collage, true);
  assert.deepEqual(attendu.reponses, [CSI + "5;1R"]);
});

test("la zone défile sans toucher au reste de l’écran ni à l’historique", () => {
  const e = new Ecran(8, 5);
  e.ecrire("haut\r\nb\r\nc\r\nd\r\nbas" + CSI + "2;4r" + CSI + "4;1H" + "\nz");
  assert.deepEqual(texte(e), ["haut", "c", "d", "z", "bas"]);
  e.ecrire(CSI + "3;1H" + CSI + "L" + "n");
  assert.deepEqual(texte(e), ["haut", "c", "n", "d", "bas"]);
  e.ecrire(CSI + "M");
  assert.deepEqual(texte(e), ["haut", "c", "d", "", "bas"]);
  e.ecrire(CSI + "2;1H" + ESC + "M");
  assert.deepEqual(texte(e), ["haut", "", "c", "d", "bas"]);
  e.ecrire(CSI + "?6h" + CSI + "2;2H");
  assert.deepEqual(e.curseur, { x: 1, y: 2, visible: true });
  assert.deepEqual(e.ecrire(CSI + "6n"), [CSI + "2;2R"]);
  assert.equal(e.historique.length, 0);
});

test("l’écran alternatif conserve le tampon normal et ne produit pas d’historique", () => {
  const e = new Ecran(8, 2);
  e.ecrire("passé\r\nnormal\r\nfin" + CSI + "31m");
  const normal = e.lignes;
  const curseur = e.curseur;
  e.ecrire(CSI + "?1049h" + "un\r\ndeux\r\ntrois" + CSI + "32m");
  assert.deepEqual(texte(e), ["deux", "trois"]);
  assert.deepEqual(e.historique.map(texteLigne), ["passé"]);
  e.ecrire(CSI + "?1049l" + "X");
  assert.equal(e.lignes, normal);
  assert.deepEqual(e.curseur, { ...curseur, x: curseur.x + 1 });
  assert.deepEqual(e.lignes[1][3], { texte: "X", style: { fg: 1, bg: null, flags: 0 }, large: false });
});

test("les caractères larges et combinés gardent leurs cases après édition", () => {
  const e = new Ecran(12, 2);
  e.ecrire("A中e\u0301🙂👩🏽‍💻🇨🇦");
  assert.deepEqual(texte(e), ["A中é🙂👩🏽‍💻🇨🇦", ""]);
  assert.deepEqual([2, 5, 7, 9].map((x) => e.lignes[0][x]), [null, null, null, null]);
  assert.equal(e.curseur.x, 10);
  e.ecrire(CSI + "3G" + "x");
  assert.equal(texte(e)[0], "A xé🙂👩🏽‍💻🇨🇦");
  e.ecrire(CSI + "5G" + CSI + "1P");
  assert.equal(texte(e)[0], "A xé 👩🏽‍💻🇨🇦");
  e.ecrire(CSI + "2;1H" + "❤️1️⃣");
  assert.equal(texte(e)[1], "❤️1️⃣");
  assert.equal(e.curseur.x, 4);
  const bord = new Ecran(2, 2);
  bord.ecrire("a❤");
  bord.ecrire("\ufe0f");
  assert.deepEqual(texte(bord), ["a", "❤️"]);
  assert.equal(bord.lignes[1][1], null);
});

test("couleurs 16, 256 et 24 bits, styles et réinitialisation", () => {
  const e = new Ecran(12, 1);
  e.ecrire(CSI + "91;44;1;3;4;7mA" + CSI + "38;5;202;48:5:45;22;23;24;27mB" +
    CSI + "38:2::10:20:30;48;2;0;128;255mC" + CSI + "38;5;300mD" + CSI + "39;49mE");
  assert.deepEqual(e.lignes[0].slice(0, 5), [
    { texte: "A", style: { fg: 9, bg: 4, flags: 15 }, large: false },
    { texte: "B", style: { fg: 202, bg: 45, flags: 0 }, large: false },
    { texte: "C", style: { fg: "#0a141e", bg: "#0080ff", flags: 0 }, large: false },
    { texte: "D", style: { fg: "#0a141e", bg: "#0080ff", flags: 0 }, large: false },
    "E",
  ]);
});

test("déplacement, insertion, effacement et retour automatique", () => {
  const e = new Ecran(6, 3);
  e.ecrire("abcdefg" + CSI + "1;2H" + CSI + "2@" + "Z" + CSI + "2C" + CSI + "X");
  assert.deepEqual(texte(e), ["aZ b d", "g", ""]);
  e.ecrire(CSI + "1K" + CSI + "B" + CSI + "2J" + CSI + "?7l" + CSI + "6G" + "xyz");
  assert.deepEqual(texte(e), ["", "     z", ""]);
  assert.equal(e.curseur.x, 5);
});

test("redimensionner borne le curseur, protège les cases doubles et garde les lignes défilées", () => {
  const e = new Ecran(6, 4);
  e.ecrire("un\r\ndeux\r\nab中\r\nfin");
  e.redimensionner(3, 2);
  assert.deepEqual(texte(e), ["ab", "fin"]);
  assert.deepEqual(e.historique.map(texteLigne), ["un", "deux"]);
  assert.deepEqual(e.curseur, { x: 2, y: 1, visible: true });
  e.ecrire(CSI + "?1049h" + "abc");
  e.redimensionner(9, 3);
  assert.deepEqual(texte(e), ["abc", "", ""]);
  e.ecrire(CSI + "?1049l");
  assert.deepEqual(texte(e), ["ab", "fin", ""]);
  e.redimensionner(0, 0);
  assert.equal(e.cols, 1);
  assert.equal(e.rows, 1);
});

test("chaînes, demandes inconnues et séquences sans fin ne produisent pas d’effet", () => {
  const e = new Ecran(80, 3);
  assert.deepEqual(e.ecrire("A" + OSC + "52;c;très secret" + ST + OSC + "8;;url\x07B" +
    ESC + "_ignoré" + ST + CSI + "c" + CSI + "5n" + CSI + "?6n" + CSI + "6n"),
  [CSI + "1;3R"]);
  e.ecrire(OSC + "2;" + "x".repeat(100_000));
  e.ecrire("encore" + ST + CSI + "1".repeat(100_000));
  e.ecrire("m" + ESC + "(B" + CSI + "99z" + "C");
  assert.equal(e.titre, "");
  assert.deepEqual(texte(e), ["ABC", "", ""]);
  e.ecrire(CSI + "31" + "\x18" + "D");
  assert.equal(e.lignes[0][3], "D");
});

test("touches de terminal, modes application et collage", () => {
  assert.equal(touche({ key: "ArrowUp" }), CSI + "A");
  assert.equal(touche({ key: "ArrowUp" }, true), ESC + "OA");
  assert.equal(touche({ key: "Home", shiftKey: true, ctrlKey: true }, true), CSI + "1;6H");
  assert.equal(touche({ key: "Enter" }), "\r");
  assert.equal(touche({ key: "Tab" }), "\t");
  assert.equal(touche({ key: "Tab", shiftKey: true }), CSI + "Z");
  assert.equal(touche({ key: "C", ctrlKey: true }), "\x03");
  assert.equal(touche({ key: "é", altKey: true }), ESC + "é");
  assert.equal(touche({ key: "@", altKey: true, ctrlKey: true, getModifierState: () => true }), "@");
  assert.equal(touche({ key: "F1" }), ESC + "OP");
  assert.equal(touche({ key: "F12", altKey: true }), CSI + "24;3~");
  assert.equal(touche({ key: "Delete" }), CSI + "3~");
  assert.equal(touche({ key: "Backspace", ctrlKey: true }), "\b");
  assert.equal(touche({ key: "c", metaKey: true }), "");
  assert.equal(touche({ key: "Dead" }), "");
  assert.equal(touche({ key: "é", isComposing: true }), "");
  assert.equal(touche({ key: "constructor" }), "");
  const e = new Ecran(6, 2);
  e.ecrire(ESC + "=");
  assert.equal(touche({ key: "7", code: "Numpad7" }, false, e.pave), ESC + "Ow");
  e.ecrire(ESC + ">");
  assert.equal(touche({ key: "7", code: "Numpad7" }, false, e.pave), "7");
  assert.equal(texteColle("a\r\nb\nc"), "a\rb\rc");
  assert.equal(texteColle("a" + CSI + "201~b", true), CSI + "200~a[201~b" + CSI + "201~");
});

test("5 Mio en moins de trois secondes, historique borné dans l’ordre", () => {
  const e = new Ecran(80, 24);
  const ligne = "x".repeat(70) + "\r\n";
  const fin = "avant\r\nfin";
  const reste = 5 * 1024 * 1024 - fin.length;
  const sortie = ligne.repeat(Math.floor(reste / ligne.length)) + "x".repeat(reste % ligne.length) + fin;
  assert.equal(Buffer.byteLength(sortie), 5 * 1024 * 1024);
  const debut = performance.now();
  // Comme le pont, on livre des fragments de taille variable et dans l’ordre.
  for (let i = 0; i < sortie.length; i += 4093) e.ecrire(sortie.slice(i, i + 4093));
  const duree = performance.now() - debut;
  assert.ok(duree < 3000, duree.toFixed(1) + " ms");
  assert.equal(e.historique.length, 5000);
  assert.equal(texteLigne(e.historique[0]), "x".repeat(70));
  assert.equal(texteLigne(e.lignes.at(-1)!), "fin");
  const ordre = new Ecran(10, 1);
  for (let i = 0; i <= 5100; i++) ordre.ecrire(i + "\r\n");
  assert.deepEqual(ordre.historique.map(texteLigne), Array.from({ length: 5000 }, (_, i) => String(i + 101)));
});
