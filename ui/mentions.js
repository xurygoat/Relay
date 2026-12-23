export function brancher(champ, { noms = [], fichiers = [] } = {}) {
  const doc = champ.ownerDocument;
  champ.setAttribute("role", "combobox");
  champ.setAttribute("aria-autocomplete", "list");
  champ.setAttribute("aria-expanded", "false");
  const liste = doc.createElement("ul");
  liste.id = `mentions-${Math.random().toString(36).slice(2)}`;
  liste.className = "mentions-liste";
  liste.setAttribute("role", "listbox");
  liste.hidden = true;
  champ.setAttribute("aria-controls", liste.id);
  champ.insertAdjacentElement("afterend", liste);
  const pastilles = doc.createElement("div");
  pastilles.className = "mentions-fichiers";
  champ.insertAdjacentElement("afterend", pastilles);
  let choix = -1;
  let composing = false;
  let matches = [];
  const fermer = () => {
    liste.hidden = true;
    choix = -1;
    champ.setAttribute("aria-expanded", "false");
    champ.removeAttribute("aria-activedescendant");
  };
  const dessiner = () => {
    const before = champ.value.slice(0, champ.selectionStart ?? 0);
    const query = /(?:^|\s)@([^\s@]*)$/u.exec(before)?.[1];
    liste.replaceChildren(); choix = -1; matches = [];
    champ.removeAttribute("aria-activedescendant");
    if (query === undefined || composing) { fermer(); return; }
    matches = noms.filter((n) => n.toLocaleLowerCase().startsWith(query.toLocaleLowerCase()));
    if (matches.length === 0) {
      const vide = doc.createElement("li");
      vide.className = "mentions-vide";
      vide.setAttribute("role", "presentation");
      vide.textContent = "Aucun nom ne correspond.";
      liste.append(vide);
    } else {
      for (const n of matches) {
        const item = doc.createElement("li");
        item.setAttribute("role", "option");
        item.setAttribute("aria-selected", "false");
        item.id = `${liste.id}-${liste.children.length}`;
        item.textContent = `@${n}`;
        item.addEventListener("mousedown", (e) => e.preventDefault());
        item.addEventListener("click", () => choisir(n));
        liste.append(item);
      }
    }
    liste.hidden = false;
    champ.setAttribute("aria-expanded", "true");
  };
  const choisir = (nom) => {
    const start = champ.selectionStart ?? champ.value.length, before = champ.value.slice(0, start);
    const match = /(?:^|\s)@([^\s@]*)$/u.exec(before);
    if (match) { const at = before.length - match[1].length - 1; champ.setRangeText(`@${nom} `, at, start, "end"); }
    fermer();
    champ.focus();
  };
  champ.addEventListener("compositionstart", () => { composing = true; });
  champ.addEventListener("compositionend", () => { composing = false; dessiner(); });
  champ.addEventListener("input", dessiner);
  champ.addEventListener("keydown", (e) => {
    if (composing || liste.hidden) return;
    if (e.key === "Escape") { e.preventDefault(); fermer(); return; }
    const items = matches.length ? [...liste.children] : [];
    if (items.length === 0) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      choix = e.key === "ArrowDown" ? (choix + 1) % items.length : (choix > 0 ? choix : items.length) - 1;
      items.forEach((x, i) => x.setAttribute("aria-selected", String(i === choix)));
      champ.setAttribute("aria-activedescendant", items[choix].id);
      items[choix].scrollIntoView?.({ block: "nearest" });
    } else if (e.key === "Enter" && choix >= 0 && matches[choix] !== undefined) {
      e.preventDefault();
      choisir(matches[choix]);
    }
  });
  fichiers.forEach((f) => {
    const tag = doc.createElement("span"); tag.className = "mention-fichier";
    const nom = doc.createElement("span"); nom.textContent = typeof f === "string" ? f : f.path;
    const retirer = doc.createElement("button"); retirer.type = "button"; retirer.textContent = "Retirer"; retirer.setAttribute("aria-label", `Retirer ${nom.textContent}`);
    retirer.addEventListener("click", () => {
      const idx = fichiers.indexOf(f);
      if (idx >= 0) fichiers.splice(idx, 1);
      tag.remove();
    });
    tag.append(nom, retirer); pastilles.append(tag);
  });
  return { liste, pastilles };
}
