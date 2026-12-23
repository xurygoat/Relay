// Commit local des fichiers d'une tâche validée, après l'accord de X. Jamais de push, jamais de changement de branche.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { isSecret, normalizeRelative } from "./paths.ts";
import { fileHash, isSkippedPath } from "./workspace.ts";
import { Refused, type FileChange } from "./types.ts";

export interface CommitPreview {
  /** Dossier du dépôt. Il peut être au-dessus du projet. */
  repo: string;
  branch: string;
  /** Chemins relatifs au projet. */
  files: { path: string; kind: "nouveau" | "modifié" | "supprimé" }[];
  /** Fichiers de la tâche dont la version validée est déjà dans le dernier commit. */
  already: string[];
  /** Empreinte de tout ce que X a lu : dépôt, branche, dernier commit et contenu des fichiers. */
  version: string;
}
export interface CommitResult { id: string; branch: string; files: string[]; warning?: string }

interface Entry { mode: string; id: string }
interface Repo { top: string; gitDir: string; prefix: string; ref: string; head: string | null; quiet: string[] }
/** Ce que Git enregistrera pour un fichier, calculé par Relay. null : supprimé. */
interface Take { change: FileChange; path: string; mode: string; blob: Buffer | null }
interface Checked { repo: Repo; preview: CommitPreview; take: Take[] }

const LIMIT = 512 * 1024 * 1024;
const OID = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const refuse = (message: string) => new Refused("commit", message);
const lines = (out: Buffer) => out.toString("utf8").split("\0").filter(Boolean);
const line = (out: Buffer) => out.toString("utf8").replace(/\r?\n$/, "");

// Réglages du dépôt qui lanceraient un programme ou changeraient le résultat. Un dépôt n'est pas une source sûre.
const QUIET = [
  "--no-pager", "--no-optional-locks", "--no-replace-objects",
  "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-c", "core.untrackedCache=keep", "-c", "core.longpaths=true",
  "-c", "commit.gpgSign=false", "-c", "user.useConfigOnly=true", "-c", "i18n.commitEncoding=UTF-8",
];
// Ni GIT_DIR, ni GIT_CONFIG_*, ni auteur venus d'ailleurs : seulement de quoi trouver Git et l'identité de X.
const KEPT = ["PATH", "Path", "SystemRoot", "HOME", "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "XDG_CONFIG_HOME", "APPDATA", "ProgramData", "TEMP", "TMP", "TMPDIR"];

function run(top: string, args: string[], o: { input?: string | Buffer; index?: string; quiet?: string[] } = {}) {
  const env: NodeJS.ProcessEnv = { GIT_TERMINAL_PROMPT: "0", GIT_NO_LAZY_FETCH: "1", LC_ALL: "C" };
  for (const k of KEPT) if (process.env[k] !== undefined) env[k] = process.env[k];
  if (o.index) env.GIT_INDEX_FILE = o.index;
  const r = spawnSync("git", [...QUIET, ...(o.quiet ?? []), "-C", top, ...args], {
    // Sous Windows, un « git.exe » posé dans le projet serait pris avant le vrai si on partait de là.
    cwd: path.dirname(process.execPath), env, input: o.input ?? "", windowsHide: true, shell: false, maxBuffer: LIMIT,
  });
  if ((r.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") throw refuse("Git est introuvable sur ce PC");
  if (r.error) throw refuse(`Git ne répond pas : ${r.error.message}`);
  return { ok: r.status === 0, status: r.status, out: r.stdout, err: r.stderr.toString("utf8").trim() };
}

function git(repo: Repo, args: string[], o: { input?: string | Buffer; index?: string } = {}): Buffer {
  const r = run(repo.top, args, { ...o, quiet: repo.quiet });
  if (!r.ok) throw refuse(`Git a refusé : ${r.err || `code ${r.status}`}`);
  return r.out;
}

const BUSY: [string, string][] = [
  ["MERGE_HEAD", "Une fusion est en cours"], ["rebase-merge", "Un rebase est en cours"], ["rebase-apply", "Un rebase est en cours"],
  ["CHERRY_PICK_HEAD", "Un cherry-pick est en cours"], ["REVERT_HEAD", "Un revert est en cours"], ["sequencer", "Une suite de commits est en cours"],
  ["BISECT_LOG", "Une recherche bisect est en cours"],
];
const exists = (p: string) => fs.lstatSync(p, { throwIfNoEntry: false }) !== undefined;
const LOCKED = "Le dépôt est occupé par un autre programme Git (index.lock). Ferme-le puis réessaie";

function openRepo(project: string): Repo {
  const inside = run(project, ["rev-parse", "--is-inside-work-tree"]);
  if (/dubious ownership/.test(inside.err)) throw refuse("Git refuse ce dépôt parce qu'il appartient à un autre utilisateur du PC");
  if (!inside.ok || line(inside.out) !== "true") throw refuse("Ce projet n'est pas dans un dépôt Git");
  const ask = (...args: string[]) => {
    const r = run(project, ["rev-parse", ...args]);
    if (!r.ok) throw refuse(`Git a refusé : ${r.err}`);
    return line(r.out);
  };
  const top = path.resolve(ask("--show-toplevel")), gitDir = path.resolve(ask("--absolute-git-dir")), prefix = ask("--show-prefix");
  for (const [name, why] of BUSY) if (exists(path.join(gitDir, name))) throw refuse(`${why} dans ce dépôt. Termine-la d'abord`);
  if (exists(path.join(gitDir, "index.lock"))) throw refuse(LOCKED);
  const ref = currentRef(top);

  // Lu avant tout objet : ces réglages changent ce que Git ferait des appels suivants.
  const config = run(top, ["config", "-z", "--name-only", "--get-regexp", "^(hook\\..*\\.|filter\\.(unspecified|unset)\\.|core\\.sparsecheckout$|extensions\\.partialclone$|remote\\..*\\.(promisor|partialclonefilter)$)"]);
  if (!config.ok && config.status !== 1) throw refuse(`La configuration de ce dépôt est illisible : ${config.err}`);
  const names = lines(config.out);
  if (names.includes("core.sparsecheckout") && line(run(top, ["config", "--type=bool", "--get", "core.sparseCheckout"]).out) === "true") {
    throw refuse("Ce dépôt n'affiche qu'une partie de ses fichiers (sparse checkout). Fais ce commit toi-même");
  }
  // Git irait chercher les objets absents sur Internet, parfois avec un programme choisi par le dépôt.
  if (names.some((n) => /^(extensions|remote)\./.test(n))) throw refuse("Ce dépôt est un clone partiel : Git pourrait aller sur Internet. Fais ce commit toi-même");
  // check-attr répond « unspecified » aussi bien pour un filtre absent que pour un filtre qui porte ce nom.
  if (names.some((n) => n.startsWith("filter."))) throw refuse("Ce dépôt a un filtre au nom ambigu (unspecified ou unset). Fais ce commit toi-même");
  const shared = run(top, ["rev-parse", "--shared-index-path"]);
  if (!shared.ok) throw refuse(`L'index de ce dépôt est illisible : ${shared.err}`);
  if (line(shared.out)) throw refuse("L'index de ce dépôt est en deux parties (split index). Fais ce commit toi-même");
  // Les hooks écrits dans la configuration (Git récent) ne dépendent pas de core.hooksPath.
  const hooks = new Set(names.flatMap((n) => /^hook\.([\s\S]*)\.[^.]+$/.exec(n)?.[1] ?? []));
  if ([...hooks].some((h) => h.includes("="))) throw refuse("Un réglage de hook de ce dépôt est illisible");
  const quiet = [...hooks].flatMap((h) => ["-c", `hook.${h}.enabled=false`]);
  const head = run(top, ["rev-parse", "--verify", "-q", "HEAD^{commit}"], { quiet });
  return { top, gitDir, prefix, ref, head: head.ok ? line(head.out) : null, quiet };
}

function currentRef(top: string): string {
  const r = run(top, ["symbolic-ref", "-q", "HEAD"]), ref = line(r.out);
  if (!r.ok || !ref.startsWith("refs/heads/")) throw refuse("Aucune branche n'est ouverte (HEAD détachée). Reviens sur une branche");
  return ref;
}

/** « mode id étape TAB chemin » (index) ou « mode type id TAB chemin » (commit). */
function entries(out: Buffer): Map<string, Entry & { extra: string }> {
  const found = new Map<string, Entry & { extra: string }>();
  for (const l of lines(out)) {
    const m = /^(\d{6}) (\S+) (\S+)\t([\s\S]+)$/.exec(l);
    if (!m) throw refuse("Réponse de Git illisible");
    const tree = !OID.test(m[2]!);
    const old = found.get(m[4]!);
    found.set(m[4]!, { mode: m[1]!, id: tree ? m[3]! : m[2]!, extra: old ? "conflit" : tree ? "0" : m[3]! });
  }
  return found;
}

/** Contenu des objets demandés, lu en une seule fois et sans filtre. */
function blobs(repo: Repo, ids: string[]): Map<string, Buffer> {
  const found = new Map<string, Buffer>(), wanted = [...new Set(ids)];
  if (!wanted.length) return found;
  const data = git(repo, ["cat-file", "--batch"], { input: wanted.join("\n") + "\n" });
  let at = 0;
  for (const id of wanted) {
    const end = data.indexOf(10, at), m = /^\S+ blob (\d+)$/.exec(data.toString("latin1", at, end));
    if (end < 0 || !m) throw refuse("Un fichier du dernier commit est illisible");
    found.set(id, data.subarray(end + 1, end + 1 + Number(m[1])));
    at = end + 2 + Number(m[1]);
  }
  return found;
}

const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");
const toLf = (b: Buffer) => Buffer.from(b.toString("latin1").replaceAll("\r\n", "\n"), "latin1");
const toCrlf = (b: Buffer) => Buffer.from(toLf(b).toString("latin1").replaceAll("\n", "\r\n"), "latin1");

/** raw : octets gardés. text : CRLF devient LF. auto : comme text, sauf pour un binaire ou un fichier déjà enregistré en CRLF. */
type Eol = "raw" | "text" | "auto";

/** Même test que Git (convert.c) pour reconnaître un binaire et trouver des CRLF. */
function crlfText(b: Buffer): boolean {
  let crlf = 0, printable = 0, odd = 0;
  for (let i = 0; i < b.length; i++) {
    const c = b[i]!;
    if (c === 0) return false;
    if (c === 13) { if (b[i + 1] !== 10) return false; crlf++; i++; }
    else if (c === 10) continue;
    else if (c === 127 || (c < 32 && c !== 8 && c !== 9 && c !== 12 && c !== 27)) odd++;
    else printable++;
  }
  if (b.at(-1) === 26) odd--;
  return crlf > 0 && Math.floor(printable / 128) >= odd;
}

/** Contenu que « git add » enregistrerait, sans lancer de filtre. « old » : le même fichier dans le dernier commit. */
function clean(b: Buffer, eol: Eol, old: Buffer | null): Buffer {
  if (eol === "text") return toLf(b);
  return eol === "auto" && crlfText(b) && !(old && crlfText(old)) ? toLf(b) : b;
}

/** Le fichier du disque, connu par son empreinte, était-il la version du commit ? Les fins de ligne ne changent que si Git les convertit. */
function wasCommitted(hash: string, blob: Buffer, eol: Eol): boolean {
  return (eol === "raw" ? [blob] : [blob, toLf(blob), toCrlf(blob)]).some((b) => sha(b) === hash && clean(b, eol, blob).equals(blob));
}

/** Fins de ligne de chaque chemin, d'après .gitattributes et core.autocrlf. Refuse les autres transformations. */
function eolRules(repo: Repo, paths: string[]): Eol[] {
  const names = ["filter", "ident", "working-tree-encoding", "text", "crlf", "eol"];
  const out = git(repo, ["check-attr", "-z", "--stdin", ...names], { input: paths.join("\0") + "\0" }).toString("utf8").split("\0");
  const autocrlf = /^(true|yes|on|1|input)$/i.test(line(run(repo.top, ["config", "--get", "core.autocrlf"]).out));
  return paths.map((p, i) => {
    const at = (k: number) => {
      const [file, name, value] = out.slice((i * names.length + k) * 3, (i * names.length + k) * 3 + 3);
      if (file !== p || name !== names[k] || value === undefined) throw refuse("Réponse de Git illisible");
      return value;
    };
    for (const k of [0, 1, 2]) if (!["unspecified", "unset"].includes(at(k))) {
      throw refuse(`${p} est transformé par Git (${names[k]}, par exemple Git LFS). Relay ne lance pas ce programme : fais ce commit toi-même`);
    }
    // « crlf » est l'ancien nom de « text ».
    let text = at(3);
    if (text === "unspecified") text = at(4) === "input" ? "set" : at(4);
    if (text === "unset") return "raw";
    if (text === "auto") return "auto";
    if (text === "set" || ["lf", "crlf"].includes(at(5))) return "text";
    return autocrlf ? "auto" : "raw";
  });
}

/** Refuse tout chemin douteux avant que Git le voie. */
function checkPath(repo: Repo, project: string, f: FileChange) {
  const p = f.path;
  if (normalizeRelative(p) !== p || p === "." || /[\0\r\n]/.test(p) || isSkippedPath(p)) throw refuse(`Chemin refusé : ${JSON.stringify(p)}`);
  // Le projet peut être un sous-dossier : « config » n'est un secret que parce qu'il est dans « .aws ».
  if (isSecret(repo.prefix + p)) throw refuse(`${p} ressemble à un secret : Relay ne l'enregistre pas dans Git`);
  let at = project;
  const parts = p.split("/");
  for (const [i, part] of parts.entries()) {
    at = path.join(at, part);
    const stat = fs.lstatSync(at, { throwIfNoEntry: false });
    if (!stat) break;
    if (stat.isSymbolicLink()) throw refuse(`${p} passe par un lien : Relay ne l'enregistre pas`);
    if (i < parts.length - 1 && exists(path.join(at, ".git"))) throw refuse(`${p} est dans un autre dépôt Git, à l'intérieur de ton projet`);
    if (i === parts.length - 1 && !stat.isFile()) throw refuse(`${p} n'est pas un fichier ordinaire`);
  }
  checkContent(project, f);
}

const changed = (f: FileChange) => refuse(`${f.path} a changé depuis ta validation. Fais ce commit toi-même`);

function checkContent(project: string, f: FileChange) {
  let now: string | null | undefined;
  try { now = fileHash(path.join(project, f.path)); } catch { now = undefined; }
  if (now !== f.after) throw changed(f);
}

/** Les octets validés par X, lus une seule fois : le commit est fait avec eux, pas avec une seconde lecture. */
function readExact(project: string, f: FileChange): Buffer {
  let b: Buffer;
  try { b = fs.readFileSync(path.join(project, f.path)); } catch { throw changed(f); }
  if (sha(b) !== f.after) throw changed(f);
  return b;
}

const staged = (paths: string[]) => refuse(`Tu as déjà préparé ces fichiers pour un commit : ${paths.join(", ")}. Termine ton commit, ou retire-les de la préparation`);

/** L'index de X ne doit rien contenir de prévu, de caché ou en conflit sur les fichiers de la tâche. Rend ses entrées, telles que Git les liste. */
function checkIndex(repo: Repo, paths: string[], head: Map<string, Entry>, index?: string): Map<string, Entry & { extra: string }> {
  const o = index ? { index } : {}, now = entries(git(repo, ["ls-files", "-z", "--stage"], o)), wanted = new Set(paths);
  const bad = paths.filter((p) => { const a = now.get(p), b = head.get(p); return a?.id !== b?.id || a?.mode !== b?.mode || (a !== undefined && a.extra !== "0"); });
  if (bad.length) throw staged(bad);
  // Git retirerait sans rien dire une entrée « a » pour ajouter « a/b », ou l'inverse.
  for (const p of paths) for (let d = path.posix.dirname(p); d !== "."; d = path.posix.dirname(d)) if (now.has(d)) throw staged([d]);
  for (const k of now.keys()) for (let d = path.posix.dirname(k); d !== "."; d = path.posix.dirname(d)) {
    if (wanted.has(d)) throw refuse(`Un fichier de la tâche remplace le dossier de ${k}. Fais ce commit toi-même`);
  }
  const flags = lines(git(repo, ["ls-files", "-z", "-v"], o)).filter((l) => !l.startsWith("H ") && wanted.has(l.slice(2)));
  if (flags.length) throw refuse(`Git a reçu l'ordre d'ignorer les changements de ${flags.map((l) => l.slice(2)).join(", ")}`);
  // « git add -N » sur un fichier vide du dernier commit ne se voit que dans ce drapeau (CE_INTENT_TO_ADD).
  const debug = git(repo, ["--literal-pathspecs", "ls-files", "--debug", "--", ...paths], o).toString("utf8");
  if ([...debug.matchAll(/flags: ([0-9a-f]+)\s*$/gm)].some((m) => (parseInt(m[1]!, 16) & 0x20000000) !== 0)) throw staged(paths);
  return now;
}

/** Sous Windows, deux noms qui ne diffèrent que par les majuscules sont le même fichier. */
function checkSpelling(paths: string[], known: Iterable<string>) {
  const seen = new Map<string, Set<string>>();
  const steps = (p: string) => p.split("/").map((_, i, a) => a.slice(0, i + 1).join("/"));
  for (const k of [...known, ...paths]) for (const s of steps(k)) {
    const key = s.toLowerCase(), same = seen.get(key);
    if (same) same.add(s); else seen.set(key, new Set([s]));
  }
  for (const p of paths) for (const s of steps(p)) {
    const same = seen.get(s.toLowerCase())!;
    if (same.size > 1) throw refuse(`${p} existe déjà dans Git sous un nom écrit autrement : ${[...same].filter((x) => x !== s)[0]}`);
  }
}

function check(projectDir: string, files: FileChange[]): Checked {
  if (!files.length) throw refuse("Cette tâche n'a changé aucun fichier");
  const project = fs.realpathSync.native(projectDir);
  const repo = openRepo(project);
  for (const f of files) checkPath(repo, project, f);
  const full = (p: string) => repo.prefix + p;
  const paths = files.map((f) => full(f.path));

  const tracked = repo.head ? entries(git(repo, ["ls-tree", "-r", "-z", "--full-tree", repo.head])) : new Map<string, Entry & { extra: string }>();
  for (const [i, p] of paths.entries()) {
    const e = tracked.get(p), name = files[i]!.path;
    if (e && e.mode !== "100644" && e.mode !== "100755") throw refuse(`${name} est un lien ou un autre dépôt dans le dernier commit`);
    for (let d = path.posix.dirname(p); d !== "."; d = path.posix.dirname(d)) if (tracked.has(d)) throw refuse(`${name} remplace un fichier ou un autre dépôt du dernier commit`);
  }
  const index = checkIndex(repo, paths, tracked);
  const oneCase = process.platform === "win32" || process.platform === "darwin" || line(run(repo.top, ["config", "--type=bool", "--get", "core.ignorecase"]).out) === "true";
  if (oneCase) checkSpelling(paths, [...tracked.keys(), ...index.keys()]);

  const input = paths.join("\0") + "\0", eol = eolRules(repo, paths);
  const ignored = run(repo.top, ["check-ignore", "-z", "--stdin"], { input, quiet: repo.quiet });
  if (ignored.status !== 0 && ignored.status !== 1) throw refuse(`Git a refusé : ${ignored.err}`);
  if (lines(ignored.out).length) throw refuse(`Ton dépôt ignore ces fichiers : ${lines(ignored.out).join(", ")}`);

  const old = blobs(repo, paths.flatMap((p) => tracked.get(p)?.id ?? []));
  const take: Take[] = [], already: string[] = [], mixed: string[] = [];
  for (const [i, f] of files.entries()) {
    const e = tracked.get(paths[i]!), blob = e ? old.get(e.id)! : null;
    const next = f.after === null ? null : clean(readExact(project, f), eol[i]!, blob);
    if (blob === null || next === null ? blob === next : blob.equals(next)) already.push(f.path);
    else if (blob === null || f.before === null ? blob === null && f.before === null : wasCommitted(f.before, blob, eol[i]!)) {
      // Les droits d'un fichier ne font pas partie de ce que X a validé : ils restent ceux du dernier commit.
      take.push({ change: f, path: paths[i]!, mode: e?.mode ?? "100644", blob: next });
    } else mixed.push(f.path);
  }
  // Le commit prendrait aussi un travail de X, ou d'une autre tâche, fait avant celle-ci et jamais enregistré.
  if (mixed.length) throw refuse(`Ces fichiers contenaient déjà d'autres changements pas encore enregistrés avant cette tâche : ${mixed.join(", ")}. Fais ce commit toi-même`);
  if (!take.length) throw refuse("Ces changements sont déjà dans le dernier commit");
  for (const role of ["GIT_AUTHOR_IDENT", "GIT_COMMITTER_IDENT"]) {
    if (!run(repo.top, ["var", role], { quiet: repo.quiet }).ok) {
      throw refuse('Git ne connaît pas ton nom. Dans un terminal, lance git config --global user.name "Ton nom" puis git config --global user.email "ton adresse"');
    }
  }
  return {
    repo, take,
    preview: {
      repo: repo.top, branch: repo.ref.slice("refs/heads/".length), already,
      files: take.map(({ change: f }) => ({ path: f.path, kind: f.before === null ? "nouveau" : f.after === null ? "supprimé" : "modifié" })),
      version: sha(JSON.stringify([repo.top, repo.gitDir, repo.prefix, repo.ref, repo.head, take.map((t) => [t.path, t.change.before, t.change.after, t.mode, t.blob === null ? null : sha(t.blob)])])),
    },
  };
}

/** Lecture seule : ce que le commit prendrait, ou un refus en français. */
export const commitPreview = (project: string, files: FileChange[]): CommitPreview => check(project, files).preview;

/** Message proposé à X, qui peut le changer. */
export function commitMessage(objective: string): string {
  const clean = objective.replace(/\s+/g, " ").trim();
  if (clean.length <= 72) return clean;
  const cut = clean.slice(0, 71).replace(/\s+\S*$/, "");
  return `${cut}…\n\n${clean}`;
}

/**
 * Crée le commit. L'ordre suit celui de Git : index verrouillé, branche avancée si elle n'a pas bougé, index remplacé.
 * « version » : l'empreinte de l'aperçu que X a lu. Tout autre dépôt, commit ou contenu est refusé.
 */
export function commitTask(projectDir: string, files: FileChange[], message: string, version?: string): CommitResult {
  const text = message.replace(/\r\n?/g, "\n").trim();
  if (!text || text.length > 5000 || text.includes("\0")) throw refuse("Le message du commit doit contenir entre 1 et 5000 caractères");
  const { repo, take, preview } = check(projectDir, files);
  if (version !== undefined && version !== preview.version) throw refuse("Le dépôt a changé depuis l'aperçu. Regarde-le à nouveau");
  const paths = take.map((t) => t.path);
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "relay-commit-"));
  const real = path.join(repo.gitDir, "index"), lock = `${real}.lock`;
  let locked = false;
  try {
    // 1. Le contenu du commit, dans un index à part construit depuis le dernier commit. Git ne lit aucun fichier du projet :
    //    il reçoit les octets déjà contrôlés, donc aucun filtre ne peut être lancé.
    const own = path.join(scratch, "index"), kept = take.filter((t) => t.blob !== null);
    kept.forEach((t, i) => fs.writeFileSync(path.join(scratch, String(i)), t.blob!));
    const ids = kept.length ? git(repo, ["hash-object", "-w", "--no-filters", "--stdin-paths"], {
      input: kept.map((_, i) => path.join(scratch, String(i)).split(path.sep).join("/") + "\n").join(""),
    }).toString("utf8").trim().split(/\r?\n/) : [];
    if (ids.length !== kept.length || ids.some((id) => !OID.test(id))) throw refuse("Réponse de Git illisible");
    const made = new Map(kept.map((t, i) => [t.path, { mode: t.mode, id: ids[i]! }]));
    const stored = blobs(repo, ids);
    for (const [i, t] of kept.entries()) if (!stored.get(ids[i]!)!.equals(t.blob!)) throw refuse(`Git n'a pas enregistré exactement ${t.change.path}`);

    git(repo, ["read-tree", ...(repo.head ? [repo.head] : ["--empty"])], { index: own });
    const base = repo.head ?? line(git(repo, ["hash-object", "-w", "-t", "tree", "--stdin"]));
    const zero = "0".repeat(base.length);
    const put = paths.map((p) => { const e = made.get(p); return `${e ? e.mode : "0"} ${e ? e.id : zero}\t${p}\0`; }).join("");
    git(repo, ["update-index", "-z", "--index-info"], { index: own, input: put });
    const tree = line(git(repo, ["write-tree"], { index: own }));
    const touched = lines(git(repo, ["diff-tree", "-r", "-z", "--name-only", "--no-renames", "--no-ext-diff", base, tree]));
    if (touched.length !== paths.length || touched.some((p) => !paths.includes(p))) throw refuse("Le commit toucherait d'autres fichiers que ceux de la tâche");
    const id = line(git(repo, ["commit-tree", tree, ...(repo.head ? ["-p", repo.head] : [])], { input: text + "\n" }));
    if (!OID.test(id)) throw refuse("Réponse de Git illisible");

    // 2. L'index de X : mêmes entrées, sauf celles de la tâche, qui suivent le nouveau commit.
    const stat = fs.statSync(real, { throwIfNoEntry: false }), before = stat ? fs.readFileSync(real) : null, next = path.join(scratch, "suivant");
    if (before) {
      fs.writeFileSync(next, before);
      // Daté du futur, aucune entrée ne paraît douteuse : Git n'a pas à relire les autres fichiers de X, ni à lancer leurs filtres.
      const later = Date.now() / 1000 + 10 * 365 * 86_400;
      fs.utimesSync(next, later, later);
    }
    const tracked = repo.head ? entries(git(repo, ["ls-tree", "-r", "-z", "--full-tree", repo.head])) : new Map<string, Entry>();
    const mine = new Set(paths);
    const others = (m: Map<string, Entry & { extra: string }>) => JSON.stringify([...m].filter(([p]) => !mine.has(p)));
    const old = others(checkIndex(repo, paths, tracked, next));
    git(repo, ["update-index", "-z", "--index-info"], { index: next, input: put });
    if (others(entries(git(repo, ["ls-files", "-z", "--stage"], { index: next }))) !== old) throw refuse("Ce commit changerait d'autres fichiers que tu as préparés. Rien n'a été enregistré");

    // 3. Même verrou que Git. Le fichier est à nous dès son ouverture : une erreur d'écriture le retire aussi.
    let fd: number;
    try { fd = fs.openSync(lock, "wx"); } catch (e: any) { throw refuse(e.code === "EEXIST" ? LOCKED : `Le dépôt ne peut pas être modifié : ${e.message}`); }
    locked = true;
    try {
      try { fs.writeFileSync(fd, fs.readFileSync(next)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      // La date de l'ancien index : Git continue de se méfier des fichiers changés juste après leur préparation.
      if (stat) { const at = Math.floor(stat.mtimeMs - 1) / 1000; fs.utimesSync(lock, at, at); }
    } catch (e: any) { throw refuse(`Le dépôt ne peut pas être modifié : ${e.message}`); }
    const still = fs.existsSync(real) ? fs.readFileSync(real) : null;
    if ((before === null) !== (still === null) || (before && !before.equals(still!)) || currentRef(repo.top) !== repo.ref) {
      throw refuse("Le dépôt a changé pendant l'opération. Rien n'a été enregistré, réessaie");
    }
    for (const [name, why] of BUSY) if (exists(path.join(repo.gitDir, name))) throw refuse(`${why} dans ce dépôt`);
    // Une ancienne valeur vide veut dire « la branche ne doit pas encore exister ».
    const moved = run(repo.top, ["update-ref", "-m", `commit (Relay): ${text.split("\n")[0]!.slice(0, 200)}`, repo.ref, id, repo.head ?? ""], { quiet: repo.quiet });
    if (!moved.ok) throw refuse("La branche a bougé pendant l'opération. Rien n'a été enregistré, réessaie");

    // À partir d'ici le commit existe : plus rien ne doit remonter comme un échec.
    const done: CommitResult = { id, branch: preview.branch, files: take.map((t) => t.change.path) };
    let same = false;
    try { same = currentRef(repo.top) === repo.ref; } catch { /* traité comme un changement de branche */ }
    if (!same) done.warning = `Le commit est fait sur ${preview.branch}, mais une autre branche a été ouverte pendant ce temps. Ton index n'a pas été touché`;
    else try { replace(lock, real); locked = false; } catch {
      done.warning = `Le commit est fait, mais l'index de Git était occupé. Pour ces fichiers seulement, il est en retard : ${paths.join(", ")}. Tape git reset -- suivi de leurs noms, depuis le dossier du dépôt. N'utilise pas git reset seul : il retirerait aussi ce que tu as préparé ailleurs`;
    }
    return done;
  } finally {
    // Un reste dans le dossier temporaire ne change rien au résultat.
    if (locked) try { fs.rmSync(lock, { force: true }); } catch { /* signalé au prochain essai : dépôt occupé */ }
    try { fs.rmSync(scratch, { recursive: true, force: true }); } catch { /* sans effet */ }
  }
}

/** Sous Windows, un éditeur ou un antivirus peut tenir l'index un court instant. */
function replace(from: string, to: string) {
  for (let i = 0; ; i++) {
    try { return fs.renameSync(from, to); } catch (e: any) {
      if (i >= 10 || !["EPERM", "EACCES", "EBUSY"].includes(e.code)) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
}
