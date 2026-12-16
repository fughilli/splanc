import { icon } from "../kit";

export function librarySearch<Sort extends string>(opts: {
  label: string;
  sorts: readonly (readonly [Sort, string])[];
  onSearch: (query: string) => void;
  onSort: (sort: Sort) => void;
}): HTMLElement {
  const bar = document.createElement("div");
  bar.className = "library-toolbar";
  bar.setAttribute("role", "search");

  const label = document.createElement("label");
  label.className = "library-search-label";
  label.textContent = opts.label;

  const field = document.createElement("span");
  field.className = "maps-search";
  const glyph = icon("search");
  glyph.setAttribute("aria-hidden", "true");
  const input = document.createElement("input");
  input.type = "search";
  input.placeholder = "Name or #tag";
  input.enterKeyHint = "search";
  input.autocomplete = "off";
  let query = "";
  const applyQuery = (): void => {
    if (input.value === query) return;
    query = input.value;
    opts.onSearch(query);
    // A query starts at the first match. Focusing the field or resizing the
    // viewport leaves the user's scroll position alone.
    const outlet = bar.closest(".shell-outlet");
    if (outlet) outlet.scrollTop = 0;
  };
  input.addEventListener("input", (event) => {
    if (!(event instanceof InputEvent && event.isComposing)) applyQuery();
  });
  input.addEventListener("compositionend", applyQuery);
  field.append(glyph, input);
  label.append(field);

  const sort = document.createElement("select");
  sort.className = "maps-sort";
  sort.setAttribute("aria-label", "Sort results");
  for (const [value, text] of opts.sorts) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = text;
    sort.append(option);
  }
  sort.addEventListener("change", () => opts.onSort(sort.value as Sort));
  const sortControl = document.createElement("span");
  sortControl.className = "library-sort";
  const arrow = icon("chevron");
  arrow.setAttribute("aria-hidden", "true");
  sortControl.append(sort, arrow);
  bar.append(label, sortControl);
  return bar;
}
