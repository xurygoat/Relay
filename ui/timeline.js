const unavailable = "non disponible";
const months = [
  "janvier", "février", "mars", "avril", "mai", "juin",
  "juillet", "août", "septembre", "octobre", "novembre", "décembre",
];
const revisionLabels = {
  "plan.proposed": "Plan initial",
  "plan.edited": "Plan modifié",
  "plan.decided": "Décision sur le plan",
  "contract.proposed": "Version de contrat proposée",
  "contract.accepted": "Version de contrat acceptée",
  "task.due": "Date choisie modifiée",
};
const decisionLabels = {
  accepted: "accepté",
  refused: "refusé",
};
const rightLabels = {
  write: "écrire",
  test: "tester",
  commit: "enregistrer",
};
const verificationLabels = {
  small: "léger",
  normal: "normal",
  risky: "risqué",
};
const protectionLabels = {
  standard: "standard",
  isolated: "isolée",
};
const knownPlanKeys = new Set(["request", "summary", "decision", "tasks"]);
const knownTaskKeys = new Set(["id", "contracts", "acceptedVersion", "due"]);
const knownContractKeys = new Set([
  "objective", "scope", "rights", "criteria", "proofs",
  "agent", "reviewer", "verification", "dependencies", "protection",
]);
const contractLabels = {
  objective: "Objectif",
  scope: "Périmètre",
  rights: "Droits",
  criteria: "Critères",
  proofs: "Preuves",
  agent: "Agent",
  reviewer: "Vérificateur",
  verification: "Vérification",
  dependencies: "Dépendances",
  protection: "Protection",
};

let root;
let actions;

export function monter(racine, commandes) {
  root = racine;
  actions = commandes;
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function isIsoDate(value) {
  if (typeof value !== "string") return false;
  const match = /^(?!0000)(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
}

function formatDate(value) {
  if (!value) return unavailable;
  if (!isIsoDate(value)) return String(value);
  const [, year, month, dayText] = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  const day = Number(dayText);
  return `${day === 1 ? "1er" : day} ${months[Number(month) - 1]} ${year}`;
}

function formatDateTime(value) {
  if (!value) return unavailable;
  if (isIsoDate(value)) return formatDate(value);
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  try {
    return new Intl.DateTimeFormat("fr-FR", {
      dateStyle: "long",
      timeStyle: "short",
    }).format(date);
  } catch {
    return String(value);
  }
}

function todayIso() {
  const now = new Date();
  return [
    String(now.getFullYear()).padStart(4, "0"),
    String(now.getMonth() + 1).padStart(2, "0"),
    String(now.getDate()).padStart(2, "0"),
  ].join("-");
}

function progressText(plan) {
  if (plan.total === 0) return "Aucune tâche à valider.";
  const word = plan.total > 1 ? "tâches" : "tâche";
  const done = plan.total > 1 ? "validées" : "validée";
  return `${plan.validated} sur ${plan.total} ${word} ${done}.`;
}

function cancelledText(count) {
  if (count === 0) return "Aucune tâche annulée.";
  if (count === 1) return "1 tâche annulée.";
  return `${count} tâches annulées.`;
}

function deepEqual(a, b) {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    if (a.length !== b.length) return false;
    return a.every((item, index) => deepEqual(item, b[index]));
  }
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  return keysA.every((key) => Object.hasOwn(b, key) && deepEqual(a[key], b[key]));
}

function formatUnknownValue(value) {
  if (value === undefined || value === null) return "aucun";
  if (typeof value === "boolean") return value ? "oui" : "non";
  if (typeof value === "string") return value || "vide";
  if (typeof value === "number") return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function formatAgent(agent) {
  if (!agent) return "aucun";
  if (typeof agent !== "object") return formatUnknownValue(agent);
  const base = agent.name ? `${agent.name}${agent.tool ? ` (${agent.tool})` : ""}` : formatUnknownValue(agent.tool);
  const extra = agent.model ? `, modèle ${agent.model}` : "";
  const unknownKeys = Object.keys(agent).filter((key) => !["name", "tool", "model"].includes(key));
  if (!unknownKeys.length) return base + extra;
  const extras = unknownKeys.map((key) => `${key} : ${formatUnknownValue(agent[key])}`).join(", ");
  return `${base}${extra} [${extras}]`;
}

function formatProof(proof) {
  if (!proof || typeof proof !== "object") return formatUnknownValue(proof);
  if (proof.kind === "file_contains") {
    return `Le fichier ${proof.path ?? unavailable} contient « ${proof.text ?? ""} »`;
  }
  if (proof.kind === "manual") {
    return `Vérification manuelle : ${proof.description ?? unavailable}`;
  }
  return formatUnknownValue(proof);
}

function formatContractField(key, value) {
  if (value === undefined || value === null) return "aucun";
  if (key === "scope" || key === "criteria" || key === "dependencies") {
    return Array.isArray(value) && value.length ? value.join(", ") : "aucun";
  }
  if (key === "rights") {
    return Array.isArray(value) && value.length
      ? value.map((item) => rightLabels[item] ?? String(item)).join(", ")
      : "aucun";
  }
  if (key === "proofs") {
    return Array.isArray(value) && value.length
      ? value.map(formatProof).join(" ; ")
      : "aucune";
  }
  if (key === "agent" || key === "reviewer") return formatAgent(value);
  if (key === "verification") return verificationLabels[value] ?? String(value);
  if (key === "protection") return protectionLabels[value] ?? String(value);
  return formatUnknownValue(value);
}

function formatDecision(value) {
  if (value === null || value === undefined) return "en attente";
  return decisionLabels[value] ?? String(value);
}

function formatAcceptedVersion(value) {
  if (!value) return "aucune";
  return `version ${value}`;
}

function collectUnknownChanges(changes, scope, before, after, knownKeys) {
  const keys = new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})]);
  for (const key of keys) {
    if (knownKeys.has(key)) continue;
    const prev = before && Object.hasOwn(before, key) ? before[key] : undefined;
    const next = after && Object.hasOwn(after, key) ? after[key] : undefined;
    if (deepEqual(prev, next)) continue;
    changes.push({
      label: `${scope} — Champ inconnu « ${key} »`,
      kind: prev === undefined ? "add" : next === undefined ? "remove" : "change",
      before: prev === undefined ? undefined : formatUnknownValue(prev),
      after: next === undefined ? undefined : formatUnknownValue(next),
      unknown: true,
    });
  }
}

function pushContractChanges(changes, prefix, before, after) {
  for (const key of Object.keys(contractLabels)) {
    const prev = before && Object.hasOwn(before, key) ? before[key] : undefined;
    const next = after && Object.hasOwn(after, key) ? after[key] : undefined;
    if (deepEqual(prev, next)) continue;
    changes.push({
      label: `${prefix} — ${contractLabels[key]}`,
      kind: prev === undefined ? "add" : next === undefined ? "remove" : "change",
      before: prev === undefined ? undefined : formatContractField(key, prev),
      after: next === undefined ? undefined : formatContractField(key, next),
    });
  }
  collectUnknownChanges(changes, prefix, before, after, knownContractKeys);
}

function describeContractSnapshot(prefix, contract) {
  const items = [];
  for (const key of Object.keys(contractLabels)) {
    if (!Object.hasOwn(contract, key) || contract[key] === undefined) continue;
    const formatted = formatContractField(key, contract[key]);
    if (Array.isArray(contract[key]) && !contract[key].length && key !== "objective") continue;
    items.push({ label: `${prefix} — ${contractLabels[key]}`, kind: "add", after: formatted });
  }
  collectUnknownChanges(items, prefix, {}, contract, knownContractKeys);
  return items;
}

function describeRevisionChanges(before, after) {
  const changes = [];
  if (!before && !after) return changes;

  if (!before && after) {
    if (after.request !== undefined) {
      changes.push({ label: "Demande", kind: "add", after: formatUnknownValue(after.request) });
    }
    if (after.summary !== undefined) {
      changes.push({ label: "Résumé", kind: "add", after: formatUnknownValue(after.summary) });
    }
    if (after.decision !== null && after.decision !== undefined) {
      changes.push({ label: "Décision", kind: "add", after: formatDecision(after.decision) });
    }
    for (const task of after.tasks ?? []) {
      const prefix = `Tâche ${task.id}`;
      const latest = task.contracts?.at(-1);
      if (latest) changes.push(...describeContractSnapshot(prefix, latest));
      if (task.acceptedVersion) {
        changes.push({ label: `${prefix} — Version acceptée`, kind: "add", after: formatAcceptedVersion(task.acceptedVersion) });
      }
      if (task.due) {
        changes.push({ label: `${prefix} — Date choisie`, kind: "add", after: formatDate(task.due) });
      }
      collectUnknownChanges(changes, prefix, {}, task, knownTaskKeys);
    }
    collectUnknownChanges(changes, "Plan", {}, after, knownPlanKeys);
    return changes;
  }

  if (before && !after) {
    if (before.summary !== undefined) {
      changes.push({ label: "Résumé", kind: "remove", before: formatUnknownValue(before.summary) });
    }
    if (before.request !== undefined) {
      changes.push({ label: "Demande", kind: "remove", before: formatUnknownValue(before.request) });
    }
    if (before.decision !== null && before.decision !== undefined) {
      changes.push({ label: "Décision", kind: "remove", before: formatDecision(before.decision) });
    }
    for (const task of before.tasks ?? []) {
      const latest = task.contracts?.at(-1);
      changes.push({
        label: `Tâche ${task.id} retirée`,
        kind: "remove",
        before: latest?.objective ?? unavailable,
      });
    }
    collectUnknownChanges(changes, "Plan", before, {}, knownPlanKeys);
    return changes;
  }

  if (!deepEqual(before.request, after.request)) {
    changes.push({
      label: "Demande",
      kind: "change",
      before: formatUnknownValue(before.request),
      after: formatUnknownValue(after.request),
    });
  }
  if (!deepEqual(before.summary, after.summary)) {
    changes.push({
      label: "Résumé",
      kind: "change",
      before: formatUnknownValue(before.summary),
      after: formatUnknownValue(after.summary),
    });
  }
  if (!deepEqual(before.decision, after.decision)) {
    changes.push({
      label: "Décision",
      kind: "change",
      before: formatDecision(before.decision),
      after: formatDecision(after.decision),
    });
  }

  const beforeTasks = new Map((before.tasks ?? []).map((task) => [task.id, task]));
  const afterTasks = new Map((after.tasks ?? []).map((task) => [task.id, task]));
  const taskIds = new Set([...beforeTasks.keys(), ...afterTasks.keys()]);

  for (const id of taskIds) {
    const prevTask = beforeTasks.get(id);
    const nextTask = afterTasks.get(id);
    const prefix = `Tâche ${id}`;

    if (!prevTask && nextTask) {
      changes.push({
        label: `${prefix} ajoutée`,
        kind: "add",
        after: nextTask.contracts?.at(-1)?.objective ?? unavailable,
      });
      const latest = nextTask.contracts?.at(-1);
      if (latest) changes.push(...describeContractSnapshot(prefix, latest));
      if (nextTask.due) {
        changes.push({ label: `${prefix} — Date choisie`, kind: "add", after: formatDate(nextTask.due) });
      }
      collectUnknownChanges(changes, prefix, {}, nextTask, knownTaskKeys);
      continue;
    }

    if (prevTask && !nextTask) {
      changes.push({
        label: `${prefix} retirée`,
        kind: "remove",
        before: prevTask.contracts?.at(-1)?.objective ?? unavailable,
      });
      collectUnknownChanges(changes, prefix, prevTask, {}, knownTaskKeys);
      continue;
    }

    if (!deepEqual(prevTask.due, nextTask.due)) {
      changes.push({
        label: `${prefix} — Date choisie`,
        kind: "change",
        before: prevTask.due ? formatDate(prevTask.due) : "aucune",
        after: nextTask.due ? formatDate(nextTask.due) : "aucune",
      });
    }
    if (!deepEqual(prevTask.acceptedVersion, nextTask.acceptedVersion)) {
      changes.push({
        label: `${prefix} — Version acceptée`,
        kind: "change",
        before: formatAcceptedVersion(prevTask.acceptedVersion),
        after: formatAcceptedVersion(nextTask.acceptedVersion),
      });
    }

    const prevContracts = prevTask.contracts ?? [];
    const nextContracts = nextTask.contracts ?? [];
    if (!deepEqual(prevContracts, nextContracts)) {
      if (nextContracts.length > prevContracts.length) {
        for (let i = prevContracts.length; i < nextContracts.length; i += 1) {
          const previous = i > 0 ? nextContracts[i - 1] : prevContracts.at(-1);
          const current = nextContracts[i];
          const label = `${prefix} (version ${i + 1})`;
          if (previous) pushContractChanges(changes, label, previous, current);
          else changes.push(...describeContractSnapshot(label, current));
        }
      } else {
        const maxLen = Math.max(prevContracts.length, nextContracts.length);
        for (let i = 0; i < maxLen; i += 1) {
          if (deepEqual(prevContracts[i], nextContracts[i])) continue;
          const label = `${prefix} (version ${i + 1})`;
          if (!prevContracts[i]) changes.push(...describeContractSnapshot(label, nextContracts[i]));
          else if (!nextContracts[i]) {
            changes.push({
              label: `${label} retirée`,
              kind: "remove",
              before: prevContracts[i].objective ?? unavailable,
            });
          } else {
            pushContractChanges(changes, label, prevContracts[i], nextContracts[i]);
          }
        }
      }
    }

    collectUnknownChanges(changes, prefix, prevTask, nextTask, knownTaskKeys);
  }

  collectUnknownChanges(changes, "Plan", before, after, knownPlanKeys);
  return changes;
}

function taskItem(task, planId, overdueMap, today) {
  const finished = task.state === "validated" || task.state === "cancelled";
  const overdueDate = overdueMap.get(task.id) ?? (task.due && !finished && isIsoDate(task.due) && task.due < today ? task.due : null);
  const item = element("li", undefined, overdueDate ? "task-card task-overdue" : "task-card");

  const titleRow = element("div", undefined, "task-head");
  titleRow.append(element("strong", `${task.id} — ${task.objective ?? unavailable}`, "task-title"));
  if (overdueDate) {
    titleRow.append(element("span", `⚠ Date dépassée (${formatDate(overdueDate)})`, "overdue-badge"));
  }
  item.append(titleRow);

  const meta = element("div", undefined, "task-meta");
  meta.append(
    element("p", `État : ${task.stateLabel ?? unavailable}. Raison : ${task.reason ?? unavailable}`),
    element("p", `Dépendances : ${task.dependencies.join(", ") || "aucune"}`),
  );
  if (task.waitsFor.length) meta.append(element("p", `Tâches attendues : ${task.waitsFor.join(", ")}`));
  for (const block of task.blocks) meta.append(element("p", block, "task-block"));
  item.append(meta);

  const dueText = task.due ? formatDate(task.due) : unavailable;
  if (!actions?.setDue || !task.state) {
    item.append(element("p", `Date choisie pour ${task.id} : ${dueText}`, "task-due-readonly"));
    return item;
  }

  const form = element("form", undefined, "due-form");
  const label = element("label", `Date choisie pour ${task.id} : ${dueText}`, "due-label");
  const input = element("input");
  input.type = "date";
  input.value = task.due ?? "";
  input.dataset.focus = JSON.stringify([planId, task.id, "date"]);
  label.append(input);
  const submit = element("button", "Enregistrer la date");
  submit.type = "submit";
  submit.dataset.focus = JSON.stringify([planId, task.id, "submit"]);
  const status = element("p", undefined, "due-status");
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
  const detail = element("details", undefined, "history-item");
  const title = revisionLabels[revision.type] ?? revision.type ?? "Modification";
  const actorName = revision.actor?.name ?? unavailable;
  const formattedTime = formatDateTime(revision.time);
  const summary = element("summary", `${title} — ${actorName} — ${formattedTime}`);
  summary.dataset.focus = JSON.stringify([planId, revision.seq]);
  detail.open = opened.has(summary.dataset.focus);
  detail.append(summary);

  const changes = describeRevisionChanges(revision.before, revision.after);
  if (!changes.length) {
    detail.append(element("p", "Aucun changement détecté.", "muted-line"));
    return detail;
  }

  const list = element("ul", undefined, "diff-list");
  for (const change of changes) {
    const row = element("li", undefined, change.unknown ? "diff-row diff-unknown" : "diff-row");
    row.append(element("strong", change.label, "diff-label"));
    const body = element("div", undefined, "diff-values");
    if (change.kind === "add") {
      body.append(createDiffPart("Après", change.after, "diff-after"));
    } else if (change.kind === "remove") {
      body.append(createDiffPart("Avant", change.before, "diff-before"));
    } else {
      body.append(
        createDiffPart("Avant", change.before, "diff-before"),
        createDiffPart("Après", change.after, "diff-after"),
      );
    }
    row.append(body);
    list.append(row);
  }
  detail.append(list);
  return detail;
}

function createDiffPart(label, value, className) {
  const part = element("p", undefined, className);
  part.append(element("span", `${label} : `, "diff-prefix"), element("span", value ?? unavailable));
  return part;
}

export function dessiner(donnees) {
  const focus = root.contains(document.activeElement) ? document.activeElement.dataset.focus : undefined;
  const opened = new Set([...root.querySelectorAll("details[open] > summary")].map((node) => node.dataset.focus));
  const content = document.createDocumentFragment();
  const today = todayIso();
  const overdueMap = new Map();

  for (const signal of donnees.signaux ?? []) {
    if (signal?.taskId && signal?.date) overdueMap.set(signal.taskId, signal.date);
    const message = element("p", `Date dépassée pour ${signal.taskId} : ${formatDate(signal.date)}.`, "signal-overdue");
    message.setAttribute("role", "status");
    content.append(message);
  }

  if (!donnees.plans.length) content.append(element("p", "Aucun plan."));
  for (const plan of donnees.plans) {
    const section = element("section", undefined, "plan-section");
    const planTop = element("div", undefined, "plan-header");
    planTop.append(element("h2", plan.summary || unavailable, "plan-title"));

    const summaryText = progressText(plan);
    const progressWrap = element("div", undefined, "plan-progress");
    const bar = element("progress", undefined, "progress-bar");
    bar.max = plan.total > 0 ? plan.total : 1;
    bar.value = plan.total > 0 ? plan.validated : 0;
    bar.setAttribute("aria-label", `Avancement du plan ${plan.summary || ""}`.trim());
    bar.setAttribute("aria-valuetext", summaryText);
    const counts = element("p", `${summaryText} ${cancelledText(plan.cancelled)}`, "progress-counts");
    const hint = element("p", "Ce compteur suit les tâches validées, pas le temps ni l'effort qu'il reste.", "progress-hint");
    progressWrap.append(bar, counts, hint);
    planTop.append(progressWrap);
    section.append(planTop);

    if (!plan.stages.length) section.append(element("p", "Aucune tâche."));
    for (const stage of plan.stages) {
      const stageBlock = element("section", undefined, "stage-block");
      stageBlock.append(element("h3", stage.step === null ? "Étape non disponible" : `Étape ${stage.step}`, "stage-title"));
      const list = element("ul", undefined, "task-list");
      for (const task of stage.tasks) list.append(taskItem(task, plan.id, overdueMap, today));
      stageBlock.append(list);
      section.append(stageBlock);
    }

    const historyBlock = element("section", undefined, "history-block");
    historyBlock.append(element("h3", "Historique du plan", "history-title"));
    if (!plan.revisions.length) historyBlock.append(element("p", unavailable));
    for (const revision of plan.revisions) historyBlock.append(historyItem(revision, plan.id, opened));
    section.append(historyBlock);
    content.append(section);
  }

  root.classList.add("relay-timeline");
  root.replaceChildren(content);
  if (focus) [...root.querySelectorAll("[data-focus]")].find((node) => node.dataset.focus === focus)?.focus();
}
