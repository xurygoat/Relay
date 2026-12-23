import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { capNotice } from "../src/cap-notice.ts";

const MIN = 60_000;
const HOUR = 60 * MIN;
const BASE_DATE = new Date(2026, 11, 22, 14, 30, 0);

describe("capNotice", () => {
  it("rend null sous les deux plafonds", () => {
    const res = capNotice({
      usage: { launches: 39, workMs: HOUR },
      cap: { launches: 40, workMs: 2 * HOUR },
      running: 0,
      now: BASE_DATE,
    });
    assert.equal(res, null);
  });

  it("prévient exactement au plafond de lancements", () => {
    const res = capNotice({
      usage: { launches: 40, workMs: HOUR },
      cap: { launches: 40, workMs: 2 * HOUR },
      running: 0,
      now: BASE_DATE,
    });
    assert.ok(res);
    assert.equal(res.day, "2026-12-22");
    assert.match(res.text, /40 lancements sur 40/);
    assert.match(res.text, /Relay ne lance plus rien de nouveau aujourd'hui\./);
    assert.match(res.text, /Le compteur repart à minuit\./);
    assert.match(res.text, /Pour continuer, augmente le plafond dans l'onglet Mesures\./);
  });

  it("prévient quand seul le plafond de temps est atteint", () => {
    const res = capNotice({
      usage: { launches: 5, workMs: 2 * HOUR + 5 * MIN },
      cap: { launches: 40, workMs: 2 * HOUR },
      running: 0,
      now: BASE_DATE,
    });
    assert.ok(res);
    assert.match(res.text, /2 h 05 min sur 2 h/);
    assert.doesNotMatch(res.text, /lancements/);
  });

  it("prévient quand les deux plafonds sont atteints", () => {
    const res = capNotice({
      usage: { launches: 40, workMs: 2 * HOUR + 5 * MIN },
      cap: { launches: 40, workMs: 2 * HOUR },
      running: 0,
      now: BASE_DATE,
    });
    assert.ok(res);
    assert.match(res.text, /40 lancements sur 40 et 2 h 05 min sur 2 h/);
  });

  it("rend null si déjà prévenu aujourd'hui", () => {
    const res = capNotice({
      usage: { launches: 40, workMs: 0 },
      cap: { launches: 40, workMs: 2 * HOUR },
      running: 0,
      lastDay: "2026-12-22",
      now: BASE_DATE,
    });
    assert.equal(res, null);
  });

  it("prévient à nouveau un nouveau jour", () => {
    const res = capNotice({
      usage: { launches: 40, workMs: 0 },
      cap: { launches: 40, workMs: 2 * HOUR },
      running: 0,
      lastDay: "2026-12-21",
      now: BASE_DATE,
    });
    assert.ok(res);
    assert.equal(res.day, "2026-12-22");
  });

  it("gère un plafond à 0", () => {
    const res = capNotice({
      usage: { launches: 0, workMs: 0 },
      cap: { launches: 0, workMs: 0 },
      running: 0,
      now: BASE_DATE,
    });
    assert.ok(res);
    assert.match(res.text, /0 lancement sur 0 et 0 min sur 0 min/);
  });

  it("accorde au singulier avec 1 travail en cours", () => {
    const res = capNotice({
      usage: { launches: 40, workMs: 0 },
      cap: { launches: 40, workMs: 2 * HOUR },
      running: 1,
      now: BASE_DATE,
    });
    assert.ok(res);
    assert.match(res.text, /Le travail en cours continue et va finir\./);
    assert.doesNotMatch(res.text, /repart à minuit/);
  });

  it("accorde au pluriel avec plusieurs travaux en cours", () => {
    const res = capNotice({
      usage: { launches: 40, workMs: 0 },
      cap: { launches: 40, workMs: 2 * HOUR },
      running: 3,
      now: BASE_DATE,
    });
    assert.ok(res);
    assert.match(res.text, /Les travaux en cours continuent et vont finir\./);
    assert.doesNotMatch(res.text, /repart à minuit/);
  });

  it("change de jour à minuit local", () => {
    const before = new Date(2026, 11, 22, 23, 59, 59, 999);
    const after = new Date(2026, 11, 23, 0, 0, 0, 0);
    assert.equal(capNotice({
      usage: { launches: 40, workMs: 0 },
      cap: { launches: 40, workMs: 2 * HOUR },
      running: 0,
      lastDay: "2026-12-22",
      now: before,
    }), null);
    const res = capNotice({
      usage: { launches: 40, workMs: 0 },
      cap: { launches: 40, workMs: 2 * HOUR },
      running: 0,
      lastDay: "2026-12-22",
      now: after,
    });
    assert.ok(res);
    assert.equal(res.day, "2026-12-23");
  });
});
