const TOKENS = [
  /\b(sk|pk|rk)-[A-Za-z0-9_-]{16,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
];
const PEM = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g;
const KEYS = ["password", "passwd", "mot de passe", "secret", "apikey", "api-key", "api_key", "token", "authorization"];
const ASSIGNED = new RegExp(String.raw`((?:${KEYS.join("|")})["']?\s*[:=]\s*)(?:bearer\s+)?("(?:\\[\s\S]|[^"\\])*(?:"|\\?$)|'(?:\\[\s\S]|[^'\\])*(?:'|\\?$)|\S+|$)`, "gi");
/** Du code, pas une valeur : type, mot du langage, appel de fonction, comparaison ou texte vide. Au moindre doute, la valeur est masquée. */
const CODE = [
  /^(?:string|number|boolean|unknown|any|object|void|never|null|undefined|true|false|await|new|typeof|async|function|case|return|const)[\])}>,;|?[]*$/,
  /^!*(?:this|process\.env)\.[\w$.]+[\])},;]*$/,
  /^!*[A-Za-z_$][\w$]{2,}(?:\.[\w$]+)*\((?:\)|["'`[{(!/]|\d+[),]|[A-Za-z_$][\w$]*[.,)([])/,
  /^\/(?:\^|\\b|\()|^\([A-Za-z_$][\w$]*[:,)]/,
  /^["'`]?\$\{[\w$.]+\}["'`\])},;]*$/,
  /^(?:""|''|[=>!&|?{}()[\],;]{1,3})$/,
];
const MASK = "[masqué]";

function mask(s: string) {
  for (const r of TOKENS) s = s.replace(r, MASK);
  // Consommer aussi un en-tête isolé évite de le relire à chaque « eyJ- ».
  s = s.replace(/\beyJ[\w-]{10,}(\.[\w-]{10,}\.[\w-]+)?/g, (all, jwt) => jwt ? MASK : all);
  return s.replace(ASSIGNED, (all, prefix, value) => !value || CODE.some((c) => c.test(value)) ? all : prefix + MASK);
}

const STARTS = [...KEYS, "sk-", "pk-", "rk-", "gh", "akia", "eyj", "-----begin "];
const PARTIAL = /-----BEGIN [A-Z ]*-{0,4}$/;
const KEY_END = new RegExp(String.raw`(?:${KEYS.join("|")})["']?\s*$`, "i");

/** Seule la fin qui peut encore devenir un secret attend le fragment suivant. */
export function redactDelta() {
  let tail = "";
  return (chunk: string) => {
    if (tail.length > 20_000) return "";
    let s = tail + chunk;
    tail = "";
    s = s.replace(PEM, (all, end) => {
      if (end) return MASK;
      tail = all;
      return "";
    });
    let cut = PARTIAL.exec(s)?.index ?? s.length;
    let word = s.length;
    while (word && /[\w.-]/.test(s[word - 1]!)) word--;
    const token = /\b(?:[spr]k-|gh|AKIA|eyJ)/.exec(s.slice(word));
    if (token) cut = Math.min(cut, word + token.index);
    cut = Math.min(cut, KEY_END.exec(s)?.index ?? s.length);
    const last = s.slice(-12).toLowerCase();
    for (let i = 0; i < last.length; i++) {
      if (STARTS.some(word => word.startsWith(last.slice(i)))) {
        cut = Math.min(cut, s.length - last.length + i);
        break;
      }
    }
    for (const m of s.matchAll(ASSIGNED)) {
      if (m.index + m[0].length >= cut) {
        cut = Math.min(cut, m.index);
        break;
      }
    }
    tail = s.slice(cut) + tail;
    return mask(s.slice(0, cut));
  };
}

/** Masque les formes connues de secrets. Un secret de forme inconnue peut encore passer. */
export function redact<T>(value: T): T {
  if (typeof value === "string") {
    return mask(value.replace(PEM, MASK)) as T;
  }
  if (Array.isArray(value)) return value.map(redact) as T;
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redact(v)])) as T;
  }
  return value;
}
