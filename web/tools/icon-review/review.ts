import "./review.css";
import { icon, iconNames, installIconSprite, type IconName } from "../../src/ui/kit/icons";
import { candidateIcons } from "./candidateIcons";
import inventory from "./inventory.json";
import { outsideSprite } from "./outsideSprite";
import { previousIcons } from "./previous";
import { proposals, scenes, type OptionName, type OriginalIconName } from "./proposals";

const element = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const screen = element<HTMLIFrameElement>("screen");
const topics = element<HTMLUListElement>("topics");
const scenePicker = element<HTMLSelectElement>("scene");
const previewState = element("preview-state");
const themeButton = element<HTMLButtonElement>("theme");
const sceneLink = element<HTMLAnchorElement>("app-link");
const stages = Array.from(document.querySelectorAll<HTMLInputElement>('[name="stage"]'));
const requestedDecision = new URLSearchParams(location.search).get("decision");
const initialDecision = proposals.findIndex(proposal => proposal.id === requestedDecision);
const names = [...iconNames].sort();
const proposalsByIcon = new Map(proposals.map(proposal => [proposal.icon, proposal]));
const selections = new Map<IconName, OptionName>();
const optionLabels: Record<string, string> = {
  "adjustments-alt": "Vertical faders",
  "adjustments-horizontal": "Horizontal sliders",
  "arrow-down-to-arc": "Arrow into tray",
  "arrows-cross": "Crossing arrows",
  "book-2": "Book",
  "box-model-2": "Room outline",
  "brightness-up": "Flash of light",
  "bulb": "Light bulb",
  "chart-scatter-3d": "3D point cloud",
  "dialpad": "Pad grid",
  "file-download": "File with download arrow",
  "fixture-controller": "Splanc Mini controller",
  "git-fork": "Branching nodes",
  "grid-dots": "Dot grid",
  "lamp-2": "Spotlight",
  "player-eject": "Eject symbol",
  "server": "Rack hardware",
  "share-2": "Share arrow",
  "sparkles-2": "Alternate sparkles",
  "topology-star-2": "Network hub",
};
let stage = "current";
let theme = "dark";
let topicIndex = Math.max(0, initialDecision);
let observer: MutationObserver | undefined;
let previewDocument: Document | null = null;
let openedSteps = 0;
let loadedSceneScript = false;
let raf = 0;
let sceneLoad = 0;

installIconSprite();

function outlines(inner: string, width: number): SVGGElement {
  const g = document.createElementNS("http://www.w3.org/2000/svg", "g");
  g.setAttribute("fill", "none");
  g.setAttribute("stroke", "currentColor");
  g.setAttribute("stroke-width", String(width));
  g.setAttribute("stroke-linecap", "round");
  g.setAttribute("stroke-linejoin", "round");
  g.innerHTML = inner;
  return g;
}

function sample(inner: string, width = 2): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.append(outlines(inner, width));
  return svg;
}

function appendOptions(select: HTMLSelectElement, values: readonly { id: string; title: string }[]) {
  for (const value of values) select.add(new Option(value.title, value.id));
}

appendOptions(scenePicker, scenes);

const topicButtons = proposals.map((proposal, index) => {
  const item = document.createElement("li");
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = proposal.title;
  button.setAttribute("aria-controls", "finding");
  button.addEventListener("click", () => chooseTopic(index));
  item.append(button);
  topics.append(item);
  return button;
});
topicButtons[topicIndex]!.setAttribute("aria-current", "true");

function optionLabel(name: string): string {
  return optionLabels[name] ?? name[0]!.toUpperCase() + name.slice(1).replaceAll("-", " ");
}

function currentProposal() {
  return proposals[topicIndex]!;
}

function currentScene() {
  return scenes.find(scene => scene.id === scenePicker.value)!;
}

function setStage(value: string) {
  stage = value;
  for (const control of stages) control.checked = control.value === stage;
}

function renderFinding() {
  const proposal = currentProposal();
  const chosen = (stage === "options" && selections.get(proposal.icon)) || proposal.options[0];
  const name = document.createElement("h2");
  name.textContent = proposal.title;
  const issue = document.createElement("p");
  issue.textContent = proposal.issue;
  const choices = document.createElement("div");
  choices.className = "options";
  const reason = document.createElement("p");
  reason.className = "reason";
  const label = document.createElement("strong");
  label.textContent = "Decision. ";
  reason.append(label, proposal.reasoning);
  for (const [index, option] of proposal.options.entries()) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "option";
    button.setAttribute("aria-pressed", String(option === chosen));
    const text = document.createElement("span");
    text.textContent = optionLabel(option);
    button.title = option;
    button.append(sample(candidateIcons[option]!), text);
    if (index === 0) {
      const preferred = document.createElement("small");
      preferred.textContent = "In app";
      button.append(preferred);
    }
    button.addEventListener("click", () => {
      selections.set(proposal.icon, option);
      setStage("options");
      for (const [choice, button] of Array.from(choices.children).entries()) {
        button.setAttribute("aria-pressed", String(proposal.options[choice] === option));
      }
      refreshPreview();
    });
    choices.append(button);
  }
  element("finding").replaceChildren(name, issue, choices, reason);
  element<HTMLButtonElement>("previous").disabled = topicIndex === 0;
  element<HTMLButtonElement>("next").disabled = topicIndex === proposals.length - 1;
}

function chooseTopic(index: number) {
  const button = topicButtons[index];
  if (!button) return;
  const reselect = index === topicIndex;
  topicButtons[topicIndex]!.removeAttribute("aria-current");
  topicIndex = index;
  button.setAttribute("aria-current", "true");
  const listBounds = topics.getBoundingClientRect();
  const buttonBounds = button.getBoundingClientRect();
  if (buttonBounds.top < listBounds.top) topics.scrollTop += buttonBounds.top - listBounds.top;
  if (buttonBounds.bottom > listBounds.bottom) topics.scrollTop += buttonBounds.bottom - listBounds.bottom;
  const scene = currentProposal().scene;
  setStage("current");
  renderFinding();
  if (scenePicker.value !== scene || reselect) {
    scenePicker.value = scene;
    loadScene();
  } else refreshPreview();
}

function seedDemoPreferences() {
  localStorage.setItem("ledmapper.tour", JSON.stringify({ dismissed: true, hintSeen: true, completed: [] }));
  localStorage.setItem("ledmapper.aiHintDismissed", "1");
  const key = "ledmapper.appearance";
  let appearance = {};
  try {
    appearance = JSON.parse(localStorage.getItem(key) ?? "{}");
  } catch {
    // Preview startup also works after a malformed appearance setting.
  }
  localStorage.setItem(key, JSON.stringify({ ...appearance, mode: theme, splash: false }));
}

function loadScene() {
  const scene = currentScene();
  seedDemoPreferences();
  if (scene.id === "diagnostics") localStorage.setItem("ledmapper.debugSettings", "1");
  observer?.disconnect();
  previewDocument = null;
  openedSteps = 0;
  loadedSceneScript = false;
  screen.classList.toggle("tab-preview", scene.id === "device-tab");
  previewState.textContent = "Loading demo screen…";
  const url = new URL("/", location.origin);
  url.searchParams.set("demo", scene.demo);
  url.hash = scene.route;
  sceneLink.href = url.href;
  // Each scene gets a fresh document even when the route only differs by hash.
  url.searchParams.set("iconReview", String(++sceneLoad));
  screen.src = url.href;
}

const appIconNames = new WeakMap<SVGUseElement, IconName>();

function originalIcon(name: IconName, use?: SVGUseElement): OriginalIconName | undefined {
  const proposal = proposalsByIcon.get(name);
  const override = use && proposal?.originalOverrides?.find(original => {
    if (original.route && !original.route.test(use.ownerDocument.location?.hash ?? "")) return false;
    const context = original.selector ? use.closest(original.selector) : use.parentElement;
    return context && (!original.label || context.textContent?.trim() === original.label);
  });
  if (override) return override.icon;
  if (proposal) return proposal.original;
  if (name === "file-export") return "download";
  if (Object.hasOwn(previousIcons, name)) return name as OriginalIconName;
}

function addReviewSymbols(sprite: Element) {
  const doc = sprite.ownerDocument;
  const group = doc.createElementNS("http://www.w3.org/2000/svg", "g");
  group.id = "review-symbols";
  const add = (paths: Record<string, string>, prefix: string, width: number) => {
    for (const [name, inner] of Object.entries(paths)) {
      const symbol = doc.createElementNS("http://www.w3.org/2000/svg", "symbol");
      symbol.id = prefix + name;
      symbol.setAttribute("viewBox", "0 0 24 24");
      symbol.append(outlines(inner, width));
      group.append(symbol);
    }
  };
  add(previousIcons, "review-before-", 1.5);
  add(candidateIcons, "review-option-", 2);
  sprite.append(group);
}

function refreshPreview() {
  const doc = previewDocument;
  if (!doc?.querySelector(".shell-outlet > *")) return;
  const sprite = doc.querySelector("symbol[id^='ic-']")?.parentElement;
  if (!sprite) return;
  const scene = currentScene();
  const steps = typeof scene.open === "string" ? [scene.open] : scene.open ?? [];
  for (const selector of steps.slice(openedSteps)) {
    const control = doc.querySelector<HTMLElement>(selector);
    if (!control) break;
    openedSteps++;
    control.click();
  }
  if (scene.script && !loadedSceneScript) {
    loadedSceneScript = true;
    const script = doc.createElement("script");
    script.type = "module";
    script.src = new URL(scene.script, import.meta.url).href;
    doc.body.append(script);
  }

  if (!doc.getElementById("review-symbols")) addReviewSymbols(sprite);
  // Reproduce the original transfer icon's surface cut where it appeared.
  if (!doc.getElementById("review-original-style")) {
    const style = doc.createElement("style");
    style.id = "review-original-style";
    style.textContent = `
      .review-before .k-btn { --icon-cut: var(--accent); }
      .review-before .k-btn--quiet { --icon-cut: var(--surface-2); }
      .review-before .k-btn--danger { --icon-cut: var(--err); }
    `;
    doc.head.append(style);
  }

  const proposal = currentProposal();
  const chosen = (stage === "options" && selections.get(proposal.icon)) || proposal.options[0];
  doc.documentElement.classList.toggle("review-before", stage === "before");
  let matched = 0;
  for (const use of doc.querySelectorAll<SVGUseElement>("use")) {
    const href = use.getAttribute("href");
    if (href?.startsWith("#ic-")) appIconNames.set(use, href.slice(4) as IconName);
    const name = appIconNames.get(use);
    if (!name) continue;
    if (name === proposal.icon && use.closest("svg")?.getClientRects().length) matched++;
    const old = stage === "before" ? originalIcon(name, use) : undefined;
    const option = stage === "options" ? selections.get(name) : undefined;
    const next = old ? `#review-before-${old}` : option ? `#review-option-${option}` : `#ic-${name}`;
    if (href !== next) use.setAttribute("href", next);
  }
  previewState.textContent = stage === "before"
    ? "Original icons · demo data"
    : matched > 0
      ? `${optionLabel(chosen)} in context · ${matched} ${matched === 1 ? "match" : "matches"}`
      : "Open this decision’s control in the preview or choose another app screen.";
}

screen.addEventListener("load", () => {
  observer?.disconnect();
  previewDocument = screen.contentDocument;
  if (!previewDocument?.body) return;
  observer = new MutationObserver(() => {
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(refreshPreview);
  });
  observer.observe(previewDocument.body, { childList: true, subtree: true, attributeFilter: ["hidden", "style", "class"] });
  refreshPreview();
});

scenePicker.addEventListener("change", loadScene);
element("previous").addEventListener("click", () => chooseTopic(topicIndex - 1));
element("next").addEventListener("click", () => chooseTopic(topicIndex + 1));
for (const control of stages) {
  control.addEventListener("change", () => {
    setStage(control.value);
    renderFinding();
    refreshPreview();
  });
}
themeButton.addEventListener("click", () => {
  theme = theme === "dark" ? "light" : "dark";
  themeButton.setAttribute("aria-pressed", String(theme === "light"));
  themeButton.textContent = theme === "dark" ? "Light theme" : "Dark theme";
  loadScene();
});
element("wide").addEventListener("click", () => {
  const frame = screen.parentElement!;
  const wide = frame.classList.toggle("wide");
  element("wide").setAttribute("aria-pressed", String(wide));
  element("wide").textContent = wide ? "Phone width" : "Wider";
});

const useCounts = new Map<string, number>();
for (const row of inventory) useCounts.set(row.name, (useCounts.get(row.name) ?? 0) + 1);

function renderIcons() {
  const query = element<HTMLInputElement>("icon-search").value.trim().toLowerCase();
  const icons = element("icon-grid");
  icons.replaceChildren();
  icons.style.setProperty("--pair-size", `${element<HTMLSelectElement>("icon-size").value}px`);
  for (const name of names.filter(name => name.includes(query))) {
    const tile = document.createElement("div");
    tile.className = "glyph";
    const pair = document.createElement("div");
    pair.className = "glyph-pair";
    const oldIcon = document.createElement("span");
    const original = originalIcon(name);
    if (original) oldIcon.append(sample(previousIcons[original], 1.5), "Before");
    else oldIcon.textContent = "New";
    const newIcon = document.createElement("span");
    newIcon.append(icon(name), "Current");
    const label = document.createElement("code");
    label.textContent = name;
    const count = document.createElement("small");
    const n = useCounts.get(name) ?? 0;
    count.textContent = n === 0 ? "No callers found" : `${n} ${n === 1 ? "reference" : "references"}`;
    pair.append(oldIcon, newIcon);
    tile.append(pair, label, count);
    icons.append(tile);
  }
  if (!icons.childElementCount) icons.textContent = "No icons match.";
}

function renderCatalog() {
  const query = element<HTMLInputElement>("use-search").value.trim().toLowerCase();
  const grouped = new Map<string, typeof inventory>();
  for (const use of inventory) {
    if (query && ![use.name, use.file, use.snippet].join(" ").toLowerCase().includes(query)) continue;
    const rows = grouped.get(use.file) ?? [];
    rows.push(use);
    grouped.set(use.file, rows);
  }
  const listing = element("use-list");
  listing.replaceChildren();
  for (const [file, rows] of grouped) {
    const group = document.createElement("details");
    const summary = document.createElement("summary");
    const count = document.createElement("small");
    count.textContent = String(rows.length);
    group.open = query.length > 0;
    summary.append(file.replace("web/src/", ""), count);
    group.append(summary);
    for (const row of rows) {
      const item = document.createElement("div");
      item.className = "usage";
      const label = document.createElement("span");
      label.append(icon(row.name as IconName), ` ${row.name} · L${row.line}`);
      const source = document.createElement("code");
      source.textContent = row.snippet;
      item.append(label, source);
      group.append(item);
    }
    listing.append(group);
  }
  const supplemental = element("outside-list");
  supplemental.replaceChildren();
  for (const [title, description, source] of outsideSprite) {
    if (query && ![title, description, source].join(" ").toLowerCase().includes(query)) continue;
    const item = document.createElement("details");
    item.open = query.length > 0;
    const summary = document.createElement("summary");
    summary.textContent = title;
    const body = document.createElement("div");
    body.className = "outside";
    const text = document.createElement("p");
    text.textContent = description;
    const files = document.createElement("small");
    files.textContent = source;
    body.append(text, files);
    item.append(summary, body);
    supplemental.append(item);
  }
  if (!listing.childElementCount) listing.textContent = "No shared icon references match.";
  if (!supplemental.childElementCount) supplemental.textContent = "No other marks match.";
}

function showPage() {
  const requested = location.hash.slice(1);
  const page = ["system", "catalog"].includes(requested) ? requested : "walkthrough";
  for (const section of document.querySelectorAll<HTMLElement>("[data-page]")) {
    section.hidden = section.dataset.page !== page;
  }
  for (const link of document.querySelectorAll<HTMLAnchorElement>(".pages a")) {
    if (link.hash === `#${page}`) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  if (page === "walkthrough" && !screen.hasAttribute("src")) loadScene();
}

window.addEventListener("hashchange", showPage);
element("icon-search").addEventListener("input", renderIcons);
element("icon-size").addEventListener("change", renderIcons);
element("use-search").addEventListener("input", renderCatalog);
element("catalog-count").textContent = `${inventory.length} shared icon references across ${new Set(inventory.map(row => row.file)).size} app source files, plus an inventory of marks drawn elsewhere. Line numbers refer to this worktree.`;
renderFinding();
renderIcons();
renderCatalog();
scenePicker.value = currentProposal().scene;
setStage(stage);
showPage();
