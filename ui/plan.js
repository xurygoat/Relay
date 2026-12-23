/** Carte du plan et fenêtre de modification. Rien n'est lancé d'ici : tout passe par le moteur. */
export function planUi({ el, button, act, $, names }) {
  const files = (scope) => scope.map((s) => (s === "." ? "tout le projet" : s)).join(", ");

  function waits(t) {
    if (!t.dependencies.length) return "";
    const why = t.sameFiles.length ? ` (mêmes fichiers que ${t.sameFiles.join(", ")})` : "";
    return `Commence après ${t.dependencies.join(", ")}${why}.`;
  }

  function planCard(f, v, open) {
    const tasks = f.tasks.map((id) => v.tasks.find((t) => t.id === id)).filter(Boolean);
    return el("div", { className: "card" }, el("h3", { textContent: "Plan proposé" }), el("p", { textContent: f.text }),
      ...tasks.map((t) => el("div", { className: "plan-task" }, el("p", {}, el("b", { textContent: `${t.id}. ${t.objective}` })),
        el("p", { className: "muted" }, "Droit demandé : modifier ", el("code", { textContent: files(t.scope) }), ", dans une copie"),
        el("p", { className: "muted", textContent: "Réussi si :" }),
        el("ul", {}, ...t.criteria.map((c) => el("li", { textContent: c }))),
        t.tests.length > 0 && el("p", { className: "muted", textContent: `Tests à lancer ensuite, avec ton accord : ${t.tests.join(", ")}` }),
        el("p", { className: "muted", textContent: [`${t.agent.name} travaille avec ${names[t.agent.tool] ?? t.agent.tool}${t.agent.model ? ` (${t.agent.model})` : ""}.`,
          t.reviewer && `${t.reviewer.name} vérifie avec ${names[t.reviewer.tool] ?? t.reviewer.tool}.`, waits(t)].filter(Boolean).join(" ") }),
        open && el("div", { className: "row" },
          el("button", { type: "button", "data-key": `edit:${t.id}`, "aria-label": `Modifier ${t.id}`, textContent: "Modifier", on: () => edit(f.plan, t, tasks, v.team) }),
          tasks.length > 1 && button("Retirer", "removePlanTask", { plan: f.plan, task: t.id })))),
      open ? el("div", { className: "row" }, button("Accepter et lancer", "acceptPlan", { plan: f.plan }, "main-action"), button("Refuser le plan", "refusePlan", { plan: f.plan }, "refuse"),
        el("span", { className: "muted", textContent: "Rien n'est lancé avant ton accord. Tu peux aussi écrire à Atlas." }))
        : el("p", { className: "muted", textContent: f.decided === "accepted" ? "Accepté" : "Refusé ou remplacé" }));
  }

  function edit(plan, t, tasks, team) {
    const box = $("d-plan"), others = tasks.filter((x) => x.id !== t.id);
    const area = (id, label, value, rows) => {
      const n = el("textarea", { id, rows, value });
      return [n, [el("label", { textContent: label, for: id }), n]];
    };
    const [objective, a] = area("p-objective", "Objectif", t.objective, 3);
    const [scope, b] = area("p-scope", "Fichiers ou dossiers que l'agent peut modifier, un par ligne (un point pour tout le projet)", t.scope.join("\n"), 3);
    const [criteria, c] = area("p-criteria", "Réussi si, un résultat par ligne", t.criteria.join("\n"), 4);
    const [tests, d] = area("p-tests", "Tests à lancer ensuite, une commande par ligne (vide : aucun)", t.tests.join("\n"), 2);
    const known = team.some((x) => x.tool === t.agent.tool) ? team : [{ tool: t.agent.tool, label: names[t.agent.tool] ?? t.agent.tool }, ...team];
    const tool = el("select", { id: "p-tool" }, ...known.map((x) => el("option", { value: x.tool, textContent: x.label })));
    tool.value = t.agent.tool;
    const check = (label, checked) => { const n = el("input", { type: "checkbox", checked }); return [n, el("label", { className: "check" }, n, ` ${label}`)]; };
    const [risky, r] = check("Faire relire par un second agent", t.risky);
    const after = others.map((o) => [o.id, ...check(`${o.id}. ${o.objective}`, t.dependencies.includes(o.id))]);
    const error = el("p", { className: "error", role: "alert" });
    const lines = (n) => n.value.split("\n").map((x) => x.trim()).filter(Boolean);
    const form = el("form", {}, el("h2", { textContent: `Modifier ${t.id}` }), ...a, ...b, ...c, ...d,
      ...(known.length > 1 ? [el("label", { textContent: "Outil", for: "p-tool" }), tool] : []), r,
      after.length > 0 && el("fieldset", {}, el("legend", { textContent: "Commencer seulement après" }), ...after.map((x) => x[2]),
        el("p", { className: "muted", textContent: "Deux tâches qui touchent les mêmes fichiers se font toujours l'une après l'autre." })),
      error, el("div", { className: "row end" }, el("button", { type: "button", textContent: "Annuler", on: () => box.close() }), el("button", { className: "main-action", textContent: "Enregistrer" })));
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      error.textContent = "";
      // N'envoyer que ce qui a changé : un réglage que X n'a pas touché reste celui d'Atlas.
      const now = { objective: objective.value.trim(), scope: lines(scope), criteria: lines(criteria), dependencies: after.filter((x) => x[1].checked).map((x) => x[0]), tool: tool.value, risky: risky.checked, tests: lines(tests) };
      const old = { objective: t.objective, scope: t.scope, criteria: t.criteria, dependencies: others.map((o) => o.id).filter((id) => t.dependencies.includes(id)), tool: t.agent.tool, risky: t.risky, tests: t.tests };
      const change = Object.fromEntries(Object.entries(now).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(old[k])));
      if (await act(e.submitter, "editPlanTask", { plan, task: t.id, change }, (m) => { error.textContent = m; })) box.close();
    });
    box.replaceChildren(form);
    box.showModal();
  }

  return { planCard };
}
