const TOKENS = [
  /\b(sk|pk|rk)-[A-Za-z0-9_-]{16,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]+/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g,
];
const ASSIGNED = /\b(password|passwd|mot de passe|secret|api[_-]?key|token|authorization)(\s*[:=]\s*)(bearer\s+)?("[^"]*"|'[^']*'|\S+)/gi;

/** Masque les formes connues de secrets. Un secret de forme inconnue peut encore passer. */
export function redact<T>(value: T): T {
  if (typeof value === "string") {
    let s: string = value;
    for (const r of TOKENS) s = s.replace(r, "[masqué]");
    return s.replace(ASSIGNED, "$1$2[masqué]") as T;
  }
  if (Array.isArray(value)) return value.map(redact) as T;
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redact(v)])) as T;
  }
  return value;
}
