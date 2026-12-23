import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { compareScans, scanProject } from "../src/project-changes.ts";
import type { Scan } from "../src/project-changes.ts";

async function withTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "relay-changes-"));
  try {
    await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

test("rien changé", async () => {
  await withTempDir(async (dir) => {
    await fs.writeFile(path.join(dir, "a.txt"), "bonjour");
    const s1 = await scanProject(dir);
    const s2 = await scanProject(dir);
    assert.deepEqual(compareScans(s1, s2), {
      added: [],
      modified: [],
      deleted: [],
      complete: true,
    });
  });
});

test("ajout, modification et suppression", async () => {
  await withTempDir(async (dir) => {
    await fs.writeFile(path.join(dir, "garde.txt"), "pareil");
    await fs.writeFile(path.join(dir, "modif.txt"), "v1");
    await fs.writeFile(path.join(dir, "suppr.txt"), "bye");
    const before = await scanProject(dir);

    await fs.writeFile(path.join(dir, "ajout.txt"), "nouveau");
    await fs.writeFile(path.join(dir, "modif.txt"), "version 2");
    await fs.unlink(path.join(dir, "suppr.txt"));
    const after = await scanProject(dir);

    assert.deepEqual(compareScans(before, after), {
      added: ["ajout.txt"],
      modified: ["modif.txt"],
      deleted: ["suppr.txt"],
      complete: true,
    });
  });
});

test("secrets, .git et node_modules ignorés (sans tenir compte de la casse)", async () => {
  await withTempDir(async (dir) => {
    await fs.writeFile(path.join(dir, "ok.txt"), "ok");
    await fs.writeFile(path.join(dir, ".env"), "SECRET=1");
    await fs.writeFile(path.join(dir, "cle.pem"), "KEY");
    await fs.mkdir(path.join(dir, ".ssh"));
    await fs.writeFile(path.join(dir, ".ssh", "id_rsa"), "PRIVE");
    await fs.mkdir(path.join(dir, ".GIT"));
    await fs.writeFile(path.join(dir, ".GIT", "HEAD"), "ref");
    await fs.mkdir(path.join(dir, "Node_Modules"));
    await fs.writeFile(path.join(dir, "Node_Modules", "pkg.js"), "");

    const scan = await scanProject(dir);
    assert.deepEqual([...scan.files.keys()], ["ok.txt"]);
    assert.equal(scan.complete, true);
  });
});

test("lien ou jonction ignoré", async () => {
  await withTempDir(async (dir) => {
    const cible = path.join(dir, "cible");
    await fs.mkdir(cible);
    await fs.writeFile(path.join(cible, "dedans.txt"), "coucou");
    await fs.writeFile(path.join(dir, "reel.txt"), "ok");

    const lien = path.join(dir, "jonction");
    await fs.symlink(cible, lien, "junction");

    const scan = await scanProject(dir);
    assert.deepEqual([...scan.files.keys()].sort(), ["cible/dedans.txt", "reel.txt"]);
  });
});

test("relevé incomplet des deux côtés", () => {
  const before: Scan = {
    files: new Map([
      ["garde.txt", "1:1"],
      ["modif.txt", "1:1"],
      ["suppr.txt", "1:1"],
    ]),
    complete: false,
  };
  const after: Scan = {
    files: new Map([
      ["garde.txt", "1:1"],
      ["modif.txt", "2:2"],
      ["ajout.txt", "1:1"],
    ]),
    complete: true,
  };

  assert.deepEqual(compareScans(before, after), {
    added: [],
    modified: ["modif.txt"],
    deleted: ["suppr.txt"],
    complete: false,
  });

  const before2: Scan = { ...before, complete: true };
  const after2: Scan = { ...after, complete: false };
  assert.deepEqual(compareScans(before2, after2), {
    added: ["ajout.txt"],
    modified: ["modif.txt"],
    deleted: [],
    complete: false,
  });
});

test("annulation avec AbortSignal", async () => {
  await withTempDir(async (dir) => {
    await fs.writeFile(path.join(dir, "a.txt"), "a");
    const ctrl = new AbortController();
    ctrl.abort();
    await assert.rejects(() => scanProject(dir, ctrl.signal));
  });
});

test("racine absente", async () => {
  const missing = path.join(os.tmpdir(), "relay-absent-" + Date.now());
  await assert.rejects(() => scanProject(missing), /introuvable/i);
});

test("espaces et accents dans les chemins", async () => {
  await withTempDir(async (dir) => {
    const sub = path.join(dir, "mon dossier été");
    await fs.mkdir(sub);
    await fs.writeFile(path.join(sub, "résumé final.txt"), "ok");
    const scan = await scanProject(dir);
    assert.deepEqual([...scan.files.keys()], ["mon dossier été/résumé final.txt"]);
  });
});
