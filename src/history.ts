import { redact } from "./redact.ts";
import type { EventRecord } from "./types.ts";

type Famille = "demandes" | "plans" | "lancements" | "autorisations" | "changements" | "preuves" | "validations" | "erreurs";

export interface Filtres {
  taskId?: string;
  auteur?: string;
  famille?: Famille;
  du?: string;
  au?: string;
  texte?: string;
  avant?: number;
}

export interface Ligne {
  seq: number;
  date: string;
  auteur: string;
  type: string;
  action: string;
  famille: Famille;
  taches: string[];
  raison: string;
  detail: string;
}

type Donnees = EventRecord["data"];
type Description = [Famille, string, ((d: Donnees) => string)?];

const absent = "non disponible";
const id = (v: unknown) => typeof v === "string" && v ? v : undefined;
const champSecret = /^(password|passwd|mot de passe|secret|api[_-]?key|token|authorization)$/i;

function lire(v: unknown): string {
  if (typeof v === "string") return v || absent;
  if (v == null) return absent;
  if (typeof v === "boolean") return v ? "oui" : "non";
  return JSON.stringify(v, (cle, valeur) => {
    if (champSecret.test(cle)) return "[masqué]";
    return typeof valeur === "string" ? redact(valeur) : valeur;
  }) ?? absent;
}

const champ = (cle: string) => (d: Donnees) => lire(d[cle]);
const detail = (champs: Record<string, unknown>) =>
  Object.entries(champs).map(([nom, valeur]) => nom + " : " + lire(valeur)).join("\n");

const descriptions: Record<string, Description> = {
  "project.opened": ["changements", "Projet ouvert", champ("projectDir")],
  "project.relocated": ["changements", "Dossier du projet déplacé", (d) => detail({ Avant: d.from, Maintenant: d.projectDir })],
  "settings.mode": ["changements", "Mode modifié", (d) => lire(d.mode === "auto" ? "automatique" : d.mode === "manual" ? "manuel" : d.mode)],
  "settings.pause": ["changements", "Pause modifiée", (d) => d.paused === true ? "En pause" : d.paused === false ? "En activité" : absent],
  "settings.cap": ["changements", "Plafond modifié", (d) => detail({ Lancements: d.cap?.launches, "Temps de travail (ms)": d.cap?.workMs })],
  "chat.message": ["demandes", "Message utilisateur", champ("text")],
  "agent.message": ["demandes", "Réponse de l’agent", champ("text")],
  "agent.activity": ["lancements", "Activité de l’agent", champ("text")],
  "task.created": ["changements", "Tâche créée", champ("contract")],
  "plan.proposed": ["plans", "Plan proposé", (d) => detail({
    Plan: d.planId, Demande: d.request, Résumé: d.summary,
    "Choix des modèles": d.tasks?.flatMap((t: { taskId: string; contract?: { agent: unknown; reviewer?: unknown } }) =>
      t.contract ? [{ tâche: t.taskId, agent: t.contract.agent, vérificateur: t.contract.reviewer }] : []),
  })],
  "plan.edited": ["plans", "Plan modifié", (d) => detail({
    Plan: d.planId, Tâches: d.tasks?.map((task: { taskId: string; contract: unknown }) => ({
      tâche: task.taskId, contrat: task.contract,
    })), "Tâche retirée": d.removed,
  })],
  "atlas.report": ["plans", "Bilan d’Atlas", (d) => detail({
    Plan: d.planId, Bilan: d.text, Exécutions: d.runs, Complet: d.complete,
  })],
  "plan.decided": ["plans", "Décision sur le plan", (d) => detail({ Plan: d.planId, Décision: d.decision === "accepted" ? "accepté" : d.decision === "refused" ? "refusé" : d.decision })],
  "contract.proposed": ["changements", "Contrat proposé", champ("contract")],
  "contract.accepted": ["autorisations", "Contrat accepté", (d) => detail({
    Version: d.version, ...(d.handover ? { Passation: "acceptée" } : {}),
    "Nouvel essai": d.routingRole === "review" ? d.routingContract?.reviewer : d.routingContract?.agent,
  })],
  "task.changed": ["changements", "État de la tâche modifié", champ("detail")],
  "launch.refused": ["erreurs", "Lancement refusé", champ("code")],
  "run.starting": ["lancements", "Lancement engagé", (d) => detail({
    Agent: d.agent?.name, Outil: d.agent?.tool, Rôle: d.role === "work" ? "travail" : d.role === "review" ? "vérification" : d.role === "plan" ? "planification" : d.role === "reply" ? "réponse à un agent" : d.role,
    "Version du contrat": d.contractVersion || undefined, "Isolation vérifiée": d.protectionVerified, "Limite de la protection": d.protectionDetail,
    Modèle: d.agent?.model, Effort: d.agent?.effort, Choix: d.agent?.routingReason, Quota: d.quotaWarning,
    Motif: d.retry === true ? "Nouvel essai automatique" : undefined,
  })],
  "run.spawned": ["lancements", "Processus lancé", (d) => detail({ PID: d.pid })],
  "run.ended": ["lancements", "Exécution terminée", (d) => detail({
    Issue: d.outcome, "Temps de travail (ms)": d.workMs, "Durée minimale": d.workMsIsMinimum, Détail: d.detail,
  })],
  "run.session": ["lancements", "Session enregistrée"],
  "usage.reported": ["lancements", "Jetons déclarés", (d) => detail({
    Entrée: d.tokens?.input, Sortie: d.tokens?.output,
    "Lecture du cache": d.tokens?.cacheRead, "Écriture du cache": d.tokens?.cacheWrite,
  })],
  "quota.reported": ["lancements", "Quota déclaré", (d) => detail({ Outil: d.tool, Mesures: d.quota?.windows, Relevé: d.quota?.at, Alerte: d.warning })],
  "action.requested": ["autorisations", "Autorisation demandée", (d) => detail({
    Action: d.request?.kind, Cible: d.request?.target, Décision: d.verdict === "deny" ? "refusée" : d.verdict, Aperçu: d.request?.preview,
  })],
  "action.answered": ["autorisations", "Décision sur l’autorisation", (d) => detail({ Accord: d.allow })],
  "action.started": ["changements", "Action engagée", (d) => detail({ Action: d.actionId })],
  "action.finished": ["changements", "Action terminée", (d) => detail({ Réussite: d.ok, Détail: d.detail })],
  "action.reconciled": ["changements", "Résultat de l’action établi", (d) => detail({ État: d.status })],
  "evidence.added": ["preuves", "Preuve ajoutée", (d) => detail({
    Auteur: d.evidence?.by, Type: d.evidence?.kind === "review" ? "revue" : d.evidence?.kind === "check" ? "contrôle" : d.evidence?.kind,
    Résultat: d.evidence?.ok === null ? "non testé" : d.evidence?.ok, Détail: d.evidence?.detail, "Version du contrat": d.evidence?.contractVersion,
  })],
  "check.started": ["preuves", "Test lancé", (d) => detail({ Commande: d.label, "Version du contrat": d.contractVersion })],
  "check.isolation": ["preuves", "Isolation du test", (d) => detail({
    Commande: d.label, Protection: d.level, Raison: d.reason, Adresse: d.address,
  })],
  "check.ended": ["preuves", "Test terminé", (d) => detail({
    Commande: d.label, Résultat: d.ok === null ? "non testé" : d.ok ? "réussi" : "échoué", Code: d.code, "Durée (ms)": d.durationMs, Détail: d.detail, Sortie: d.output,
  })],
  "result.approved": ["validations", "Résultat validé"],
  "result.rejected": ["validations", "Résultat refusé"],
  "workspace.reset": ["changements", "Copie de travail réinitialisée", champ("detail")],
  "workspace.restored": ["changements", "Copie remise à un point de retour", (d) => detail({ Point: d.point })],
  "memory.proposed": ["demandes", "Souvenir proposé", (d) => detail({ Type: d.entry?.type, Texte: d.entry?.texte })],
  "memory.accepted": ["validations", "Souvenir accepté", (d) => detail({ Entrée: d.id })],
  "memory.refused": ["validations", "Souvenir refusé", (d) => detail({ Entrée: d.id })],
  "task.due": ["changements", "Date choisie", (d) => detail({ Date: d.date ?? "retirée" })],
  "cap.noticed": ["lancements", "Plafond du jour atteint", (d) => detail({ Avis: d.text })],
  "task.due_signalled": ["changements", "Date dépassée", (d) => detail({ Date: d.date })],
  "settings.exchanges": ["changements", "Plafond d’échanges modifié", (d) => detail({ "Réponses par tâche": d.perTask })],
  "task.note": ["demandes", "Message de X à un agent", champ("text")],
  "note.read": ["lancements", "Message de X reçu par l’agent"],
  "exchange.opened": ["demandes", "Échange ouvert entre agents", (d) => detail({ Type: d.kind === "debate" ? "débat" : "question", Avec: d.to, Message: d.text, ...(d.position ? { Proposition: d.position } : {}) })],
  "exchange.allowed": ["autorisations", "Échange autorisé"],
  "exchange.said": ["demandes", "Message entre agents", (d) => detail({ Message: d.text, ...(d.accord !== undefined ? { "D’accord": d.accord } : {}) })],
  "exchange.waiting": ["demandes", "Débat laissé à X", (d) => detail({ Motif: d.reason })],
  "exchange.held": ["demandes", "Échange en attente de l’accord de X"],
  "exchange.closed": ["demandes", "Échange terminé", (d) => detail({ Issue: d.outcome, ...(d.kept ? { "Avis retenu": d.kept } : {}), ...(d.text ? { Texte: d.text } : {}) })],
  "handover.accepted": ["validations", "Passation acceptée"],
  "handover.refused": ["validations", "Passation refusée"],
  "apply.started": ["changements", "Écriture dans le projet engagée", (d) => detail({ Fichiers: d.files?.map((f: { path: string }) => f.path) })],
  "apply.undone": ["validations", "Écriture annulée", champ("detail")],
  "result.committed": ["validations", "Commit local créé", (d) => detail({ Commit: d.commit, Branche: d.branch, Fichiers: d.files, Message: d.message })],
  "apply.failed": ["erreurs", "Écriture interrompue", champ("detail")],
  "engine.recovered": ["erreurs", "Reprise après interruption", champ("detail")],
};

function famille(e: EventRecord): Famille {
  if (
    (e.type === "run.ended" && ["failed", "protocol", "lost", "crash"].includes(e.data.outcome))
    || (e.type === "action.finished" && e.data.ok === false)
    || (e.type === "action.reconciled" && ["failed", "uncertain", "not_done"].includes(e.data.status))
  ) return "erreurs";
  return Object.hasOwn(descriptions, e.type) ? descriptions[e.type]![0] : "changements";
}

function ligne(e: EventRecord, taches: string[]): Ligne {
  const d = e.data;
  const description = Object.hasOwn(descriptions, e.type) ? descriptions[e.type] : undefined;
  const changement = e.change && detail({ État: e.change.to });
  const raisons = [id(d.reason), id(d.comment), id(e.change?.reason)].filter(Boolean);
  const type = description ? e.type : redact(e.type);
  return {
    seq: e.seq, date: redact(lire(e.time)), auteur: redact(lire(e.actor.name)), type,
    famille: famille(e), taches: taches.map((tache) => redact(tache)),
    action: description?.[1] ?? "Événement " + type,
    raison: raisons.length ? redact([...new Set(raisons)].join("\n")) : absent,
    detail: redact([description ? description[2]?.(d) : lire(d), changement].filter(Boolean).join("\n") || absent),
  };
}

function tachesDuPlan(e: EventRecord): string[] {
  return Array.isArray(e.data.tasks)
    ? e.data.tasks.flatMap((t) => id(t?.taskId) ? [t.taskId] : [])
    : [];
}

function liens(events: readonly EventRecord[]) {
  const plans = new Map<string, EventRecord>();
  const runs = new Map<string, EventRecord>();
  const actions = new Map<string, EventRecord>();
  for (const e of events) {
    const d = e.data;
    if (e.type === "plan.proposed" && id(d.planId)) plans.set(d.planId, e);
    if (e.type === "run.starting" && id(d.runId)) runs.set(d.runId, e);
    if (e.type === "action.requested" && id(d.actionId)) actions.set(d.actionId, e);
  }
  return { plans, runs, actions };
}

function contexte(e: EventRecord, index: ReturnType<typeof liens>) {
  const d = e.data;
  const demande = index.actions.get(d.actionId);
  const lancement = index.runs.get(d.runId ?? demande?.data.runId);
  const plan = index.plans.get(d.planId);
  return {
    demande: demande && demande.seq < e.seq ? demande : undefined,
    lancement: lancement && lancement.seq < e.seq ? lancement : undefined,
    plan: plan && plan.seq < e.seq ? plan : undefined,
  };
}

function taches(e: EventRecord, index: ReturnType<typeof liens>): string[] {
  const { demande, lancement, plan } = contexte(e, index);
  const liste = e.type === "plan.proposed" ? tachesDuPlan(e) : plan ? tachesDuPlan(plan) : [];
  for (const t of [e.data.taskId, e.change?.taskId, demande?.data.taskId, lancement?.data.taskId]) {
    if (id(t) && !liste.includes(t)) liste.push(t);
  }
  return liste;
}

const normaliser = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

export function history(events: readonly EventRecord[], filtres: Filtres = {}) {
  const index = liens(events);
  const rows: Ligne[] = [];
  const auteur = normaliser(filtres.auteur?.trim() ?? "");
  const recherche = normaliser(filtres.texte?.trim() ?? "");
  const du = filtres.du || "";
  const au = filtres.au?.length === 10 ? filtres.au + "T23:59:59.999Z" : filtres.au;
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    if (e.seq >= (filtres.avant ?? Infinity) || e.time < du || (au && e.time > au)) continue;
    if (filtres.famille && famille(e) !== filtres.famille) continue;
    if (auteur && normaliser(redact(e.actor.name)) !== auteur) continue;
    const ids = taches(e, index);
    if (filtres.taskId && !ids.includes(filtres.taskId)) continue;
    const row = ligne(e, ids);
    if (recherche && !normaliser([
      row.seq, row.date, row.auteur, row.action, row.type, row.famille, ...row.taches, row.raison, row.detail,
    ].join("\n")).includes(recherche)) continue;
    if (rows.length === 200) return { rows, nextBefore: rows.at(-1)!.seq };
    rows.push(row);
  }
  return { rows, nextBefore: null };
}

export function causes(events: readonly EventRecord[], seq: number) {
  const e = events.find((event) => event.seq === seq);
  if (!e) return null;
  const avant = events.slice(0, events.indexOf(e));
  const index = liens(avant);
  const { demande, lancement, plan } = contexte(e, index);
  const ids = taches(e, index);
  const taskId = ids.length === 1 ? ids[0] : undefined;
  const version = e.data.contractVersion ?? e.data.evidence?.contractVersion
    ?? (e.type === "contract.accepted" ? e.data.version : lancement?.data.contractVersion);
  const planTache = plan ?? (taskId ? [...index.plans.values()].find((p) => tachesDuPlan(p).includes(taskId)) : undefined);
  let decisionPlan: EventRecord | undefined;
  let numero = 0;
  let contrat: EventRecord | undefined;
  let acceptation: EventRecord | undefined;
  let accord: EventRecord | undefined;
  for (const precedent of avant) {
    const d = precedent.data;
    if (planTache && precedent.seq > planTache.seq && precedent.type === "plan.decided" && d.planId === planTache.data.planId) {
      decisionPlan = precedent;
    }
    if (taskId && ((precedent.type === "task.created" && d.taskId === taskId) || precedent === planTache)) {
      numero = 1;
      if (version === numero) contrat = precedent;
    }
    if (taskId && d.taskId === taskId) {
      if (precedent.type === "contract.proposed" && numero > 0 && ++numero === version) contrat = precedent;
      if (precedent.type === "contract.accepted" && d.version === version && typeof version === "number") acceptation = precedent;
    }
    if (demande && precedent.seq > demande.seq && precedent.type === "action.answered" && d.actionId === demande.data.actionId) {
      accord = d.allow === true ? precedent : undefined;
    }
  }
  const lien = (event: EventRecord | undefined) => event ? ligne(event, taches(event, index)) : null;
  const source = e.type === "plan.proposed" ? e : planTache;
  return {
    demande: redact(id(source?.data.request) ?? absent),
    plan: lien(planTache), decisionPlan: lien(decisionPlan),
    contrat: lien(contrat), acceptation: lien(acceptation),
    lancement: lien(lancement), demandeAction: lien(demande), accord: lien(accord),
  };
}

export function taskStory(events: readonly EventRecord[], taskId: string): Ligne[] {
  if (!taskId) return [];
  const index = liens(events);
  return events.flatMap((e) => {
    const ids = taches(e, index);
    return ids.includes(taskId) ? [ligne(e, ids)] : [];
  });
}

export function exportText(rows: readonly Ligne[]): string {
  return redact(rows.map((row) => [
    [row.date, "#" + row.seq, row.auteur, row.action, row.taches.join(", ") || absent].join(" | "),
    "Raison : " + row.raison,
    "Détail : " + row.detail,
  ].join("\r\n")).join("\r\n\r\n").replace(/(?<!\r)\n/g, "\r\n"));
}
