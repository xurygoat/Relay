const TOKEN_FORMS = [
  [["sk-", "pk-", "rk-"], "[A-Za-z0-9_-]", "{16,}"],
  [["ghp_", "gho_", "ghu_", "ghs_", "ghr_"], "[A-Za-z0-9]", "{20,}"],
  [["github_pat_"], "[A-Za-z0-9_]", "{20,}"],
  [["AKIA", "ASIA"], "[0-9A-Z]", "{16}\\b"],
  [["AIza"], "[A-Za-z0-9_-]", "{35}(?![A-Za-z0-9_-])"],
  [["xoxa-", "xoxb-", "xoxe-", "xoxp-", "xoxr-", "xoxs-", "xapp-"], "[A-Za-z0-9-]", "+"],
  [["sk_live_", "sk_test_", "rk_live_", "whsec_"], "[A-Za-z0-9]", "+"],
  [["glpat-"], "[A-Za-z0-9_-]", "{20}(?![A-Za-z0-9_-])"],
  [["npm_"], "[A-Za-z0-9]", "{36}\\b"],
  [["hf_"], "[A-Za-z0-9]", "{34}\\b"],
] as const;
const TOKENS = new RegExp(TOKEN_FORMS.map(([prefixes, chars, end]) =>
  "\\b(?:" + prefixes.join("|") + ")" + chars + end).join("|"), "g");
const OPEN_TOKEN = new RegExp(TOKEN_FORMS.map(([prefixes, chars]) =>
  "\\b(?:" + prefixes.join("|") + ")" + chars + "*$").join("|"));
const PEM = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g;
const JWT = /\beyJ[\w-]{10,}(\.[\w-]{10,}\.[\w-]+)?/g;
const BEARER = /(\bBearer[ \t]+)[A-Za-z0-9._~+/-]+=*/gi;
const URI_USER = "[-A-Za-z0-9._~!$&'()*+,;=%]";
const URI_PASS_CHARS = "[-A-Za-z0-9._~!$&'()*+,;=:%]";
const ADDRESS = new RegExp("(://" + URI_USER + "+:)" + URI_PASS_CHARS + "+(@)", "g");
const MASKED_ADDRESS = /^["']?[A-Za-z][A-Za-z0-9+.-]*:\/\/[^:\s]+:\[masqué\]@[^\s]+$/;
const KEYS = ["password", "passwd", "mot de passe", "secret", "apikey", "api-key", "api_key", "token", "authorization",
  "client_secret", "private_key", "access_key", "connectionString", "AccountKey"];
const QUOTED = String.raw`"(?:\\[\s\S]|""|[^"\\])*(?:"|\\?$)|'(?:\\[\s\S]|''|[^'\\])*(?:'|\\?$)`;
const CONNECTION_FIELD = String.raw`[ \t]*Password[ \t]*=`;
const ASSIGNED = new RegExp([
  String.raw`(;${CONNECTION_FIELD}[ \t]*)(${QUOTED}|\{(?:}}|[^}])*(?:}|$)|[^;\r\n]*)`,
  String.raw`((?:${KEYS.join("|")})["']?\s*[:=]\s*(?:bearer\s+)?)(${QUOTED}|(?:[^\s;]|;(?!${CONNECTION_FIELD}))+|$)`,
].join("|"), "gi");
const MASKED_OR_ASSIGNED = new RegExp(String.raw`://${URI_USER}+:\[masqué\]@|${ASSIGNED.source}`, "gi");
/** Du code, pas une valeur : type, mot du langage, appel de fonction, comparaison ou texte vide. Au moindre doute, la valeur est masquée. */
const CODE = [
  /^(?:string|number|boolean|unknown|any|object|void|never|null|undefined|true|false|await|new|typeof|async|function|case|return|const)(?:\):|[\])}>,;|?[]*)$/,
  /^!*(?:this|process\.env)\.[\w$.]+[\])},;]*$/,
  /^!*[A-Za-z_$][\w$]{2,}(?:\.[\w$]+)*\((?:\)|["'`[{(!/]|\d+[),]|[A-Za-z_$][\w$]*[.,)([])/,
  /^\/(?:\^|\\b|\()|^\([A-Za-z_$][\w$]*[:,)]/,
  /^["'`]?\$\{[\w$.]+\}["'`\])},;]*$/,
  /^(?:""|''|[=>!&|?{}()[\],;]{1,3})$/,
];
const MASK = "[masqué]";

function mask(s: string) {
  s = s.replace(PEM, MASK)
    .replace(ADDRESS, (_all, name, at) => name + MASK + at)
    .replace(BEARER, (_all, prefix) => prefix + MASK);
  // Consommer aussi un en-tête isolé évite de le relire à chaque « eyJ- ».
  s = s.replace(JWT, (all, jwt) => jwt ? MASK : all).replace(TOKENS, MASK);
  return s.replace(MASKED_OR_ASSIGNED, (all, field, fieldValue, prefix, value) => {
    if (field) return !fieldValue || MASKED_ADDRESS.test(fieldValue) ? all : field + MASK;
    return !value || MASKED_ADDRESS.test(value) || CODE.some((c) => c.test(value)) ? all : prefix + MASK;
  });
}

const FREE_STARTS = [...KEYS.map(key => key.toLowerCase()), "-----begin "];
const WORD_STARTS = [...TOKEN_FORMS.flatMap(([prefixes]) => prefixes.map(prefix => prefix.toLowerCase())), "eyj", "bearer"];
const START_LENGTH = Math.max(...[...FREE_STARTS, ...WORD_STARTS].map(prefix => prefix.length));
const OPEN = [
  /-----BEGIN [A-Z ]*-{0,4}$/,
  OPEN_TOKEN,
  /\beyJ[\w-]*(?:\.[\w-]*(?:\.[\w-]*)?)?$/,
  /\bBearer[ \t]+(?:[A-Za-z0-9._~+/-]+=*)?$/i,
  new RegExp(":(?:/(?:/" + URI_USER + "*(?::" + URI_PASS_CHARS + "*)?)?)?$"),
  new RegExp("(?:" + KEYS.join("|") + ")[\"']?\\s*$", "i"),
];
const CONNECTION_START = /;[ \t]*([a-z]{0,8})[ \t]*$/i;

/** Seule la fin qui peut encore devenir un secret attend le fragment suivant. */
export function redactDelta() {
  let tail = "";
  let before = "";
  return (chunk: string) => {
    const s = before + tail + chunk;
    let cut = s.length;
    for (const r of OPEN) cut = Math.min(cut, r.exec(s)?.index ?? s.length);
    const field = CONNECTION_START.exec(s);
    if (field && "password".startsWith(field[1]!.toLowerCase())) cut = Math.min(cut, field.index);
    for (let i = Math.max(before.length, s.length - START_LENGTH); i < s.length; i++) {
      const last = s.slice(i).toLowerCase();
      if (FREE_STARTS.some(prefix => prefix.startsWith(last))
        || (!/\w/.test(s[i - 1] ?? "") && WORD_STARTS.some(prefix => prefix.startsWith(last)))) {
        cut = Math.min(cut, i);
        break;
      }
    }

    const spans: { start: number; end: number }[] = [];
    for (const r of [PEM, ASSIGNED, TOKENS, JWT, BEARER, ADDRESS]) {
      for (const m of s.matchAll(r)) {
        const end = m.index + m[0].length;
        if (end === s.length && (r === ASSIGNED || (r === PEM && !m[1]))) cut = Math.min(cut, m.index);
        else spans.push({ start: m.index, end });
      }
    }
    // Un début possible à l'intérieur d'une valeur ne doit pas couper le masque de cette valeur.
    for (const { start, end } of spans.sort((a, b) => b.start - a.start)) {
      if (start < cut && cut < end) cut = start;
    }
    tail = s.slice(cut);
    const visible = mask(s.slice(0, cut)).slice(before.length);
    // Une lettre déjà affichée compte encore pour les recherches avec \b.
    before = /\w/.test(s[cut - 1] ?? "") ? "_" : "";
    return visible;
  };
}

/** Masque les formes connues de secrets. Un secret de forme inconnue peut encore passer. */
export function redact<T>(value: T): T {
  if (typeof value === "string") {
    return mask(value) as T;
  }
  if (Array.isArray(value)) return value.map(redact) as T;
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redact(v)])) as T;
  }
  return value;
}
