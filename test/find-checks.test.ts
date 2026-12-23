import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { findChecks } from "../src/find-checks.ts";

function withTempDir(
  prefix: string,
  fn: (dir: string) => void,
): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  try {
    fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("racine inexistante et dossier vide rendent []", () => {
  const missing = path.join(os.tmpdir(), `relay-absent-${Date.now()}`);
  assert.deepEqual(findChecks(missing), []);
  withTempDir("relay-vide-", (dir) => {
    assert.deepEqual(findChecks(dir), []);
  });
});

test("package.json : ordre des scripts, args et texte jamais repris", () => {
  withTempDir("relay-pkg-", (dir) => {
    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({
        scripts: {
          build: "rm -rf dist && tsc",
          lint: "eslint .",
          types: "tsc --noEmit",
          typecheck: "tsc -p tsconfig.json --noEmit",
          test: "node --test",
          dev: "vite",
          empty: "",
        },
      }),
    );
    const checks = findChecks(dir);
    assert.deepEqual(checks, [
      { file: "npm", args: ["test"], label: "Lancer les tests (npm)", source: "package.json" },
      { file: "npm", args: ["run", "typecheck"], label: "Vérifier les types (npm)", source: "package.json" },
      { file: "npm", args: ["run", "types"], label: "Vérifier les types (npm)", source: "package.json" },
      { file: "npm", args: ["run", "lint"], label: "Vérifier le style du code (npm)", source: "package.json" },
      { file: "npm", args: ["run", "build"], label: "Compiler le projet (npm)", source: "package.json" },
    ]);
  });
});

test("package.json : script test par défaut de npm, scripts vides et non-chaînes ignorés", () => {
  withTempDir("relay-default-", (dir) => {
    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({
        scripts: {
          test: 'echo "Error: no test specified" && exit 1',
          typecheck: "   ",
          lint: 42,
          build: null,
        },
      }),
    );
    assert.deepEqual(findChecks(dir), []);
  });
});

test("package.json : scripts qui n'est pas un objet", () => {
  for (const scripts of [null, "node --test", ["test"], 123]) {
    withTempDir("relay-bad-scripts-", (dir) => {
      fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ scripts }));
      assert.deepEqual(findChecks(dir), []);
    });
  }
});

test("package.json : clé __proto__ ignorée", () => {
  withTempDir("relay-proto-", (dir) => {
    fs.writeFileSync(
      path.join(dir, "package.json"),
      '{"__proto__":{"scripts":{"test":"echo evil"}},"scripts":{"__proto__":{"test":"echo evil"},"lint":"eslint ."}}',
    );
    assert.deepEqual(findChecks(dir), [
      { file: "npm", args: ["run", "lint"], label: "Vérifier le style du code (npm)", source: "package.json" },
    ]);
  });
});

test("package.json : détection pnpm et yarn par packageManager et lockfile", () => {
  withTempDir("relay-pnpm-pm-", (dir) => {
    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({ packageManager: "pnpm@9.0.0", scripts: { test: "vitest" } }),
    );
    assert.deepEqual(findChecks(dir), [
      { file: "pnpm", args: ["test"], label: "Lancer les tests (pnpm)", source: "package.json" },
    ]);
  });

  withTempDir("relay-pnpm-lock-", (dir) => {
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ scripts: { lint: "eslint ." } }));
    fs.writeFileSync(path.join(dir, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
    assert.deepEqual(findChecks(dir), [
      { file: "pnpm", args: ["run", "lint"], label: "Vérifier le style du code (pnpm)", source: "package.json" },
    ]);
  });

  withTempDir("relay-yarn-lock-", (dir) => {
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ scripts: { test: "jest" } }));
    fs.writeFileSync(path.join(dir, "yarn.lock"), "");
    assert.deepEqual(findChecks(dir), [
      { file: "yarn", args: ["test"], label: "Lancer les tests (yarn)", source: "package.json" },
    ]);
  });

  withTempDir("relay-yarn-pm-", (dir) => {
    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({ packageManager: "yarn@4.1.0", scripts: { build: "tsc" } }),
    );
    fs.writeFileSync(path.join(dir, "pnpm-lock.yaml"), "");
    assert.deepEqual(findChecks(dir), [
      { file: "yarn", args: ["run", "build"], label: "Compiler le projet (yarn)", source: "package.json" },
    ]);
  });
});

test("JSON cassé avec Cargo.toml valide à côté", () => {
  withTempDir("relay-broken-json-", (dir) => {
    fs.writeFileSync(path.join(dir, "package.json"), "{ invalid json");
    fs.writeFileSync(path.join(dir, "Cargo.toml"), "[package]\r\nname = \"demo\"\r\n");
    assert.deepEqual(findChecks(dir), [
      { file: "cargo", args: ["test"], label: "Lancer les tests (cargo)", source: "Cargo.toml" },
    ]);
  });
});

test("BOM UTF-8 et dossier avec espace et accent", () => {
  withTempDir("relay projet été ", (dir) => {
    fs.writeFileSync(
      path.join(dir, "package.json"),
      '\uFEFF{"scripts":{"test":"node --test"}}\r\n',
    );
    assert.deepEqual(findChecks(dir), [
      { file: "npm", args: ["test"], label: "Lancer les tests (npm)", source: "package.json" },
    ]);
  });
});

test("pyproject.toml : sections, dépendance pytest, CRLF et commentaires ignorés", () => {
  withTempDir("relay-py-ini-", (dir) => {
    fs.writeFileSync(
      path.join(dir, "pyproject.toml"),
      "\uFEFF[tool.pytest.ini_options] # config\r\naddopts = '-q'\r\n",
    );
    assert.deepEqual(findChecks(dir), [
      { file: "python", args: ["-m", "pytest"], label: "Lancer les tests (pytest)", source: "pyproject.toml" },
    ]);
  });

  withTempDir("relay-py-dep-", (dir) => {
    fs.writeFileSync(
      path.join(dir, "pyproject.toml"),
      '[project.optional-dependencies]\r\ndev = [\r\n  "pytest>=8.0",\r\n]\r\n',
    );
    assert.deepEqual(findChecks(dir), [
      { file: "python", args: ["-m", "pytest"], label: "Lancer les tests (pytest)", source: "pyproject.toml" },
    ]);
  });

  withTempDir("relay-py-comment-", (dir) => {
    fs.writeFileSync(
      path.join(dir, "pyproject.toml"),
      '# [tool.pytest.ini_options]\r\n# "pytest>=8"\r\n[project]\r\nname = "demo" # "pytest"\r\ndev = ["pytest-cov"]\r\n',
    );
    assert.deepEqual(findChecks(dir), []);
  });
});

test("Cargo.toml : [workspace] détecté et commentaire ignoré", () => {
  withTempDir("relay-cargo-ws-", (dir) => {
    fs.writeFileSync(path.join(dir, "Cargo.toml"), "[workspace]\r\nmembers = [\"a\"]\r\n");
    assert.deepEqual(findChecks(dir), [
      { file: "cargo", args: ["test"], label: "Lancer les tests (cargo)", source: "Cargo.toml" },
    ]);
  });

  withTempDir("relay-cargo-comment-", (dir) => {
    fs.writeFileSync(path.join(dir, "Cargo.toml"), "# [package]\r\n# [workspace]\r\n");
    assert.deepEqual(findChecks(dir), []);
  });
});

test("fichier trop gros ignoré sans bloquer les autres", () => {
  withTempDir("relay-big-", (dir) => {
    fs.writeFileSync(path.join(dir, "package.json"), " ".repeat(1024 * 1024 + 10));
    fs.writeFileSync(path.join(dir, "Cargo.toml"), "[package]\nname = \"ok\"\n");
    assert.deepEqual(findChecks(dir), [
      { file: "cargo", args: ["test"], label: "Lancer les tests (cargo)", source: "Cargo.toml" },
    ]);
  });
});

test("lien symbolique ignoré", (t) => {
  withTempDir("relay-symlink-", (dir) => {
    const target = path.join(dir, "real.toml");
    fs.writeFileSync(target, "[package]\nname = \"demo\"\n");
    try {
      fs.symlinkSync(target, path.join(dir, "Cargo.toml"));
    } catch (e: unknown) {
      const code = (e as { code?: string }).code;
      if (code === "EPERM" || code === "EACCES") {
        t.skip("Liens symboliques non autorisés sur cette machine");
        return;
      }
      throw e;
    }
    assert.deepEqual(findChecks(dir), []);
  });
});
