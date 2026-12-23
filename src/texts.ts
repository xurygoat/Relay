// Tous les textes montrés à l'utilisateur sont ici, pour pouvoir ajouter d'autres langues.
import type { TaskState } from "./types.ts";

export const STATES: Record<TaskState, string> = {
  draft: "brouillon", ready: "prête", running: "en cours", to_verify: "à vérifier",
  awaiting_approval: "en attente de validation", validated: "validée", blocked: "bloquée",
  paused: "en pause", interrupted: "interrompue", uncertain: "incertaine",
  failed: "échouée", cancelled: "annulée",
};

export const TEXTS = {
  // Permissions
  read_ok: "Lecture dans la copie de travail",
  in_contract: "Prévu par le contrat",
  manual_mode: "Dans la copie de travail, pas encore dans ton projet",
  outside: "La cible est hors de la copie de travail",
  secret: "La cible ressemble à un secret",
  always_ask: "Cette action demande toujours ton accord",
  out_of_scope: "Hors du périmètre du contrat : il faut une nouvelle version acceptée",
  no_right: "Ce droit n'est pas dans le contrat",
  self_rights: "Un agent ne peut pas changer ses propres droits",
  review_read_only: "Un vérificateur peut seulement lire",
  bad_path: "Chemin invalide",
  unverified_protection: "Protection partielle : ce programme pourrait toucher au reste de l'ordinateur",
  passed_on: "L'agent a proposé de passer la main : il ne peut plus rien changer",
  talk_open: "Une modification attend encore une réponse. Attends-la avant de passer la main.",
  stopping: "Arrêt demandé : aucune nouvelle action",
  refused_by_user: "Refusé par X",
  accepted_by_user: "Accepté par X",
  // Lancement
  user_only: "Seul X peut faire cela",
  unknown_task: "Tâche inconnue",
  unknown_action: "Cette demande n'attend pas de réponse",
  incomplete: "Contrat incomplet",
  not_accepted: "La dernière version du contrat n'est pas acceptée",
  bad_state: "Impossible dans cet état",
  already_running: "Un agent travaille déjà sur cette tâche",
  deps: "Une dépendance n'est pas validée",
  overlap: "Une autre tâche commencée touche aux mêmes fichiers : termine-la ou annule-la d'abord",
  engine_paused: "Relay est en pause",
  manual_launch: "En mode manuel, tu acceptes chaque lancement",
  cap: "Plafond local atteint : aucun nouveau lancement",
  team_rights: "Les droits du rôle ont changé",
  no_adapter: "Outil inconnu",
  checking: "Les tests du projet tournent : attends la fin ou arrête-les",
  protection: "La protection demandée n'a pas pu être vérifiée",
  program_alive: "Le programme de l'agent semble encore actif",
  stale: "Les fichiers ont changé depuis la vérification : la preuve est obsolète",
  cycle: "Les dépendances tournent en rond",
  // Échanges entre agents
  note_late: "Ton message est arrivé trop tard : reprends la tâche pour qu'il en tienne compte",
  note_unread: "Ton message n'a pas encore été lu : l'agent doit reprendre la tâche",
  note_moved: "Cette tâche a changé d'agent ou de contrat. Rouvre la fenêtre pour lui écrire",
  exchange_manual: "Tu es passé en mode manuel : à toi de trancher",
  exchange_cap: "Le plafond d'échanges de cette tâche est atteint",
  exchange_open: "Le débat reste ouvert après deux réponses",
  exchange_risky: "La tâche est risquée : c'est à toi de trancher",
  // Raisons d'état
  checks_again: "Les tests sont à refaire ou à passer",
  created: "Contrat à compléter ou à accepter",
  accepted: "Contrat accepté",
  launched: "Agent lancé",
  work_done: "L'agent a fini, le résultat reste à vérifier",
  verified: "À toi de décider",
  needs_review: "Un second agent doit vérifier cette tâche",
  check_failed: "Une vérification a échoué",
  review_failed: "Le vérificateur a refusé le résultat",
  approved: "Validée pour cette version exacte",
  rejected: "Refusée, à corriger",
  scope_broken: "Des fichiers ont changé hors du périmètre",
  agent_failed: "L'agent a signalé un échec",
  stopped: "Arrêtée à un point sûr",
  interrupted: "On sait ce qui est déjà fait",
  uncertain: "Une action a peut-être déjà été faite",
  protocol: "L'agent n'a pas respecté le protocole",
  resolved: "Tu as précisé ce qui s'est passé",
  cancelled: "Abandonnée",
  plan_refused: "Plan refusé par X",
  plan_removed: "Retirée du plan par X",
  plan_replaced: "Remplacée par un nouveau plan",
  restarted: "Recommencée à partir du projet actuel",
  restored: "Copie remise à un point de retour",
  restoring: "Une restauration a été coupée : termine-la dans les points de retour",
  undone: "Annulée : le projet est revenu comme avant",
  atlas_busy: "Atlas répond déjà",
  conflict: "Ces fichiers ont changé dans ton projet depuis le début de la tâche",
  not_applicable: "Ce changement ne peut pas être enregistré dans le projet",
  no_undo: "Impossible d'annuler : ces fichiers ont encore changé depuis",
  skipped_dir: "Ce dossier technique n'est pas suivi par Relay",
} as const;
const RIGHT_WORDS: Record<string, string> = { write: "modifier les fichiers", test: "lancer les tests", commit: "enregistrer des commits" };
export const teamRightMissing = (name: string, right: string) =>
  "Le rôle « " + name + " » n’a pas le droit de " + (RIGHT_WORDS[right] ?? right) + ", demandé par le contrat";
const requiredRights = (rights: readonly string[]) => rights.length ? " : droits requis « " + rights.map((r) => RIGHT_WORDS[r] ?? r).join(" », « ") + " »" : "";
export const teamRoleChanged = (name: string, rights: readonly string[]) =>
  "Le rôle « " + name + " » a été supprimé ou renommé" + requiredRights(rights);
export const teamUnreadable = (name: string, rights: readonly string[]) =>
  "L’équipe est illisible pour le rôle « " + name + " »" + requiredRights(rights);

export type TextCode = keyof typeof TEXTS;
