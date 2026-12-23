import fs from "node:fs";
import path from "node:path";

export interface FoundCheck {
  file: string;
  args: string[];
  label: string;
  source: string;
}

const MAX_BYTES = 1024 * 1024;
const SCRIPT_NAMES = ["test", "typecheck", "types", "lint", "build"] as const;
const SCRIPT_LABELS: Record<(typeof SCRIPT_NAMES)[number], string> = {
  test: "Lancer les tests",
  typecheck: "Vérifier les types",
  types: "Vérifier les types",
  lint: "Vérifier le style du code",
  build: "Compiler le projet",
};

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function hasFile(root: string, name: string): boolean {
  try {
    const st = fs.lstatSync(path.join(root, name), { throwIfNoEntry: false });
    return Boolean(st && !st.isSymbolicLink() && st.isFile());
  } catch {
    return false;
  }
}

function readText(root: string, name: string): string | null {
  try {
    const filePath = path.join(root, name);
    const st = fs.lstatSync(filePath, { throwIfNoEntry: false });
    if (!st || st.isSymbolicLink() || !st.isFile() || st.size > MAX_BYTES) return null;
    const raw = fs.readFileSync(filePath, "utf8");
    return raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
  } catch {
    return null;
  }
}

// Retire un commentaire TOML (#...) sans toucher aux # placés entre guillemets.
function stripTomlComment(line: string): string {
  let quote: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (ch === "\\" && quote === '"') i++;
      else if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === "#") {
      return line.slice(0, i);
    }
  }
  return line;
}

function detectPackageManager(root: string, pkg: Record<string, unknown>): "npm" | "pnpm" | "yarn" {
  if (Object.hasOwn(pkg, "packageManager") && typeof pkg.packageManager === "string") {
    const pm = pkg.packageManager.trim().toLowerCase();
    if (pm === "pnpm" || pm.startsWith("pnpm@")) return "pnpm";
    if (pm === "yarn" || pm.startsWith("yarn@")) return "yarn";
    if (pm === "npm" || pm.startsWith("npm@")) return "npm";
  }
  if (hasFile(root, "pnpm-lock.yaml")) return "pnpm";
  if (hasFile(root, "yarn.lock")) return "yarn";
  return "npm";
}

function findPackageChecks(root: string): FoundCheck[] {
  const raw = readText(root, "package.json");
  if (raw === null) return [];
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!isRecord(data) || !Object.hasOwn(data, "scripts") || !isRecord(data.scripts)) return [];

  const scripts = data.scripts;
  const manager = detectPackageManager(root, data);
  const found: FoundCheck[] = [];

  for (const name of SCRIPT_NAMES) {
    if (!Object.hasOwn(scripts, name)) continue;
    const cmd = scripts[name];
    if (typeof cmd !== "string" || cmd.trim() === "") continue;
    if (name === "test" && /no test specified/i.test(cmd)) continue;
    found.push({
      file: manager,
      args: name === "test" ? ["test"] : ["run", name],
      label: `${SCRIPT_LABELS[name]} (${manager})`,
      source: "package.json",
    });
  }
  return found;
}

function findPyprojectCheck(root: string): FoundCheck | null {
  const raw = readText(root, "pyproject.toml");
  if (raw === null) return null;
  const section = /^\[tool\.pytest(?:\.ini_options)?\]$/;
  const dep = /(["'])pytest(?:\s*[\[<>!=~;@]|\s*\1)/i;

  for (const line of raw.split(/\r?\n/)) {
    const clean = stripTomlComment(line).trim();
    if (section.test(clean) || dep.test(clean) || /^pytest\s*=/.test(clean)) {
      return {
        file: "python",
        args: ["-m", "pytest"],
        label: "Lancer les tests (pytest)",
        source: "pyproject.toml",
      };
    }
  }
  return null;
}

function findCargoCheck(root: string): FoundCheck | null {
  const raw = readText(root, "Cargo.toml");
  if (raw === null) return null;
  const section = /^\[(package|workspace)\]$/;

  for (const line of raw.split(/\r?\n/)) {
    const clean = stripTomlComment(line).trim();
    if (section.test(clean)) {
      return {
        file: "cargo",
        args: ["test"],
        label: "Lancer les tests (cargo)",
        source: "Cargo.toml",
      };
    }
  }
  return null;
}

/** Cherche les contrôles disponibles à la racine d'un projet, sans rien exécuter. */
export function findChecks(root: string): FoundCheck[] {
  const checks = findPackageChecks(root);
  const py = findPyprojectCheck(root);
  if (py) checks.push(py);
  const cargo = findCargoCheck(root);
  if (cargo) checks.push(cargo);
  return checks;
}
