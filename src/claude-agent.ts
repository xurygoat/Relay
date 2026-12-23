// Traducteur entre le moteur et le programme officiel Claude Code. Aucune décision n'est prise ici.
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import type { LaunchContext } from "./adapter.ts";
import { diffText } from "./diff.ts";
import { talkTools } from "./exchange.ts";
import { realTarget } from "./paths.ts";
import { lastJson, systemPrompt, userPrompt } from "./prompts.ts";

const send = (m: object) => {
  const line = Buffer.from(JSON.stringify(m) + "\n");
  for (let i = 0; i < line.length;) {
    try { i += fs.writeSync(1, line, i); } catch (e: any) { if (e.code !== "EAGAIN") throw e; }
  }
};
const answers = new Map<string, (a: { allow: boolean; reason?: string }) => void>();
const talks = new Map<string, (text: string) => void>();
/** Messages de X donnés à Claude et pas encore lus, dans l'ordre. */
let notes: { id: string; text: string }[] = [];
let tell: ((text: string) => void) | undefined;
let claude: ChildProcess | undefined;

const input = createInterface({ input: process.stdin });
input.on("line", (line) => {
  let m;
  try { m = JSON.parse(line); } catch { return; }
  if (!m || typeof m !== "object") return;
  if (m.t === "start") void run(m).catch((e) => finish("failed", e.message));
  if (m.t === "answer") { answers.get(m.id)?.(m); answers.delete(m.id); }
  if (m.t === "note") { notes.push(m); tell?.(m.text); }
  if (m.t === "exchange_answer") { talks.get(m.id)?.(m.text); talks.delete(m.id); }
});
// Relay a disparu : fermer Claude aussi.
input.on("close", () => { claude?.kill("SIGKILL"); process.exit(0); });

async function finish(t: "done" | "failed", detail: string) {
  if (claude && claude.exitCode === null && claude.signalCode === null) {
    const gone = new Promise((r) => claude!.once("exit", r));
    claude.stdin!.end();
    await Promise.race([gone, new Promise((r) => setTimeout(r, 4000))]);
    claude.kill("SIGKILL");
  }
  send({ t, detail });
}

async function run(m: LaunchContext & { exe: string }) {
  const pipe = process.platform === "win32" ? `\\\\.\\pipe\\relay-${randomUUID()}` : path.join(os.tmpdir(), `relay-${randomUUID()}.sock`);
  const tools = talkTools(m);
  const permissions = net.createServer((s) => {
    const request = async (line: string) => {
      const q = JSON.parse(line);
      if (!q || typeof q !== "object" || Array.isArray(q)) throw new Error();
      if (q.talk === undefined) return permission(m, q);
      if (!tools.some((t) => t.name === q.talk)) return { text: "Outil inconnu." };
      return exchange(q.talk, q.args);
    };
    createInterface({ input: s }).on("line", (line) => {
      const deny = () => ({ behavior: "deny", message: "Demande de permission invalide." });
      void request(line).catch(deny).then((r) => {
        if (s.writable) s.write(JSON.stringify(r) + "\n");
      });
    });
    s.on("error", () => {});
  });
  await new Promise<void>((ok, ko) => { permissions.once("error", ko); permissions.listen(pipe, ok); });
  try {
    if (!(await talk(m, pipe, m.session)) && m.session) {
      // L'ancienne conversation n'existe plus : repartir avec le contexte de Relay.
      if (!(await talk(m, pipe, undefined))) await finish("failed", "Claude Code s'est fermé avant de répondre");
    }
  } finally { permissions.close(); }
}

/** Renvoie false si Claude s'est fermé sans rien commencer. */
async function talk(m: LaunchContext & { exe: string }, pipe: string, session?: string): Promise<boolean> {
  const talk = talkTools(m);
  const mcp = { mcpServers: { relay: { command: process.execPath, args: [fileURLToPath(new URL("./claude-permission.ts", import.meta.url)), pipe, JSON.stringify(talk)] } } };
  const args = ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--include-partial-messages", "--replay-user-messages",
    "--restricted", "--permission-mode", "manual", "--setting-sources", "",
    "--tools", m.role === "work" ? "Read,Glob,Grep,Edit,Write" : "Read,Glob,Grep",
    "--strict-mcp-config", "--mcp-config", JSON.stringify(mcp), "--permission-prompt-tool", "mcp__relay__approve",
    "--append-system-prompt", systemPrompt(m)];
  if (talk.length) args.push("--allowedTools", talk.map((t) => `mcp__relay__${t.name}`).join(","));
  if (m.agent.model) args.push("--model", m.agent.model);
  if (session) args.push("--resume", session);
  const p = spawn(m.exe, args, { cwd: m.workspace, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  claude = p;
  p.stdin.on("error", () => {});
  let errors = "", started = false, over = false, hidden = false, live = "";
  p.stderr.on("data", (d) => { errors = (errors + d).slice(-1000); });
  const write = (content: string) => { p.stdin.write(JSON.stringify({ type: "user", message: { role: "user", content } }) + "\n"); };
  write(userPrompt(m));
  for (const n of notes) write(n.text);
  tell = write;
  const spent = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

  const closed = new Promise<string>((r) => { p.once("error", (e) => r(e.message)); p.once("close", (c) => r(`code ${c}`)); });
  createInterface({ input: p.stdout }).on("line", (line) => {
    let e: any;
    try { e = JSON.parse(line); } catch { return; }
    if (over) return;
    if (e.type === "system" && e.subtype === "init") {
      const relay = e.mcp_servers?.find((s: any) => s.name === "relay");
      // Sans ce lien, les demandes d'accord n'arriveraient pas à Relay.
      if (relay?.status === "failed") { over = started = true; void finish("failed", "Le contrôle des permissions n'a pas démarré"); return; }
    } else if (e.type === "stream_event") {
      if (e.event.type === "message_start") { live = ""; hidden = false; }
      const text = e.event.delta?.text;
      if (typeof text !== "string") return;
      live += text;
      // Le bloc technique du plan ou du verdict n'est pas montré.
      if (m.role !== "work" && /```|^\s*\{/m.test(live)) hidden = true;
      if (!hidden) send({ t: "delta", text });
    } else if (e.type === "assistant") {
      if (!started) { started = true; if (e.session_id) send({ t: "session", session: e.session_id }); }
      for (const b of e.message.content) {
        if (b.type === "text") {
          const text = (m.role === "work" ? b.text : b.text.replace(/```(?:json)?\s*\n[\s\S]*?(```|$)/g, "")).trim();
          if (text && !(m.role !== "work" && text.startsWith("{"))) send({ t: "message", text });
        }
        if (b.type === "tool_use") {
          const rel = (v: unknown) => path.relative(m.workspace, path.resolve(m.workspace, String(v ?? "."))) || "le projet";
          if (b.name === "Read") send({ t: "activity", text: `Lit ${rel(b.input.file_path)}` });
          if (b.name === "Glob" || b.name === "Grep") send({ t: "activity", text: `Cherche « ${b.input.pattern} »` });
        }
      }
    } else if (e.type === "user") {
      // Claude renvoie chaque message quand il le lit.
      if (e.isReplay) {
        const c = e.message?.content;
        let text = typeof c === "string" ? c : (Array.isArray(c) ? c : []).map((b: any) => b.text ?? "").join("");
        // Un écho confirme un seul exemplaire de chaque message, même si X a écrit deux fois la même chose.
        notes = notes.filter((n) => {
          const at = text.indexOf(n.text);
          if (at < 0) return true;
          text = text.slice(0, at) + text.slice(at + n.text.length);
          send({ t: "noted", id: n.id });
          return false;
        });
      }
      for (const b of Array.isArray(e.message?.content) ? e.message.content : []) {
        if (b.type === "tool_result" && open.delete(b.tool_use_id)) {
          send({ t: "finished", id: b.tool_use_id, ok: b.is_error !== true, detail: b.is_error ? JSON.stringify(b.content).slice(0, 2000) : "" });
        }
      }
    } else if (e.type === "rate_limit_event") {
      const w = e.rate_limit_info?.unifiedWindows ?? {};
      const windows = [["five_hour", "5 heures"], ["seven_day", "7 jours"]].flatMap(([k, name]) => {
        const x = w[k!];
        return x && Number.isFinite(x.utilization) && Number.isFinite(x.resetsAt)
          ? [{ name, usedPercent: Math.round(x.utilization * 100), resetsAt: new Date(x.resetsAt * 1000).toISOString() }] : [];
      });
      if (windows.length) send({ t: "quota", windows });
    } else if (e.type === "result") {
      // Une session introuvable donne une erreur sans aucune réponse.
      if (e.is_error && !started && session) { over = true; p.kill("SIGKILL"); return; }
      started = true;
      // Un message de X attend encore : Claude continue avec lui.
      over = e.is_error || e.subtype !== "success" || notes.length === 0;
      const u = e.usage ?? {};
      for (const [k, v] of [["input", u.input_tokens], ["output", u.output_tokens], ["cacheRead", u.cache_read_input_tokens], ["cacheWrite", u.cache_creation_input_tokens]] as const) spent[k] += Number.isFinite(v) ? v : 0;
      send({ t: "usage", tokens: spent });
      const text = String(e.result ?? "");
      if (e.is_error || e.subtype !== "success") { void finish("failed", text || `Claude Code s'est arrêté : ${e.subtype}`); return; }
      if (!over) return;
      const json = m.role === "work" ? undefined : lastJson(text);
      if (m.role === "plan" && json?.taches) send({ t: "plan", plan: json });
      else if (m.role === "plan" && typeof json?.name === "string" && json.args) send({ t: "intent", intent: json });
      if (m.role === "reply") send({ t: "reply", text });
      if (m.role === "review") {
        if (typeof json?.ok !== "boolean") { void finish("failed", "Le vérificateur n'a pas donné d'avis clair"); return; }
        send({ t: "verdict", ok: json.ok, detail: json.detail });
      }
      void finish("done", "");
    }
  });
  const why = await closed;
  if (!over) {
    if (!started && session) return false;
    await finish("failed", `Claude Code s'est fermé (${why}). ${errors.trim()}`.trim());
  }
  return started;
}

/** Actions autorisées dont le résultat n'est pas encore arrivé. */
const open = new Set<string>();
const asked = new Set<string>();

/** Le moteur transmet au collègue et renvoie sa réponse. */
function exchange(tool: string, args: unknown): Promise<{ text: string }> {
  const id = randomUUID();
  const answer = new Promise<{ text: string }>((r) => talks.set(id, (text) => r({ text })));
  send({ t: "exchange", id, tool, args });
  return answer;
}

async function permission(m: LaunchContext, q: { tool_name: string; input: any; tool_use_id?: string }) {
  const deny = (message: string) => ({ behavior: "deny", message });
  if (m.role !== "work" || !["Write", "Edit"].includes(q.tool_name) || typeof q.input?.file_path !== "string" || !q.input.file_path) return deny("Relay n'autorise pas cette action.");
  if (q.tool_use_id !== undefined && (typeof q.tool_use_id !== "string" || !q.tool_use_id)) return deny("Numéro de demande invalide.");
  const id = q.tool_use_id ?? randomUUID();
  if (asked.has(id)) return deny("Cette demande a déjà été traitée.");
  const file = path.resolve(m.workspace, q.input.file_path);
  let real: string;
  try { real = realTarget(file); } catch { return deny("Chemin refusé."); }
  let before = "";
  const existing = fs.statSync(file, { throwIfNoEntry: false });
  if (existing) {
    if (!existing.isFile()) return deny("Ce chemin ne désigne pas un fichier.");
    before = fs.readFileSync(file, "utf8");
  }
  let after: string | undefined;
  if (q.tool_name === "Write") {
    if (typeof q.input.content !== "string") return deny("Contenu invalide.");
    after = q.input.content;
  } else {
    let { old_string: from, new_string: to } = q.input;
    if (!existing || typeof from !== "string" || !from || typeof to !== "string" ||
      (q.input.replace_all !== undefined && typeof q.input.replace_all !== "boolean")) return deny("Modification invalide.");
    if (!before.includes(from)) [from, to] = [from, to].map((s) => s.replace(/\r?\n/g, "\r\n")) as [string, string];
    if (before.includes(from)) after = q.input.replace_all ? before.split(from).join(to) : before.replace(from, () => to);
  }
  if (after === undefined) return deny("Le passage à modifier est introuvable.");
  const action = {
    kind: "write_file", target: file,
    sha256: createHash("sha256").update(after).digest("hex"), preview: diffText(before, after).text,
  };
  asked.add(id);
  const answer = new Promise<{ allow: boolean; reason?: string }>((r) => answers.set(id, r));
  send({ t: "request", id, action });
  const a = await answer;
  if (!a.allow) return deny(`${a.reason ?? "Refusé par X"}. N'essaie pas de contourner ce refus.`);
  const changed = () => {
    try {
      return realTarget(file) !== real ||
        (fs.statSync(file, { throwIfNoEntry: false }) ? fs.readFileSync(file, "utf8") : null) !== (existing ? before : null);
    } catch { return true; }
  };
  if (changed()) {
    const detail = "Le fichier a changé depuis l'aperçu.";
    send({ t: "finished", id, ok: false, detail });
    return deny(detail);
  }
  open.add(id);
  return { behavior: "allow", updatedInput: q.input };
}
