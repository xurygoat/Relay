import fs from "node:fs";
import path from "node:path";

const SECRET = /^(\.env(\..*)?|\.npmrc|\.netrc|\.git-credentials|credentials(\.json)?|id_(rsa|dsa|ecdsa|ed25519)|.*\.(pem|key|pfx|p12|kdbx))$/i;
const SECRET_DIR = /^\.(ssh|aws|gnupg|azure|kube)$/i;

/** Un segment dangereux : flux NTFS (a.txt:x), nom réservé, point ou espace final ignoré par Windows, nom court de « .git ». */
export const invalidPathSegment = (s: string) =>
  s.length > 255 || /[:\0]/.test(s) || /[. ]$/.test(s) || /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(s) || /^git~\d+$/i.test(s);

export const isSecret = (p: string) => {
  const parts = p.split(/[\\/]/).filter(Boolean);
  return parts.some((s) => SECRET_DIR.test(s)) || SECRET.test(parts.at(-1) ?? "");
};

/** Chemin relatif propre avec des « / », ou null s'il est absolu, sort du dossier ou est ambigu. */
export function normalizeRelative(p: unknown): string | null {
  if (typeof p !== "string" || p.trim() === "") return null;
  if (path.posix.isAbsolute(p) || path.win32.isAbsolute(p) || /^[a-z]:/i.test(p)) return null;
  const parts = p.split(/[\\/]/).filter((s) => s !== "" && s !== ".");
  if (parts.some((s) => s === ".." || invalidPathSegment(s))) return null;
  return parts.join("/") || ".";
}

/** Vrai chemin sur le disque, liens suivis, même si la fin du chemin n'existe pas encore. */
export function realTarget(p: string): string {
  let head = path.resolve(p);
  const tail: string[] = [];
  for (;;) {
    try {
      return path.join(fs.realpathSync.native(head), ...tail);
    } catch (e: any) {
      if (e.code !== "ENOENT") throw e;
      // Un lien cassé existe sans avoir de cible : écrire dedans créerait un fichier ailleurs.
      if (fs.lstatSync(head, { throwIfNoEntry: false })) throw new Error("lien cassé");
      const parent = path.dirname(head);
      if (parent === head) throw e;
      tail.unshift(path.basename(head));
      head = parent;
    }
  }
}

/** Position dans le dossier (avec des « / »), ou null si la cible est dehors. */
export function relativeInside(root: string, target: string): string | null {
  const rel = path.relative(fs.realpathSync.native(root), target);
  if (rel === "") return ".";
  if (path.isAbsolute(rel) || rel.split(path.sep)[0] === "..") return null;
  return rel.split(path.sep).join("/");
}

export function inScope(rel: string, scope: string[]): boolean {
  const fold = (s: string) => (process.platform === "win32" ? s.toLowerCase() : s);
  return scope.some((s) => {
    const base = fold(normalizeRelative(s) ?? "\0");
    return base === "." || fold(rel) === base || fold(rel).startsWith(base + "/");
  });
}
