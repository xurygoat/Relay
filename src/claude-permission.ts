// Petit serveur MCP lancé par Claude Code : il transmet chaque demande d'accord à Relay et attend la réponse.
import net from "node:net";
import { createInterface } from "node:readline";

const socket = net.connect(process.argv[2]!);
const waiting: ((l: string) => void)[] = [];
/** Outils d'échange avec les autres agents, choisis par Relay au lancement. */
const talk: { name: string }[] = JSON.parse(process.argv[3] ?? "[]");
const deny = JSON.stringify({ behavior: "deny", message: "Relay ne répond plus." });
let lost = false;
socket.on("error", () => {});
socket.on("close", () => { lost = true; for (const w of waiting.splice(0)) w(deny); });

const out = (m: object) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n");
// Une question à la fois : la réponse correspond toujours à la bonne demande.
createInterface({ input: socket }).on("line", (l) => waiting.shift()?.(l));
let last: Promise<unknown> = Promise.resolve();
const ask = (q: object) => {
  const r = last.then(() => lost ? deny : new Promise<string>((ok) => { waiting.push(ok); socket.write(JSON.stringify(q) + "\n"); }));
  last = r;
  return r;
};

createInterface({ input: process.stdin }).on("line", async (line) => {
  let m;
  try { m = JSON.parse(line); } catch {
    out({ id: null, error: { code: -32700, message: "JSON invalide." } });
    return;
  }
  if (!m || typeof m !== "object" || Array.isArray(m)) {
    out({ id: null, error: { code: -32600, message: "Demande invalide." } });
    return;
  }
  if (m.method === "initialize") {
    if (typeof m.params?.protocolVersion !== "string") {
      out({ id: m.id, error: { code: -32602, message: "Version du protocole attendue." } });
      return;
    }
    out({ id: m.id, result: { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "relay", version: "0" } } });
  } else if (m.method === "tools/list") {
    out({ id: m.id, result: { tools: [{
      name: "approve", description: "Demande l'accord de Relay",
      inputSchema: { type: "object", properties: { tool_name: { type: "string" }, input: { type: "object" }, tool_use_id: { type: "string" } }, required: ["tool_name", "input"] },
    }, ...talk] } });
  } else if (m.method === "tools/call" && talk.some((t) => t.name === m.params?.name)) {
    const { text } = JSON.parse(await ask({ talk: m.params.name, args: m.params.arguments }));
    out({ id: m.id, result: { content: [{ type: "text", text: text ?? "Relay ne répond plus." }] } });
  } else if (m.method === "tools/call" && m.params?.name === "approve" && m.params.arguments && typeof m.params.arguments === "object" && !Array.isArray(m.params.arguments)) {
    out({ id: m.id, result: { content: [{ type: "text", text: await ask(m.params.arguments) }] } });
  } else if (m.method === "tools/call") {
    out({ id: m.id, error: { code: -32602, message: "Outil ou arguments invalides." } });
  } else if (m.id !== undefined) out({ id: m.id, result: {} });
}).on("close", () => process.exit(0));
