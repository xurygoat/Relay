export interface CapNotice {
  day: string;
  text: string;
}

function localDay(date: Date): string {
  const y = String(date.getFullYear()).padStart(4, "0");
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function formatDuration(ms: number): string {
  const totalMin = Math.floor(Math.max(0, ms) / 60_000);
  const h = Math.floor(totalMin / 60);
  const min = totalMin % 60;
  if (h === 0) return `${min} min`;
  if (min === 0) return `${h} h`;
  return `${h} h ${String(min).padStart(2, "0")} min`;
}

function formatLaunches(n: number): string {
  return `${n} ${n <= 1 ? "lancement" : "lancements"}`;
}

/** Prépare l'avis unique du jour quand un plafond est atteint. */
export function capNotice(input: {
  usage: { launches: number; workMs: number };
  cap: { launches: number; workMs: number };
  running: number;
  lastDay?: string;
  now?: Date;
}): CapNotice | null {
  const launchesHit = input.usage.launches >= input.cap.launches;
  const workHit = input.usage.workMs >= input.cap.workMs;
  if (!launchesHit && !workHit) return null;

  const day = localDay(input.now ?? new Date());
  if (input.lastDay === day) return null;

  const details: string[] = [];
  if (launchesHit) details.push(`${formatLaunches(input.usage.launches)} sur ${input.cap.launches}`);
  if (workHit) details.push(`${formatDuration(input.usage.workMs)} sur ${formatDuration(input.cap.workMs)}`);

  const lines = [
    `Plafond du jour atteint (${details.join(" et ")}).`,
    "Relay ne lance plus rien de nouveau aujourd'hui.",
  ];
  if (input.running > 0) {
    lines.push(input.running === 1
      ? "Le travail en cours continue et va finir."
      : "Les travaux en cours continuent et vont finir.");
  } else {
    lines.push("Le compteur repart à minuit.");
  }
  lines.push("Pour continuer, augmente le plafond dans l'onglet Mesures.");

  return { day, text: lines.join(" ") };
}
