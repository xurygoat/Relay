import { agir, ecouter, etatDesOutils, voir } from "./pont.js";
import { planUi } from "./plan.js";
import { panneaux } from "./panneaux.js";
import { pointsUi } from "./points.js";
import { composer } from "./composer.js";
import { appliquer, monter as monterReglages } from "./reglages.js";
const $ = (id) => document.getElementById(id);
/** Tout le texte passe par textContent : ce qu'écrit un agent n'est jamais lu comme du HTML. */
function el(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "on") n.addEventListener("click", v);
    else if (k in n && k !== "list") n[k] = v;
    else n.setAttribute(k, v);
  }
  n.append(...kids.filter((k) => k !== null && k !== undefined && k !== false));
  return n;
}
let view = {}, live = {}, status = {}, current = localStorage.getItem("project") ?? "", drawn = {};

const call = (name, data = {}) => agir(name, { project: current, ...data });
let toastTimer;
function toast(text) {
  $("toast").textContent = text;
  $("toast").hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $("toast").hidden = true; }, 8000);
}
/** Lance une action, bloque le bouton pendant ce temps, montre l'erreur. */
async function act(button, name, data, onError = toast) {
  if (button) button.disabled = true;
  try { return await call(name, data); } catch (e) { onError(e.message); } finally { if (button?.isConnected) button.disabled = false; await refresh(); }
}
const button = (text, name, data, cls = "") => el("button", { type: "button", textContent: text, className: cls, "data-key": `${name}:${JSON.stringify(data)}`, on: (e) => act(e.currentTarget, name, data) });

// --- Rafraîchir -------------------------------------------------------------
let loading = false, again = false;
/** Projets dont le dossier ou le journal ne s'ouvre pas. */
const broken = new Set();
async function refresh() {
  if (loading) { again = true; return; }
  loading = true;
  try {
    do {
      again = false;
      const wanted = current;
      let j;
      try { j = await voir(wanted); } catch (e) {
        if (e.code === 409) { toast(e.message); broken.add(wanted); current = ""; again = wanted !== ""; continue; }
        throw e;
      }
      if (wanted !== current) { again = true; continue; }
      offline(false);
      view = j;
      if (!j.project && (current || j.projects.some((p) => !p.archived && !p.missing))) { current = j.projects.find((p) => !p.archived && !p.missing && !broken.has(p.id))?.id ?? ""; again = !!current; }
      draw();
    } while (again);
  } catch { offline(true); } finally { loading = false; }
}
function offline(v) { $("offline").hidden = !v; for (const id of ["send", "add", "pause"]) $(id).disabled = v; }

const ecrans = panneaux({ barre: $("tabs"), main: document.querySelector("main"), agir, erreur: toast, rafraichir: refresh });
const message = composer({ el, agir, erreur: toast, $ });
monterReglages(document.body, {
  lire: () => call("readPreferences"),
  enregistrer: async (valeur, projet) => { await agir("savePreferences", { valeur, projet }); await refresh(); },
});
ecouter({
  message: (e) => {
    if (e.t === "terminal") return ecrans.message(e);
    if (e.t === "delta" && e.project === current) { live[e.run] = (live[e.run] ?? "") + e.text; drawLive(); }
    if (e.t === "error") toast(e.text);
    if (e.t === "change" && (!e.project || e.project === current)) refresh();
  },
  ouvert: () => { refresh(); ecrans.reprendre(); },
  coupe: () => offline(true),
});

/** Remplace le contenu seulement s'il a changé, et garde le focus et les blocs ouverts. */
function put(id, data, make) {
  const key = JSON.stringify(data);
  if (drawn[id] === key) return false;
  drawn[id] = key;
  const box = $(id), focus = document.activeElement?.dataset?.key;
  const opened = new Set([...box.querySelectorAll("details[open]")].map((d) => d.dataset.key));
  box.replaceChildren(...make());
  for (const d of box.querySelectorAll("details")) if (opened.has(d.dataset.key)) d.open = true;
  if (focus) [...box.querySelectorAll("[data-key]")].find((n) => n.dataset.key === focus)?.focus();
  return true;
}

// --- Dessiner ---------------------------------------------------------------
function draw() {
  const v = view, on = !!v.project;
  appliquer(v.preferences);
  ecrans.dessiner(v);
  put("projects", [v.projects, current], () => v.projects.filter((p) => !p.archived).map((p) => el("div", { className: "project" },
    el("button", { type: "button", textContent: p.name, title: p.dir, "aria-current": String(p.id === current), on: () => {
      if (p.missing) return openProject(p);
      broken.delete(p.id); current = p.id; localStorage.setItem("project", current); live = {}; drawn.feed = ""; refresh();
    } }),
    el("button", { type: "button", className: "link", textContent: "…", title: `Options de ${p.name}`, "aria-label": `Options de ${p.name}`, on: () => openProject(p) }))));
  const archived = v.projects.filter((p) => p.archived);
  put("archives", archived, () => archived.length ? [el("details", { "data-key": "archives" }, el("summary", { textContent: `Archives (${archived.length})` }),
    ...archived.map((p) => el("div", { className: "project" }, el("span", { className: "grow", textContent: p.name, title: p.dir }), el("button", { type: "button", className: "link", textContent: "Rétablir", on: (e) => act(e.currentTarget, "restoreProject", { project: p.id }) }))))] : []);
  message.actualiser(v);
  $("project-name").textContent = v.projects.find((p) => p.id === current)?.dir ?? "";
  $("composer").hidden = $("mode-box").hidden = $("pause").hidden = !on;
  if (on) {
    $("mode").value = v.mode;
    $("pause").textContent = v.paused ? "Reprendre" : "Tout mettre en pause";
    $("send").textContent = v.atlas ? "Atlas répond" : "Envoyer";
    $("send").disabled = !!v.atlas || v.paused;
  }
  tools();
  const plans = v.plans ?? [], feedData = [current, v.feed, plans.map((p) => p.taskIds.map((id) => v.tasks.find((t) => t.id === id))), v.mode];
  const feed = $("feed"), low = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 80;
  const running = new Set((v.runs ?? []).map((r) => r.id));
  for (const k of Object.keys(live)) if (!running.has(k)) delete live[k];
  // Un message complet remplace son texte en direct.
  const last = v.feed?.findLast((f) => f.kind === "agent")?.seq;
  if (last !== drawn.last) { drawn.last = last; live = {}; }
  if (put("feed", feedData, () => on ? feedNodes(v, plans) : [welcome()]) && low) feed.scrollTop = feed.scrollHeight;
  drawLive();
  if (!on) { message.vider(); for (const id of ["asks", "tasks"]) { $(id).replaceChildren(); drawn[id] = ""; } $("footer").textContent = ""; return; }
  // Ce qui attend X passe devant, dans la discussion.
  const toDecide = v.tasks.filter((t) => t.accepted && t.state === "awaiting_approval");
  put("asks", [v.pending, v.tasks.filter((t) => t.state === "uncertain"), toDecide, v.card, v.paused], () => [...(v.card ? [intentCard(v.card)] : []), ...v.pending.map(askCard), ...v.tasks.filter((t) => t.state === "uncertain").map(uncertainCard), ...toDecide.map(taskCard)]);
  put("tasks", [v.tasks, v.mode, v.paused], () => {
    const shown = v.tasks.filter((t) => t.accepted && !toDecide.includes(t)).reverse();
    return shown.length ? shown.map(taskCard) : [el("p", { className: "muted", textContent: toDecide.length ? "La seule tâche ouverte attend ta décision, dans la discussion." : "Les tâches apparaissent ici quand tu acceptes un plan." })];
  });
  footer(v);
}

function welcome() {
  return el("div", { className: "empty" }, el("h1", { textContent: "Ajoute un premier projet" }),
    el("p", { textContent: "Choisis le dossier d'un projet. Relay en fait une copie, un agent travaille dessus, puis tu décides ce qui revient dans ton dossier." }),
    el("button", { type: "button", className: "main-action", textContent: "Ajouter un projet", on: openAdd }));
}

const NAMES = { claude: "Claude Code", codex: "Codex", simulation: "Simulation" };
const openPoints = pointsUi({ el, act, $ });
const { planCard } = planUi({ el, button, act, $, names: NAMES });
function tools() {
  const s = view.settings;
  if (!s) return;
  put("tool", s.tools, () => s.tools.map((t) => el("option", { value: t, textContent: NAMES[t] ?? t })));
  put("model", s.models, () => s.models.map((m) => el("option", { value: m, textContent: m[0].toUpperCase() + m.slice(1) })));
  $("tool").value = s.tool; $("model").value = s.model; $("model").hidden = s.tool !== "claude";
  const ready = (t) => s.tools.includes(t) && status[t] !== false;
  const lost = { claude: "Claude Code n'est pas connecté. Ouvre un terminal, tape claude et connecte-toi, puis rouvre Relay.", codex: "Codex n'est pas connecté. Ouvre un terminal, tape codex login, puis rouvre Relay." };
  const missing = ["claude", "codex"].filter((t) => status[t] === "absent").map((t) => ` ${NAMES[t]} n'a pas été trouvé sur ce PC.`).join("");
  $("tool-note").textContent = s.tool === "simulation" ? "Aucun quota utilisé. Aucun vrai travail." + missing
    : !ready(s.tool) ? lost[s.tool]
    : ready("claude") && ready("codex") ? "Atlas répartit les tâches entre Claude Code et Codex. Cela utilise tes deux quotas. Dis-lui si tu préfères un seul outil."
    : `Utilise ton quota ${s.tool === "codex" ? "Codex" : "Claude"}.` + (s.tools.includes("claude") && s.tools.includes("codex") ? ` ${lost[s.tool === "codex" ? "claude" : "codex"]}` : missing);
}

const time = (t) => new Date(t).toLocaleTimeString("fr", { hour: "2-digit", minute: "2-digit" });
function feedNodes(v, plans) {
  const out = [];
  if (!v.feed.length) out.push(el("div", { className: "empty" }, el("h1", { textContent: "Que veux-tu changer ?" }), el("p", { textContent: "Écris ta demande en bas. Atlas lit le projet et te propose un plan. Rien n'est modifié avant ton accord." })));
  for (const f of v.feed) {
    if (f.kind === "user" || f.kind === "agent") out.push(el("div", { className: `msg ${f.kind}` }, el("b", { textContent: `${f.who === "X" ? "Toi" : f.who}  ${time(f.time)}` }), f.text, f.files && el("p", { className: "muted", textContent: `Fichiers joints : ${f.files.join(", ")}` })));
    else if (f.kind === "plan") out.push(planCard(f, v, plans.some((p) => p.id === f.plan)));
    else out.push(el("p", { className: f.kind, textContent: f.text }));
  }
  return out;
}
function drawLive() {
  document.querySelectorAll(".live").forEach((n) => n.remove());
  if (!view.project) return;
  const feed = $("feed"), low = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 120;
  for (const r of view.runs ?? []) if (live[r.id]?.trim()) feed.append(el("div", { className: "msg live", "aria-hidden": "true" }, el("b", { textContent: r.name }), live[r.id]));
  const waits = view.atlas && !live[view.atlas.run]?.trim();
  if (waits) feed.append(el("p", { className: "note live" }, "Atlas lit le projet… ", button("Arrêter", "stopAtlas", {}, "link")));
  if (low) feed.scrollTop = feed.scrollHeight;
}

function pre(text) {
  return el("pre", { tabIndex: 0 }, ...text.split("\n").map((l) => el("span", { textContent: l || " ", className: l[0] === "+" ? "add" : l[0] === "-" ? "del" : l.startsWith("@@") ? "pos" : "" })));
}
const VERB = { write_file: "modifier", read_file: "lire", delete_file: "supprimer", publish: "envoyer vers" };
function askCard(a) {
  return el("div", { className: "card" }, el("h3", {}, `${a.who} veut ${VERB[a.kind] ?? a.kind} `, el("code", { textContent: a.target })),
    el("p", { className: "muted", textContent: `${a.reason}.` }),
    a.again && el("p", { className: "alert", textContent: "Attention : cette action a peut-être déjà été faite." }),
    a.preview && pre(a.preview),
    el("div", { className: "row" }, button("Accepter", "answer", { action: a.id, allow: true }, "main-action"), button("Refuser", "answer", { action: a.id, allow: false }, "refuse")));
}
/** Action proposée par Atlas : le texte vient du moteur, et rien n'est fait avant le clic. */
function intentCard(c) {
  const [title, ...lines] = c.text.split("\n");
  return el("div", { className: "card" }, el("h3", { textContent: `Atlas propose : ${title}` }), el("p", { className: "intent", textContent: lines.join("\n") }),
    el("div", { className: "row" }, el("button", { type: "button", className: "main-action", textContent: "Confirmer", on: async (e) => {
      const done = await act(e.currentTarget, "confirmCard", { card: c.id }), t = view.tasks?.find((x) => x.id === c.task);
      if (done && c.name === "diff" && t) await openDiff(t);
    } }), button("Non", "refuseCard", {})));
}
function uncertainCard(t) {
  const picks = {};
  const ok = el("button", { type: "button", className: "main-action", textContent: "Enregistrer ma réponse", disabled: t.uncertain.length > 0, on: (e) => act(e.currentTarget, "resolve", { task: t.id, answers: picks, programClosed: t.programMaybeAlive }) });
  return el("div", { className: "card" }, el("h3", { textContent: `${t.id} est incertaine` }),
    el("p", { textContent: `${t.reason}. Relay ne relance rien avant ta réponse.` }),
    ...t.uncertain.map((u) => el("fieldset", {}, el("legend", {}, `${VERB[u.kind] ?? u.kind} `, el("code", { textContent: u.target })),
      ...[["done", "C'est fait"], ["not_done", "Ce n'est pas fait"]].map(([value, label]) => el("label", {}, el("input", { type: "radio", name: u.id, value, on: () => { picks[u.id] = value; ok.disabled = Object.keys(picks).length < t.uncertain.length; } }), ` ${label} `)))),
    el("div", { className: "row" }, ok));
}

const TONE = { awaiting_approval: "wait", uncertain: "wait", interrupted: "wait", paused: "wait", validated: "ok", failed: "bad", blocked: "bad" };
function taskCard(t) {
  const b = [], id = { task: t.id }, idle = !view.paused;
  const go = (text, cls = "main-action") => idle && b.push(button(text, "launch", id, cls));
  if (t.active) b.push(button("Arrêter", "stop", id));
  else if (t.checking) b.push(button("Arrêter les tests", "stopChecks", id));
  else if (t.checks.length) {
    if (t.state === "failed") go("Faire corriger");
    if (idle) b.push(button(t.state === "failed" ? "Relancer les tests" : "Lancer les tests", "runChecks", id, t.state === "failed" ? "" : "main-action"));
    b.push(button("Continuer sans ces tests", "skipChecks", id));
    if (t.toReview) go("Faire vérifier", "");
  }
  else if (t.state === "ready" && !t.waitsFor.length) go("Lancer");
  else if (["paused", "interrupted", "failed"].includes(t.state)) { go("Reprendre"); b.push(button("Recommencer à zéro", "restart", id)); }
  else if (t.state === "blocked") b.push(button("Recommencer à zéro", "restart", id));
  else if (t.state === "to_verify") { if (t.toReview) go("Faire vérifier"); else b.push(button("Vérifier à nouveau", "verify", id)); }
  else if (t.state === "awaiting_approval") b.push(el("button", { type: "button", className: "main-action", "data-key": "see" + t.id, textContent: "Voir et décider", on: () => openDiff(t) }));
  if (["validated"].includes(t.state) && t.written) b.push(el("button", { type: "button", "data-key": "see" + t.id, textContent: "Voir les changements", on: () => openDiff(t) }));
  if (t.canUndo) b.push(button("Annuler ces changements", "undo", id));
  if (!t.active && !t.checking && ["ready", "paused", "interrupted", "failed", "blocked", "to_verify"].includes(t.state)) b.push(button("Abandonner", "cancel", id, "refuse"));
  if (t.points && !t.checking) b.push(el("button", { type: "button", "data-key": "points" + t.id, textContent: "Points de retour", on: () => openPoints(t) }));
  return el("div", { className: "card", id: `tache-${t.id}`, tabIndex: -1 }, el("h3", { textContent: `${t.id}. ${t.objective}` }),
    el("p", { className: `state ${TONE[t.state] ?? ""}`, textContent: t.active ? `${t.active.name} ${t.active.role === "review" ? "vérifie" : "travaille"}` : t.checking ? "Relay lance les tests" : t.state === "ready" && t.waitsFor.length ? `Attend ${t.waitsFor.join(", ")}` : t.label[0].toUpperCase() + t.label.slice(1) }),
    !t.active && !["ready", "validated"].includes(t.state) && el("p", { className: "muted", textContent: t.reason }),
    t.checks.length > 0 && !t.active && el("div", {}, el("p", {}, `Tests à lancer sur ton PC : `, el("code", { textContent: t.checks.join(", ") })),
      !t.checking && el("p", { className: "alert", textContent: "Protection partielle : ces tests exécutent du code du projet, qui pourrait toucher au reste de ton PC. Ils tournent dans une copie jetable." })),
    t.halfWritten && el("p", { className: "alert", textContent: "L'écriture dans ton projet a été coupée. Ouvre les changements et approuve encore pour la terminer." }),
    t.outside.length > 0 && !t.active && el("div", {}, el("p", { className: "alert", textContent: `L'agent voulait aussi modifier : ${t.outside.join(", ")}` }), button("Autoriser et relancer", "widen", id)),
    b.length > 0 && el("div", { className: "row" }, ...b));
}

function footer(v) {
  const q = Object.entries(v.quotas).flatMap(([tool, x]) => x.windows.map((w) => `${NAMES[tool] ?? tool}, ${w.name} : ${w.usedPercent} % utilisés (relevé à ${time(x.at)}, remise à zéro ${new Date(w.resetsAt).toLocaleString("fr", { weekday: "short", hour: "2-digit", minute: "2-digit" })})`));
  const parts = [`Aujourd'hui : ${v.usage.launches} lancements sur ${v.cap.launches}, dont ${v.usage.atlasLaunches} pour Atlas`,
    `Travail des agents : ${v.usage.workMsIsMinimum ? "au moins " : ""}${Math.ceil(v.usage.workMs / 60000)} min sur ${Math.round(v.cap.workMs / 60000)}`,
    ...(q.length ? q : ["Quota Claude : non disponible avant le premier lancement"])];
  put("footer", parts, () => [...parts.map((p) => el("span", { textContent: p })), el("button", { type: "button", className: "link", textContent: "Changer le plafond", on: changeCap })]);
}
function changeCap() {
  const box = $("footer"), n = el("input", { type: "number", min: 0, value: view.cap.launches, "aria-label": "Lancements par jour" }), m = el("input", { type: "number", min: 0, value: Math.round(view.cap.workMs / 60000), "aria-label": "Minutes par jour" });
  drawn.footer = "";
  const save = el("button", { type: "button", textContent: "Enregistrer", on: async () => { await act(null, "cap", { launches: n.value, minutes: m.value }); drawn.footer = ""; refresh(); } });
  box.replaceChildren(n, "lancements par jour", m, "minutes par jour", save);
  drawn.footer = JSON.stringify("édition");
  n.focus();
}

// --- Fenêtres ---------------------------------------------------------------
async function openDiff(t) {
  const r = await act(null, "diff", { task: t.id });
  if (!r) return;
  $("diff-title").textContent = `${t.id}. ${t.objective}`;
  $("diff").replaceChildren(
    ...(t.review ? [el("p", { textContent: `Avis de ${t.review.by} : ${t.review.detail}` })] : []),
    ...(r.proofs.length ? [el("h3", { textContent: "Preuves" }), el("ul", {}, ...r.proofs.map((p) => el("li", { textContent: `${p.label} : ${p.status}${p.kind === "manual" ? ", à vérifier par toi" : ""}` })))] : []),
    ...(r.conflicts.length ? [el("p", { className: "alert", textContent: `Ces fichiers ont aussi changé dans ton projet depuis le début : ${r.conflicts.join(", ")}. Relay ne les écrasera pas. Choisis « Recommencer à zéro » pour repartir de ta version.` })] : []),
    ...(r.files.length ? r.files.flatMap((f) => [el("h3", {}, el("code", { textContent: f.path }), ` ${f.kind}, +${f.added} −${f.removed}`), pre(f.text)]) : [el("p", { textContent: "Aucun fichier n'a été modifié." })]));
  const close = el("button", { type: "button", textContent: "Fermer", on: () => $("d-diff").close() });
  $("diff-actions").replaceChildren(close, ...(t.state === "awaiting_approval" ? [
    el("button", { type: "button", className: "refuse", textContent: "Demander une correction", on: () => { $("d-diff").close(); $("d-reject").dataset.task = t.id; $("comment").value = ""; $("d-reject").showModal(); } }),
    el("button", { type: "button", textContent: "Recommencer à zéro", on: async (e) => { await act(e.currentTarget, "restart", { task: t.id }); $("d-diff").close(); } }),
    el("button", { type: "button", className: "main-action", textContent: "Approuver et écrire dans mon projet", on: async (e) => { if (await act(e.currentTarget, "approve", { task: t.id })) $("d-diff").close(); } })] : []));
  $("d-diff").showModal();
}
$("d-reject").querySelector("form").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (await act(e.submitter, "reject", { task: $("d-reject").dataset.task, comment: $("comment").value })) $("d-reject").close();
});
/** Nom, dossier et archives d'un projet. Rien n'est supprimé du disque. */
function openProject(p) {
  const box = $("d-project"), error = el("p", { className: "error", role: "alert" });
  const run = async (button, name, data) => { error.textContent = ""; if (await act(button, name, { project: p.id, ...data }, (m) => { error.textContent = m; })) { broken.delete(p.id); box.close(); await refresh(); } };
  const name = el("input", { id: "pr-name", value: p.name, maxLength: 100 }), dir = el("input", { id: "pr-dir", value: p.dir, spellcheck: false });
  const browse = el("button", { type: "button", textContent: "Parcourir", on: async () => { try { const r = await call("pick"); if (r.dir) dir.value = r.dir; } catch (e) { error.textContent = e.message; } } });
  box.replaceChildren(...[el("h2", { textContent: p.name }), p.missing && el("p", { className: "alert", textContent: "Le dossier de ce projet est introuvable. Indique où il se trouve maintenant." }),
    el("label", { textContent: "Nom affiché", for: "pr-name" }), el("div", { className: "row" }, name, el("button", { type: "button", textContent: "Renommer", on: (e) => run(e.currentTarget, "renameProject", { name: name.value }) })),
    el("label", { textContent: "Dossier", for: "pr-dir" }), el("div", { className: "row" }, dir, browse),
    el("p", { className: "muted", textContent: "Si tu as déplacé le dossier, indique le nouveau. L'historique du projet est gardé." }),
    error, el("div", { className: "row end" }, el("button", { type: "button", textContent: "Archiver", title: "Le projet sort de la liste. Rien n'est supprimé.", on: (e) => run(e.currentTarget, "archiveProject", {}) }),
      el("button", { type: "button", textContent: "Utiliser ce dossier", on: (e) => run(e.currentTarget, "moveProject", { dir: dir.value }) }), el("button", { type: "button", textContent: "Fermer", on: () => box.close() }))].filter(Boolean));
  box.showModal();
}
$("new").addEventListener("change", () => { $("new-box").hidden = !$("new").checked; });
function openAdd() { $("new").checked = false; $("new-name").value = ""; $("new-box").hidden = true; $("dir").value = ""; $("add-error").textContent = ""; $("d-add").showModal(); }
$("add").addEventListener("click", openAdd);
$("pick").addEventListener("click", async (e) => {
  const b = e.currentTarget;
  b.disabled = true;
  try { const r = await call("pick"); if (r.dir) $("dir").value = r.dir; } catch (x) { $("add-error").textContent = x.message; }
  b.disabled = false;
});
$("d-add").querySelector("form").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("add-error").textContent = "";
  try {
    const r = await ($("new").checked ? call("createProject", { parent: $("dir").value, name: $("new-name").value }) : call("addProject", { dir: $("dir").value }));
    current = r.project;
    localStorage.setItem("project", current);
    $("d-add").close();
    await refresh();
    $("text").focus();
  } catch (x) { $("add-error").textContent = x.message; }
});
for (const b of document.querySelectorAll("[data-close]")) b.addEventListener("click", () => b.closest("dialog").close());

$("composer").addEventListener("submit", async (e) => {
  e.preventDefault();
  const text = $("text").value;
  if (!text.trim() || $("send").disabled) return;
  $("feed").scrollTop = $("feed").scrollHeight;
  if (await act($("send"), "ask", { text, files: message.fichiers() })) { $("text").value = ""; message.vider(); }
});
$("text").addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing && !e.defaultPrevented) { e.preventDefault(); $("composer").requestSubmit(); } });
$("mode").addEventListener("change", () => act(null, "mode", { mode: $("mode").value }));
$("pause").addEventListener("click", (e) => act(e.currentTarget, "pause", { paused: !view.paused }));
for (const id of ["tool", "model"]) $(id).addEventListener("change", () => act(null, "setTool", { tool: $("tool").value, model: $("model").value }));
etatDesOutils().then((s) => { status = s; tools(); }).catch(() => {});
