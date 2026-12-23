import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import type { Actor, EventRecord, StateChange } from "./types.ts";
import { redact } from "./redact.ts";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
// Pas les dates : un antivirus ou une sauvegarde peut les changer sans toucher au contenu.
const stamp = (s: fs.BigIntStats) => `${s.dev}:${s.ino}:${s.size}`;

/**
 * Journal en ajout seul : une ligne JSON par événement, écrite sur le disque avant toute suite.
 * Chaque ligne contient l'empreinte de la précédente, donc un trou ou une retouche se voit.
 */
export class Journal {
  readonly file: string;
  /** Fin de ligne coupée par un crash, mise de côté à l'ouverture. */
  repaired: string | null = null;
  private fd = -1;
  private written = "";
  private seq = 0;
  private last = "";
  private broken = false;

  constructor(dir: string) {
    this.file = path.join(dir, "journal.jsonl");
  }

  open(): EventRecord[] {
    const bytes = fs.existsSync(this.file) ? fs.readFileSync(this.file) : Buffer.alloc(0);
    const end = bytes.lastIndexOf(10) + 1;
    const records: EventRecord[] = [];
    const lines = bytes.subarray(0, end).toString("utf8").split("\n").slice(0, -1);
    for (const line of lines) {
      let r: EventRecord;
      try { r = JSON.parse(line); } catch { throw this.corrupt(records.length + 1); }
      const { sum, ...body } = r;
      if (r.seq !== this.seq + 1 || r.prev !== this.last || sum !== sha(JSON.stringify(body))) throw this.corrupt(records.length + 1);
      this.seq = r.seq;
      this.last = sum;
      records.push(r);
    }
    if (end < bytes.length) {
      this.repaired = `${this.file}.coupe-${Date.now()}`;
      fs.writeFileSync(this.repaired, bytes.subarray(end));
      fs.truncateSync(this.file, end);
    }
    this.fd = fs.openSync(this.file, "a");
    this.written = stamp(fs.fstatSync(this.fd, { bigint: true }));
    return records;
  }

  append(type: string, actor: Actor, data: Record<string, any>, change?: StateChange): EventRecord {
    if (this.broken || this.fd < 0) throw new Error("Journal indisponible : Relay doit être rouvert");
    const body = JSON.parse(JSON.stringify(redact({
      seq: this.seq + 1, time: new Date().toISOString(), type, actor, data, change, prev: this.last,
    })));
    const record: EventRecord = { ...body, sum: sha(JSON.stringify(body)) };
    try {
      const current = fs.statSync(this.file, { bigint: true, throwIfNoEntry: false });
      if (!current || stamp(current) !== this.written) throw new Error("Journal modifié pendant l'ouverture de Relay");
      const line = Buffer.from(JSON.stringify(record) + "\n");
      let done = 0;
      while (done < line.length) done += fs.writeSync(this.fd, line, done);
      fs.fsyncSync(this.fd);
      this.written = stamp(fs.fstatSync(this.fd, { bigint: true }));
    } catch (e) {
      // La ligne est peut-être à moitié écrite : ne rien ajouter derrière.
      this.broken = true;
      throw e;
    }
    this.seq = record.seq;
    this.last = record.sum;
    return record;
  }

  close() {
    if (this.fd >= 0) fs.closeSync(this.fd);
    this.fd = -1;
  }

  private corrupt(line: number) {
    return new Error(`Journal abîmé à la ligne ${line} : ${this.file}. Rien n'a été modifié.`);
  }
}
