// Faux serveur de modèle : le vrai programme Claude Code lui parle, aucun quota n'est utilisé.
import http from "node:http";

type Block = { type: "text"; text: string } | { type: "tool_use"; name: string; input: object };
/** Reçoit les messages de la conversation et choisit la suite. */
export type Script = (messages: any[], tools: string[], system: string) => Block[];

export async function fakeModel(script: Script) {
  const seen: { tools: string[]; model: string }[] = [];
  let n = 0;
  const server = http.createServer((q, s) => {
    let body = "";
    q.on("data", (d) => { body += d; });
    q.on("end", () => {
      if (!/\/v1\/messages(\?|$)/.test(q.url!)) { s.writeHead(q.url!.includes("count_tokens") ? 200 : 404, { "content-type": "application/json" }); return s.end('{"input_tokens":10}'); }
      const r = JSON.parse(body);
      const tools = (r.tools ?? []).map((t: any) => t.name);
      seen.push({ tools, model: r.model });
      const blocks = script(r.messages, tools, JSON.stringify(r.system));
      const id = `msg_${++n}`;
      s.writeHead(200, { "content-type": "text/event-stream" });
      const ev = (type: string, o: object) => s.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...o })}\n\n`);
      ev("message_start", { message: { id, type: "message", role: "assistant", model: r.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 100, output_tokens: 1 } } });
      blocks.forEach((b, index) => {
        if (b.type === "text") {
          ev("content_block_start", { index, content_block: { type: "text", text: "" } });
          for (const t of b.text.match(/[\s\S]{1,12}/g) ?? []) ev("content_block_delta", { index, delta: { type: "text_delta", text: t } });
        } else {
          ev("content_block_start", { index, content_block: { type: "tool_use", id: `toolu_${n}_${index}_${Date.now()}`, name: b.name, input: {} } });
          ev("content_block_delta", { index, delta: { type: "input_json_delta", partial_json: JSON.stringify(b.input) } });
        }
        ev("content_block_stop", { index });
      });
      ev("message_delta", { delta: { stop_reason: blocks.some((b) => b.type === "tool_use") ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 10 } });
      ev("message_stop", {});
      s.end();
    });
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  return { url: `http://127.0.0.1:${(server.address() as any).port}`, seen, close: () => { server.closeAllConnections(); server.close(); } };
}

export const texts = (messages: any[]) => messages.filter((m) => m.role === "user")
  .flatMap((m) => (typeof m.content === "string" ? [m.content] : m.content.filter((c: any) => c.type === "text").map((c: any) => c.text))).join("\n");
export const results = (messages: any[]) => messages.flatMap((m) => (Array.isArray(m.content) ? m.content.filter((c: any) => c.type === "tool_result") : []));
