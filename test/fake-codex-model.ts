// Faux serveur de modèle pour Codex (API « responses ») : le vrai programme lui parle, aucun quota n'est utilisé.
import http from "node:http";

/** « js » passe par l'outil exec des modèles récents, « call » par un appel direct. */
export type Step = { text: string } | { call: string; args: object } | { js: string } | { patch: string };
export type Script = (input: any[], n: number) => Step[];

export async function fakeCodexModel(script: Script) {
  const seen: { model: string; body: string }[] = [];
  let n = 0;
  const server = http.createServer((q, s) => {
    let body = "";
    q.on("data", (d) => { body += d; });
    q.on("end", () => {
      if (!q.url!.includes("/responses")) { s.writeHead(q.url!.includes("/models") ? 200 : 404, { "content-type": "application/json" }); return s.end('{"data":[],"models":[]}'); }
      const r = JSON.parse(body);
      seen.push({ model: r.model, body });
      const id = ++n;
      s.writeHead(200, { "content-type": "text/event-stream" });
      const ev = (type: string, o: object) => s.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...o })}\n\n`);
      ev("response.created", { response: { id: `resp_${id}` } });
      script(r.input, id).forEach((step, i) => {
        const base = { id: `item_${id}_${i}`, call_id: `call_${id}_${i}` };
        if ("text" in step) {
          const item = { type: "message", role: "assistant", id: base.id, content: [] as object[] };
          ev("response.output_item.added", { item });
          for (const t of step.text.match(/[\s\S]{1,12}/g) ?? []) ev("response.output_text.delta", { item_id: base.id, output_index: i, content_index: 0, delta: t });
          ev("response.output_item.done", { item: { ...item, content: [{ type: "output_text", text: step.text }] } });
        } else if ("js" in step) ev("response.output_item.done", { item: { ...base, type: "custom_tool_call", name: "exec", input: step.js } });
        else if ("patch" in step) ev("response.output_item.done", { item: { ...base, type: "custom_tool_call", name: "apply_patch", input: step.patch } });
        else ev("response.output_item.done", { item: { ...base, type: "function_call", name: step.call, arguments: JSON.stringify(step.args) } });
      });
      ev("response.completed", { response: { id: `resp_${id}`, usage: { input_tokens: 100, input_tokens_details: { cached_tokens: 40 }, output_tokens: 10, output_tokens_details: null, total_tokens: 110 } } });
      s.end();
    });
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`, seen, close: () => { server.closeAllConnections(); server.close(); } };
}

/** Résultats d'outils déjà reçus, en texte. */
export const outputs = (input: any[]) => input.filter((x) => /output$/.test(x.type ?? "")).map((x) => (typeof x.output === "string" ? x.output : JSON.stringify(x.output)));
export const said = (input: any[]) => input.filter((x) => x.role === "user").map((x) => JSON.stringify(x.content)).join("\n");
