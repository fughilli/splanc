/** The privacy notice is linked from Settings, the AI settings, the start of the AI credits flow and About (#2348). */

import "./moduleStubs";

import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import { asFake, installFakeDom, memoryStorage } from "./fakeDom";

installFakeDom();

import { Router } from "../src/ui/app/router";
import { AboutScreen } from "../src/ui/screens/about";
import { aiSettingsPanel } from "../src/ui/screens/aiSettings";
import { CreditsFlowScreen } from "../src/ui/screens/creditsFlow";
import { SettingsScreen } from "../src/ui/screens/settings";

beforeEach(() => {
  globalThis.localStorage = memoryStorage();
  localStorage.setItem("splanc.flags.aiCredits", "1");
  globalThis.fetch = (async () => new Response("", { status: 503 })) as typeof fetch;
});

function assertLinked(el: HTMLElement): void {
  const links = asFake(el).querySelectorAll("a").filter((a) => (a as unknown as HTMLAnchorElement).href === "https://splanc.io/privacy");
  assert.equal(links.length, 1);
  // A new tab, or the system browser in the native apps: the app itself stays open.
  assert.equal((links[0] as unknown as HTMLAnchorElement).target, "_blank");
}

const router = () => new Router(document.body);

test("Settings ▸ Behavior links the privacy notice", () => assertLinked(SettingsScreen(router(), "behavior").el));
test("Settings ▸ AI links the privacy notice", () => assertLinked(aiSettingsPanel(router())));
test("the AI credits flow links it before an account is created", () => assertLinked(CreditsFlowScreen(router(), "buy").el));
test("About links the privacy notice", () => assertLinked(AboutScreen(router()).el));
