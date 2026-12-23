// Seul fichier de la page qui parle au moteur. Pour passer à Electron ou Tauri, il suffit de le remplacer.
export class Refus extends Error { constructor(message, code) { super(message); this.code = code; } }

/** La clé quitte l'adresse dès l'ouverture. L'onglet la garde pour un rechargement. */
function cleDeLOnglet() {
  if (!globalThis.location) return ""; // Importé par un test, hors d'une page.
  const adresse = new URL(location.href), recue = adresse.searchParams.get("cle");
  if (recue !== null) {
    adresse.searchParams.delete("cle");
    history.replaceState(history.state, "", adresse);
    if (recue) sessionStorage.setItem("relay.cle", recue);
  }
  return sessionStorage.getItem("relay.cle") ?? "";
}
const cle = cleDeLOnglet();

function appeler(chemin, options = {}) {
  return fetch(chemin, {
    ...options, mode: "same-origin", credentials: "omit", redirect: "error",
    headers: { ...options.headers, "x-relay-key": cle },
  });
}

async function lire(r) {
  const j = await r.json();
  if (!r.ok) throw new Refus(j.error, r.status);
  return j;
}
/** Demande une action. Lance un Refus si le moteur dit non. */
export const agir = (nom, donnees, signal) => appeler(`/api/${nom}`, { signal, method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(donnees) }).then(lire);
/** Destination d'un texte écrit dans une fenêtre, fixée à son ouverture : la page peut changer de projet ou d'agent pendant que X écrit. */
export const destination = (projet, t, ecrire) => ecrire
  ? { action: "tell", donnees: { project: projet, task: t.id, to: t.tell.name, version: t.tell.version } }
  : { action: "exchangeAnswer", donnees: { project: projet, exchange: t.exchange.id } };
export const voir = (projet) => appeler(`/api/view?project=${encodeURIComponent(projet)}`).then(lire);
export const etatDesOutils = () => appeler("/api/status").then(lire);
/** Reçoit les changements en direct. */
export async function ecouter({ message, ouvert, coupe, reprise }) {
  for (;;) {
    try {
      const r = await appeler("/events");
      if (r.status === 401 || r.status === 403) { coupe(r.status); return; }
      if (!r.ok || !r.body) throw new Error("Flux indisponible");
      ouvert();
      let attente = "";
      for await (const texte of r.body.pipeThrough(new TextDecoderStream())) {
        attente += texte;
        let fin;
        while ((fin = attente.indexOf("\n\n")) !== -1) {
          const trame = attente.slice(0, fin);
          attente = attente.slice(fin + 2);
          if (!trame.startsWith("data: ")) continue;
          const m = JSON.parse(trame.slice(6));
          if (m.t === "direct") reprise?.(m.runs);
          else message(m);
        }
      }
    } catch { /* Le flux sera rouvert et la page relira l'état. */ }
    coupe();
    await new Promise((ok) => setTimeout(ok, 1000));
  }
}
