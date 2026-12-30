/** Links to the privacy notice (docs/privacy.md, published at splanc.io/privacy). */

export const PRIVACY_URL = "https://splanc.io/privacy";

/** Opens in a new tab; in the native apps, in the system browser. */
export function privacyLink(text = "splanc.io/privacy"): HTMLAnchorElement {
  const a = document.createElement("a");
  a.href = PRIVACY_URL;
  a.textContent = text;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  return a;
}

/** The Privacy card of a settings tab, built with that tab's own `group` and `row`. */
export function privacyGroup(
  group: (legend: string) => HTMLElement,
  row: (name: string, hint: string, control: HTMLElement) => HTMLElement,
): HTMLElement {
  const g = group("Privacy");
  g.append(row("Privacy notice", "What Splanc stores and sends, who receives it, and how to delete it.", privacyLink()));
  return g;
}
