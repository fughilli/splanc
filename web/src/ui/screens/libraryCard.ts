export function libraryCard(className: string, key: string, onClick: () => void, ...content: Node[]): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = `library-card ${className}`;
  button.dataset["libraryKey"] = key;
  button.append(...content);
  button.addEventListener("click", () => {
    button.focus({ preventScroll: true });
    onClick();
  });
  return button;
}

export interface MapCardMeta {
  ledCount: number;
  detail: string;
  date: string;
}

export function formatMapCardDate(iso: string, includeYear = false): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    ...(includeYear ? { year: "numeric" } : {}),
  });
}

export function renderMapCardMeta(el: HTMLElement, { ledCount, detail, date }: MapCardMeta): void {
  const technical = document.createElement("span");
  technical.className = "map-card-meta-detail";
  technical.textContent = ` · ${detail}`;
  el.replaceChildren(`${ledCount} LEDs`, technical);
  if (date) el.append(` · ${date}`);
  el.classList.toggle("map-card-meta--dated", Boolean(date));
  el.title = el.textContent ?? "";
}
