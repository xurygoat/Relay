
const LIMITE = 5000;
const VIDE = Object.freeze({ fg: null, bg: null, flags: 0 });
const SUITE = null;
const MARQUE = /\p{Mark}/u;
const EMOJI = /\p{Emoji_Presentation}/u;
const PICTO = /\p{Extended_Pictographic}/u;

function ligne(cols, remplissage = " ") {
  return Object.assign(Array(cols).fill(remplissage), { version: 0 });
}

function largeur(code, texte) {
  if (code < 0x1100) return 1;
  if (EMOJI.test(texte)) return 2;
  return (code <= 0x115f || code === 0x2329 || code === 0x232a ||
    (code >= 0x2e80 && code <= 0xa4cf && code !== 0x303f) ||
    (code >= 0xa960 && code <= 0xa97c) || (code >= 0xac00 && code <= 0xd7a3) ||
    (code >= 0xf900 && code <= 0xfaff) || (code >= 0xfe10 && code <= 0xfe19) ||
    (code >= 0xfe30 && code <= 0xfe6f) || (code >= 0xff01 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6) || (code >= 0x16fe0 && code <= 0x18dff) ||
    (code >= 0x1aff0 && code <= 0x1b2ff) || (code >= 0x20000 && code <= 0x3fffd)) ? 2 : 1;
}

function large(caseEcran) { return caseEcran?.large === true; }
function borne(n, min, max) { return Math.max(min, Math.min(max, n)); }
function dimension(n) { return Number.isFinite(n) ? borne(Math.trunc(n), 1, 1000) : 1; }

export function texteLigne(cases) {
  return cases.map((c) => typeof c === "string" ? c : c?.texte ?? "").join("").trimEnd();
}

export class Ecran {
  constructor(cols, rows) {
    this.cols = dimension(cols);
    this.rows = dimension(rows);
    this.initialiser();
  }

  initialiser() {
    this.normal = this.tampon();
    this.alternatif = null;
    this.stock = [];
    this.debut = 0;
    this.style = VIDE;
    this.retourAuto = true;
    this.origine = this.insertion = this.application = this.pave = this.collage = false;
    this.curseurVisible = true;
    this.titre = "";
    this.analyse = "";
    this.sequence = "";
    this.tropLong = this.echappe = false;
    this.surrogate = "";
    this.dernier = null;
  }

  tampon() {
    return { lignes: Array.from({ length: this.rows }, () => ligne(this.cols)),
      x: 0, y: 0, haut: 0, bas: this.rows - 1, retour: false, sauve: null };
  }

  get actif() { return this.alternatif ?? this.normal; }
  get lignes() { return this.actif.lignes; }
  get historique() { return [...this.stock.slice(this.debut), ...this.stock.slice(0, this.debut)]; }
  get curseur() { return { x: this.actif.x, y: this.actif.y, visible: this.curseurVisible }; }

  memoriser(cases) {
    if (this.stock.length < LIMITE) this.stock.push(cases);
    else {
      this.stock[this.debut] = cases;
      this.debut = (this.debut + 1) % LIMITE;
    }
  }

  fabriquer(texte, estLarge = false, style = this.style) {
    return style === VIDE && !estLarge ? texte : { texte, style, large: estLarge };
  }

  fond() {
    return this.style.bg === null ? " " : this.fabriquer(" ", false, { ...VIDE, bg: this.style.bg });
  }

  effacer(cases, debut, fin, vide = this.fond()) {
    if (cases[debut] === SUITE) debut--;
    if (cases[fin] === SUITE) fin++;
    cases.fill(vide, debut, fin);
    cases.version++;
  }

  reparer(cases, vide = " ") {
    for (let x = 0; x < cases.length; x++) {
      if (large(cases[x]) && cases[x + 1] !== SUITE) cases[x] = vide;
      if (cases[x] === SUITE && !large(cases[x - 1])) cases[x] = vide;
    }
  }

  decaler(cases, x, n, retirer) {
    const vide = this.fond();
    if (cases[x] === SUITE) this.effacer(cases, x, x + 1, vide);
    if (retirer) {
      if (cases[x + n] === SUITE) this.effacer(cases, x + n, x + n + 1, vide);
      cases.copyWithin(x, x + n);
      cases.fill(vide, this.cols - n);
    } else {
      cases.copyWithin(x + n, x);
      cases.fill(vide, x, x + n);
    }
    this.reparer(cases, vide);
    cases.version++;
  }

  defiler(haut, bas, quantite, versHaut, historique = false) {
    const cases = this.lignes;
    const n = Math.min(quantite, bas - haut + 1);
    const vide = this.fond();
    if (versHaut) {
      if (historique && !this.alternatif && haut === 0 && bas === this.rows - 1) {
        for (let y = haut; y < haut + n; y++) this.memoriser(cases[y]);
      }
      cases.copyWithin(haut, haut + n, bas + 1);
      for (let y = bas - n + 1; y <= bas; y++) cases[y] = ligne(this.cols, vide);
    } else {
      cases.copyWithin(haut + n, haut, bas - n + 1);
      for (let y = haut; y < haut + n; y++) cases[y] = ligne(this.cols, vide);
    }
  }

  vertical(inverse = false) {
    const t = this.actif;
    t.retour = false;
    this.dernier = null;
    if (!inverse && t.y === t.bas) this.defiler(t.haut, t.bas, 1, true, true);
    else if (inverse && t.y === t.haut) this.defiler(t.haut, t.bas, 1, false);
    else t.y = borne(t.y + (inverse ? -1 : 1), 0, this.rows - 1);
  }

  placer(x, y) {
    const t = this.actif;
    t.x = borne(x, 0, this.cols - 1);
    t.y = borne(y, this.origine ? t.haut : 0, this.origine ? t.bas : this.rows - 1);
    t.retour = false;
    this.dernier = null;
  }

  avancer(t, x) {
    t.x = Math.min(x, this.cols - 1);
    t.retour = x >= this.cols && this.retourAuto;
  }

  imprimer(texte, n) {
    const t = this.actif;
    if (t.retour || (n === 2 && t.x === this.cols - 1 && this.retourAuto && this.cols > 1)) {
      t.x = 0;
      this.vertical();
    }
    if (n === 2 && t.x === this.cols - 1) { texte = "\ufffd"; n = 1; }
    const cases = t.lignes[t.y], x = t.x;
    if (this.insertion) this.decaler(cases, x, n, false);
    if (cases[x] === SUITE || cases[x + n] === SUITE) this.effacer(cases, x, x + n);
    cases[x] = this.fabriquer(texte, n === 2);
    if (n === 2) cases[x + 1] = SUITE;
    cases.version++;
    this.dernier = { cases, x };
    this.avancer(t, x + n);
  }

  ascii(texte, debut, fin) {
    const t = this.actif;
    if (this.insertion || !this.retourAuto) {
      for (let i = debut; i < fin; i++) this.imprimer(texte[i], 1);
      return;
    }
    while (debut < fin) {
      if (t.retour) { t.x = 0; this.vertical(); }
      const cases = t.lignes[t.y], x = t.x;
      const n = Math.min(fin - debut, this.cols - x);
      if (cases[x] === SUITE || cases[x + n] === SUITE) this.effacer(cases, x, x + n);
      if (this.style === VIDE) {
        for (let i = 0; i < n; i++) cases[x + i] = texte[debut + i];
      } else {
        for (let i = 0; i < n; i++) cases[x + i] = this.fabriquer(texte[debut + i]);
      }
      cases.version++;
      this.dernier = { cases, x: x + n - 1 };
      this.avancer(t, x + n);
      debut += n;
    }
  }

  unicode(texte, code) {
    const precedent = this.dernier;
    const c = precedent?.cases[precedent.x];
    const base = typeof c === "string" ? c : c?.texte;
    const regional = (n) => n >= 0x1f1e6 && n <= 0x1f1ff;
    const combinant = MARQUE.test(texte) || code === 0x200d ||
      (code >= 0x1f3fb && code <= 0x1f3ff) || (code >= 0xe0020 && code <= 0xe007f);
    if (base && (combinant || (base.endsWith("\u200d") && PICTO.test(texte)) ||
        (base.length === 2 && regional(base.codePointAt(0)) && regional(code)))) {
      const { cases, x } = precedent;
      // Borne les suites de marques sans limite envoyées sur une seule case.
      if (base.length >= 128) return;
      const etendre = (code === 0xfe0f && PICTO.test(base)) || code === 0x20e3;
      if (etendre && !large(c) && x === this.cols - 1 && this.cols > 1 && this.actif.retour) {
        const style = this.style;
        const vide = this.fond();
        this.effacer(cases, x, x + 1, vide);
        this.style = c?.style ?? VIDE;
        this.imprimer(base + texte, 2);
        this.style = style;
        return;
      }
      const doubler = !large(c) && etendre && x + 1 < this.cols;
      if (doubler) {
        this.effacer(cases, x + 1, x + 2);
        cases[x + 1] = SUITE;
        this.avancer(this.actif, x + 2);
      }
      cases[x] = this.fabriquer(base + texte, large(c) || doubler, c?.style ?? VIDE);
      cases.version++;
    } else if (!combinant) this.imprimer(texte, largeur(code, texte));
  }

  sauver() {
    const t = this.actif;
    t.sauve = { x: t.x, y: t.y, retour: t.retour, style: this.style, origine: this.origine };
  }

  restaurer() {
    const t = this.actif;
    if (!t.sauve) return;
    this.origine = t.sauve.origine;
    this.placer(t.sauve.x, t.sauve.y);
    t.retour = t.sauve.retour && t.x === this.cols - 1 && this.retourAuto;
    this.style = t.sauve.style;
  }

  controle(code) {
    const t = this.actif;
    if (code === 8) this.placer(t.x - 1, t.y);
    if (code === 9) this.placer((Math.floor(t.x / 8) + 1) * 8, t.y);
    if (code >= 10 && code <= 12) this.vertical();
    if (code === 13) this.placer(0, t.y);
  }

  echappement(fin) {
    if (fin === "7") this.sauver();
    if (fin === "8") this.restaurer();
    if (fin === "=" || fin === ">") this.pave = fin === "=";
    if (fin === "D" || fin === "E" || fin === "M") {
      if (fin === "E") this.actif.x = 0;
      this.vertical(fin === "M");
    }
    if (fin === "c") this.initialiser();
  }

  couleurs(params) {
    let { fg, bg, flags } = this.style;
    const effets = { 1: 1, 3: 2, 4: 4, 7: 8, 22: 1, 23: 2, 24: 4, 27: 8 };
    for (let i = 0; i < params.length; i++) {
      const parties = params[i].split(":");
      const n = Number(parties[0]);
      if (n === 0) { fg = bg = null; flags = 0; }
      else if (effets[n]) flags = n < 20 ? flags | effets[n] : flags & ~effets[n];
      else if (n >= 30 && n <= 37) fg = n - 30;
      else if (n >= 40 && n <= 47) bg = n - 40;
      else if (n >= 90 && n <= 97) fg = n - 82;
      else if (n >= 100 && n <= 107) bg = n - 92;
      else if (n === 39) fg = null;
      else if (n === 49) bg = null;
      else if (n === 38 || n === 48 || n === 58) {
        const separe = parties.length > 1;
        const mode = separe ? parties[1] : params[++i];
        const taille = mode === "2" ? 3 : mode === "5" ? 1 : 0;
        const octets = separe ? parties.slice(taille === 3 && parties.length === 6 ? 3 : 2) :
          params.slice(i + 1, i + 1 + taille);
        if (!separe) i += taille;
        if (!taille || octets.length !== taille || !octets.every((s) => /^\d+$/.test(s) && Number(s) <= 255)) continue;
        const couleur = taille === 1 ? Number(octets[0]) : "#" +
          octets.map((s) => Number(s).toString(16).padStart(2, "0")).join("");
        if (n === 38) fg = couleur;
        if (n === 48) bg = couleur;
      }
    }
    if (fg !== this.style.fg || bg !== this.style.bg || flags !== this.style.flags) {
      this.style = fg === null && bg === null && flags === 0 ? VIDE : { fg, bg, flags };
    }
  }

  modes(prive, params, activer) {
    for (const n of params.map(Number)) {
      if (!prive && n === 4) this.insertion = activer;
      if (!prive) continue;
      if (n === 1) this.application = activer;
      if (n === 6) {
        this.origine = activer;
        this.placer(0, activer ? this.actif.haut : 0);
      }
      if (n === 7) {
        this.retourAuto = activer;
        this.actif.retour = false;
      }
      if (n === 25) this.curseurVisible = activer;
      if (n === 2004) this.collage = activer;
      if (n === 1048) activer ? this.sauver() : this.restaurer();
      if (n !== 47 && n !== 1047 && n !== 1049) continue;
      if (activer && !this.alternatif) {
        if (n === 1049) this.sauver();
        this.alternatif = this.tampon();
        this.dernier = null;
      } else if (!activer && this.alternatif) {
        this.alternatif = null;
        this.dernier = null;
        if (n === 1049) this.restaurer();
      }
    }
  }

  csi(fin, chaine, reponses) {
    if (!/^\??[0-9;:]*$/.test(chaine)) return;
    const prive = chaine.startsWith("?");
    const params = (prive ? chaine.slice(1) : chaine).split(";");
    if (fin === "h" || fin === "l") {
      if (params.every((p) => /^\d*$/.test(p))) this.modes(prive, params, fin === "h");
      return;
    }
    if (prive) return;
    if (fin === "m") { this.couleurs(params); return; }
    if (params.some((p) => p.includes(":"))) return;
    const [p, q] = params.map(Number), n = p || 1;
    const t = this.actif, { x, y, haut, bas } = t;
    const origine = this.origine ? haut : 0;
    const dansZone = y >= haut && y <= bas;
    const monter = () => Math.max(dansZone ? haut : 0, y - n);
    const descendre = () => Math.min(dansZone ? bas : this.rows - 1, y + n);
    switch (fin) {
      case "A": this.placer(x, monter()); break;
      case "B": case "e": this.placer(x, descendre()); break;
      case "C": case "a": this.placer(x + n, y); break;
      case "D": this.placer(x - n, y); break;
      case "E": this.placer(0, descendre()); break;
      case "F": this.placer(0, monter()); break;
      case "G": case "\x60": this.placer(n - 1, y); break;
      case "d": this.placer(x, origine + n - 1); break;
      case "H": case "f": this.placer((q || 1) - 1, origine + n - 1); break;
      case "I": this.placer((Math.floor(x / 8) + n) * 8, y); break;
      case "Z": this.placer((Math.ceil(x / 8) - n) * 8, y); break;
      case "J": {
        if (p === 3) { this.stock = []; this.debut = 0; }
        if (p > 2) break;
        const debut = p === 0 ? y : 0, fin = p === 1 ? y : this.rows - 1;
        for (let i = debut; i <= fin; i++) {
          this.effacer(t.lignes[i], p === 0 && i === y ? x : 0, p === 1 && i === y ? x + 1 : this.cols);
        }
        break;
      }
      case "K":
        if (p <= 2) this.effacer(t.lignes[y], p === 0 ? x : 0, p === 1 ? x + 1 : this.cols);
        break;
      case "X": this.effacer(t.lignes[y], x, Math.min(x + n, this.cols)); break;
      case "@": case "P": this.decaler(t.lignes[y], x, Math.min(n, this.cols - x), fin === "P"); break;
      case "L": case "M":
        if (dansZone) this.defiler(y, bas, n, fin === "M");
        break;
      case "S": case "T": this.defiler(haut, bas, n, fin === "S", true); break;
      case "r": {
        const premier = n - 1, dernier = (q || this.rows) - 1;
        if (premier < dernier && dernier < this.rows) {
          t.haut = premier;
          t.bas = dernier;
          this.placer(0, this.origine ? premier : 0);
        }
        break;
      }
      case "s": this.sauver(); break;
      case "u": this.restaurer(); break;
      case "n":
        if (chaine === "6") reponses.push("\x1b[" + (y - origine + 1) + ";" + (x + 1) + "R");
        return;
      default: return;
    }
    if ("JKX@PLMST".includes(fin)) {
      t.retour = false;
      this.dernier = null;
    }
  }

  commencer(analyse) {
    this.analyse = analyse;
    this.sequence = "";
    this.echappe = this.tropLong = false;
  }

  ajouter(texte, limite) {
    if (this.sequence.length + texte.length <= limite && !this.tropLong) this.sequence += texte;
    else { this.sequence = ""; this.tropLong = true; }
  }

  suite(texte, code, reponses) {
    const analyse = this.analyse;
    if (code === 0x18 || code === 0x1a) { this.commencer(""); return; }
    if (analyse === "osc" || analyse === "chaine") {
      if (code === 0x9c || (analyse === "osc" && code === 7) || (this.echappe && texte === "\\")) {
        if (analyse === "osc" && !this.tropLong && /^[02];/.test(this.sequence)) {
          this.titre = this.sequence.slice(2).replace(/[\x00-\x1f\x7f-\x9f]/g, "");
        }
        this.commencer("");
      } else if (code === 27) this.echappe = true;
      else {
        if (analyse === "osc") this.ajouter(texte, 2048);
        this.echappe = false;
      }
      return;
    }
    if (code === 27) { this.commencer("esc"); return; }
    if (code < 32) { this.controle(code); return; }
    if (code === 127) return;
    if (analyse === "csi") {
      if (code >= 0x40 && code <= 0x7e) {
        if (!this.tropLong) this.csi(texte, this.sequence, reponses);
        this.commencer("");
      } else if (code >= 0x20 && code <= 0x3f) this.ajouter(texte, 128);
      else this.tropLong = true;
    } else if (code >= 0x20 && code <= 0x2f) {
      this.ajouter(texte, 8);
    } else {
      if (this.tropLong || this.sequence) this.commencer("");
      else if (texte === "[") this.commencer("csi");
      else if (texte === "]") this.commencer("osc");
      else if ("PX^_".includes(texte)) this.commencer("chaine");
      else { this.commencer(""); this.echappement(texte); }
    }
  }

  ecrire(texte) {
    texte = this.surrogate + texte;
    this.surrogate = "";
    const reponses = [];
    const ascii = /[\x20-\x7e]+/y;
    for (let i = 0; i < texte.length;) {
      const code = texte.codePointAt(i);
      if (!this.analyse && code >= 32 && code < 127) {
        ascii.lastIndex = i;
        ascii.exec(texte);
        this.ascii(texte, i, ascii.lastIndex);
        i = ascii.lastIndex;
        continue;
      }
      if (code >= 0xd800 && code <= 0xdbff && i === texte.length - 1) {
        this.surrogate = texte[i];
        break;
      }
      const caractere = code > 0xffff ? texte.slice(i, i + 2) : texte[i];
      i += caractere.length;
      if (this.analyse) this.suite(caractere, code, reponses);
      else if (code === 27) this.commencer("esc");
      else if (code === 0x9b) this.commencer("csi");
      else if (code === 0x9d) this.commencer("osc");
      else if ([0x90, 0x98, 0x9e, 0x9f].includes(code)) this.commencer("chaine");
      else if (code < 32) this.controle(code);
      else if (code >= 0xa0) this.unicode(code >= 0xd800 && code <= 0xdfff ? "\ufffd" : caractere, code);
    }
    return reponses;
  }

  redimensionner(cols, rows) {
    cols = dimension(cols);
    rows = dimension(rows);
    if (cols === this.cols && rows === this.rows) return;
    for (const t of [this.normal, this.alternatif]) {
      if (!t) continue;
      const retirer = Math.max(0, t.y - rows + 1);
      if (retirer) {
        const anciennes = t.lignes.splice(0, retirer);
        if (t === this.normal) for (const cases of anciennes) this.memoriser(cases);
      }
      t.lignes.length = Math.min(t.lignes.length, rows);
      for (const cases of t.lignes) {
        if (cols === cases.length) continue;
        if (cases.length > cols) {
          cases.length = cols;
          if (large(cases[cols - 1])) cases[cols - 1] = " ";
        } else {
          const ancien = cases.length;
          cases.length = cols;
          cases.fill(" ", ancien);
        }
        cases.version++;
      }
      while (t.lignes.length < rows) t.lignes.push(ligne(cols));
      t.x = Math.min(t.x, cols - 1);
      t.y -= retirer;
      t.haut = 0;
      t.bas = rows - 1;
      t.retour = false;
      if (t.sauve) {
        t.sauve.x = Math.min(t.sauve.x, cols - 1);
        t.sauve.y = borne(t.sauve.y - retirer, 0, rows - 1);
        t.sauve.retour = false;
      }
    }
    this.cols = cols;
    this.rows = rows;
    this.dernier = null;
  }
}

const FONCTIONS = ["P", "Q", "R", "S", 15, 17, 18, 19, 20, 21, 23, 24];
const FLECHES = { ArrowUp: "A", ArrowDown: "B", ArrowRight: "C", ArrowLeft: "D", Home: "H", End: "F" };
const EDITION = { Insert: 2, Delete: 3, PageUp: 5, PageDown: 6 };
const PAVE = { NumpadEnter: "M", NumpadMultiply: "j", NumpadAdd: "k", NumpadComma: "l",
  NumpadSubtract: "m", NumpadDecimal: "n", NumpadDivide: "o", NumpadEqual: "X" };

export function touche(e, application = false, pave = false) {
  const { key, altKey: alt, ctrlKey: ctrl, shiftKey: maj } = e;
  if (!key || e.metaKey || e.isComposing) return "";
  if (e.getModifierState?.("AltGraph")) return [...key].length === 1 ? key : "";
  const mod = 1 + Number(!!maj) + 2 * Number(!!alt) + 4 * Number(!!ctrl);
  const csi = "\x1b[", ss3 = "\x1bO";
  if (pave && mod === 1) {
    if (Object.hasOwn(PAVE, e.code)) return ss3 + PAVE[e.code];
    if (/^Numpad[0-9]$/.test(e.code)) return ss3 + "pqrstuvwxy"[Number(e.code.at(-1))];
  }
  if (Object.hasOwn(FLECHES, key)) return (mod > 1 ? csi + "1;" + mod :
    application ? ss3 : csi) + FLECHES[key];
  if (Object.hasOwn(EDITION, key)) return csi + EDITION[key] + (mod > 1 ? ";" + mod : "") + "~";
  if (/^F(?:[1-9]|1[0-2])$/.test(key)) {
    const f = FONCTIONS[Number(key.slice(1)) - 1];
    return typeof f === "string" ? (mod > 1 ? csi + "1;" + mod : ss3) + f :
      csi + f + (mod > 1 ? ";" + mod : "") + "~";
  }
  let texte = "";
  if (key === "Enter") texte = "\r";
  else if (key === "Tab") texte = maj ? csi + (mod > 2 ? "1;" + mod : "") + "Z" : "\t";
  else if (key === "Backspace") texte = ctrl ? "\x08" : "\x7f";
  else if (key === "Escape") texte = "\x1b";
  else if ([...key].length === 1) {
    const code = key.toUpperCase().charCodeAt(0);
    if (!ctrl) texte = key;
    else if (key.length === 1 && /^[A-Za-z@\[\\\]^_]$/.test(key)) texte = String.fromCharCode(code & 31);
    else if (key === " ") texte = "\0";
    else if (key === "?") texte = "\x7f";
  }
  return texte && alt && !(key === "Tab" && maj) ? "\x1b" + texte : texte;
}

export function texteColle(texte, encadre = false) {
  const contenu = texte.replace(/\r\n|\n/g, "\r");
  return encadre ? "\x1b[200~" + contenu.replace(/[\x1b\x9b]/g, "") + "\x1b[201~" : contenu;
}
