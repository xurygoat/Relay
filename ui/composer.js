import { brancher } from "./mentions.js";

/** Champ de message : « @ » propose les rôles, « Joindre » cherche un fichier du projet. Seul le chemin est envoyé. */
export function composer({ el, agir, erreur, $ }) {
  const noms = [], joints = [];
  brancher($("text"), { noms });
  const box = $("d-joindre"), liste = el("ul", { className: "choix" }), champ = el("input", { type: "search", "aria-label": "Nom du fichier", placeholder: "Nom du fichier" });
  let projet = "", tour = 0;

  function dessiner() {
    $("joints").replaceChildren(...joints.map((f) => el("span", { className: "joint" }, f,
      el("button", { type: "button", className: "link", textContent: "×", "aria-label": `Retirer ${f}`, on: () => { joints.splice(joints.indexOf(f), 1); dessiner(); $("joindre").focus(); } }))));
  }
  async function chercher() {
    const n = ++tour;
    if (!champ.value.trim()) return liste.replaceChildren();
    try {
      const { resultats } = await agir("fileFind", { project: projet, texte: champ.value });
      if (n !== tour) return;
      const libres = resultats.filter((r) => !r.secret && !joints.includes(r.chemin)).slice(0, 30);
      liste.replaceChildren(...(libres.length ? libres.map((r) => el("li", {}, el("button", { type: "button", textContent: r.chemin, on: () => { joints.push(r.chemin); dessiner(); box.close(); $("text").focus(); } })))
        : [el("li", { className: "muted", textContent: "Aucun fichier trouvé." })]));
    } catch (e) { erreur(e.message); }
  }
  champ.addEventListener("input", chercher);
  box.append(el("h2", { textContent: "Joindre un fichier du projet" }), champ, liste, el("div", { className: "row end" }, el("button", { type: "button", textContent: "Fermer", on: () => box.close() })));
  $("joindre").addEventListener("click", () => {
    if (joints.length >= 5) return erreur("Cinq fichiers au maximum.");
    champ.value = "";
    liste.replaceChildren();
    box.showModal();
  });

  return {
    fichiers: () => [...joints],
    vider() { joints.length = 0; dessiner(); },
    actualiser(v) {
      noms.splice(0, noms.length, ...(v.names ?? []).map((n) => (/^[\p{L}\p{M}\p{N}_-]+$/u.test(n) ? n : `"${n}"`)));
      if ((v.project ?? "") !== projet) { projet = v.project ?? ""; this.vider(); }
    },
  };
}
