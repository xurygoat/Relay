export function brancher(champ, { noms = [], fichiers = [] } = {}) {
  const doc = champ.ownerDocument;
  champ.setAttribute("role", "combobox");
  champ.setAttribute("aria-autocomplete", "list");
  champ.setAttribute("aria-expanded", "false");
  const liste = doc.createElement("ul");
  liste.id = `mentions-${Math.random().toString(36).slice(2)}`;
  liste.setAttribute("role", "listbox");
  liste.hidden = true;
  champ.setAttribute("aria-controls", liste.id);
  champ.insertAdjacentElement("afterend", liste);
  const pastilles = doc.createElement("div");
  pastilles.className = "mentions-fichiers";
  champ.insertAdjacentElement("afterend", pastilles);
  let choix = -1;
  let composing = false;
  const dessiner = () => {
    const before = champ.value.slice(0, champ.selectionStart ?? 0);
    const query = /(?:^|\s)@([^\s@]*)$/u.exec(before)?.[1];
    liste.replaceChildren(); choix = -1;
    if (query === undefined || composing) { liste.hidden = true; champ.setAttribute("aria-expanded", "false"); champ.removeAttribute("aria-activedescendant"); return; }
    const matches = noms.filter((n) => n.toLocaleLowerCase().startsWith(query.toLocaleLowerCase()));
    for (const n of matches) {
      const item = doc.createElement("li"); item.setAttribute("role", "option"); item.id = `${liste.id}-${liste.children.length}`; item.textContent = `@${n}`;
      item.addEventListener("mousedown", (e) => e.preventDefault());
      item.addEventListener("click", () => choisir(n)); liste.append(item);
    }
    liste.hidden = matches.length === 0; champ.setAttribute("aria-expanded", String(!liste.hidden));
  };
  const choisir = (nom) => {
    const start = champ.selectionStart ?? champ.value.length, before = champ.value.slice(0, start);
    const match = /(?:^|\s)@([^\s@]*)$/u.exec(before);
    if (match) { const at = before.length - match[0].length + (match[0].startsWith(" ") ? 1 : 0); champ.setRangeText(`@${nom} `, at, start, "end"); }
    liste.hidden = true; champ.setAttribute("aria-expanded", "false"); champ.focus();
  };
  champ.addEventListener("compositionstart", () => { composing = true; });
  champ.addEventListener("compositionend", () => { composing = false; dessiner(); });
  champ.addEventListener("input", dessiner);
  champ.addEventListener("keydown", (e) => {
    if (composing || liste.hidden) return;
    const items = [...liste.children];
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); choix = (choix + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length; items.forEach((x, i) => x.setAttribute("aria-selected", String(i === choix))); champ.setAttribute("aria-activedescendant", items[choix].id); }
    else if (e.key === "Enter" && choix >= 0) { e.preventDefault(); choisir(noms.filter((n) => n.toLocaleLowerCase().startsWith(/(?:^|\s)@([^\s@]*)$/u.exec(champ.value.slice(0, champ.selectionStart ?? 0))?.[1]?.toLocaleLowerCase() ?? ""))[choix]); }
    else if (e.key === "Escape") { liste.hidden = true; champ.setAttribute("aria-expanded", "false"); }
  });
  fichiers.forEach((f, i) => {
    const tag = doc.createElement("span"); tag.className = "mention-fichier";
    const nom = doc.createElement("span"); nom.textContent = typeof f === "string" ? f : f.path;
    const retirer = doc.createElement("button"); retirer.type = "button"; retirer.textContent = "Retirer"; retirer.setAttribute("aria-label", `Retirer ${nom.textContent}`);
    retirer.addEventListener("click", () => { fichiers.splice(i, 1); tag.remove(); });
    tag.append(nom, retirer); pastilles.append(tag);
  });
  return { liste, pastilles };
}
