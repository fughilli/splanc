import { IconButton, icon } from "../kit";

export function librarySearchBar(label: string, onSearch: (query: string) => void): HTMLElement {
  const bar = document.createElement("div");
  bar.className = "library-toolbar";
  bar.setAttribute("role", "search");

  const field = document.createElement("label");
  field.className = "library-search-field";
  const glyph = icon("search");
  glyph.setAttribute("aria-hidden", "true");
  const input = document.createElement("input");
  input.type = "search";
  input.placeholder = label;
  input.setAttribute("aria-label", label);
  input.enterKeyHint = "search";
  input.autocomplete = "off";
  let query = "";
  const applyQuery = (): void => {
    if (input.value === query) return;
    query = input.value;
    onSearch(query);
    // A query starts at the first match. Focusing the field or resizing the
    // viewport leaves the user's scroll position alone.
    const outlet = bar.closest(".shell")?.querySelector(".shell-outlet");
    if (outlet) outlet.scrollTop = 0;
  };
  input.addEventListener("input", (event) => {
    if (!(event instanceof InputEvent && event.isComposing)) applyQuery();
  });
  input.addEventListener("compositionend", applyQuery);
  field.append(glyph, input);
  bar.appendChild(field);
  return bar;
}

export function librarySearch<Sort extends string>(opts: {
  label: string;
  sorts: readonly (readonly [Sort, string])[];
  onSearch: (query: string) => void;
  onSort: (sort: Sort) => void;
  /** Shown before the sort menu (the list/tiles switch). */
  viewToggle?: HTMLElement;
}): { el: HTMLElement; closeSort: () => void } {
  const bar = librarySearchBar(opts.label, opts.onSearch);
  const sortControl = document.createElement("div");
  sortControl.className = "library-sort";
  const trigger = IconButton("sort", { className: "library-sort-trigger" });
  trigger.setAttribute("aria-haspopup", "menu");
  trigger.setAttribute("aria-expanded", "false");
  trigger.setAttribute("aria-controls", "library-sort-menu");
  function setSortLabel(text?: string): void {
    const label = text ? `Sort by ${text}` : "Sort";
    trigger.setAttribute("aria-label", label);
    trigger.title = label;
  }
  setSortLabel(opts.sorts[0]?.[1]);

  const menu = document.createElement("div");
  menu.id = "library-sort-menu";
  menu.className = "library-sort-menu";
  menu.inert = true;
  menu.setAttribute("role", "menu");
  menu.setAttribute("aria-label", "Sort by");
  const choices: HTMLButtonElement[] = [];
  let selected = 0;
  for (const [value, text] of opts.sorts) {
    const index = choices.length;
    const option = document.createElement("button");
    option.type = "button";
    option.tabIndex = -1;
    option.setAttribute("role", "menuitemradio");
    option.setAttribute("aria-checked", String(index === selected));
    option.textContent = text;
    option.appendChild(icon("check"));
    option.addEventListener("click", () => {
      if (selected !== index) {
        choices[selected]?.setAttribute("aria-checked", "false");
        selected = index;
        option.setAttribute("aria-checked", "true");
        setSortLabel(text);
        opts.onSort(value);
      }
      closeSort(true);
    });
    choices.push(option);
    menu.append(option);
  }

  function openSort(): void {
    trigger.setAttribute("aria-expanded", "true");
    menu.inert = false;
    sortControl.classList.add("library-sort--open");
    document.addEventListener("click", onOutsideClick);
    choices[selected]?.focus({ preventScroll: true });
  }

  function closeSort(restoreFocus = false): void {
    trigger.setAttribute("aria-expanded", "false");
    if (restoreFocus) trigger.focus({ preventScroll: true });
    menu.inert = true;
    sortControl.classList.remove("library-sort--open");
    document.removeEventListener("click", onOutsideClick);
  }

  function onOutsideClick(event: MouseEvent): void {
    if (!sortControl.contains(event.target as Node)) closeSort();
  }

  trigger.addEventListener("click", () => {
    if (menu.inert) openSort();
    else closeSort(true);
  });
  trigger.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    openSort();
  });
  menu.addEventListener("keydown", (event) => {
    if (event.key === "Escape" || event.key === "Tab") {
      if (event.key === "Escape") event.preventDefault();
      closeSort(true);
      return;
    }

    let next = choices.indexOf(document.activeElement as HTMLButtonElement);
    switch (event.key) {
      case "ArrowDown":
        next++;
        break;
      case "ArrowUp":
        next--;
        break;
      case "Home":
        next = 0;
        break;
      case "End":
        next = choices.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    choices[(next + choices.length) % choices.length]?.focus();
  });
  sortControl.append(trigger, menu);
  if (opts.viewToggle) bar.appendChild(opts.viewToggle);
  bar.appendChild(sortControl);
  return { el: bar, closeSort };
}
