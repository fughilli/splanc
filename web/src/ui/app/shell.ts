/**
 * App shell (design doc §3.2 / §7.3) — the persistent chrome around screens:
 * the app header, desktop navigation rail, and the compact layout's drawer
 * and bottom dock. The router mounts screens into the shell's outlet.
 */

import { showDarkNotice } from "./showDarkNotice";
import { Button, IconButton, StatusPill, TabHighlight, icon, type IconName, type PillHandle } from "../kit";
import { DetailsMotion } from "./detailsMotion";
import { attachEdgeFade } from "./edgeFade";
import { attachRailSwipe } from "./railSwipe";
import { isAiConfigured } from "../../effects/ai/provider";
import { clearDetails, WIDE_NAV_QUERY } from "../kit/details";
import { AI_SETUP_ROUTE, AI_SETUP_TITLE } from "./aiSetupRoute";
import { installMenuItem, onInstallChange } from "./pwa";
import { isIphoneNative } from "../../net/native";
import { appState } from "./state";
import { deviceStore } from "../../store/deviceStore";
import { subscribeTabMenu, type TabMenuItem } from "./tabMenu";
import type { Router } from "./router";

type TabId = "effects" | "maps" | "device";

interface AppLink {
  label: string;
  icon: IconName;
  route: string;
}

// Effects first: it's the home (see my fixture → pick an effect → tune it).
const TABS: (AppLink & { id: TabId })[] = [
  { id: "effects", label: "Effects", icon: "sparkles", route: "/effects" },
  { id: "maps", label: "Maps", icon: "map", route: "/maps" },
  { id: "device", label: "Devices", icon: "device", route: "/devices" },
];

const APP_LINKS: AppLink[] = [
  { icon: "settings", label: "Settings", route: "/settings" },
  { icon: "midi", label: "MIDI controllers", route: "/settings/midi" },
  { icon: "bridge", label: "Live via bridge", route: "/bridge" },
  { icon: "performance", label: "Performance", route: "/perf" },
  { icon: "docs", label: "Docs", route: "/about?tab=docs" },
  { icon: "info", label: "About", route: "/about" },
  { icon: "mic", label: "Acid mode", route: "/acid" },
];

const SHOW_MODE: AppLink = { icon: "show-mode", label: "Show mode", route: "/show" };
const AI_SETUP: AppLink = { icon: "ai", label: AI_SETUP_TITLE, route: AI_SETUP_ROUTE };
const RAIL_KEY = "splanc.desktop-nav.collapsed";
const DETAILS_KEY = "splanc.desktop-details.collapsed";
const COMPACT_RAIL_QUERY = "(width < 720px), (pointer: coarse)";

function readFlag(key: string): boolean | undefined {
  try {
    const stored = localStorage.getItem(key);
    return stored === "true" || stored === "false" ? stored === "true" : undefined;
  } catch {
    return undefined; // storage can be unavailable in a private context
  }
}

function saveFlag(key: string, value: boolean): void {
  try {
    localStorage.setItem(key, String(value));
  } catch { /* Storage can be unavailable in a private context. */ }
}

function brand(): HTMLElement {
  const el = document.createElement("span");
  el.className = "appbar-menu-brand";
  const mark = document.createElement("img");
  mark.src = "icons/splash-mark.svg";
  mark.alt = "";
  const wordmark = document.createElement("span");
  wordmark.textContent = "SPLANC";
  el.append(mark, wordmark);
  return el;
}

function sectionRoute(hash: string): string {
  const [path = "", query] = hash.split("?");
  if (/^\/(map|device-map|room)(\/|$)/.test(path)) return "/maps";
  if (path === "/about" && new URLSearchParams(query).get("tab") === "docs") return "/about?tab=docs";
  return path;
}

export interface AddAction {
  label: string;
  run: () => void;
}

interface DesktopParent {
  to: string;
  label: string;
}

type Chrome = {
  title: string | HTMLElement;
  details?: { title: string; el?: HTMLElement; contentBeforeActions?: boolean };
} & (
  | { view: "tab"; activeTab: TabId; search: HTMLElement; add?: AddAction }
  | { view: "subpage"; backTo?: string; desktopParent?: DesktopParent; workspace?: boolean; hideStatus?: boolean; action?: HTMLElement }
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
  private backLabel!: HTMLElement;
  private backTo: string | undefined;
  private desktopParent: DesktopParent | undefined;
  private pill!: PillHandle;
  private bottomDock!: HTMLElement;
  private tabBar!: HTMLElement;
  private tabHighlight!: ReturnType<typeof TabHighlight>;
  private addButton!: HTMLButtonElement;
  private addAction: AddAction | undefined;
  private appBar!: HTMLElement;
  private router: Router | null = null;
  private menuTrigger!: HTMLButtonElement;
  private menuLayer!: HTMLElement;
  private menu!: HTMLElement;
  private menuItems!: HTMLElement;
  private menuOpen = false;
  private rail!: HTMLElement;
  private railToggle!: HTMLButtonElement;
  private railLinks = new Map<string, HTMLAnchorElement>();
  private railInstall!: HTMLElement;
  private aiSetup!: HTMLAnchorElement;
  private desktopStatus!: PillHandle;
  private details!: HTMLElement;
  private detailsTitle!: HTMLElement;
  private detailsAction!: HTMLButtonElement;
  private detailsContent!: HTMLElement;
  private detailsActions!: HTMLElement;
  private detailsSelection!: HTMLElement;
  private detailsToggle!: HTMLButtonElement;
  private detailsCaption!: HTMLElement;
  private detailsHome!: HTMLElement;
  private detailsMotion!: DetailsMotion;
  private detailsCollapsed = readFlag(DETAILS_KEY) ?? false;
  /** Showing icons only, or on the way there. */
  private detailsSlim = false;
  private reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  private detailsView: { el: HTMLElement; anchor: Comment } | undefined;
  private wideNav = window.matchMedia(WIDE_NAV_QUERY);
  private compactRail = window.matchMedia(COMPACT_RAIL_QUERY);
  private railCollapsedPreference: boolean | undefined;
  private activeTab: TabId | undefined;
  // Actions for the current tab, below the app-wide items.
  private tabItems: TabMenuItem[] = [];

  constructor() {
    this.root = document.createElement("div");
    this.root.className = "shell";
    this.outlet = document.createElement("main");
    this.outlet.className = "shell-outlet";
    this.buildDetails();
    this.buildRail();
    this.buildAppBar();
    this.outlet.addEventListener("scroll", () => {
      this.appBar.classList.toggle("app-bar--scrolled", this.outlet.scrollTop > 0);
    }, { passive: true });
    this.buildTabBar();
    this.page = document.createElement("div");
    this.page.className = "shell-page";
    const content = document.createElement("div");
    content.className = "shell-page-content";
    content.append(this.appBar, showDarkNotice(), this.outlet, this.bottomDock);
    this.page.append(this.rail, content, this.details);
    this.root.append(this.page, this.menuLayer);
    this.detailsMotion = new DetailsMotion({ root: this.root, page: this.page, home: this.detailsHome });
    this.syncDetailsCollapsed();
    this.wideNav.addEventListener("change", () => {
      this.closeMenu();
      this.syncBackLabel();
      this.syncRailCollapsed();
      // An open details panel moves between the column and a bottom sheet by
      // itself (kit Sheet), so a resize or unfold never discards it.
      this.placeDetails();
    });
    this.compactRail.addEventListener("change", () => this.syncRailCollapsed());
    appState.subscribe(() => this.syncPill());
    deviceStore.subscribe(() => this.syncPill());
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
    this.backBtn = IconButton("back", { title: "Back", className: "app-bar-back", onClick: () => this.goBack() });
    this.backLabel = document.createElement("span");
    this.backLabel.className = "app-bar-back-label";
    this.backBtn.append(this.backLabel);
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
      void import("../screens/deviceSheet").then(({ openConnectionSheet }) => openConnectionSheet());
    });
    this.pill.el.classList.add("app-bar-status");
    this.pill.el.setAttribute("aria-haspopup", "dialog");
    this.appBarTrailing = document.createElement("div");
    this.appBarTrailing.className = "app-bar-trailing";
    this.appBarTrailing.append(this.pill.el);
    this.menuLayer = document.createElement("div");
    this.menuLayer.className = "appbar-menu-layer";
    this.menu = document.createElement("div");
    this.menu.id = "appbar-menu";
    this.menu.className = "appbar-menu";
    this.menu.inert = true;
    this.menu.setAttribute("role", "region");
    this.menu.setAttribute("aria-label", "App menu");
    this.menuItems = document.createElement("div");
    this.menuItems.className = "appbar-menu-items";
    this.menu.append(brand(), this.menuItems);
    this.menuLayer.appendChild(this.menu);
    leading.append(this.menuTrigger, this.backBtn);
    this.appBar.append(leading, this.appBarCenter, this.appBarTrailing);
    this.updateInstall();
    onInstallChange(() => this.updateInstall());
    // Screens register/clear their tab-specific items; reflect them live.
    subscribeTabMenu((items) => {
      this.tabItems = items;
      this.rebuildMenu();
      this.rebuildDetailsActions();
    });
  }

  private buildDetails(): void {
    this.details = document.createElement("aside");
    this.details.className = "desktop-details";
    this.details.setAttribute("aria-label", "Details");
    const home = document.createElement("div");
    home.className = "desktop-details-home";
    const header = document.createElement("header");
    header.className = "desktop-details-header";
    this.detailsTitle = document.createElement("h2");
    header.append(this.detailsTitle);
    const body = document.createElement("div");
    body.className = "desktop-details-body";
    this.detailsAction = Button({ label: "", icon: "plus", block: true, onClick: () => this.addAction?.run() });
    this.detailsAction.classList.add("desktop-add");
    this.detailsAction.hidden = true;
    this.detailsActions = document.createElement("div");
    this.detailsActions.className = "desktop-details-actions";
    this.detailsContent = document.createElement("div");
    this.detailsContent.className = "desktop-details-content";
    this.detailsCaption = document.createElement("span");
    this.detailsCaption.className = "desktop-details-caption";
    this.detailsCaption.setAttribute("aria-hidden", "true"); // the visually hidden h2 says it
    this.detailsToggle = IconButton("sidebar-right", {
      className: "desktop-details-toggle",
      onClick: () => {
        const collapse = !this.detailsSlim;
        // An open map tool keeps the panel wide: put it away first.
        if (collapse) this.openTool()?.click();
        this.setDetailsCollapsed(collapse);
      },
    });
    body.append(this.detailsAction, this.detailsCaption, this.detailsToggle, this.detailsActions, this.detailsContent);
    home.append(header, body);
    this.detailsSelection = document.createElement("div");
    this.detailsSelection.className = "desktop-details-selection";
    this.details.append(home, this.detailsSelection);
    this.detailsHome = home;
    attachEdgeFade(home);
    if (typeof MutationObserver !== "undefined") {
      const observer = new MutationObserver(() => this.syncDetailsCollapsed());
      observer.observe(this.detailsSelection, { childList: true });
      observer.observe(this.detailsContent, { subtree: true, attributeFilter: ["aria-expanded"] });
    }
    this.attachDetailsSwipe();
  }

  /** The map tool whose panel is open in the details column, if any. */
  private openTool(): HTMLElement | null {
    return this.detailsContent.querySelector<HTMLElement>('.detail-tools [aria-expanded="true"]');
  }

  private setDetailsCollapsed(collapsed: boolean): void {
    this.detailsCollapsed = collapsed;
    saveFlag(DETAILS_KEY, collapsed);
    this.syncDetailsCollapsed();
  }

  /** Icons only when collapsed, but at full width while something is open in it:
   * the selected item's panel, or a map tool. */
  private syncDetailsCollapsed(): void {
    const selected = this.detailsSelection.childElementCount > 0;
    const slim = this.detailsCollapsed && !selected && !this.openTool();
    if (selected || !this.detailsCanMove()) {
      this.detailsMotion.finish(slim);
      this.root.classList.toggle("shell--details-slim", slim);
    } else if (slim !== this.detailsSlim) this.detailsMotion.settle(slim);
    this.detailsSlim = slim;
    const label = slim ? "Expand panel" : "Collapse panel to icons";
    this.detailsToggle.title = label;
    this.detailsToggle.setAttribute("aria-label", label);
    this.detailsToggle.setAttribute("aria-expanded", String(!slim));
  }

  private detailsCanMove(): boolean {
    return this.wideNav.matches && !this.reducedMotion.matches && this.root.isConnected &&
      this.detailsHome.getBoundingClientRect().width > 0;
  }

  /** Swipe the panel closed to the right and open to the left, as the rail. */
  private attachDetailsSwipe(): void {
    let startCollapsed = false;
    attachRailSwipe({
      rail: this.detailsHome,
      side: "right",
      // Not over an open tool: its sliders take horizontal drags.
      enabled: () => this.wideNav.matches && this.root.classList.contains("shell--desktop-nav") && !this.openTool(),
      collapsed: () => this.detailsSlim,
      travel: () => this.measure("var(--details-full-width)") - this.measure("var(--rail-collapsed-width)"),
      begin: (collapsed) => {
        startCollapsed = collapsed;
        if (this.detailsCanMove()) this.detailsMotion.begin();
      },
      follow: (progress) => {
        if (this.detailsMotion.active) this.detailsMotion.follow(progress);
      },
      end: (collapsed) => {
        if (collapsed !== startCollapsed) this.setDetailsCollapsed(collapsed);
        else if (this.detailsMotion.active) this.detailsMotion.settle(collapsed); // back to where it was
      },
      reducedMotion: () => this.reducedMotion.matches,
    });
  }

  private placeDetails(): void {
    if (!this.detailsView) return;
    const { el, anchor } = this.detailsView;
    const focused = document.activeElement;
    if (this.wideNav.matches) this.detailsContent.append(el);
    else anchor.parentNode?.insertBefore(el, anchor.nextSibling);
    if (focused instanceof HTMLElement && el.contains(focused)) focused.focus({ preventScroll: true });
  }

  private buildRail(): void {
    this.rail = document.createElement("aside");
    this.rail.className = "desktop-rail";
    const header = document.createElement("div");
    header.className = "desktop-rail-header";
    this.railToggle = IconButton("sidebar", {
      className: "desktop-rail-toggle",
      onClick: () => {
        const collapsed = !this.root.classList.contains("shell--rail-collapsed");
        this.railCollapsedPreference = collapsed;
        this.syncRailCollapsed();
        saveFlag(RAIL_KEY, collapsed);
      },
    });
    this.railToggle.setAttribute("aria-controls", "desktop-nav");
    const railBrand = brand();
    railBrand.setAttribute("aria-hidden", "true");
    header.append(this.railToggle, railBrand);
    const nav = document.createElement("nav");
    nav.id = "desktop-nav";
    nav.setAttribute("aria-label", "Main navigation");
    const primary = document.createElement("div");
    primary.className = "desktop-nav-primary";
    for (const tab of TABS) primary.append(this.railLink(tab));
    const secondary = document.createElement("div");
    secondary.className = "desktop-nav-secondary";
    for (const link of APP_LINKS) secondary.append(this.railLink(link));
    const tools = document.createElement("div");
    tools.className = "desktop-nav-tools";
    this.aiSetup = this.railLink(AI_SETUP);
    this.aiSetup.hidden = isAiConfigured();
    tools.append(this.railLink(SHOW_MODE), this.aiSetup);
    this.railInstall = document.createElement("div");
    this.railInstall.className = "desktop-nav-install";
    secondary.append(tools, this.railInstall);
    nav.append(primary, secondary);
    attachEdgeFade(nav);
    this.desktopStatus = StatusPill(() => {
      void import("../screens/deviceSheet").then(({ openConnectionSheet }) => openConnectionSheet());
    });
    this.desktopStatus.el.classList.add("desktop-connection");
    this.desktopStatus.el.setAttribute("aria-haspopup", "dialog");
    this.rail.append(header, nav, this.desktopStatus.el);
    this.railCollapsedPreference = readFlag(RAIL_KEY);
    this.syncRailCollapsed();
    this.attachRailSwipe();
  }

  /** Swipe right on the collapsed rail to open it, left on the open rail to close
   * it (touch and pen; railSwipe.ts holds the rules and the thresholds). */
  private attachRailSwipe(): void {
    let startCollapsed = false;
    attachRailSwipe({
      rail: this.rail,
      enabled: () => this.wideNav.matches && this.root.classList.contains("shell--desktop-nav"),
      collapsed: () => this.root.classList.contains("shell--rail-collapsed"),
      travel: () => this.measure("var(--rail-width)") - this.measure("var(--rail-collapsed-width)"),
      begin: (collapsed) => {
        startCollapsed = collapsed;
        if (this.reducedMotion.matches) return; // no live follow: it just settles on release
        // Hold the current width, show the open layout and let the finger move it.
        this.page.style.setProperty("--rail-collapse", collapsed ? "1" : "0");
        this.root.classList.add("shell--rail-dragging");
        this.root.classList.remove("shell--rail-collapsed");
      },
      follow: (progress) => this.page.style.setProperty("--rail-collapse", String(1 - progress)),
      end: (collapsed) => {
        // One style change: the column animates from where the finger left it.
        this.page.style.removeProperty("--rail-collapse");
        this.root.classList.remove("shell--rail-dragging");
        if (collapsed !== startCollapsed) {
          this.railCollapsedPreference = collapsed;
          saveFlag(RAIL_KEY, collapsed);
        }
        this.syncRailCollapsed();
      },
      reducedMotion: () => this.reducedMotion.matches,
    });
  }

  /** A CSS width in px, as the shell resolves it. */
  private measure(value: string): number {
    const probe = document.createElement("div");
    probe.style.cssText = `position:absolute;visibility:hidden;pointer-events:none;width:${value}`;
    this.root.appendChild(probe);
    const w = probe.getBoundingClientRect().width;
    probe.remove();
    return w;
  }

  private syncRailCollapsed(): void {
    const collapsed = this.railCollapsedPreference ?? (this.wideNav.matches && this.compactRail.matches);
    this.root.classList.toggle("shell--rail-collapsed", collapsed);
    const label = collapsed ? "Expand navigation" : "Collapse navigation";
    this.railToggle.title = label;
    this.railToggle.setAttribute("aria-label", label);
    this.railToggle.setAttribute("aria-expanded", String(!collapsed));
  }

  private railLink(link: AppLink): HTMLAnchorElement {
    const el = document.createElement("a");
    el.className = "desktop-nav-link";
    el.href = `#${link.route}`;
    el.title = link.label;
    el.setAttribute("aria-label", link.label);
    const label = document.createElement("span");
    label.textContent = link.label;
    el.append(icon(link.icon), label);
    el.addEventListener("click", (event) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      if (this.router) {
        event.preventDefault();
        if (location.hash !== `#${link.route}`) this.router.navigate(link.route);
      }
    });
    this.railLinks.set(link.route, el);
    return el;
  }

  private updateInstall(): void {
    this.rebuildMenu();
    const item = installMenuItem(() => {});
    if (item) {
      item.className = "desktop-nav-link desktop-install-action";
      item.title = "Install app";
      item.setAttribute("aria-label", item.title);
    }
    this.railInstall.replaceChildren(...(item ? [item] : []));
  }

  private rebuildMenu(): void {
    const restoreFocus = this.menuItems.contains(document.activeElement);
    this.menuItems.replaceChildren();
    const install = installMenuItem(() => this.closeMenu(true));
    for (const link of APP_LINKS) {
      if (link.route === "/about?tab=docs" && install) this.menuItems.appendChild(install);
      this.menuItems.appendChild(this.menuItem(link.icon, link.label, () => this.router?.navigate(link.route)));
    }
    if (this.activeTab === "effects" || this.tabItems.length > 0) {
      const divider = document.createElement("div");
      divider.className = "appbar-menu-divider";
      this.menuItems.appendChild(divider);
      if (this.activeTab === "effects") {
        this.menuItems.appendChild(this.menuItem(SHOW_MODE.icon, SHOW_MODE.label, () => this.router?.navigate(SHOW_MODE.route)));
        if (!this.aiSetup.hidden) {
          this.menuItems.appendChild(this.menuItem(AI_SETUP.icon, AI_SETUP.label, () => this.router?.navigate(AI_SETUP.route)));
        }
      }
      for (const it of this.tabItems) {
        this.menuItems.appendChild(this.menuItem(it.icon, it.label, it.onClick));
      }
    }
    if (restoreFocus) this.menuTrigger.focus({ preventScroll: true });
  }

  private rebuildDetailsActions(): void {
    this.detailsActions.replaceChildren();
    for (const item of this.tabItems) {
      const button = Button({ label: item.label, icon: item.icon, onClick: item.onClick, variant: "quiet", block: true });
      button.classList.add("desktop-details-action");
      button.title = item.label;
      this.detailsActions.append(button);
    }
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
    const to = (this.wideNav.matches ? this.desktopParent?.to : undefined) ?? this.backTo;
    if (to && router.origin() !== to) router.replace(to);
    else router.back();
  }

  private syncBackLabel(): void {
    const parent = this.wideNav.matches ? this.desktopParent : undefined;
    const label = parent ? `Back to ${parent.label}` : "Back";
    this.backBtn.title = label;
    this.backBtn.setAttribute("aria-label", label);
  }

  private buildTabBar(): void {
    this.bottomDock = document.createElement("div");
    this.bottomDock.className = "bottom-dock";
    this.tabBar = document.createElement("nav");
    this.tabBar.className = "tab-bar";
    this.tabBar.setAttribute("aria-label", "Main navigation");
    this.tabHighlight = TabHighlight();
    this.tabBar.appendChild(this.tabHighlight.el);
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
    this.appBar.classList.remove("app-bar--scrolled");
    const focused = document.activeElement;
    const headerFocused = focused === this.backBtn || focused === this.menuTrigger || this.details.contains(focused) ||
      this.titleEl.contains(focused) || this.subpageAction?.contains(focused);
    clearDetails(this.detailsSelection);
    this.detailsMotion.finish(this.detailsSlim);
    this.detailsHome.scrollTop = 0;
    this.detailsView?.anchor.remove();
    this.detailsContent.replaceChildren();
    this.detailsView = undefined;
    const subpage = opts.view === "subpage";
    const tab = opts.view === "tab";
    this.activeTab = tab ? opts.activeTab : undefined;
    this.aiSetup.hidden = isAiConfigured();
    this.rebuildMenu();
    this.outlet.setAttribute("aria-label", typeof opts.title === "string" ? opts.title : opts.title.textContent ?? "");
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
    const parentTab = this.backTo ? TABS.find((item) => item.route === this.backTo) : undefined;
    this.desktopParent = (subpage ? opts.desktopParent : undefined) ??
      (parentTab ? { to: parentTab.route, label: parentTab.label } : undefined);
    this.backLabel.textContent = this.desktopParent?.label ?? "";
    const workspace = subpage && opts.workspace === true;
    const desktopIdle = subpage && !workspace && !this.desktopParent && !opts.action;
    this.appBar.classList.toggle("app-bar--desktop-idle", desktopIdle);
    this.appBar.classList.toggle("app-bar--desktop-context", subpage && Boolean(this.desktopParent));
    this.syncBackLabel();
    this.bottomDock.hidden = !tab;
    this.root.classList.toggle("shell--status-corner", isIphoneNative());
    this.root.classList.toggle("shell--overlay", opts.view === "immersive");
    this.root.classList.toggle("shell--workspace", workspace);
    this.root.classList.toggle("shell--desktop-nav", tab || subpage);
    this.root.classList.toggle("shell--details", tab || Boolean(opts.details));
    this.detailsTitle.textContent = opts.details?.title ?? "Details";
    this.detailsCaption.textContent = tab ? "" : this.detailsTitle.textContent;
    const [first, second] = opts.details?.contentBeforeActions
      ? [this.detailsContent, this.detailsActions]
      : [this.detailsActions, this.detailsContent];
    if (first.nextElementSibling !== second) second.before(first);
    const detailsEl = opts.details?.el;
    if (detailsEl?.parentNode) {
      const anchor = document.createComment("Details");
      detailsEl.parentNode.insertBefore(anchor, detailsEl);
      this.detailsView = { el: detailsEl, anchor };
      this.placeDetails();
    }
    this.addAction = tab ? opts.add : undefined;
    this.addButton.hidden = !this.addAction;
    this.addButton.title = this.addAction?.label ?? "";
    this.addButton.setAttribute("aria-label", this.addButton.title);
    this.detailsAction.hidden = !this.addAction;
    this.detailsAction.title = this.addButton.title;
    this.detailsAction.setAttribute("aria-label", this.addButton.title);
    this.detailsAction.querySelector("span")!.textContent = this.addButton.title;
    this.syncDetailsCollapsed();
    this.detailsMotion.finish(this.detailsSlim);
    this.syncTabs(this.activeTab);
    const path = sectionRoute(location.hash.slice(1));
    const section = this.railLinks.has(path) ? path : this.desktopParent?.to ?? path;
    const activeRoute = tab ? TABS.find((item) => item.id === opts.activeTab)?.route :
      [...this.railLinks.keys()].filter((route) => section === route || section.startsWith(`${route}/`))
        .sort((a, b) => b.length - a.length)[0];
    for (const [route, link] of this.railLinks) {
      if (route === activeRoute) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    }
    if (headerFocused && opts.view !== "immersive") {
      if (this.wideNav.matches && desktopIdle) {
        if (activeRoute) this.railLinks.get(activeRoute)?.focus({ preventScroll: true });
      } else {
        (subpage ? this.backBtn : this.menuTrigger).focus({ preventScroll: true });
      }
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
    this.tabHighlight.position(this.tabBar.querySelector(".tab--active"));
  }

  private syncPill(): void {
    const s = appState.status;
    this.pill.set(s.state, s.text);
    const label = `Connection: ${s.text}`;
    this.pill.el.setAttribute("aria-label", label);
    this.pill.el.title = label;
    this.desktopStatus.set(s.state, s.text);
    this.desktopStatus.el.setAttribute("aria-label", label);
    this.desktopStatus.el.title = label;
    // Which lamp the pill is about (F5): the selected lamp's address, MAC and name, so a
    // harness (the control soak's wrong_device check) or a screenshot can tell which
    // fixture the controls drive without depending on record ids.
    const dev = deviceStore.active();
    let host = "";
    try {
      host = dev ? new URL(dev.wssUrl).host : "";
    } catch {
      host = "";
    }
    for (const el of [this.pill.el, this.desktopStatus.el]) {
      el.dataset["deviceHost"] = host;
      el.dataset["deviceMac"] = dev?.bleMac ?? "";
      el.dataset["deviceName"] = dev?.label ?? "";
    }
  }
}
