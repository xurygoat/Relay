/** Différences ligne par ligne. Au-delà de la limite, le bloc entier est montré comme remplacé. */
const MAX_CELLS = 4_000_000;
type Op = [" " | "-" | "+", string];

function ops(a: string[], b: string[]): Op[] {
  let start = 0, endA = a.length, endB = b.length;
  while (start < endA && start < endB && a[start] === b[start]) start++;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const out: Op[] = a.slice(0, start).map((l) => [" ", l]);
  const x = a.slice(start, endA), y = b.slice(start, endB);
  if (x.length * y.length > MAX_CELLS) {
    for (const l of x) out.push(["-", l]);
    for (const l of y) out.push(["+", l]);
  } else {
    const w = y.length + 1;
    const t = new Uint32Array((x.length + 1) * w);
    for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--) {
      t[i * w + j] = x[i] === y[j] ? t[(i + 1) * w + j + 1]! + 1 : Math.max(t[(i + 1) * w + j]!, t[i * w + j + 1]!);
    }
    let i = 0, j = 0;
    while (i < x.length || j < y.length) {
      if (i < x.length && j < y.length && x[i] === y[j]) { out.push([" ", x[i++]!]); j++; }
      else if (j >= y.length || (i < x.length && t[(i + 1) * w + j]! >= t[i * w + j + 1]!)) out.push(["-", x[i++]!]);
      else out.push(["+", y[j++]!]);
    }
  }
  for (const l of a.slice(endA)) out.push([" ", l]);
  return out;
}

const lines = (s: string) => {
  if (s === "") return [];
  const l = s.split("\n");
  if (l.at(-1) === "") l.pop();
  else l.push("\\ Pas de retour à la ligne à la fin");
  return l;
};

export function diffText(before: string, after: string, context = 3): { text: string; added: number; removed: number } {
  const all = ops(lines(before), lines(after));
  const keep = new Uint8Array(all.length);
  let added = 0, removed = 0;
  all.forEach(([k], i) => {
    if (k === " ") return;
    k === "+" ? added++ : removed++;
    keep.fill(1, Math.max(0, i - context), i + context + 1);
  });
  const out: string[] = [];
  let a = 1, b = 1;
  all.forEach(([k, l], i) => {
    if (keep[i]) {
      if (!keep[i - 1]) out.push(`@@ ligne ${k === "-" ? a : b} @@`);
      out.push(k + l);
    }
    if (k !== "+") a++;
    if (k !== "-") b++;
  });
  return { text: out.join("\n"), added, removed };
}
