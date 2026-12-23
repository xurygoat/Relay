import { constants, promises as fs } from "node:fs";
import type { BigIntStats, Dirent } from "node:fs";
import path from "node:path";
import { setImmediate } from "node:timers/promises";
import { isSecret, normalizeRelative } from "./paths.ts";
import { SKIP } from "./workspace.ts";

const MO = 1024 * 1024;
const MAX_RESULTATS = 500;
const CONTENU_CACHE = "contenu caché";
const ENCODAGE_INCONNU = "encodage non reconnu";
const INACCESSIBLE = "Chemin inaccessible dans le projet.";
const MODIFIE = "Le fichier a changé pendant la lecture.";

interface Entree {
  nom: string;
  chemin: string;
  dossier: boolean;
  secret: boolean;
}

interface Occurrence {
  fichier: string;
  ligne: number;
  colonne: number;
  extrait: string;
}

type Lecture = { texte: string; coupe: boolean } | { message: string };

function ignorer(chemin: string) {
  return chemin.split("/").some((segment) => SKIP.has(segment.toLowerCase()));
}

function cacher(chemin: string) {
  return chemin.split("/").some(isSecret);
}

async function resoudre(racine: string, relatif: string) {
  const chemin = normalizeRelative(relatif);
  if (chemin === null || ignorer(chemin)) throw new Error(INACCESSIBLE);
  if (cacher(chemin)) return null;
  const cible = await fs.realpath(path.resolve(racine, chemin));
  const prefixe = racine.endsWith(path.sep) ? racine : racine + path.sep;
  if (cible !== racine && !cible.startsWith(prefixe)) throw new Error(INACCESSIBLE);
  const depuisRacine = cible.slice(prefixe.length).split(path.sep).join("/");
  if (ignorer(depuisRacine)) throw new Error(INACCESSIBLE);
  return cacher(depuisRacine) ? null : cible;
}

function memeEntree(a: BigIntStats, b: BigIntStats) {
  return a.dev === b.dev && a.ino !== 0n && a.ino === b.ino;
}

function memeFichier(a: BigIntStats, b: BigIntStats) {
  return b.isFile() && b.nlink === 1n && memeEntree(a, b) &&
    a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
}

async function lireOctets(racine: string, chemin: string, maximum: number, couper: boolean, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const cible = await resoudre(racine, chemin);
  if (cible === null) return { ignore: "secret" } as const;
  const avant = await fs.lstat(cible, { bigint: true });
  if (!avant.isFile() || avant.nlink !== 1n) throw new Error(INACCESSIBLE);
  const fd = await fs.open(cible, constants.O_RDONLY |
    (process.platform === "win32" ? 0 : constants.O_NOFOLLOW | constants.O_NONBLOCK));
  try {
    const ouvert = await fd.stat({ bigint: true });
    const verifier = async () => {
      if (await resoudre(racine, chemin) !== cible ||
          !memeFichier(ouvert, await fs.lstat(cible, { bigint: true }))) throw new Error(MODIFIE);
      signal?.throwIfAborted();
    };
    if (!memeFichier(avant, ouvert)) throw new Error(MODIFIE);
    await verifier();
    const coupe = ouvert.size > BigInt(maximum);
    if (coupe && !couper) return { ignore: "tropGrands" } as const;
    const octets = Buffer.allocUnsafe(coupe ? maximum : Number(ouvert.size));
    let lus = 0;
    while (lus < octets.length) {
      const { bytesRead } = await fd.read(octets, lus, octets.length - lus, lus);
      if (bytesRead === 0) throw new Error(MODIFIE);
      lus += bytesRead;
      signal?.throwIfAborted();
    }
    if (!memeFichier(ouvert, await fd.stat({ bigint: true }))) throw new Error(MODIFIE);
    await verifier();
    return { octets, coupe };
  } finally {
    await fd.close();
  }
}

function decoder(octets: Buffer, coupe: boolean) {
  let encodage = "utf-8";
  if (octets[0] === 0xff && octets[1] === 0xfe) encodage = "utf-16le";
  else if (octets[0] === 0xfe && octets[1] === 0xff) encodage = "utf-16be";
  else if (octets.includes(0)) {
    let pairs = 0;
    let impairs = 0;
    const longueur = Math.min(octets.length, 4096);
    for (let i = 0; i < longueur; i++) {
      if (octets[i] === 0) {
        if (i % 2 === 0) pairs++;
        else impairs++;
      }
    }
    if (pairs > longueur / 4 && impairs === 0) encodage = "utf-16be";
    else if (impairs > longueur / 4 && pairs === 0) encodage = "utf-16le";
    else return null;
  }
  try {
    const texte = new TextDecoder(encodage, { fatal: true }).decode(octets, { stream: coupe });
    return /[\x00-\x08\x0b\x0e-\x1f\x7f]/.test(texte) ? null : texte;
  } catch {
    return null;
  }
}

export async function readFile(root: string, rel: string): Promise<Lecture> {
  const lecture = await lireOctets(await fs.realpath(root), rel, MO, true);
  if ("ignore" in lecture) return { message: CONTENU_CACHE };
  const texte = decoder(lecture.octets, lecture.coupe);
  if (texte === null) return { message: ENCODAGE_INCONNU };
  if (Buffer.byteLength(texte) <= MO) return { texte, coupe: lecture.coupe };
  const octets = Buffer.allocUnsafe(MO);
  const longueur = octets.write(texte, "utf8");
  return { texte: octets.toString("utf8", 0, longueur), coupe: true };
}

function entree(parent: string, e: Dirent): Entree | null {
  if (ignorer(e.name) || (!e.isDirectory() && !e.isFile())) return null;
  const chemin = parent === "." ? e.name : parent + "/" + e.name;
  if (normalizeRelative(chemin) !== chemin) return null;
  return { nom: e.name, chemin, dossier: e.isDirectory(), secret: cacher(chemin) };
}

async function contenu(racine: string, rel: string, signal?: AbortSignal) {
  const cible = await resoudre(racine, rel);
  if (cible === null) return [];
  const avant = await fs.lstat(cible, { bigint: true });
  if (!avant.isDirectory()) throw new Error(INACCESSIBLE);
  const verifier = async () => {
    signal?.throwIfAborted();
    if (await resoudre(racine, rel) !== cible ||
        !memeEntree(avant, await fs.lstat(cible, { bigint: true }))) throw new Error(INACCESSIBLE);
  };
  const entries: Dirent[] = [];
  const dossier = await fs.opendir(cible, { bufferSize: 128 });
  try {
    await verifier();
    for (let e = await dossier.read(); e !== null; e = await dossier.read()) {
      signal?.throwIfAborted();
      entries.push(e);
    }
    await verifier();
  } finally {
    await dossier.close();
  }
  return entries;
}

export async function listDir(root: string, rel: string): Promise<Entree[]> {
  const parent = normalizeRelative(rel);
  if (parent === null) throw new Error(INACCESSIBLE);
  const resultats = (await contenu(await fs.realpath(root), parent))
    .flatMap((e) => entree(parent, e) ?? []);
  const comparer = new Intl.Collator("fr").compare;
  return resultats.sort((a, b) => Number(b.dossier) - Number(a.dossier) || comparer(a.nom, b.nom));
}

async function* parcourir(racine: string, parent = ".", signal?: AbortSignal): AsyncGenerator<Entree> {
  signal?.throwIfAborted();
  let entries;
  try {
    entries = await contenu(racine, parent, signal);
  } catch (e) {
    signal?.throwIfAborted();
    if (parent === ".") throw e;
    return;
  }
  const pause = tranche(signal);
  for (const e of entries) {
    const attente = pause();
    if (attente) await attente;
    const item = entree(parent, e);
    if (!item) continue;
    yield item;
    if (item.dossier && !item.secret) {
      yield* parcourir(racine, item.chemin, signal);
    }
  }
}

function tranche(signal?: AbortSignal) {
  let debut = performance.now();
  return () => {
    signal?.throwIfAborted();
    if (performance.now() - debut >= 10) {
      return setImmediate(undefined, { signal }).then(() => { debut = performance.now(); });
    }
  };
}

export async function findFiles(root: string, texte: string) {
  const resultats: Entree[] = [];
  const mot = texte.toLowerCase();
  const pause = tranche();
  for await (const item of parcourir(await fs.realpath(root))) {
    const attente = pause();
    if (attente) await attente;
    if (item.dossier || !item.chemin.toLowerCase().includes(mot)) continue;
    if (resultats.length === MAX_RESULTATS) return { resultats, limiteAtteinte: true };
    resultats.push(item);
  }
  return { resultats, limiteAtteinte: false };
}

async function* occurrences(texte: string, mot: string, majuscules: boolean, signal?: AbortSignal) {
  const separateur = /\r\n|\r|\n/g;
  const pause = tranche(signal);
  let debut = 0;
  let ligne = 1;
  while (debut < texte.length) {
    const attente = pause();
    if (attente) await attente;
    const fin = separateur.exec(texte);
    const original = texte.slice(debut, fin?.index ?? texte.length);
    const courant = majuscules ? original : original.toLowerCase();
    // En minuscules, İ occupe deux positions. La colonne désigne le texte original.
    const expansions = /İ/g;
    let expansion = courant.length === original.length ? null : expansions.exec(original);
    let decalage = 0;
    for (let i = courant.indexOf(mot); i !== -1; i = courant.indexOf(mot, i + mot.length)) {
      const attente = pause();
      if (attente) await attente;
      while (expansion && expansion.index + decalage < i) {
        const attente = pause();
        if (attente) await attente;
        decalage++;
        expansion = expansions.exec(original);
      }
      const position = i - decalage;
      const gauche = Math.max(0, position - 40);
      const droite = Math.min(original.length, gauche + 160);
      const extrait = (gauche > 0 ? "…" : "") + original.slice(gauche, droite) +
        (droite < original.length ? "…" : "");
      yield { ligne, colonne: position + 1, extrait };
    }
    if (!fin) break;
    debut = separateur.lastIndex;
    ligne++;
  }
}

export async function searchText(root: string, texte: string,
  { majuscules = false, signal }: { majuscules?: boolean; signal?: AbortSignal } = {}) {
  const resultats: Occurrence[] = [];
  const ignores = { binaires: 0, tropGrands: 0, illisibles: 0 };
  const mot = majuscules ? texte : texte.toLowerCase();
  signal?.throwIfAborted();
  if (!mot) return { resultats, ignores, limiteAtteinte: false };
  const racine = await fs.realpath(root);
  for await (const item of parcourir(racine, ".", signal)) {
    if (item.dossier || item.secret) continue;
    let lecture;
    try {
      lecture = await lireOctets(racine, item.chemin, 2 * MO, false, signal);
    } catch {
      signal?.throwIfAborted();
      ignores.illisibles++;
      continue;
    }
    if ("ignore" in lecture) {
      if (lecture.ignore === "tropGrands") ignores.tropGrands++;
      continue;
    }
    const contenu = decoder(lecture.octets, false);
    if (contenu === null) {
      ignores.binaires++;
      continue;
    }
    for await (const resultat of occurrences(contenu, mot, majuscules, signal)) {
      if (resultats.length === MAX_RESULTATS) return { resultats, ignores, limiteAtteinte: true };
      resultats.push({ fichier: item.chemin, ...resultat });
    }
  }
  return { resultats, ignores, limiteAtteinte: false };
}
