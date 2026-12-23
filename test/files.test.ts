import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { findFiles, listDir, readFile, searchText } from "../src/files.ts";

const MO = 1024 * 1024;

async function projet(t: TestContext) {
  const parent = path.resolve("test");
  const dossier = await fs.mkdtemp(path.join(parent, "fichiers-"));
  assert.equal(path.dirname(dossier), parent);
  t.after(() => fs.rm(dossier, { recursive: true, force: true }));
  const root = path.join(dossier, "Projet été");
  await fs.mkdir(root);
  return { dossier, root };
}

test("refuse la traversée, les chemins absolus, les flux NTFS et les noms ambigus", async (t) => {
  const { root } = await projet(t);
  for (const rel of ["..", "sous/../a.txt", "..\\a.txt", "/a.txt", "C:\\a.txt", "C:a.txt",
    "\\\\serveur\\partage\\a.txt", "a.txt:secret", "CON.txt", "a.txt.", "a.txt ", ""]) {
    await assert.rejects(readFile(root, rel), /Chemin inaccessible/);
    await assert.rejects(listDir(root, rel), /Chemin inaccessible/);
  }
  await assert.rejects(readFile(root, path.join(root, "a.txt")), /Chemin inaccessible/);
});

test("ignore la jonction qui mène hors de la racine", async (t) => {
  const { dossier, root } = await projet(t);
  const dehors = path.join(dossier, "Projet été extérieur");
  await fs.mkdir(dehors);
  await fs.writeFile(path.join(dehors, "fuite.txt"), "mot extérieur");
  await fs.symlink(dehors, path.join(root, "jonction"), "junction");
  await assert.rejects(listDir(root, "jonction"), /Chemin inaccessible/);
  await assert.rejects(readFile(root, "jonction/fuite.txt"), /Chemin inaccessible/);
  assert.deepEqual(await listDir(root, "."), []);
  assert.deepEqual((await findFiles(root, "fuite")).resultats, []);
  assert.deepEqual((await searchText(root, "mot extérieur")).resultats, []);
});

test("refuse un chemin résolu à l'extérieur et masque un alias de secret avant toute ouverture", async (t) => {
  const { dossier, root } = await projet(t);
  const canonique = await fs.realpath(root);
  const resoudre = fs.realpath;
  const ouvertures = t.mock.method(fs, "open", fs.open);
  t.mock.method(fs, "realpath", (cible: string) => {
    if (cible === path.join(canonique, "jonction", "fuite.txt")) {
      return Promise.resolve(path.join(dossier, "Projet été extérieur", "fuite.txt"));
    }
    if (cible === path.join(canonique, "alias.txt")) return Promise.resolve(path.join(canonique, ".env"));
    return resoudre(cible);
  });
  await assert.rejects(readFile(root, "jonction/fuite.txt"), /Chemin inaccessible/);
  assert.deepEqual(await readFile(root, "alias.txt"), { message: "contenu caché" });
  assert.equal(ouvertures.mock.callCount(), 0);
});

test("vérifie le fichier ouvert avant d'en lire les octets", async (t) => {
  const { root } = await projet(t);
  const fichier = path.join(root, "note.txt");
  await fs.writeFile(fichier, "avant");
  const ouvrir = fs.open;
  let lectures = 0;
  t.mock.method(fs, "open", async (cible: string, flags: number) => {
    await fs.rename(fichier, path.join(root, "ancienne.txt"));
    await fs.writeFile(fichier, "après");
    const fd = await ouvrir(cible, flags);
    t.mock.method(fd, "read", () => { lectures++; throw new Error("Octets lus"); });
    return fd;
  });
  await assert.rejects(readFile(root, "note.txt"), /a changé/);
  assert.equal(lectures, 0);
});

test("écarte le résultat si le fichier est remplacé en cours de lecture", async (t) => {
  const { root } = await projet(t);
  const fichier = path.join(root, "note.txt");
  await fs.writeFile(fichier, "avant");
  const ouvrir = fs.open;
  t.mock.method(fs, "open", async (cible: string, flags: number) => {
    const fd = await ouvrir(cible, flags);
    const lire = fd.read.bind(fd);
    t.mock.method(fd, "read", async (buf: Buffer, debut: number, longueur: number, position: number) => {
      const resultat = await lire(buf, debut, longueur, position);
      await fs.rename(fichier, path.join(root, "ancienne.txt"));
      await fs.writeFile(fichier, "après");
      return resultat;
    });
    return fd;
  });
  await assert.rejects(readFile(root, "note.txt"), /a changé/);
});

test("cache les secrets et laisse les dossiers exclus hors de la recherche", async (t) => {
  const { root } = await projet(t);
  for (const nom of [".ssh", "node_modules"]) {
    await fs.mkdir(path.join(root, nom));
    await fs.writeFile(path.join(root, nom, "trace.txt"), "mot caché");
  }
  await fs.writeFile(path.join(root, ".env.local"), "mot caché");
  await fs.writeFile(path.join(root, "public.txt"), "mot public");
  const ouvrir = fs.open;
  t.mock.method(fs, "open", (cible: string, flags: number) => {
    assert.equal(path.basename(cible), "public.txt");
    return ouvrir(cible, flags);
  });
  assert.deepEqual(await readFile(root, ".env.local"), { message: "contenu caché" });
  assert.deepEqual(await readFile(root, ".ssh/trace.txt"), { message: "contenu caché" });
  await assert.rejects(readFile(root, "node_modules/trace.txt"), /Chemin inaccessible/);
  assert.deepEqual((await listDir(root, ".")).filter((item) => item.secret).map((item) => item.nom), [".ssh", ".env.local"]);
  assert.equal((await findFiles(root, ".ENV")).resultats[0]?.secret, true);
  assert.deepEqual((await findFiles(root, "trace")).resultats, []);
  assert.deepEqual(await searchText(root, "mot caché"), {
    resultats: [], ignores: { binaires: 0, tropGrands: 0, illisibles: 0 }, limiteAtteinte: false,
  });
  assert.equal((await searchText(root, "mot public")).resultats.length, 1);
});

test("refuse un lien physique vers un secret", async (t) => {
  const { root } = await projet(t);
  await fs.writeFile(path.join(root, ".env"), "mot caché");
  await fs.link(path.join(root, ".env"), path.join(root, "alias.txt"));
  const ouvertures = t.mock.method(fs, "open", fs.open);
  await assert.rejects(readFile(root, "alias.txt"), /Chemin inaccessible/);
  assert.deepEqual((await searchText(root, "mot caché")).resultats, []);
  assert.equal(ouvertures.mock.callCount(), 0);
});

test("reconnaît les BOM, l'UTF-16, les accents, les colonnes et les fins de ligne CRLF", async (t) => {
  const { root } = await projet(t);
  const texte = "Un\r\nİ été .+ ÉTÉ\r\nFin";
  const le = Buffer.from(texte, "utf16le");
  const fichiers = [
    ["un.txt", Buffer.from("\ufeff" + texte)],
    ["deux été.txt", Buffer.concat([Buffer.from([0xff, 0xfe]), le])],
    ["trois.txt", Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(le).swap16()])],
    ["quatre.txt", le],
  ] as const;
  for (const [nom, octets] of fichiers) {
    await fs.writeFile(path.join(root, nom), octets);
    assert.deepEqual(await readFile(root, nom), { texte, coupe: false });
  }
  const { resultats } = await searchText(root, "été");
  assert.equal(resultats.length, 8);
  assert.deepEqual(resultats.filter((r) => r.fichier === "deux été.txt"), [
    { fichier: "deux été.txt", ligne: 2, colonne: 3, extrait: "İ été .+ ÉTÉ" },
    { fichier: "deux été.txt", ligne: 2, colonne: 10, extrait: "İ été .+ ÉTÉ" },
  ]);
  assert.equal((await searchText(root, "ÉTÉ", { majuscules: true })).resultats.length, 4);
  assert.equal((await searchText(root, ".+")).resultats.length, 4);
});

test("compte les binaires et les gros fichiers et signale la coupure", async (t) => {
  const { root } = await projet(t);
  await fs.writeFile(path.join(root, "binaire.bin"), Buffer.from([65, 0, 0, 255]));
  await fs.writeFile(path.join(root, "invalide.txt"), Buffer.from([0xc3, 0x28]));
  await fs.writeFile(path.join(root, "long.txt"), "x".repeat(MO - 1) + "é" + "x".repeat(MO));
  const texte = "中".repeat(MO / 2 - 1);
  await fs.writeFile(path.join(root, "long-utf16.txt"), Buffer.from("\ufeff" + texte, "utf16le"));
  assert.deepEqual(await readFile(root, "binaire.bin"), { message: "encodage non reconnu" });
  assert.deepEqual(await readFile(root, "invalide.txt"), { message: "encodage non reconnu" });
  assert.deepEqual(await readFile(root, "long.txt"), { texte: "x".repeat(MO - 1), coupe: true });
  assert.deepEqual(await readFile(root, "long-utf16.txt"), { texte: "中".repeat(Math.floor(MO / 3)), coupe: true });
  assert.deepEqual((await searchText(root, "z")).ignores, { binaires: 2, tropGrands: 1, illisibles: 0 });
});

test("borne le nombre de résultats et la longueur des extraits", async (t) => {
  const { root } = await projet(t);
  await fs.writeFile(path.join(root, "texte.txt"), "x".repeat(400) + " vrai".repeat(501));
  const { resultats, limiteAtteinte } = await searchText(root, "vrai");
  assert.equal(resultats.length, 500);
  assert.equal(limiteAtteinte, true);
  assert.equal(resultats[0]?.colonne, 402);
  assert.ok(resultats.every((r) => r.extrait.length <= 162 && r.extrait.includes("vrai")));
});

test("annule avant le départ et pendant une lecture", async (t) => {
  const { root } = await projet(t);
  await fs.writeFile(path.join(root, "texte.txt"), "salut");
  const controle = new AbortController();
  await assert.rejects(searchText(root, "salut", { signal: AbortSignal.abort() }), { name: "AbortError" });
  const ouvrir = fs.open;
  let ouvert = false;
  t.mock.method(fs, "open", async (cible: string, flags: number) => {
    const fd = await ouvrir(cible, flags);
    ouvert = true;
    controle.abort();
    return fd;
  });
  await assert.rejects(searchText(root, "salut", { signal: controle.signal }), { name: "AbortError" });
  assert.equal(ouvert, true);
});

test("cherche par nom et par contenu dans 5 000 fichiers", async (t) => {
  const { root } = await projet(t);
  for (let debut = 0; debut < 5000; debut += 50) {
    await Promise.all(Array.from({ length: 50 }, (_, i) => {
      const numero = debut + i;
      return fs.writeFile(path.join(root, `note-${numero}.txt`), numero === 4999 ? "cible pleine" : "ordinaire");
    }));
  }
  const noms = await findFiles(root, "NOTE-4999");
  assert.deepEqual(noms.resultats.map((item) => item.chemin), ["note-4999.txt"]);
  const tous = await findFiles(root, "note");
  assert.equal(tous.resultats.length, 500);
  assert.equal(tous.limiteAtteinte, true);
  let tours = 0;
  const minuterie = setInterval(() => { tours++; }, 5);
  try {
    const contenu = await searchText(root, "cible pleine");
    assert.deepEqual(contenu.resultats, [{ fichier: "note-4999.txt", ligne: 1, colonne: 1, extrait: "cible pleine" }]);
    assert.deepEqual(contenu.ignores, { binaires: 0, tropGrands: 0, illisibles: 0 });
    assert.ok(tours > 1);
  } finally {
    clearInterval(minuterie);
  }
});
