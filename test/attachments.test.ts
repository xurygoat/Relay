import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { filesForTask, MAX_TEXT, withAttachments } from "../src/attachments.ts";
import { USER } from "../src/engine.ts";
import { attach } from "../src/mentions.ts";
import { events, open, sandbox } from "./helpers.ts";
import type { LaunchContext } from "../src/adapter.ts";

const joined = (root: string, ...paths: string[]) => attach(root, paths).map(({ path, sha256 }) => ({ path, sha256 }));

test("le texte du fichier joint suit le message", () => {
  const root = path.join(sandbox(), "projet");
  assert.equal(withAttachments("Lis", root, [], root), "Lis");
  const text = withAttachments("Lis", root, joined(root, "src/a.txt"), root);
  assert.match(text, /^Lis\n/);
  assert.match(text, /path="src\/a\.txt">>>\navant\n<<<RELAY_FILE_END/);
});

test("un fichier changé, disparu ou devenu un lien n'est pas recopié", () => {
  const base = sandbox(), root = path.join(base, "projet"), file = path.join(root, "src/a.txt");
  const files = joined(root, "src/a.txt");
  fs.writeFileSync(file, "nouveau contenu");
  const changed = withAttachments("Lis", root, files, root);
  assert.match(changed, /ont été modifiés dans le projet.*"src\/a\.txt"/);
  assert.doesNotMatch(changed, /nouveau contenu|RELAY_FILE/);
  fs.rmSync(path.join(root, "src"), { recursive: true });
  assert.match(withAttachments("Lis", root, files, root), /supprimés du projet/);
  fs.mkdirSync(path.join(base, "dehors"));
  fs.writeFileSync(path.join(base, "dehors/a.txt"), "avant");
  fs.symlinkSync(path.join(base, "dehors"), path.join(root, "src"), "junction");
  assert.doesNotMatch(withAttachments("Lis", root, files, root), /RELAY_FILE/);
});

test("un secret n'est jamais recopié, même si le journal le nomme", () => {
  const root = path.join(sandbox(), "projet");
  assert.doesNotMatch(withAttachments("Lis", root, [{ path: ".env", sha256: "" }], root), /CLE=secret/);
});

test("un fichier trop long est indiqué, pas recopié", () => {
  const root = path.join(sandbox(), "projet");
  fs.writeFileSync(path.join(root, "long.txt"), "x".repeat(MAX_TEXT));
  const text = withAttachments("Lis", root, joined(root, "src/a.txt", "long.txt"), root);
  assert.match(text, /trop longs.*"long\.txt"/);
  assert.match(text, /\navant\n/);
  assert.doesNotMatch(text, /xxx/);
});

test("Atlas puis l'agent reçoivent le contenu, le journal non", async () => {
  const base = sandbox(), root = path.join(base, "projet"), seen: LaunchContext[] = [];
  fs.writeFileSync(path.join(root, "notes.txt"), "texte joint unique");
  const files = joined(root, "notes.txt");
  const plan = { resume: "Un plan", taches: [{ objectif: "Changer a.txt", perimetre: ["src"], criteres: ["a.txt change"], apres: [], risquee: false }] };
  const e = await open(base, (c) => { seen.push(c); return c.role === "plan" && seen.length > 1 ? { steps: [], plan } : { steps: [], say: "Tout le fichier ?" }; });
  const atlas = { name: "Atlas", tool: "sim" }, tools = [{ tool: "sim", label: "Simulation" }];
  await e.askAtlas(USER, "Change a.txt d'après ce fichier", atlas, tools, { files });
  await e.atlasSettled();
  assert.match(seen[0]!.request!, /texte joint unique/);
  // Atlas a posé une question : le fichier du premier message compte encore pour le plan.
  await e.askAtlas(USER, "Oui", atlas, tools);
  await e.atlasSettled();
  assert.deepEqual(filesForTask(e.events, "T1"), files);
  assert.deepEqual(filesForTask(e.events, "T9"), []);
  e.acceptPlan(USER, e.state.plans.at(-1)!.id);
  await e.launch(USER, "T1"); await e.settled("T1");
  assert.match(seen.at(-1)!.briefing!, /texte joint unique/);
  await e.close();
  assert.doesNotMatch(JSON.stringify(events(base)), /texte joint unique/);
});
