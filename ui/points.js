/** Fenêtre des points de retour d'une tâche. Seule la copie change, jamais le projet de X. */
export function pointsUi({ el, act, $ }) {
  const box = $("d-points");
  return async function open(t) {
    const r = await act(null, "points", { task: t.id });
    if (!r) return;
    const error = el("p", { className: "error", role: "alert" });
    const run = async (button, name, data) => {
      error.textContent = "";
      if (await act(button, name, { task: t.id, ...data }, (m) => { error.textContent = m; })) await open(t);
    };
    const name = el("input", { "aria-label": "Nom du point", placeholder: "Nom du point", maxLength: 200 });
    const last = r.points.at(-1)?.id;
    box.replaceChildren(...[el("h2", { textContent: `Points de retour de ${t.id}` }),
      el("p", { className: "muted", textContent: "Restaurer remet la copie de l'agent comme à ce moment. Ton projet ne change pas, et l'état actuel est gardé comme un nouveau point." }),
      r.restoring && el("p", { className: "alert", textContent: "Une restauration a été coupée. Choisis encore le même point pour la terminer." }),
      el("ol", {}, ...[...r.points].reverse().map((p) => el("li", {}, el("span", { textContent: p.message }),
        p.id === last && !r.restoring ? el("span", { className: "muted", textContent: "le plus récent" })
          : el("button", { type: "button", textContent: "Restaurer", "aria-label": `Restaurer : ${p.message}`, on: (e) => run(e.currentTarget, "restorePoint", { point: p.id }) })))),
      !r.points.length && el("p", { textContent: "Aucun point. Git n'est peut-être pas installé sur ce PC." }), error,
      el("div", { className: "row" }, r.points.length > 0 && !r.restoring && name,
        r.points.length > 0 && !r.restoring && el("button", { type: "button", textContent: "Enregistrer un point", on: (e) => run(e.currentTarget, "savePoint", { message: name.value }) }),
        el("button", { type: "button", textContent: "Fermer", on: () => box.close() }))].filter(Boolean));
    if (!box.open) box.showModal();
  };
}
