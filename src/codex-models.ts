import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import type { Effort } from "./types.ts";

export interface CodexModel {
  model: string;
  label: string;
  isDefault?: true;
  efforts?: Effort[];
  defaultEffort?: Effort;
}

const isEffort = (value: unknown): value is Effort => value === "low" || value === "medium" || value === "high";

type Request = (method: string, params: object) => Promise<unknown>;

export async function modelPages(request: Request): Promise<CodexModel[]> {
  const models = new Map<string, CodexModel>();
  const cursors = new Set<string>();
  let cursor: string | null = null;
  do {
    const page = await request("model/list", cursor === null ? {} : { cursor }) as {
      data?: unknown; nextCursor?: unknown;
    } | null;
    if (!Array.isArray(page?.data) || (page.nextCursor !== null &&
        (typeof page.nextCursor !== "string" || !page.nextCursor || cursors.has(page.nextCursor)))) {
      throw new Error("Liste des modèles Codex illisible.");
    }
    for (const item of page.data) {
      if (typeof item?.model !== "string" || !item.model || item.model.length > 120 ||
          /[\p{Cc}\p{Cf}]/u.test(item.model) || item.model.trim() !== item.model ||
          typeof item.displayName !== "string" || !item.displayName.trim()) {
        throw new Error("Liste des modèles Codex illisible.");
      }
      const efforts = Array.isArray(item.supportedReasoningEfforts)
        ? [...new Set<unknown>(item.supportedReasoningEfforts.map((option: { reasoningEffort?: unknown } | null) => option?.reasoningEffort))].filter(isEffort)
        : undefined;
      models.set(item.model, {
        model: item.model, label: item.displayName,
        ...(item.isDefault === true ? { isDefault: true } : {}),
        ...(efforts ? { efforts } : {}),
        ...(isEffort(item.defaultReasoningEffort) ? { defaultEffort: item.defaultReasoningEffort } : {}),
      });
    }
    cursor = page.nextCursor;
    if (cursor !== null) cursors.add(cursor);
  } while (cursor !== null);
  return [...models.values()];
}

export async function modelDeadline<T>(work: Promise<T>, ms = 4000): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    const late = new Promise<never>((_ok, fail) => {
      timer = setTimeout(() => fail(new Error("Codex n’a pas donné sa liste de modèles à temps.")), ms);
    });
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** Ce serveur ne reçoit aucune demande de conversation. */
export async function readCodexModels(exe: string, args: string[], env: NodeJS.ProcessEnv, ms?: number): Promise<CodexModel[] | null> {
  try {
    const p = spawn(exe, [...args, "app-server"], { env, windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
    const closed = new Promise<void>((resolve) => p.once("close", resolve));
    const broken = once(p, "close").then(() => { throw new Error("Codex s’est fermé."); });
    void broken.catch(() => {});
    let id = 0;
    let receive: (r: unknown) => void;
    let fail!: (reason: Error) => void;
    const invalid = new Promise<never>((_ok, reject) => { fail = reject; });
    void invalid.catch(() => {});
    p.stdin.on("error", fail);
    let bytes = 0;
    p.stdout.on("data", (d: Buffer) => {
      bytes += d.length;
      if (bytes > 1024 * 1024) {
        fail(new Error("Réponse Codex trop longue."));
        p.stdout.destroy();
      }
    });
    const lines = createInterface({ input: p.stdout });
    const write = (o: object) => p.stdin.write(JSON.stringify(o) + "\n");
    lines.on("line", (line) => {
      try {
        const reply = JSON.parse(line);
        if (typeof reply?.method === "string" && reply.id === undefined) return;
        if (reply?.id === id && reply.method === undefined && !("error" in reply) && "result" in reply) {
          receive(reply.result);
        } else {
          fail(new Error("Réponse Codex illisible."));
        }
      } catch (error) {
        fail(error as Error);
      }
    });
    const request: Request = (method, params) => new Promise((resolve) => {
      receive = resolve;
      write({ id: ++id, method, params });
    });
    const list = async () => {
      const init = await request("initialize", { clientInfo: { name: "relay", title: "Relay", version: "0.0.1" } });
      if (!init || typeof init !== "object" || Array.isArray(init)) return null;
      write({ method: "initialized" });
      const auth = await request("account/read", { refreshToken: false }) as { account?: { type?: string } } | null;
      if (auth?.account?.type !== "chatgpt") return null;
      return await modelPages(request);
    };
    try {
      return await modelDeadline(Promise.race([list(), broken, invalid]), ms);
    } finally {
      lines.close();
      p.stdin.end();
      const kill = setTimeout(() => p.kill("SIGKILL"), 250);
      await closed;
      clearTimeout(kill);
    }
  } catch {
    return null;
  }
}
