/** Fenêtre du commit local. X voit la branche et les fichiers, puis confirme. Rien n'est envoyé sur Internet. */
export function commitUi({ el, act, $, toast, projet }) {
  const box = $("d-commit");
  return async function open(t) {
    // Deux projets peuvent avoir chacun leur T1 : la fenêtre reste liée à celui où X a cliqué.
    const project = projet();
    const r = await act(null, "commitPreview", { project, task: t.id });
    if (!r || projet() !== project) return;
    const error = el("p", { className: "error", role: "alert" });
    const message = el("textarea", { id: "c-message", rows: 4, maxLength: 5000, value: r.message });
    box.replaceChildren(...[el("h2", { textContent: `Enregistrer ${t.id} dans Git` }),
      el("p", {}, "Un commit sur la branche ", el("code", { textContent: r.branch }), ", sur ce PC seulement. Rien n'est envoyé."),
      el("p", { className: "muted" }, "Dépôt : ", el("code", { textContent: r.repo })),
      el("ul", {}, ...r.files.map((f) => el("li", {}, el("code", { textContent: f.path }), ` ${f.kind}`))),
      r.already.length > 0 && el("p", { className: "muted", textContent: `Déjà dans le dernier commit : ${r.already.join(", ")}` }),
      el("label", { textContent: "Message du commit", for: "c-message" }), message, error,
      el("div", { className: "row end" }, el("button", { type: "button", textContent: "Annuler", on: () => box.close() }),
        el("button", { type: "button", className: "main-action", textContent: "Créer le commit", on: async (e) => {
          error.textContent = "";
          const done = await act(e.currentTarget, "commit", { project, task: t.id, message: message.value, version: r.version }, (m) => { error.textContent = m; });
          if (!done) return;
          box.close();
          if (done.warning) toast(done.warning);
        } }))].filter(Boolean));
    if (!box.open) box.showModal();
  };
}
