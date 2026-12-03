/**
 * App shell (design doc §3.2 / §7.3) — the persistent chrome around screens:
 * the app header, a drawer for app-wide and tab actions, and the navigation
 * dock on the main tabs. The router mounts screens into the shell's outlet.
 */

import { IconButton, StatusPill, icon, type IconName, type PillHandle } from "../kit";
import { openConnectionSheet } from "../screens/deviceSheet";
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

type Chrome = { title: string | HTMLElement } & (
  | { view: "tab"; activeTab: TabId; search: HTMLElement; add?: AddAction }
  | { view: "subpage"; backTo?: string; workspace?: boolean; hideStatus?: boolean; action?: HTMLElement }
  | { view: "standalone" | "immersive" }
);

export class Shell {
  readonly root: HTMLElement;
  readonly outlet: HTMLElement;
  private page!: HTMLElement;
  private appBarCenter!: HTMLElement;
  private appBarTrailing!: HTMLElement;
  private subpageAction: HTMLElement | undefined;
  private titleEl!: HTMLElement;
  private backBtn!: HTMLButtonElement;
  private backTo: string | undefined;
  private pill!: PillHandle;
  private bottomDock!: HTMLElement;
  private tabBar!: HTMLElement;
  private tabHighlight!: HTMLElement;
  private addButton!: HTMLButtonElement;
  private addAction: AddAction | undefined;
  private appBar!: HTMLElement;
  private router: Router | null = null;
  private menuTrigger!: HTMLButtonElement;
  private menuLayer!: HTMLElement;
  private menu!: HTMLElement;
  private menuItems!: HTMLElement;
  private menuOpen = false;
  // Actions for the current tab, below the app-wide items.
  private tabItems: TabMenuItem[] = [];

  constructor() {
    this.root = document.createElement("div");
    this.root.className = "shell";
    this.outlet = document.createElement("main");
    this.outlet.className = "shell-outlet";
    this.buildAppBar();
    this.buildTabBar();
    this.page = document.createElement("div");
    this.page.className = "shell-page";
    const content = document.createElement("div");
    content.className = "shell-page-content";
    content.append(this.appBar, this.outlet, this.bottomDock);
    this.page.appendChild(content);
    this.root.append(this.page, this.menuLayer);
    appState.subscribe(() => this.syncPill());
    this.syncPill();
  }

  attach(router: Router): void {
    this.router = router;
  }

  private buildAppBar(): void {
    this.appBar = document.createElement("header");
    this.appBar.className = "app-bar";
    const leading = document.createElement("div");
    leading.className = "app-bar-leading";
    this.backBtn = IconButton("back", { title: "Back", onClick: () => this.goBack() });
    this.backBtn.hidden = true;
    this.menuTrigger = IconButton("menu", { className: "app-bar-menu-toggle", onClick: () => this.toggleMenu() });
    this.menuTrigger.setAttribute("aria-controls", "appbar-menu");
    this.updateMenuTrigger();
    this.titleEl = document.createElement("h1");
    this.titleEl.className = "app-bar-title";
    this.titleEl.textContent = "Splanc";
    this.appBarCenter = document.createElement("div");
    this.appBarCenter.className = "app-bar-center";
    this.appBarCenter.appendChild(this.titleEl);
    this.pill = StatusPill(() => {
      this.closeMenu();
      openConnectionSheet();
    });
    this.pill.el.classList.add("app-bar-status");
    this.pill.el.setAttribute("aria-haspopup", "dialog");
    this.appBarTrailing = document.createElement("div");
    this.appBarTrailing.className = "app-bar-trailing";
    this.appBarTrailing.appendChild(this.pill.el);
    this.menuLayer = document.createElement("div");
    this.menuLayer.className = "appbar-menu-layer";
    this.menu = document.createElement("div");
    this.menu.id = "appbar-menu";
    this.menu.className = "appbar-menu";
    this.menu.inert = true;
    this.menu.setAttribute("role", "region");
    this.menu.setAttribute("aria-label", "App menu");
    const brand = document.createElement("div");
    brand.className = "appbar-menu-brand";
    const mark = document.createElement("img");
    mark.src = "icons/splash-mark.svg";
    mark.alt = "";
    const wordmark = document.createElement("span");
    wordmark.textContent = "SPLANC";
    brand.append(mark, wordmark);
    this.menuItems = document.createElement("div");
    this.menuItems.className = "appbar-menu-items";
    this.menu.append(brand, this.menuItems);
    this.menuLayer.appendChild(this.menu);
    leading.append(this.menuTrigger, this.backBtn);
    this.appBar.append(leading, this.appBarCenter, this.appBarTrailing);
    this.rebuildMenu();
    onInstallChange(() => this.rebuildMenu());
    // Screens register/clear their tab-specific items; reflect them live.
    subscribeTabMenu((items) => {
      this.tabItems = items;
      this.rebuildMenu();
    });
  }

  private rebuildMenu(): void {
    const restoreFocus = this.menuItems.contains(document.activeElement);
    this.menuItems.replaceChildren();
    // Settings (Appearance + Capture tabs) — always available.
    this.menuItems.appendChild(
      this.menuItem("settings", "Settings", () => this.router?.navigate("/settings")),
    );
    // MIDI controllers (connect + name controls) — always available.
    this.menuItems.appendChild(
      this.menuItem("midi", "MIDI controllers", () => this.router?.navigate("/settings/midi")),
    );
    // Live VJ through a bridge (all fixtures from one place, via the relay or the LAN).
    this.menuItems.appendChild(
      this.menuItem("link", "Live via bridge", () => this.router?.navigate("/bridge")),
    );
    // Performance (FUG-11): the live/predicted frame-budget panel + budget bar,
    // and from there device calibration + the profile manager. Always available
    // so it's discoverable (offline it shows the predicted cost model).
    this.menuItems.appendChild(
      this.menuItem("graph", "Performance", () => this.router?.navigate("/perf")),
    );
    const install = installMenuItem(() => this.closeMenu(true));
    if (install) this.menuItems.appendChild(install);
    // Docs: deep-links to the About screen's Documentation tab, which links out
    // to the published developer docs (and, soon, the user guide) — FUG-104.
    this.menuItems.appendChild(
      this.menuItem("help", "Docs", () => this.router?.navigate("/about?tab=docs")),
    );
    // About: project description, licensing/copyright, and open-source
    // disclosures (FUG-96). Always available.
    this.menuItems.appendChild(
      this.menuItem("info", "About", () => this.router?.navigate("/about")),
    );
    // Acid mode (FUG-106): the hands-free "just talk to your lights" surface.
    this.menuItems.appendChild(
      this.menuItem("mic", "Acid mode", () => this.router?.navigate("/acid")),
    );
    // Below the divider: actions relevant to the current tab (Maps import/export,
    // Effects "send library to debug server"), registered by the mounted screen.
    if (this.tabItems.length > 0) {
      const divider = document.createElement("div");
      divider.className = "appbar-menu-divider";
      this.menuItems.appendChild(divider);
      for (const it of this.tabItems) {
        this.menuItems.appendChild(this.menuItem(it.icon, it.label, it.onClick));
      }
    }
    if (restoreFocus) this.menuTrigger.focus({ preventScroll: true });
  }

  /** Close the menu before running the action. */
  private menuItem(iconName: IconName, label: string, onPick: () => void): HTMLButtonElement {
    const item = document.createElement("button");
    item.type = "button";
    item.className = "appbar-menu-item";
    item.append(icon(iconName));
    const span = document.createElement("span");
    span.textContent = label;
    item.appendChild(span);
    item.addEventListener("click", () => {
      this.closeMenu(true);
      onPick();
    });
    return item;
  }

  private toggleMenu(): void {
    if (this.menuOpen) {
      this.closeMenu();
      return;
    }
    this.menuOpen = true;
    this.updateMenuTrigger();
    this.menu.inert = false;
    this.outlet.inert = this.bottomDock.inert = true;
    this.appBarCenter.inert = this.pill.el.inert = true;
    this.menuLayer.classList.add("appbar-menu-layer--open");
    this.menuTrigger.focus({ preventScroll: true });
    this.menu.scrollTop = 0;
    document.addEventListener("click", this.onDocClick);
    document.addEventListener("keydown", this.onDocKeyDown);
  }
  private closeMenu(restoreFocus = false): void {
    if (!this.menuOpen) return;
    this.menuOpen = false;
    this.updateMenuTrigger();
    if (restoreFocus) this.menuTrigger.focus({ preventScroll: true });
    this.menu.inert = true;
    this.outlet.inert = this.bottomDock.inert = false;
    this.appBarCenter.inert = this.pill.el.inert = false;
    this.menuLayer.classList.remove("appbar-menu-layer--open");
    document.removeEventListener("click", this.onDocClick);
    document.removeEventListener("keydown", this.onDocKeyDown);
  }
  private updateMenuTrigger(): void {
    const label = this.menuOpen ? "Close menu" : "Menu";
    this.menuTrigger.title = label;
    this.menuTrigger.setAttribute("aria-label", label);
    this.menuTrigger.setAttribute("aria-expanded", String(this.menuOpen));
  }
  private onDocClick = (ev: MouseEvent): void => {
    const target = ev.target as Node;
    if (!this.menu.contains(target) && !this.menuTrigger.contains(target)) {
      this.closeMenu(this.page.contains(target));
    }
  };
  private onDocKeyDown = (ev: KeyboardEvent): void => {
    if (ev.defaultPrevented) return;
    if (ev.key === "Escape") {
      ev.preventDefault();
      this.closeMenu(true);
    } else if (ev.key === "Tab") {
      const last = this.menu.querySelector<HTMLButtonElement>("button:last-child");
      if (!last) return;
      const from = ev.shiftKey ? this.menuTrigger : last;
      if (document.activeElement === from) {
        ev.preventDefault();
        (ev.shiftKey ? last : this.menuTrigger).focus();
      }
    }
  };

  private goBack(): void {
    const router = this.router;
    if (!router) return;
    if (this.backTo && router.origin() !== this.backTo) router.replace(this.backTo);
    else router.back();
  }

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
  setChrome(opts: Chrome): void {
    this.closeMenu();
    const focused = document.activeElement;
    const headerFocused = focused === this.backBtn || focused === this.menuTrigger ||
      this.titleEl.contains(focused) || this.subpageAction?.contains(focused);
    const subpage = opts.view === "subpage";
    const tab = opts.view === "tab";
    this.titleEl.replaceChildren(opts.title);
    this.appBar.classList.toggle("app-bar--search", tab);
    this.appBarCenter.replaceChildren(this.titleEl, ...(tab ? [opts.search] : []));
    this.subpageAction?.remove();
    this.subpageAction = subpage ? opts.action : undefined;
    if (this.subpageAction) this.appBarTrailing.appendChild(this.subpageAction);
    this.pill.el.hidden = subpage && opts.hideStatus === true;
    this.backBtn.hidden = !subpage;
    this.menuTrigger.hidden = subpage;
    this.backTo = subpage ? opts.backTo : undefined;
    this.bottomDock.hidden = !tab;
    this.root.classList.toggle("shell--overlay", opts.view === "immersive");
    this.root.classList.toggle("shell--workspace", subpage && opts.workspace === true);
    this.addAction = tab ? opts.add : undefined;
    this.addButton.hidden = !this.addAction;
    this.addButton.title = this.addAction?.label ?? "";
    this.addButton.setAttribute("aria-label", this.addButton.title);
    this.syncTabs(tab ? opts.activeTab : undefined);
    if (headerFocused && opts.view !== "immersive") {
      (subpage ? this.backBtn : this.menuTrigger).focus({ preventScroll: true });
    }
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
    const label = `Connection: ${s.text}`;
    this.pill.el.setAttribute("aria-label", label);
    this.pill.el.title = label;
  }
}
