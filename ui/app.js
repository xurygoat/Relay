import { agir, destination, ecouter, etatDesOutils, voir } from "./pont.js";
import { planUi } from "./plan.js";
import { modelLabel, retryControls, routingNote } from "./choix-modele.js";
import { panneaux } from "./panneaux.js";
import { changesUi, pointsUi } from "./points.js";
import { commitUi } from "./commit.js";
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
/** Projet dessiné, et dernière tâche ouverte dans ce projet. */
let shown = "", openTask = "";

const call = (name, data = {}) => agir(name, { project: current, ...data });
const toastBox = $("toast");
let toastTimer;
/** Une fenêtre ouverte cache et rend inactif tout ce qui est dehors : le message se place dedans, puis en ressort. */
function toast(text) {
  // Deux fenêtres peuvent être ouvertes : celle du dessus est au centre de l'écran.
  const over = document.elementFromPoint(innerWidth / 2, innerHeight / 2)?.closest("dialog[open]");
  (over ?? [...document.querySelectorAll("dialog[open]")].at(-1) ?? document.body).append(toastBox);
  toastBox.textContent = text;
  toastBox.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toastBox.hidden = true; }, 8000);
}
document.addEventListener("close", (e) => { if (e.target.contains(toastBox)) document.body.append(toastBox); }, true);
/** Le projet que X a sous les yeux. Pendant un changement de projet, les cartes affichées sont encore celles de l'ancien. */
const affiche = () => view.project || current;
/**
 * Lance une action dans le projet affiché au moment du clic. Une fenêtre passe son propre « project », celui de son
 * ouverture : deux projets peuvent avoir chacun leur T1.
 * Bloque le bouton pendant ce temps, montre l'erreur.
 */
async function act(button, name, data, onError = toast) {
  const place = button && !button.closest("dialog") ? { key: button.dataset.key, box: button.closest("#asks, #tasks, #feed") } : null;
  if (button) button.disabled = true;
  try { return await call(name, { project: affiche(), ...data }); } catch (e) { onError(e.message); } finally { if (button?.isConnected) button.disabled = false; await refresh(); if (place) backTo(place.box, place.key); }
}
/**
 * Au clavier, le bouton utilisé peut disparaître avec sa carte. Le focus va alors sur la zone, jamais sur un autre
 * bouton : un second appui sur Entrée ne doit pas accepter la demande suivante.
 */
function backTo(box, key) {
  if (document.activeElement !== document.body || document.querySelector("dialog[open]")) return;
  const same = key && [...document.querySelectorAll("[data-key]")].find((n) => n.dataset.key === key && !n.disabled && n.checkVisibility());
  const zone = box?.childElementCount && box.checkVisibility() ? box : $("asks").childElementCount && $("asks").checkVisibility() ? $("asks") : $("feed");
  (same || zone).focus({ preventScroll: !same });
}
const button = (text, name, data, cls = "") => el("button", { type: "button", textContent: text, className: cls, "data-key": `${name}:${JSON.stringify(data)}`, on: (e) => act(e.currentTarget, name, data) });

// --- Rafraîchir -------------------------------------------------------------
let loading = null, again = false, rouvrir = false;
/** Projets dont le dossier ou le journal ne s'ouvre pas. */
const broken = new Set();
function refresh() {
  if (rouvrir) return;
  if (loading) again = true;
  else loading = reload().finally(() => { loading = null; });
  return loading;
}
async function reload() {
  try {
    do {
      again = false;
      const wanted = current;
      let j;
      try { j = await voir(wanted); } catch (e) {
        if (e.code === 409) { toast(e.message); broken.add(wanted); current = ""; again = wanted !== ""; continue; }
        throw e;
      }
      if (rouvrir) return;
      if (wanted !== current) { again = true; continue; }
      offline(false);
      view = j;
      if (!j.project && (current || j.projects.some((p) => !p.archived && !p.missing))) { const usable = j.projects.filter((p) => !p.archived && !p.missing && !broken.has(p.id)); current = (usable.find((p) => p.id === j.display?.last) ?? usable[0])?.id ?? ""; again = !!current; }
      draw();
    } while (again);
  } catch (e) { offline(true, e.code); }
}
function offline(v, code) {
  if (code === 401) {
    rouvrir = true;
    $("offline").textContent = "Rouvre Relay avec relay.cmd.";
  }
  $("offline").hidden = !v;
  for (const id of ["send", "add", "pause"]) $(id).disabled = v;
}

/** Le moteur retient où X en est dans le projet courant. Un échec ici ne gêne pas le travail. */
const retenir = (change = {}) => { if (current) call("saveDisplay", change).catch(() => {}); };
const ecrans = panneaux({ barre: $("tabs"), main: document.querySelector("main"), agir, erreur: toast, rafraichir: refresh, retenir });
const message = composer({ el, agir, erreur: toast, $ });
monterReglages(document.body, {
  lire: () => call("readPreferences"),
  enregistrer: async (valeur, projet) => { await agir("savePreferences", { valeur, projet }); await refresh(); },
});
void ecouter({
  message: (e) => {
    if (e.t === "terminal") return ecrans.message(e);
    if (e.t === "delta") {
      if (e.text) live[e.run] = (live[e.run] ?? "") + e.text;
      else delete live[e.run];
      if (e.project === view.project) drawLive();
    }
    if (e.t === "error") toast(e.text);
    if (e.t === "change" && (!e.project || e.project === current)) refresh();
  },
  ouvert: () => { refresh(); ecrans.reprendre(); },
  reprise: (runs) => { live = runs; drawLive(); },
  coupe: (code) => offline(true, code),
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
      broken.delete(p.id); current = p.id; localStorage.setItem("project", current); retenir(); drawn.feed = ""; refresh();
    } }),
    el("button", { type: "button", className: "link", textContent: "…", title: `Options de ${p.name}`, "aria-label": `Options de ${p.name}`, on: () => openProject(p) }))));
  const archived = v.projects.filter((p) => p.archived);
  put("archives", archived, () => archived.length ? [el("details", { "data-key": "archives" }, el("summary", { textContent: `Archives (${archived.length})` }),
    ...archived.map((p) => el("div", { className: "project" }, el("span", { className: "grow", textContent: p.name, title: p.dir }), el("button", { type: "button", className: "link", textContent: "Rétablir", on: (e) => act(e.currentTarget, "restoreProject", { project: p.id }) }))))] : []);
  message.actualiser(v);
  const here = v.projects.find((p) => p.id === current);
  $("project-name").textContent = here?.name ?? "";
  $("project-name").title = here?.dir ?? "";
  $("composer").hidden = $("mode-box").hidden = $("pause").hidden = $("chat-head").hidden = $("ask-atlas").hidden = !on;
  if (on) {
    $("mode").value = v.mode;
    $("pause").textContent = v.paused ? "Reprendre" : "Tout mettre en pause";
    // Toujours actif : « reprends », « stop » ou « mets le plafond à 50 lancements » marchent même quand Atlas ne peut pas répondre.
    $("send").disabled = false;
  }
  tools();
  const plans = v.plans ?? [], feedData = [current, v.feed, plans.map((p) => p.taskIds.map((id) => v.tasks.find((t) => t.id === id))), v.mode];
  const feed = $("feed"), low = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 80;
  if (put("feed", feedData, () => on ? feedNodes(v, plans) : [welcome()]) && low) feed.scrollTop = feed.scrollHeight;
  drawLive();
  if (!on) { message.vider(); for (const id of ["asks", "tasks", "team", "progress", "working"]) { $(id).replaceChildren(); drawn[id] = ""; } $("footer").textContent = ""; drawn.footer = ""; return; }
  side(v);
  // Ce qui attend X passe devant, dans la discussion.
  const toDecide = v.tasks.filter((t) => t.accepted && t.state === "awaiting_approval");
  const talks = v.tasks.filter((t) => t.exchange && ["allow", "x"].includes(t.exchange.next)), passes = v.tasks.filter((t) => t.handover);
  put("asks", [talks, passes, v.pending, v.tasks.filter((t) => t.state === "uncertain"), toDecide, v.card, v.paused], () => [...(v.card ? [intentCard(v.card)] : []), ...talks.map(talkCard), ...v.pending.map(askCard), ...passes.map(passCard), ...v.tasks.filter((t) => t.state === "uncertain").map(uncertainCard), ...toDecide.map(taskCard)]);
  // Une carte qui arrive réduit la discussion : garder les derniers messages visibles.
  if (low) feed.scrollTop = feed.scrollHeight;
  put("tasks", [v.exchangeCap, v.tasks, v.mode, v.paused], () => {
    const shown = v.tasks.filter((t) => t.accepted && !toDecide.includes(t)).reverse();
    return shown.length ? shown.map(taskCard) : [el("p", { className: "muted", textContent: toDecide.length ? "La seule tâche ouverte attend ta décision, dans la discussion." : "Les tâches apparaissent ici quand tu acceptes un plan." })];
  });
  footer(v);
  if (shown !== v.project) { memory = null; setTimeout(readMemory, 0); shown = v.project; openTask = v.display?.task ?? ""; markTask()?.scrollIntoView({ block: "nearest" }); } else markTask();
}
/** Marque la carte de la dernière tâche ouverte, et la renvoie. */
function markTask() {
  for (const c of document.querySelectorAll('.card[id^="tache-"]')) c.toggleAttribute("data-ouverte", c.id === `tache-${openTask}`);
  return document.querySelector(".card[data-ouverte]");
}
document.addEventListener("click", (e) => {
  const id = e.target.closest?.('.card[id^="tache-"]')?.id.slice(6);
  if (!id || id === openTask) return;
  openTask = id;
  markTask();
  retenir({ project: affiche(), task: id });
}, true);

function welcome() {
  return el("div", { className: "empty" }, el("h1", { textContent: "Ajoute un premier projet" }),
    el("p", { textContent: "Choisis le dossier d'un projet. Relay en fait une copie, un agent travaille dessus, puis tu décides ce qui revient dans ton dossier." }),
    el("button", { type: "button", className: "main-action", textContent: "Ajouter un projet", on: openAdd }));
}

const NAMES = { claude: "Claude Code", codex: "Codex", simulation: "Simulation" };
const KINDS = { plan: "Manager", work: "Réalisation", review: "Vérification" };
/** Initiale et couleur d'un membre de l'équipe. La couleur ne dit rien seule : le nom est toujours écrit. */
function face(v, who) {
  if (who === "X") return {};
  const roles = v.equipe?.roles ?? [], i = roles.findIndex((r) => r.name === who), r = roles[i];
  const color = r?.kind === "plan" ? "plan" : r?.kind === "review" ? "review" : r && i > 2 ? "other" : "work";
  return { "data-i": [...String(who)][0]?.toUpperCase() ?? "?", "data-c": color };
}
/** Équipe, avancement du plan et agents au travail. Rien que des faits du moteur. */
function side(v) {
  const roles = v.equipe?.roles ?? [], busy = new Set((v.runs ?? []).map((r) => r.name));
  put("team", [roles, [...busy]], () => roles.map((r) => el("li", { ...face(v, r.name), title: r.mission },
    el("b", { textContent: r.name }), el("span", { textContent: `${KINDS[r.kind] ?? r.kind}${busy.has(r.name) ? " · au travail" : ""}` }))));
  const all = v.tasks.filter((t) => t.accepted && t.state !== "cancelled"), done = all.filter((t) => t.state === "validated").length;
  put("progress", [done, all.length], () => all.length ? [
    el("p", {}, el("b", { textContent: `${done} sur ${all.length}` }), ` ${all.length > 1 ? "tâches validées" : "tâche validée"}`),
    el("progress", { max: all.length, value: done, "aria-label": "Tâches validées" }),
    el("button", { type: "button", className: "link", textContent: "Voir le suivi et les dates", "data-key": "follow", on: () => ecrans.montrer("suivi", true) }),
  ] : [el("p", { className: "muted", textContent: "Aucun plan accepté pour l'instant." })]);
  const working = v.tasks.filter((t) => t.active);
  put("working", working.map((t) => [t.id, t.active.name, t.active.role]), () => working.length ? [
    el("h2", { textContent: `Au travail · ${working.length}` }),
    el("ul", {}, ...working.map((t) => el("li", { textContent: `${t.active.name} · ${t.active.role === "review" ? "vérifie" : "réalise"} ${t.id}` }))),
  ] : []);
}
const openDiff = changesUi({ el, act, $, pre, projet: affiche });
const openPoints = pointsUi({ el, act, $, projet: affiche });
const openCommit = commitUi({ el, act, $, toast, projet: affiche });
const { planCard } = planUi({ el, button, act, call, $, names: NAMES, projet: affiche });
function tools() {
  const s = view.settings;
  if (!s) return;
  put("tool", s.tools, () => s.tools.map((t) => el("option", { value: t, textContent: NAMES[t] ?? t })));
  put("model", s.models, () => s.models.map((m) => el("option", { value: m, textContent: m === "auto" ? modelLabel(m) : m[0].toUpperCase() + m.slice(1) })));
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
    if (f.kind === "user" || f.kind === "agent") out.push(el("div", { className: `msg ${f.kind}`, ...face(v, f.who) }, el("b", { textContent: `${f.who === "X" ? "Toi" : f.who}${f.to ? ` à ${f.to}` : ""}  ${time(f.time)}` }), f.text, f.files && el("p", { className: "muted", textContent: `Fichiers joints : ${f.files.join(", ")}` })));
    else if (f.kind === "talk") out.push(el("div", { className: "msg talk", ...face(v, f.who) }, el("b", { textContent: `${f.who} à ${f.to}  ${time(f.time)}${f.debate ? "  Débat" : ""}` }), f.accord !== undefined && el("span", { className: f.accord ? "yes" : "no", textContent: f.accord ? "D'accord. " : "Pas d'accord. " }), f.text));
    else if (f.kind === "talk-end") out.push(el("p", { className: "note talk", textContent: f.text }));
    else if (f.kind === "plan") out.push(planCard(f, v, plans.some((p) => p.id === f.plan)));
    else out.push(el("p", { className: f.kind, textContent: f.text }));
  }
  return out;
}
function drawLive() {
  document.querySelectorAll(".live").forEach((n) => n.remove());
  if (!view.project) return;
  const feed = $("feed"), low = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 120;
  for (const r of view.runs ?? []) if (live[r.id]?.trim()) feed.append(el("div", { className: "msg live", "aria-hidden": "true", ...face(view, r.name) }, el("b", { textContent: r.name }), live[r.id]));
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
/** Un échange attend X : autoriser le collègue, ou trancher un débat. */
function talkCard(t) {
  const x = t.exchange, id = { exchange: x.id };
  const debate = x.kind === "debate", mine = el("button", { type: "button", textContent: x.next === "allow" ? "Répondre moi-même" : "Donner une autre réponse", "data-key": "talk" + x.id, on: () => openTalk(t) });
  if (x.next === "allow") return el("div", { className: "card" }, el("h3", { textContent: debate ? `${x.from} veut débattre avec ${x.to}` : `${x.from} a une question pour ${x.to}` }),
    el("p", { textContent: x.text }), x.position && el("p", { textContent: x.position }),
    el("p", { className: "muted", textContent: `${t.id}. ${debate ? "Trois lancements au plus." : "Un lancement."} Réponses déjà utilisées : ${t.talks} sur ${view.exchangeCap}.` }),
    el("div", { className: "row" }, button(`Laisser ${x.to} répondre`, "exchangeAllow", id, "main-action"), mine, button("Continuer sans réponse", "exchangeStop", id)));
  const last = (who) => x.turns.filter((y) => y.by === who).at(-1)?.text;
  const side = (who, text, winner) => el("div", { className: "side" }, el("b", { textContent: who }), el("p", { textContent: text ?? "" }), button(`Suivre ${who}`, "exchangeAnswer", { ...id, winner }));
  return el("div", { className: "card" }, el("h3", { textContent: `À toi de trancher : ${x.text}` }), el("p", { className: "muted", textContent: `${t.id}. ${x.reason}.` }),
    el("div", { className: "sides" }, side(x.from, last(x.from) ?? x.position, "opener"), side(x.to, last(x.to), "colleague")),
    el("div", { className: "row" }, mine, button("Couper l'échange", "exchangeStop", id)));
}
/** Même fenêtre que « Demander une correction » après les changements. */
function openReject(t) {
  Object.assign($("d-reject").dataset, { project: affiche(), task: t.id });
  $("comment").value = "";
  $("d-reject").showModal();
}
/** Répondre dans un échange, ou écrire à l'agent d'une tâche. */
function openTalk(t, write = false) {
  const box = $("d-talk").dataset;
  // La destination est celle affichée : un autre projet ou un autre agent ne reçoit jamais ce texte.
  box.to = JSON.stringify(destination(view.project, t, write));
  $("talk-title").textContent = write ? `Écrire à ${t.tell.name}` : `Répondre à ${t.exchange.from}`;
  $("talk-about").textContent = write ? (t.active ? "Il reçoit ton message pendant son travail." : "Il recevra ton message au prochain lancement.") : t.exchange.text;
  $("d-talk").querySelector("button.main-action").textContent = write ? "Envoyer" : "Répondre";
  $("talk-text").value = $("talk-error").textContent = "";
  $("d-talk").showModal();
}
$("d-talk").querySelector("form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const { action, donnees } = JSON.parse($("d-talk").dataset.to);
  if (await act(e.submitter, action, { ...donnees, text: $("talk-text").value }, (m) => { $("talk-error").textContent = m; })) $("d-talk").close();
});
/** Un agent propose de passer la main. Le contrat reste le même. */
function passCard(t) {
  const h = t.handover, id = { task: t.id, handover: h.id };
  return el("div", { className: "card" }, el("h3", { textContent: `${h.from} propose de confier ${t.id} à ${h.to}` }), el("p", { className: "intent", textContent: h.text }),
    el("p", { className: "muted", textContent: "Le périmètre et les droits ne changent pas." }),
    h.agent && routingNote(el, h.agent, NAMES),
    !view.paused && el("div", { className: "row" }, button(`Confier à ${h.to}`, "handoverAccept", { ...id, token: h.token }, "main-action"), button(`Garder ${h.from}`, "handoverRefuse", id)));
}
/** Action proposée par Atlas : le texte vient du moteur, et rien n'est fait avant le clic. */
function intentCard(c) {
  const [title, ...lines] = c.text.split("\n");
  return el("div", { className: "card" }, el("h3", { textContent: `${c.by} propose : ${title}` }), el("p", { className: "intent", textContent: lines.join("\n") }),
    el("div", { className: "row" }, el("button", { type: "button", className: "main-action", textContent: "Confirmer", on: async (e) => {
      const project = affiche(), done = await act(e.currentTarget, "confirmCard", { project, card: c.id });
      if (affiche() !== project) return;
      const t = view.tasks?.find((x) => x.id === c.task);
      if (done && c.name === "diff" && t) await openDiff(t);
      if (done?.onglet) ecrans.montrer(done.onglet, true);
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
  const b = [], id = { task: t.id }, idle = !view.paused, x = t.exchange;
  const talking = t.active && x && ["colleague", "arbiter"].includes(x.next);
  const go = (text, cls = "main-action") => idle && b.push(button(text, "launch", id, cls));
  if (talking) b.push(el("button", { type: "button", "data-key": "talk" + x.id, textContent: "Répondre moi-même", on: () => openTalk(t) }), button("Couper l'échange", "exchangeStop", { exchange: x.id }));
  if (t.active) b.push(button("Arrêter", "stop", id));
  else if (t.checking) b.push(button("Arrêter les tests", "stopChecks", id));
  else if (t.checks.length) {
    if (t.state === "failed") go("Faire corriger");
    if (idle) b.push(button(t.state === "failed" ? "Relancer les tests" : "Lancer les tests", "runChecks", id, t.state === "failed" ? "" : "main-action"));
    if (idle) for (const c of t.checksWithoutIsolation) b.push(el("button", {
      type: "button", "data-key": `sans-isolation:${t.id}:${c.checkId}`, textContent: `Relancer sans isolation : ${c.label}`,
      // L'avertissement de la carte peut être hors de l'écran : il est redit ici.
      on: (e) => { if (confirm(`Lancer « ${c.label} » sans isolation ?\n\nLe code écrit par l'agent aura tous tes droits sur ce PC : il pourra lire, modifier ou envoyer tes fichiers.`)) void act(e.currentTarget, "runCheckWithoutIsolation", { ...id, checkId: c.checkId }); },
    }));
    b.push(button("Continuer sans ces tests", "skipChecks", id));
    if (t.toReview) go("Faire vérifier", "");
  }
  else if (t.state === "ready" && !t.waitsFor.length) go("Lancer");
  else if (["paused", "interrupted", "failed"].includes(t.state)) { go("Reprendre"); b.push(button("Recommencer à zéro", "restart", id)); }
  else if (t.state === "blocked") b.push(button("Recommencer à zéro", "restart", id));
  else if (t.state === "to_verify") { if (t.toReview) go("Faire vérifier"); else b.push(button("Vérifier à nouveau", "verify", id)); }
  else if (t.state === "awaiting_approval") b.push(el("button", { type: "button", className: "main-action", "data-key": "see" + t.id, textContent: "Voir et décider", on: () => openDiff(t) }),
    el("button", { type: "button", className: "refuse", "data-key": "no" + t.id, textContent: "Refuser", title: "Refuser et dire à l'agent quoi corriger", on: () => openReject(t) }));
  // Avant de lancer un test ou de reprendre, X peut lire ce que l'agent a déjà changé dans sa copie.
  if (t.worked && !t.active && ["to_verify", "paused", "interrupted", "failed", "blocked", "uncertain"].includes(t.state) || t.state === "validated" && t.written) b.push(el("button", { type: "button", "data-key": "see" + t.id, textContent: "Voir les changements", on: () => openDiff(t) }));
  if (t.canCommit) b.push(el("button", { type: "button", "data-key": "commit" + t.id, textContent: "Enregistrer dans Git", on: () => openCommit(t) }));
  if (t.canUndo) b.push(button("Annuler ces changements", "undo", id));
  if (!t.active && !t.checking && ["ready", "paused", "interrupted", "failed", "blocked", "to_verify", "awaiting_approval"].includes(t.state)) b.push(button("Abandonner", "cancel", id, "refuse"));
  if (t.tell) b.push(el("button", { type: "button", "data-key": "tell" + t.id, textContent: `Écrire à ${t.tell.name}`, on: () => openTalk(t, true) }));
  if (t.points && !t.checking) b.push(el("button", { type: "button", "data-key": "points" + t.id, textContent: "Points de retour", on: () => openPoints(t) }));
  return el("div", { className: "card", id: `tache-${t.id}`, tabIndex: -1, "data-state": t.active || t.checking ? "running" : t.state }, el("h3", { textContent: `${t.id}. ${t.objective}` }),
    el("p", { className: `state ${TONE[t.state] ?? ""}`, textContent: talking ? (x.next === "arbiter" ? `Atlas départage ${x.from} et ${x.to}` : `${x.from} attend la réponse de ${x.to}`) : t.active && x && x.next !== "opener" ? `${x.from} attend ta réponse` : t.active ? `${t.active.name} ${t.active.role === "review" ? "vérifie" : "travaille"}` : t.checking ? "Relay lance les tests" : t.state === "ready" && t.waitsFor.length ? `Attend ${t.waitsFor.join(", ")}` : t.label[0].toUpperCase() + t.label.slice(1) }),
    !t.active && !["ready", "validated"].includes(t.state) && el("p", { className: "muted", textContent: t.reason }),
    t.checks.length > 0 && !t.active && el("div", {}, el("p", {}, `Tests à lancer sur ton PC : `, el("code", { textContent: t.checks.join(", ") })),
      !t.checking && el("p", { className: "alert", textContent: "Relay essaie d'abord d'isoler ces tests. Sans isolation prouvée, si tu les lances, leur code pourrait toucher au reste de ton PC. Ils tournent dans une copie jetable." }),
      t.checkIsolation && el("p", { className: "muted", textContent: `Dernier essai, ${t.checkIsolation.label} : ${t.checkIsolation.level}. ${t.checkIsolation.reason}` })),
    t.protection && !["validated", "cancelled"].includes(t.state) && el("p", { className: "muted", title: t.protection.detail, textContent: t.protection.ok ? "Protection : isolé, vérifié" : "Protection : standard, partielle" }),
    t.talks > 0 && el("p", { className: "muted", textContent: `Réponses entre agents : ${t.talks} sur ${view.exchangeCap}` }),
    t.commit && el("p", { className: "muted", textContent: `Enregistrée dans Git, commit ${t.commit}.` }),
    t.halfWritten && el("p", { className: "alert", textContent: "L'écriture dans ton projet a été coupée. Ouvre les changements et approuve encore pour la terminer." }),
    t.outside.length > 0 && !t.active && el("div", {}, el("p", { className: "alert", textContent: `L'agent voulait aussi modifier : ${t.outside.join(", ")}` }), button("Autoriser et relancer", "widen", id)),
    retryControls(el, button, t, NAMES, view.paused),
    b.length > 0 && el("div", { className: "row" }, ...b));
}

let memory = null;
const EDITING = JSON.stringify("édition");
const size = (octets) => octets == null ? "inconnue" : octets >= 1024 ** 3 ? `${(octets / 1024 ** 3).toLocaleString("fr", { maximumFractionDigits: 1 })} Go` : `${Math.round(octets / 1024 ** 2)} Mo`;
/** Relevé toutes les 30 s, et seulement quand la fenêtre est visible. */
async function readMemory() {
  if (!view.project || document.hidden) return;
  const project = view.project;
  try {
    const m = await agir("measures", { project });
    memory = m?.computer ? { at: m.computer.at, relay: m.computer.relay?.memoryBytes, agents: m.computer.agents?.memoryBytes, pc: m.computer.pc?.memoryBytes, total: m.computer.pc?.totalMemoryBytes } : null;
  } catch { memory = null; }
  if (view.project === project) footer(view);
}
if (typeof setInterval === "function") setInterval(readMemory, 30_000);
function footer(v) {
  // Un relevé de mémoire ne doit pas effacer les nombres que X est en train d'écrire.
  if (drawn.footer === EDITING && v.project === shown) return;
  const q = Object.entries(v.quotas).flatMap(([tool, x]) => x.windows.map((w) => ({ label: `${NAMES[tool] ?? tool} ${w.name}`, used: w.usedPercent,
    title: `Relevé à ${time(x.at)}, remise à zéro ${new Date(w.resetsAt).toLocaleString("fr", { weekday: "short", hour: "2-digit", minute: "2-digit" })}` })));
  const usage = [`Aujourd'hui : ${v.usage.launches} lancements sur ${v.cap.launches}, dont ${v.usage.atlasLaunches} pour Atlas`,
    `Travail des agents : ${v.usage.workMsIsMinimum ? "au moins " : ""}${Math.ceil(v.usage.workMs / 60000)} min sur ${Math.round(v.cap.workMs / 60000)}`];
  const ram = memory ? `RAM : Relay ${size(memory.relay)} · agents ${size(memory.agents)} · PC ${size(memory.pc)} sur ${size(memory.total)}` : "RAM : non mesurée";
  put("footer", [usage, q, ram], () => [
    ...(q.length ? q.map((w) => el("span", { className: "quota", title: w.title }, `${w.label} : ${w.used == null ? "inconnu" : `${w.used} % utilisés`}`,
      w.used != null && el("progress", { max: 100, value: w.used, "aria-hidden": "true" }))) : [el("span", { textContent: "Quotas : non disponibles avant le premier lancement" })]),
    el("span", { textContent: usage[0] }),
    el("span", { className: "plafond" }, usage[1], el("button", { type: "button", className: "link", textContent: "Changer le plafond", on: changeCap })),
    el("span", { className: "ram", textContent: ram, title: memory ? `Relevé à ${time(memory.at)}` : "Disponible sous Windows" }),
  ]);
}
function changeCap() {
  const project = affiche(), box = $("footer"), n = el("input", { type: "number", min: 0, value: view.cap.launches, "aria-label": "Lancements par jour" }), m = el("input", { type: "number", min: 0, value: Math.round(view.cap.workMs / 60000), "aria-label": "Minutes par jour" }), k = el("input", { type: "number", min: 0, value: view.exchangeCap, "aria-label": "Réponses entre agents par tâche" });
  drawn.footer = "";
  const save = el("button", { type: "button", textContent: "Enregistrer", on: async () => { await act(null, "cap", { project, launches: n.value, minutes: m.value }); await act(null, "exchangeCap", { project, perTask: k.value }); drawn.footer = ""; refresh(); } });
  box.replaceChildren(n, "lancements par jour", m, "minutes par jour", k, "réponses entre agents par tâche", save);
  drawn.footer = EDITING;
  n.focus();
}

// --- Fenêtres ---------------------------------------------------------------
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
    retenir();
    $("d-add").close();
    await refresh();
    $("text").focus();
  } catch (x) { $("add-error").textContent = x.message; }
});
// Une fenêtre fermée rend le focus au bouton qui l'a ouverte, s'il existe encore.
for (const d of document.querySelectorAll("dialog")) d.addEventListener("close", () => setTimeout(() => backTo()));
for (const b of document.querySelectorAll("[data-close]")) b.addEventListener("click", () => b.closest("dialog").close());

function askAtlas() {
  if (!view.project || document.querySelector("dialog[open]")) return;
  ecrans.montrer("discussion");
  $("text").focus();
}
$("ask-atlas").addEventListener("click", askAtlas);
document.addEventListener("keydown", (e) => { if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k" && !e.target.closest?.("#p-terminal")) { e.preventDefault(); askAtlas(); } });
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
