// Seul fichier de la page qui parle au moteur. Pour passer à Electron ou Tauri, il suffit de le remplacer.
export class Refus extends Error { constructor(message, code) { super(message); this.code = code; } }

async function lire(r) {
  const j = await r.json();
  if (!r.ok) throw new Refus(j.error, r.status);
  return j;
}
/** Demande une action. Lance un Refus si le moteur dit non. */
export const agir = (nom, donnees, signal) => fetch(`/api/${nom}`, { signal, method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(donnees) }).then(lire);
export const voir = (projet) => fetch(`/api/view?project=${encodeURIComponent(projet)}`).then(lire);
export const etatDesOutils = () => fetch("/api/status").then(lire);
/** Reçoit les changements en direct. */
export function ecouter({ message, ouvert, coupe }) {
  const s = new EventSource("/events");
  s.onmessage = (m) => message(JSON.parse(m.data));
  s.onopen = ouvert;
  s.onerror = coupe;
}
