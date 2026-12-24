import { causes, history, type Ligne } from "./history.ts";
import { redact } from "./redact.ts";
import { apply, emptyState } from "./state.ts";
import { STATES } from "./texts.ts";
import type { EventRecord, State, Task } from "./types.ts";

function journal(events: readonly EventRecord[]): EventRecord[] {
  return events.map((e) => ({
    ...e, data: e.data ?? {}, actor: e.actor ?? { kind: "engine", name: "non disponible" },
  }));
}

function appliquer(s: State, e: EventRecord) {
  try {
    apply(s, e);
  } catch {
    // Un ancien format ou un type inconnu peut tout de même porter une transition valide.
    if (e.change) {
      try { apply(s, { ...e, type: "task.changed" }); } catch { /* Transition non reconnue. */ }
    }
  }
}

function chemins(e: EventRecord, s: State): string[] {
  const d = e.data;
  const action = s.actions[d.actionId];
  const liste: unknown = (() => {
    switch (e.type) {
      case "action.requested": case "action.answered": case "action.started":
      case "action.finished": case "action.reconciled":
        return [action?.request?.target];
      case "apply.started": case "result.committed": case "chat.message":
        return d.files;
      case "result.approved": case "apply.failed": case "apply.undone":
        return s.tasks[d.taskId]?.applied?.files;
      default:
        return [];
    }
  })();
  if (!Array.isArray(liste)) return [];
  return [...new Set(liste.flatMap((f) => {
    const chemin = typeof f === "string" ? f : f?.path;
    return typeof chemin === "string" && chemin ? [redact(chemin)] : [];
  }))];
}

export function rejouer(events: readonly EventRecord[], taskId?: string, avant?: number) {
  const source = journal(events);
  const s = emptyState();
  const etats = (taches: Task[]) => Object.fromEntries(taches.map((t) => [redact(t.id), redact(t.state)]));
  // Le filtre du Journal travaille sur les identifiants d'origine.
  const filtre = taskId?.includes("[masqué]") ? source.flatMap((e) => {
    if (e.type === "task.created") return [e.data.taskId];
    if (e.type === "plan.proposed" && Array.isArray(e.data.tasks)) return e.data.tasks.map((t) => t?.taskId);
    return [];
  }).find((id) => typeof id === "string" && redact(id) === taskId) : taskId;
  const page = history(source, { taskId: filtre || taskId, avant });
  const rows = new Map(page.rows.map((row) => [row.seq, row]));
  const etapes = [];
  for (const e of source) {
    appliquer(s, e);
    const row = rows.get(e.seq);
    if (!row) continue;
    etapes.push({
      seq: row.seq, date: row.date, auteur: row.auteur, titre: row.action, raison: row.raison,
      etats: etats(Object.values(s.tasks)), fichiers: chemins(e, s),
    });
  }
  return {
    etapes, nextBefore: page.nextBefore,
    taches: [...new Set(Object.keys(s.tasks).map(redact))], libelles: { ...STATES },
  };
}

export function causesReplay(events: readonly EventRecord[], seq: number) {
  const resultat = causes(journal(events), seq);
  if (!resultat) return null;
  const lien = (ligne: Ligne | null) => ligne && { seq: ligne.seq, auteur: ligne.auteur, titre: ligne.action };
  return {
    demande: resultat.demande,
    plan: lien(resultat.plan), decisionPlan: lien(resultat.decisionPlan),
    contrat: lien(resultat.contrat), acceptation: lien(resultat.acceptation),
    lancement: lien(resultat.lancement), demandeAction: lien(resultat.demandeAction), accord: lien(resultat.accord),
  };
}
