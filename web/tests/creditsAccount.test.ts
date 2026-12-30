/**
 * Settings ▸ AI ▸ "Splanc AI credits" (ui/screens/creditsAccount.ts): signing in
 * with Apple / Google is offered only while the relay has it switched on
 * (GET /billing/signin/config), so switching it on needs no app release. While
 * it is off, the card points to the recovery e-mail instead.
 */

import "./moduleStubs";

import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import { installFakeDom, memoryStorage, textOf } from "./fakeDom";

installFakeDom();

import { startFlow, type FlowContext } from "../src/effects/ai/creditsFlow";
import { setCreditsSession } from "../src/effects/ai/providers/credits";
import { resetSigninConfigCache, signinProviders } from "../src/effects/ai/providers/creditsSignin";
import { creditsAccountCard } from "../src/ui/screens/creditsAccount";

const OFF = { apple: null, google: null };
const APPLE = { apple: { ios: true, web: { client_id: "a", redirect_uri: "https://splanc.io/app/" } }, google: null };
const BOTH = { ...APPLE, google: { web: { client_id: "g" } } };
const BALANCE = { balance_credits: 100, available_credits: 100, held_credits: 0, low: false, status: "active", adult: true, email_hint: null };

let relay: { config: unknown; balance: unknown; balanceStatus: number };

beforeEach(() => {
  relay = { config: OFF, balance: BALANCE, balanceStatus: 200 };
  globalThis.localStorage = memoryStorage();
  localStorage.setItem("splanc.flags.aiCredits", "1");
  resetSigninConfigCache();
  globalThis.fetch = (async (url: string) => {
    if (url.endsWith("/billing/signin/config")) return relay.config === null ? new Response("", { status: 503 }) : Response.json(relay.config);
    if (url.endsWith("/billing/balance")) return Response.json(relay.balance, { status: relay.balanceStatus });
    return Response.json({ entries: [] });
  }) as typeof fetch;
});

/** The card's text once the balance and the sign-in setting have arrived. */
async function card(session = true): Promise<string> {
  if (session) setCreditsSession({ account_id: "acct_test", token: "t" });
  const el = creditsAccountCard(() => document.createElement("div"));
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
  return textOf(el);
}

test("sign-in off: no sign-in is offered, the recovery email is", async () => {
  const t = await card();
  assert.doesNotMatch(t, /sign.?in|Apple|Google/i);
  assert.match(t, /No recovery email yet\. If this app's data is cleared/);
  assert.match(t, /Add email/);
});

test("the relay doesn't answer about sign-in: the same as off", async () => {
  relay.config = null;
  assert.doesNotMatch(await card(), /sign.?in|Apple|Google/i);
});

test("sign-in on: offered with the providers the relay names, no app release needed", async () => {
  relay.config = BOTH;
  assert.match(await card(), /Sign in with Apple or Google so these credits follow you/);
  resetSigninConfigCache();
  relay.config = APPLE;
  const t = await card();
  assert.match(t, /Sign in with Apple so these credits/);
  assert.doesNotMatch(t, /Google/);
});

test("an account that is already linked keeps its sign-in section while sign-in is off", async () => {
  relay.balance = { ...BALANCE, identities: [{ provider: "apple", linked_at: "2026-12-01T00:00:00Z" }] };
  const off = await card();
  assert.match(off, /Signed in with Apple/);
  assert.match(off, /Sign out/);
  assert.doesNotMatch(off, /Add sign-in/);
  resetSigninConfigCache();
  relay.config = BOTH;
  assert.match(await card(), /Add Google as another way to sign in/);
});

test("without an account, and signed out elsewhere: the texts follow the setting", async () => {
  assert.match(await card(false), /Restore an account/);
  relay.balanceStatus = 401;
  assert.doesNotMatch(await card(), /Sign in again/);
  localStorage.removeItem("splanc.aiCredits.session");
  resetSigninConfigCache();
  relay = { ...relay, config: BOTH };
  assert.match(await card(false), /Sign in or restore an account/);
  assert.match(await card(), /Sign in again, or restore it with your recovery email/);
});

test("a relay that never answers doesn't hold up the page", async () => {
  const r = await signinProviders(5, (() => new Promise(() => undefined)) as unknown as typeof fetch);
  assert.deepEqual(r, { cfg: null, providers: [] });
});

test("restoring starts with the recovery email while sign-in is off", () => {
  const ctx = (on: boolean) => ({ enabled: true, ios: false, iap: false, hasSession: false, adult: false, emailVerified: false, emailDeclined: false, signinAvailable: on, signedIn: false }) as FlowContext;
  assert.equal(startFlow("restore", ctx(false)).step, "restoreEmail");
  assert.equal(startFlow("restore", ctx(true)).step, "signInChoice");
});
