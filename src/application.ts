import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";

export type Etat = { t: "ready"; url: string } | { t: "show" } | { t: "already"; page: boolean } | { t: "active"; n: number } | { t: "pick"; id: number };

/**
 * Lien avec Relay.exe, qui a lancé ce moteur : une ligne JSON par message, sur stdin et stdout.
 * L'adresse et sa clé passent par ici, jamais par une ligne de commande que d'autres programmes peuvent lire.
 * stdin se ferme quand la fenêtre se ferme, même si elle est tuée : le moteur s'arrête alors proprement.
 */
export class Application {
  private picking: { id: number; dir: Promise<string | null>; done: (dir: string | null) => void } | null = null;
  private last = 0;
  private lines: ReturnType<typeof createInterface>;
  private output: Writable;

  constructor(input: Readable, output: Writable, onClose: () => void) {
    this.output = output;
    // La fenêtre a pu disparaître : l'arrêt vient de stdin, pas de cette erreur.
    output.on("error", () => {});
    this.lines = createInterface({ input });
    this.lines.on("line", (line) => this.read(line));
    this.lines.once("close", () => {
      this.picked(null);
      onClose();
    });
  }

  /** Se termine quand le message est parti, ou perdu parce que la fenêtre a disparu. */
  send(m: Etat): Promise<void> { return new Promise((ok) => this.output.write(JSON.stringify(m) + "\n", () => ok())); }

  /** Fenêtre de choix d'un dossier, ouverte par Relay.exe. Une seule à la fois. null si X annule. */
  pickFolder = (): Promise<string | null> => {
    if (!this.picking) {
      let done!: (dir: string | null) => void;
      const dir = new Promise<string | null>((ok) => { done = ok; });
      this.picking = { id: ++this.last, dir, done };
      void this.send({ t: "pick", id: this.last });
    }
    return this.picking.dir;
  };

  private picked(dir: string | null) { this.picking?.done(dir); this.picking = null; }

  /** Prévient la fenêtre quand le nombre d'agents au travail change, pour qu'elle demande avant de fermer. */
  watch(count: () => Promise<number>, every = 500): NodeJS.Timeout {
    let known = 0;
    return setInterval(async () => {
      const n = await count().catch(() => known);
      if (n !== known) void this.send({ t: "active", n: known = n });
    }, every).unref();
  }

  private read(line: string) {
    let m: any;
    try { m = JSON.parse(line); } catch { return; }
    if (m?.t === "picked" && m.id === this.picking?.id) this.picked(typeof m.dir === "string" && m.dir ? m.dir : null);
  }
}
