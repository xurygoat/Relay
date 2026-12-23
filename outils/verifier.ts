// Contrôle des types et tests de Relay avant chaque commit. Outil de développement : Relay lui-même ne l'utilise pas.
// Il essaie exactement ce qui va être enregistré, dans une copie jetable. Aucun vrai modèle n'est lancé.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const stop = (why: string): never => { console.error(`\nCommit arrêté : ${why}`); process.exit(1); };
const git = (...args: string[]) => {
  const r = spawnSync("git", args, { cwd: root, encoding: "utf8", windowsHide: true });
  return r.status === 0 ? r.stdout : stop(`git ${args[0]} a échoué. ${r.stderr ?? r.error?.message}`);
};

const first = spawnSync("git", ["rev-parse", "-q", "--verify", "HEAD"], { cwd: root, windowsHide: true }).status !== 0;
const changed = first ? ["tout"] : git("diff", "--cached", "--name-only", "--no-renames", "-z").split("\0").filter(Boolean);
if (changed.every((f) => f.endsWith(".md"))) { console.log("Aucun code changé : tests non lancés."); process.exit(0); }

const modules = path.join(root, "node_modules"), tsc = path.join(modules, "typescript", "bin", "tsc");
if (!fs.existsSync(tsc)) stop("TypeScript n'est pas installé. Lance « npm install » dans ce dossier.");
const work = path.join(root, ".tmp");
fs.mkdirSync(work, { recursive: true });
const copy = fs.mkdtempSync(path.join(work, "verifier-")), log = path.join(work, "verifier.log");
// Git donne à ses hooks des variables qui dirigeraient vers ce dépôt les commandes Git des tests.
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(GIT_|NODE_TEST)/i.test(k)));
const run = (args: string[]) => spawnSync(process.execPath, args, { cwd: copy, env, encoding: "utf8", windowsHide: true, maxBuffer: 2 ** 28 });

let why = "";
try {
  git("checkout-index", "-a", `--prefix=${path.relative(root, copy).replaceAll("\\", "/")}/`);
  fs.symlinkSync(modules, path.join(copy, "node_modules"), "junction");
  console.log("Contrôle des types…");
  const types = run([tsc, "--noEmit"]);
  if (types.status !== 0) why = `les types ont une erreur.\n${types.stdout}${types.stderr}`;
  else {
    const files = fs.readdirSync(path.join(copy, "test")).filter((f) => f.endsWith(".test.ts")).map((f) => `test/${f}`);
    console.log(`Tests : ${files.length} fichiers, quelques minutes…`);
    // Un test raté peut laisser un programme ouvert : sans « force-exit », son fichier ne finirait jamais.
    const r = run(["--test", "--test-force-exit", "--test-concurrency=4", "--test-timeout=300000", "--test-reporter=tap", ...files]);
    fs.writeFileSync(log, r.stdout + r.stderr);
    const count = (name: string) => Number(new RegExp(`^# ${name} (\\d+)$`, "m").exec(r.stdout)?.[1] ?? 0);
    console.log(`${count("pass")} réussis, ${count("fail") + count("cancelled")} échoués, ${count("skipped")} ignorés.`);
    if (r.status !== 0 || !count("pass")) why = `des tests échouent.\n${[...new Set(r.stdout.match(/^ *not ok .*$/gm) ?? [])].map((l) => l.trim()).join("\n")}\nDétail : ${log}`;
  }
} finally {
  // Le lien d'abord : les vrais modules ne doivent jamais être effacés.
  try { fs.unlinkSync(path.join(copy, "node_modules")); } catch { /* pas encore créé */ }
  fs.rmSync(copy, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
if (why) stop(why);
console.log("Tout passe.");
