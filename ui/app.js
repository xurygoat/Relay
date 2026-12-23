import { agir, ecouter, etatDesOutils, voir } from "./pont.js";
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
async function act(button, name, data) {
  if (button) button.disabled = true;
  try { return await call(name, data); } catch (e) { toast(e.message); } finally { if (button?.isConnected) button.disabled = false; await refresh(); }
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
      if (!j.project && (current || j.projects.length)) { current = j.projects.find((p) => !broken.has(p.id))?.id ?? ""; again = !!current; }
      draw();
    } while (again);
  } catch { offline(true); } finally { loading = false; }
}
function offline(v) { $("offline").hidden = !v; for (const id of ["send", "add", "pause"]) $(id).disabled = v; }

ecouter({
  message: (e) => {
    if (e.t === "delta" && e.project === current) { live[e.run] = (live[e.run] ?? "") + e.text; drawLive(); }
    if (e.t === "error") toast(e.text);
    if (e.t === "change" && (!e.project || e.project === current)) refresh();
  },
  ouvert: refresh,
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
  put("projects", [v.projects, current], () => v.projects.map((p) => el("div", { className: "project" },
    el("button", { type: "button", textContent: p.name, title: p.dir, "aria-current": String(p.id === current), on: () => { broken.delete(p.id); current = p.id; localStorage.setItem("project", current); live = {}; drawn.feed = ""; refresh(); } }),
    el("button", { type: "button", className: "link", textContent: "×", title: `Retirer ${p.name} de la liste (rien n'est supprimé)`, "aria-label": `Retirer ${p.name} de la liste`, on: (e) => act(e.currentTarget, "removeProject", { project: p.id }) }))));
  $("project-name").textContent = v.projects.find((p) => p.id === current)?.dir ?? "";
  $("composer").hidden = $("mode-box").hidden = $("pause").hidden = !on;
  if (on) {
    $("mode").value = v.mode;
    $("pause").textContent = v.paused ? "Reprendre" : "Tout mettre en pause";
    $("send").textContent = v.atlas ? "Atlas répond" : "Envoyer";
    $("send").disabled = !!v.atlas || v.paused;
  }
  tools();
  const plans = v.plans ?? [], feedData = [current, v.feed, plans.map((p) => p.id), v.mode];
  const feed = $("feed"), low = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 80;
  const running = new Set((v.runs ?? []).map((r) => r.id));
  for (const k of Object.keys(live)) if (!running.has(k)) delete live[k];
  // Un message complet remplace son texte en direct.
  const last = v.feed?.findLast((f) => f.kind === "agent")?.seq;
  if (last !== drawn.last) { drawn.last = last; live = {}; }
  if (put("feed", feedData, () => on ? feedNodes(v, plans) : [welcome()]) && low) feed.scrollTop = feed.scrollHeight;
  drawLive();
  if (!on) { for (const id of ["asks", "tasks"]) { $(id).replaceChildren(); drawn[id] = ""; } $("footer").textContent = ""; return; }
  put("asks", [v.pending, v.tasks.filter((t) => t.state === "uncertain")], () => [...v.pending.map(askCard), ...v.tasks.filter((t) => t.state === "uncertain").map(uncertainCard)]);
  put("tasks", [v.tasks, v.mode, v.paused], () => {
    const shown = v.tasks.filter((t) => t.accepted).reverse();
    return shown.length ? shown.map(taskCard) : [el("p", { className: "muted", textContent: "Les tâches apparaissent ici quand tu acceptes un plan." })];
  });
  footer(v);
}

function welcome() {
  return el("div", { className: "empty" }, el("h1", { textContent: "Ajoute un premier projet" }),
    el("p", { textContent: "Choisis le dossier d'un projet. Relay en fait une copie, un agent travaille dessus, puis tu décides ce qui revient dans ton dossier." }),
    el("button", { type: "button", className: "main-action", textContent: "Ajouter un projet", on: openAdd }));
}

const NAMES = { claude: "Claude Code", simulation: "Simulation" };
function tools() {
  const s = view.settings;
  if (!s) return;
  put("tool", s.tools, () => s.tools.map((t) => el("option", { value: t, textContent: NAMES[t] ?? t })));
  put("model", s.models, () => s.models.map((m) => el("option", { value: m, textContent: m[0].toUpperCase() + m.slice(1) })));
  $("tool").value = s.tool; $("model").value = s.model; $("model").hidden = s.tool !== "claude";
  $("tool-note").textContent = s.tool === "simulation"
    ? "Aucun quota utilisé. Aucun vrai travail." + (status.claude === "absent" ? " Claude Code n'a pas été trouvé sur ce PC." : "")
    : status.claude === false ? "Claude Code n'est pas connecté. Ouvre un terminal, tape claude et connecte-toi, puis rouvre Relay."
    : "Utilise ton quota Claude. L'agent peut lire et modifier la copie, mais pas lancer de commande.";
}

const time = (t) => new Date(t).toLocaleTimeString("fr", { hour: "2-digit", minute: "2-digit" });
function feedNodes(v, plans) {
  const out = [];
  if (!v.feed.length) out.push(el("div", { className: "empty" }, el("h1", { textContent: "Que veux-tu changer ?" }), el("p", { textContent: "Écris ta demande en bas. Atlas lit le projet et te propose un plan. Rien n'est modifié avant ton accord." })));
  for (const f of v.feed) {
    if (f.kind === "user" || f.kind === "agent") out.push(el("div", { className: `msg ${f.kind}` }, el("b", { textContent: `${f.who === "X" ? "Toi" : f.who}  ${time(f.time)}` }), f.text));
    else if (f.kind === "plan") out.push(planCard(f, v, plans.some((p) => p.id === f.plan)));
    else out.push(el("p", { className: f.kind, textContent: f.text }));
  }
  return out;
}
function planCard(f, v, open) {
  const tasks = f.tasks.map((id) => v.tasks.find((t) => t.id === id));
  return el("div", { className: "card" }, el("h3", { textContent: "Plan proposé" }), el("p", { textContent: f.text }),
    ...tasks.map((t) => el("div", {}, el("p", {}, el("b", { textContent: `${t.id}. ${t.objective}` })),
      el("p", { className: "muted" }, "Peut modifier : ", el("code", { textContent: t.scope.map((s) => (s === "." ? "tout le projet" : s)).join(", ") })),
      el("ul", {}, ...t.criteria.map((c) => el("li", { textContent: c }))),
      el("p", { className: "muted", textContent: [`${t.agent.name} travaille avec ${NAMES[t.agent.tool]}${t.agent.model ? ` (${t.agent.model})` : ""}.`, t.reviewer && `${t.reviewer.name} vérifie.`, t.dependencies.length && `Commence après ${t.dependencies.join(", ")}.`].filter(Boolean).join(" ") }))),
    open ? el("div", { className: "row" }, button("Accepter et lancer", "acceptPlan", { plan: f.plan }, "main-action"), button("Refuser", "refusePlan", { plan: f.plan }, "refuse"), el("span", { className: "muted", textContent: "Pour le changer, écris à Atlas." }))
      : el("p", { className: "muted", textContent: f.decided === "accepted" ? "Accepté" : "Refusé ou remplacé" }));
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
  else if (t.state === "ready" && !t.waitsFor.length) go("Lancer");
  else if (["paused", "interrupted", "failed"].includes(t.state)) { go("Reprendre"); b.push(button("Recommencer à zéro", "restart", id)); }
  else if (t.state === "blocked") b.push(button("Recommencer à zéro", "restart", id));
  else if (t.state === "to_verify") { if (t.risky && !t.review) go("Faire vérifier"); else b.push(button("Vérifier à nouveau", "verify", id)); }
  else if (t.state === "awaiting_approval") b.push(el("button", { type: "button", className: "main-action", "data-key": "see" + t.id, textContent: "Voir et décider", on: () => openDiff(t) }));
  if (["validated"].includes(t.state) && t.written) b.push(el("button", { type: "button", "data-key": "see" + t.id, textContent: "Voir les changements", on: () => openDiff(t) }));
  if (t.canUndo) b.push(button("Annuler ces changements", "undo", id));
  if (!t.active && ["ready", "paused", "interrupted", "failed", "blocked", "to_verify"].includes(t.state)) b.push(button("Abandonner", "cancel", id, "refuse"));
  return el("div", { className: "card" }, el("h3", { textContent: `${t.id}. ${t.objective}` }),
    el("p", { className: `state ${TONE[t.state] ?? ""}`, textContent: t.active ? `${t.active.name} ${t.active.role === "review" ? "vérifie" : "travaille"}` : t.state === "ready" && t.waitsFor.length ? `Attend ${t.waitsFor.join(", ")}` : t.label[0].toUpperCase() + t.label.slice(1) }),
    !t.active && !["ready", "validated"].includes(t.state) && el("p", { className: "muted", textContent: t.reason }),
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
    ...(t.state === "awaiting_approval" && t.notTested.length ? [el("p", { className: "alert", textContent: "Non testé par Relay, à vérifier par toi :" }), el("ul", {}, ...t.notTested.map((x) => el("li", { textContent: x })))] : []),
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
function openAdd() { $("dir").value = ""; $("add-error").textContent = ""; $("d-add").showModal(); }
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
    const r = await call("addProject", { dir: $("dir").value });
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
  if (await act($("send"), "ask", { text })) $("text").value = "";
});
$("text").addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); $("composer").requestSubmit(); } });
$("mode").addEventListener("change", () => act(null, "mode", { mode: $("mode").value }));
$("pause").addEventListener("click", (e) => act(e.currentTarget, "pause", { paused: !view.paused }));
for (const id of ["tool", "model"]) $(id).addEventListener("change", () => act(null, "setTool", { tool: $("tool").value, model: $("model").value }));
etatDesOutils().then((s) => { status = s; tools(); }).catch(() => {});
