/** Fenêtre des points de retour d'une tâche. Seule la copie change, jamais le projet de X. */
export function pointsUi({ el, act, $, projet }) {
  const box = $("d-points");
  // La fenêtre reste liée au projet où X l'a ouverte, même quand elle se redessine.
  return async function open(t, project = projet()) {
    const r = await act(null, "points", { project, task: t.id });
    if (!r || projet() !== project) return;
    const error = el("p", { className: "error", role: "alert" });
    const run = async (button, name, data) => {
      error.textContent = "";
      if (await act(button, name, { project, task: t.id, ...data }, (m) => { error.textContent = m; })) await open(t, project);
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

/** Fenêtre des changements d'une tâche : X approuve, demande une correction ou recommence. Elle reste liée au projet où X l'a ouverte. */
export function changesUi({ el, act, $, pre, projet }) {
  $("d-reject").querySelector("form").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (await act(e.submitter, "reject", { project: $("d-reject").dataset.project, task: $("d-reject").dataset.task, comment: $("comment").value })) $("d-reject").close();
  });
  return async function open(t) {
    const project = projet();
    const r = await act(null, "diff", { project, task: t.id });
    if (!r || projet() !== project) return;
    $("diff-title").textContent = `${t.id}. ${t.objective}`;
    $("diff").replaceChildren(
      ...(t.review ? [el("p", { textContent: `Avis de ${t.review.by} : ${t.review.detail}` })] : []),
      ...(r.proofs.length ? [el("h3", { textContent: "Preuves" }), el("ul", {}, ...r.proofs.map((p) => el("li", { textContent: `${p.label} : ${p.status}${p.kind === "manual" ? ", à vérifier par toi" : ""}` })))] : []),
      ...(r.conflicts.length ? [el("p", { className: "alert", textContent: `Ces fichiers ont aussi changé dans ton projet depuis le début : ${r.conflicts.join(", ")}. Relay ne les écrasera pas. Choisis « Recommencer à zéro » pour repartir de ta version.` })] : []),
      ...(r.files.length ? r.files.flatMap((f) => [el("h3", {}, el("code", { textContent: f.path }), ` ${f.kind}, +${f.added} −${f.removed}`), pre(f.text)]) : [el("p", { textContent: "Aucun fichier n'a été modifié." })]));
    const close = el("button", { type: "button", textContent: "Fermer", on: () => $("d-diff").close() });
    $("diff-actions").replaceChildren(close, ...(t.state === "awaiting_approval" ? [
      el("button", { type: "button", className: "refuse", textContent: "Demander une correction", on: () => { $("d-diff").close(); Object.assign($("d-reject").dataset, { project, task: t.id }); $("comment").value = ""; $("d-reject").showModal(); } }),
      el("button", { type: "button", textContent: "Recommencer à zéro", on: async (e) => { if (await act(e.currentTarget, "restart", { project, task: t.id })) $("d-diff").close(); } }),
      el("button", { type: "button", className: "main-action", textContent: "Approuver et écrire dans mon projet", on: async (e) => { if (await act(e.currentTarget, "approve", { project, task: t.id, vu: r.vu })) $("d-diff").close(); } })] : []));
    $("d-diff").showModal();
  };
}
