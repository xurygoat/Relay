const unavailable = "non disponible";
const revisionLabels = {
  "plan.proposed": "Plan initial",
  "plan.edited": "Plan modifié",
  "plan.decided": "Décision sur le plan",
  "contract.proposed": "Version de contrat proposée",
  "contract.accepted": "Version de contrat acceptée",
  "task.due": "Date choisie modifiée",
};

let root;
let actions;

export function monter(racine, commandes) {
  root = racine;
  actions = commandes;
}

function element(tag, text) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
}

function taskItem(task, planId) {
  const item = element("li");
  item.append(element("strong", `${task.id} — ${task.objective ?? unavailable}`),
    element("p", `État : ${task.stateLabel ?? unavailable}. Raison : ${task.reason ?? unavailable}`),
    element("p", `Dépendances : ${task.dependencies.join(", ") || "aucune"}`));
  if (task.waitsFor.length) item.append(element("p", `Tâches attendues : ${task.waitsFor.join(", ")}`));
  for (const block of task.blocks) item.append(element("p", block));

  const label = element("label", `Date choisie pour ${task.id} : ${task.due ?? unavailable}`);
  if (!actions.setDue || !task.state) {
    item.append(element("p", label.textContent));
    return item;
  }
  const form = element("form");
  const input = element("input");
  input.type = "date";
  input.value = task.due ?? "";
  input.dataset.focus = JSON.stringify([planId, task.id, "date"]);
  label.append(input);
  const submit = element("button", "Enregistrer la date");
  submit.type = "submit";
  submit.dataset.focus = JSON.stringify([planId, task.id, "submit"]);
  const status = element("p");
  status.setAttribute("role", "status");
  form.append(label, submit, status);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    submit.disabled = true;
    try {
      await actions.setDue(task.id, input.value || null);
      status.textContent = "Date enregistrée.";
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : "La date n'a pas pu être enregistrée.";
    } finally {
      submit.disabled = false;
    }
  });
  item.append(form);
  return item;
}

function historyItem(revision, planId, opened) {
  const detail = element("details");
  const summary = element("summary", `${revisionLabels[revision.type]} — ${revision.actor.name} — ${revision.time}`);
  summary.dataset.focus = JSON.stringify([planId, revision.seq]);
  detail.open = opened.has(summary.dataset.focus);
  detail.append(summary);
  for (const [title, snapshot] of [["Avant", revision.before], ["Après", revision.after]]) {
    detail.append(element("h4", title), element("pre", snapshot ? JSON.stringify(snapshot, null, 2) : unavailable));
  }
  return detail;
}

export function dessiner(donnees) {
  const focus = root.contains(document.activeElement) ? document.activeElement.dataset.focus : undefined;
  const opened = new Set([...root.querySelectorAll("details[open] > summary")].map((node) => node.dataset.focus));
  const content = document.createDocumentFragment();
  for (const signal of donnees.signaux ?? []) {
    const message = element("p", `Date dépassée pour ${signal.taskId} : ${signal.date}.`);
    message.setAttribute("role", "status");
    content.append(message);
  }
  if (!donnees.plans.length) content.append(element("p", "Aucun plan."));
  for (const plan of donnees.plans) {
    const section = element("section");
    section.append(element("h2", plan.summary || unavailable),
      element("p", `${plan.validated} sur ${plan.total} tâches validées. Tâches annulées : ${plan.cancelled}.`),
      element("p", "Ce n'est pas une estimation de l'effort restant."));
    if (!plan.stages.length) section.append(element("p", "Aucune tâche."));
    for (const stage of plan.stages) {
      section.append(element("h3", stage.step === null ? "Étape non disponible" : `Étape ${stage.step}`));
      const list = element("ul");
      for (const task of stage.tasks) list.append(taskItem(task, plan.id));
      section.append(list);
    }
    section.append(element("h3", "Historique du plan"));
    if (!plan.revisions.length) section.append(element("p", unavailable));
    for (const revision of plan.revisions) section.append(historyItem(revision, plan.id, opened));
    content.append(section);
  }
  root.classList.add("relay-timeline");
  root.replaceChildren(content);
  if (focus) [...root.querySelectorAll("[data-focus]")].find((node) => node.dataset.focus === focus)?.focus();
}
