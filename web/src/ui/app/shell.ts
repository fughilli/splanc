/**
 * App shell (design doc §3.2 / §7.3) — the persistent chrome around screens:
 * a top app bar (contextual title + back affordance + device status pill) and
 * a bottom tab bar (Effects / Maps / Device). The router mounts screens into
 * the shell's outlet.
 *
 * Per the owner's DECISION (§9 Q1): the device surface is BOTH an app-bar pill
 * AND a tab — tapping either opens the device sheet.
 */

import { IconButton, StatusPill, icon, type IconName, type PillHandle } from "../kit";
import { openDeviceSheet } from "../screens/deviceSheet";
import { installMenuItem, onInstallChange } from "./pwa";
import { appState } from "./state";
import { subscribeTabMenu, type TabMenuItem } from "./tabMenu";
import type { Router } from "./router";

type TabId = "effects" | "maps" | "device";

interface Tab {
  id: TabId;
  label: string;
  icon: IconName;
  route: string;
}

// Effects first: it's the home (see my fixture → pick an effect → tune it).
const TABS: Tab[] = [
  { id: "effects", label: "Effects", icon: "sparkles", route: "/effects" },
  { id: "maps", label: "Maps", icon: "map", route: "/maps" },
  { id: "device", label: "Devices", icon: "device", route: "/devices" },
];

export interface AddAction {
  label: string;
  run: () => void;
}

export class Shell {
  readonly root: HTMLElement;
  readonly outlet: HTMLElement;
  private titleEl!: HTMLElement;
  private backBtn!: HTMLButtonElement;
  private pill!: PillHandle;
  private bottomDock!: HTMLElement;
  private tabBar!: HTMLElement;
  private tabHighlight!: HTMLElement;
  private addButton!: HTMLButtonElement;
  private addAction: AddAction | undefined;
  private appBar!: HTMLElement;
  private router: Router | null = null;
  // App-bar ⋯ overflow menu (currently the PWA install entry).
  private menuWrap!: HTMLElement;
  private kebab!: HTMLButtonElement;
  private menu!: HTMLElement;
  private menuOpen = false;
  // Context-relevant ⋯ items for the current tab (below the divider).
  private tabItems: TabMenuItem[] = [];

  constructor() {
    this.root = document.createElement("div");
    this.root.className = "shell";
    this.outlet = document.createElement("main");
    this.outlet.className = "shell-outlet";
    this.buildAppBar();
    this.buildTabBar();
    this.root.append(this.appBar, this.outlet, this.bottomDock);
    appState.subscribe(() => this.syncPill());
    this.syncPill();
  }

  attach(router: Router): void {
    this.router = router;
  }

  private buildAppBar(): void {
    this.appBar = document.createElement("header");
    this.appBar.className = "app-bar";
    this.backBtn = IconButton("back", { title: "Back", onClick: () => this.router?.back() });
    this.backBtn.style.display = "none";
    this.titleEl = document.createElement("h1");
    this.titleEl.className = "app-bar-title";
    this.titleEl.textContent = "Splanc";
    this.pill = StatusPill(() => openDeviceSheet());
    // ⋯ overflow menu (anchored popup). Holds the PWA install action; the whole
    // affordance hides itself when there's nothing to offer.
    this.menuWrap = document.createElement("div");
    this.menuWrap.className = "appbar-menu-wrap";
    this.kebab = IconButton("more", { title: "More", onClick: () => this.toggleMenu() });
    this.kebab.setAttribute("aria-expanded", "false");
    this.kebab.setAttribute("aria-controls", "appbar-menu");
    this.menu = document.createElement("div");
    this.menu.id = "appbar-menu";
    this.menu.className = "appbar-menu";
    this.menu.inert = true;
    this.menuWrap.append(this.kebab, this.menu);
    this.appBar.append(this.backBtn, this.titleEl, this.pill.el, this.menuWrap);
    this.rebuildMenu();
    onInstallChange(() => this.rebuildMenu());
    // Screens register/clear their tab-specific items; reflect them live.
    subscribeTabMenu((items) => {
      this.tabItems = items;
      this.rebuildMenu();
    });
  }

  /** Repopulate the ⋯ menu and hide the whole affordance when it's empty. */
  private rebuildMenu(): void {
    this.menu.replaceChildren();
    // Settings (Appearance + Capture tabs) — always available.
    this.menu.appendChild(
      this.menuItem("settings", "Settings", () => this.router?.navigate("/settings")),
    );
    // MIDI controllers (connect + name controls) — always available.
    this.menu.appendChild(
      this.menuItem("midi", "MIDI controllers", () => this.router?.navigate("/settings/midi")),
    );
    // Live VJ through a bridge (all fixtures from one place, via the relay or the LAN).
    this.menu.appendChild(
      this.menuItem("link", "Live via bridge", () => this.router?.navigate("/bridge")),
    );
    // Performance (FUG-11): the live/predicted frame-budget panel + budget bar,
    // and from there device calibration + the profile manager. Always available
    // so it's discoverable (offline it shows the predicted cost model).
    this.menu.appendChild(
      this.menuItem("graph", "Performance", () => this.router?.navigate("/perf")),
    );
    const install = installMenuItem(() => this.closeMenu());
    if (install) this.menu.appendChild(install);
    // Docs: deep-links to the About screen's Documentation tab, which links out
    // to the published developer docs (and, soon, the user guide) — FUG-104.
    this.menu.appendChild(
      this.menuItem("help", "Docs", () => this.router?.navigate("/about?tab=docs")),
    );
    // About: project description, licensing/copyright, and open-source
    // disclosures (FUG-96). Always available.
    this.menu.appendChild(
      this.menuItem("info", "About", () => this.router?.navigate("/about")),
    );
    // Acid mode (FUG-106): the hands-free "just talk to your lights" surface.
    this.menu.appendChild(
      this.menuItem("mic", "Acid mode", () => this.router?.navigate("/acid")),
    );
    // Below the divider: actions relevant to the current tab (Maps import/export,
    // Effects "send library to debug server"), registered by the mounted screen.
    if (this.tabItems.length > 0) {
      const divider = document.createElement("div");
      divider.className = "appbar-menu-divider";
      this.menu.appendChild(divider);
      for (const it of this.tabItems) {
        this.menu.appendChild(this.menuItem(it.icon, it.label, it.onClick));
      }
    }
    const hasItems = this.menu.childElementCount > 0;
    this.menuWrap.style.display = hasItems ? "" : "none";
    if (!hasItems) this.closeMenu();
  }

  /** Build a ⋯-menu row (icon + label) that closes the menu, then runs `onPick`. */
  private menuItem(iconName: IconName, label: string, onPick: () => void): HTMLButtonElement {
    const item = document.createElement("button");
    item.type = "button";
    item.className = "appbar-menu-item";
    item.append(icon(iconName));
    const span = document.createElement("span");
    span.textContent = label;
    item.appendChild(span);
    item.addEventListener("click", () => {
      this.closeMenu();
      onPick();
    });
    return item;
  }

  private toggleMenu(): void {
    if (this.menuOpen) this.closeMenu();
    else this.openMenu();
  }
  private openMenu(): void {
    this.menuOpen = true;
    this.kebab.setAttribute("aria-expanded", "true");
    this.menu.inert = false;
    this.menu.classList.add("appbar-menu--open");
    document.addEventListener("click", this.onDocClick);
    document.addEventListener("keydown", this.onDocKeyDown);
  }
  private closeMenu(): void {
    this.menuOpen = false;
    this.kebab.setAttribute("aria-expanded", "false");
    this.menu.inert = true;
    this.menu.classList.remove("appbar-menu--open");
    document.removeEventListener("click", this.onDocClick);
    document.removeEventListener("keydown", this.onDocKeyDown);
  }
  private onDocClick = (ev: MouseEvent): void => {
    if (!this.menuWrap.contains(ev.target as Node)) this.closeMenu();
  };
  private onDocKeyDown = (ev: KeyboardEvent): void => {
    if (ev.key !== "Escape" || ev.defaultPrevented) return;
    ev.preventDefault();
    this.closeMenu();
    this.kebab.focus();
  };

  private buildTabBar(): void {
    this.bottomDock = document.createElement("div");
    this.bottomDock.className = "bottom-dock";
    this.tabBar = document.createElement("nav");
    this.tabBar.className = "tab-bar";
    this.tabBar.setAttribute("aria-label", "Main navigation");
    this.tabHighlight = document.createElement("span");
    this.tabHighlight.className = "tab-highlight";
    this.tabHighlight.setAttribute("aria-hidden", "true");
    this.tabHighlight.hidden = true;
    this.tabBar.appendChild(this.tabHighlight);
    for (const tab of TABS) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "tab";
      btn.dataset["tab"] = tab.id;
      const glyph = icon(tab.icon);
      glyph.classList.add("tab-icon");
      const label = document.createElement("span");
      label.className = "tab-label";
      label.textContent = tab.label;
      btn.append(glyph, label);
      btn.addEventListener("click", () => this.router?.navigate(tab.route));
      this.tabBar.appendChild(btn);
    }
    this.addButton = IconButton("plus", { className: "tab-add", onClick: () => this.addAction?.run() });
    this.addButton.hidden = true;
    this.bottomDock.append(this.tabBar, this.addButton);
    const tabBarObserver = new ResizeObserver(() => this.positionTabHighlight());
    tabBarObserver.observe(this.tabBar);
  }

  /** Configure the app bar for the mounted screen. */
  setChrome(opts: {
    title: string;
    back?: boolean;
    tabs?: boolean;
    overlay?: boolean;
    activeTab?: TabId;
    add?: AddAction;
  }): void {
    this.closeMenu();
    this.titleEl.textContent = opts.title;
    this.backBtn.style.display = opts.back ? "" : "none";
    this.bottomDock.hidden = opts.tabs === false || opts.overlay === true;
    this.root.classList.toggle("shell--overlay", opts.overlay === true);
    this.addAction = opts.add;
    this.addButton.hidden = !opts.add;
    this.addButton.title = opts.add?.label ?? "";
    this.addButton.setAttribute("aria-label", this.addButton.title);
    this.syncTabs(opts.activeTab);
  }

  private syncTabs(tab?: TabId): void {
    for (const btn of Array.from(this.tabBar.querySelectorAll<HTMLElement>(".tab"))) {
      const active = btn.dataset["tab"] === tab;
      btn.classList.toggle("tab--active", active);
      if (active) btn.setAttribute("aria-current", "page");
      else btn.removeAttribute("aria-current");
    }
    this.positionTabHighlight();
  }

  private positionTabHighlight(): void {
    const tab = this.tabBar.querySelector<HTMLElement>(".tab--active");
    const width = tab?.offsetWidth;
    if (!tab || !width) return;
    this.tabHighlight.style.transform = `translateX(${tab.offsetLeft}px)`;
    this.tabHighlight.style.width = `${width}px`;
    this.tabHighlight.hidden = false;
  }

  private syncPill(): void {
    const s = appState.status;
    this.pill.set(s.state, s.text);
  }
}
