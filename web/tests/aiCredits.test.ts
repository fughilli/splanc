/**
 * "Splanc AI credits" on the client (providers/credits.ts,
 * docs/design/ai-billing.md):
 *
 * - OFF by default until the relay sells credits in production on this
 *   platform (D-149): without that, or the "1" override, the kind normalises
 *   back to Cloud and is never "configured";
 * - with the flag + a session it calls OUR proxy with the session token only
 *   (no Anthropic key, no direct-browser header), with the very same body the
 *   BYO-key provider sends, and reads the live balance from `splanc_billing`;
 * - the BYO-key request is unchanged (same headers, same body);
 * - iOS buys through Apple and never shows the web checkout;
 * - the account lifecycle: anonymous account, 18+ before Buy, deletion.
 */

import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import { CREDITS_CONSENT, CreditsConsentDeclined, hasCreditsConsent, setCreditsConsentAsker } from "../src/effects/ai/creditsConsent";
import { defaultConfig, isAiConfigured, kindLabel, normalizeConfig, type SendOptions } from "../src/effects/ai/provider";
import { makeAnthropicProvider, messagesRequestBody } from "../src/effects/ai/providers/anthropic";
import {
  aiCreditsEnabled,
  confirmAdult,
  createCreditsAccount,
  creditsErrorMessage,
  deleteCreditsAccount,
  getCreditsSession,
  mayBuyCredits,
  setAppleConsumptionConsent,
  checkoutReturnUrl,
  fetchCreditPacks,
  startWebCheckout,
  fetchCreditsBalance,
  formatCredits,
  makeCreditsProvider,
  mayShowWebCheckout,
  purchaseChannel,
  setCreditsSession,
  creditsVisible,
  refreshCreditsAvailability,
} from "../src/effects/ai/providers/credits";
import { paidTierEnabled } from "../src/effects/ai/tiers";

class MemStore {
  private m = new Map<string, string>();
  getItem(k: string) {
    return this.m.has(k) ? this.m.get(k)! : null;
  }
  setItem(k: string, v: string) {
    this.m.set(k, String(v));
  }
  removeItem(k: string) {
    this.m.delete(k);
  }
  clear() {
    this.m.clear();
  }
}
const g = globalThis as unknown as { localStorage: MemStore; Capacitor?: unknown };

beforeEach(() => {
  setCreditsConsentAsker(async () => true);
  g.localStorage = new MemStore();
  delete g.Capacitor;
});

const SSE =
  'data: {"type":"message_start","message":{"usage":{"input_tokens":10,"output_tokens":1}}}\n\n' +
  'data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n' +
  'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Blue it is."}}\n\n' +
  'data: {"type":"content_block_stop","index":0}\n\n' +
  'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":5}}\n\n' +
  'event: splanc_billing\ndata: {"type":"splanc_billing","request_id":"r1","charged_credits":0.2,"balance_credits":49.8}\n\n';

const OPTS: SendOptions = { system: "sys", tools: [{ name: "set_script", description: "d", input_schema: { type: "object" } }] };
const MSGS = [{ role: "user" as const, content: "make it blue" }];

function captureFetch(status = 200, body: string = SSE) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fn = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(body, { status, headers: { "content-type": status === 200 ? "text/event-stream" : "application/json" } });
  }) as unknown as typeof fetch;
  return { fn, calls };
}

test("off by default: the credits kind falls back to Cloud and is never ready", () => {
  assert.equal(aiCreditsEnabled(), false);
  assert.equal(normalizeConfig({ kind: "credits" }).kind, "cloud");
  const c = defaultConfig();
  c.kind = "credits";
  setCreditsSession({ account_id: "acct_x", token: "sst1.t" });
  assert.equal(isAiConfigured(c), false);
});

test("flag on: ready only with a session", () => {
  g.localStorage.setItem("splanc.flags.aiCredits", "1");
  assert.equal(normalizeConfig({ kind: "credits" }).kind, "credits");
  assert.equal(normalizeConfig({ kind: "credits" }).credits.model, "claude-sonnet-5-5");
  const c = defaultConfig();
  c.kind = "credits";
  assert.equal(isAiConfigured(c), false);
  setCreditsSession({ account_id: "acct_x", token: "sst1.t" });
  assert.equal(isAiConfigured(c), true);
  assert.equal(kindLabel("credits"), "Splanc AI credits");
});

test("the first credits request asks before anything is sent, once per account", async () => {
  g.localStorage.setItem("splanc.flags.aiCredits", "1");
  setCreditsSession({ account_id: "acct_x", token: "sst1.session" });
  const f = captureFetch();
  const p = makeCreditsProvider({ model: "", fetchImpl: f.fn });
  let asked = 0;
  let answer = false;
  setCreditsConsentAsker(async () => (asked++, assert.equal(f.calls.length, asked === 3 ? 3 : 0, "asked before sending"), answer));

  await assert.rejects(p.send(MSGS, OPTS), (e: unknown) => e instanceof CreditsConsentDeclined && /Nothing was sent/.test(e.message));
  assert.equal(f.calls.length, 0);
  answer = true;
  await Promise.all([p.send(MSGS, OPTS), p.send(MSGS, OPTS)]); // a no is not remembered; two at once ask once
  assert.deepEqual([asked, f.calls.length], [2, 2]);
  await p.send(MSGS, OPTS);
  assert.deepEqual([asked, f.calls.length], [2, 3]);
  setCreditsSession({ account_id: "acct_y", token: "sst1.other" });
  await p.send(MSGS, OPTS);
  assert.deepEqual([asked, f.calls.length], [3, 4]);
});

test("no dialog available, or the request is cancelled while it is open: nothing is sent", async () => {
  g.localStorage.setItem("splanc.flags.aiCredits", "1");
  setCreditsSession({ account_id: "acct_x", token: "sst1.session" });
  const f = captureFetch();
  const p = makeCreditsProvider({ model: "", fetchImpl: f.fn });
  setCreditsConsentAsker(null);
  await assert.rejects(p.send(MSGS, OPTS), CreditsConsentDeclined);
  const stop = new AbortController();
  setCreditsConsentAsker(async () => (stop.abort(), true));
  await assert.rejects(p.send(MSGS, { ...OPTS, signal: stop.signal }), { name: "AbortError" });
  assert.equal(f.calls.length, 0);
  assert.equal(hasCreditsConsent("acct_x"), false);
});

test("the question names who gets the data, what is sent and for how long it is kept", () => {
  const t = CREDITS_CONSENT.title + CREDITS_CONSENT.message;
  for (const w of [/Anthropic/, /what you type/, /effect code/, /fixture/, /picture/, /30 days/, /2 years/, /doesn't train/]) assert.match(t, w);
});

test("the credits provider calls our proxy with the session token only", async () => {
  g.localStorage.setItem("splanc.flags.aiCredits", "1");
  g.localStorage.setItem("splanc.aiCredits.relay", "https://relay.example/");
  setCreditsSession({ account_id: "acct_x", token: "sst1.session" });
  const f = captureFetch();
  const billed: number[] = [];
  const p = makeCreditsProvider({ model: "claude-opus-5-5", fetchImpl: f.fn, onBilling: (e) => billed.push(e.balance_credits) });
  const r = await p.send(MSGS, OPTS);
  assert.equal(f.calls[0]!.url, "https://relay.example/ai/v1/messages");
  const h = f.calls[0]!.init.headers as Record<string, string>;
  assert.deepEqual(Object.keys(h).sort(), ["authorization", "content-type"]);
  assert.equal(h["authorization"], "Bearer sst1.session");
  assert.equal(f.calls[0]!.init.body, JSON.stringify(messagesRequestBody("claude-opus-5-5", MSGS, OPTS)));
  assert.deepEqual(r.content, [{ type: "text", text: "Blue it is." }]);
  assert.equal(r.stop_reason, "end_turn");
  assert.deepEqual(billed, [49.8]);
});

test("proxy refusals become friendly errors; no session = sign in", async () => {
  g.localStorage.setItem("splanc.flags.aiCredits", "1");
  await assert.rejects(makeCreditsProvider({ model: "" }).send(MSGS, OPTS), /Sign in/);
  setCreditsSession({ account_id: "acct_x", token: "sst1.session" });
  const f = captureFetch(402, JSON.stringify({ error: "insufficient_balance", message: "Not enough Splanc AI credit for this request." }));
  await assert.rejects(makeCreditsProvider({ model: "", fetchImpl: f.fn }).send(MSGS, OPTS), /Not enough Splanc AI credit/);
  assert.match(creditsErrorMessage(503, null), /unavailable/);
  assert.equal(formatCredits(1234.56), "1,234.5 credits");
});

test("balance is a stub that answers null when off or signed out", async () => {
  const f = captureFetch(200, JSON.stringify({ balance_credits: 5, available_credits: 5, held_credits: 0, low: true, status: "active", adult: true }));
  assert.equal(await fetchCreditsBalance(f.fn), null);
  g.localStorage.setItem("splanc.flags.aiCredits", "1");
  assert.equal(await fetchCreditsBalance(f.fn), null);
  setCreditsSession({ account_id: "acct_x", token: "sst1.session" });
  assert.equal((await fetchCreditsBalance(f.fn))?.low, true);
});

test("the BYO-key request is unchanged", async () => {
  const realFetch = globalThis.fetch;
  const f = captureFetch();
  globalThis.fetch = f.fn;
  try {
    await makeAnthropicProvider({ key: "sk-ant-user-own", model: "claude-opus-4-8" }).send(MSGS, OPTS);
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.equal(f.calls[0]!.url, "https://api.anthropic.com/v1/messages");
  assert.deepEqual(f.calls[0]!.init.headers, {
    "content-type": "application/json",
    "x-api-key": "sk-ant-user-own",
    "anthropic-version": "2023-06-01",
    "anthropic-dangerous-direct-browser-access": "true",
  });
  // Byte-for-byte the body the provider sent before the refactor.
  assert.equal(
    f.calls[0]!.init.body,
    JSON.stringify({
      model: "claude-opus-4-8",
      max_tokens: 16000,
      thinking: { type: "adaptive" },
      output_config: { effort: "medium" },
      stream: true,
      system: [{ type: "text", text: "sys", cache_control: { type: "ephemeral" } }],
      tools: OPTS.tools,
      messages: [{ role: "user", content: [{ type: "text", text: "make it blue", cache_control: { type: "ephemeral" } }] }],
    }),
  );
});

test("iOS buys through Apple and never shows the web checkout", () => {
  assert.equal(purchaseChannel(), "web");
  assert.equal(mayShowWebCheckout(), true);
  g.Capacitor = { isNativePlatform: () => true, getPlatform: () => "ios" };
  assert.equal(purchaseChannel(), "apple");
  assert.equal(mayShowWebCheckout(), false);
  g.Capacitor = { isNativePlatform: () => true, getPlatform: () => "android" };
  assert.equal(purchaseChannel(), "web");
});

test("account lifecycle: anonymous account, 18+ before Buy, deletion clears the session", async () => {
  g.localStorage.setItem("splanc.flags.aiCredits", "1");
  const calls: { url: string; init: RequestInit }[] = [];
  const fn = (async (url: string, init: RequestInit = {}) => {
    calls.push({ url, init });
    if (url.endsWith("/billing/account") && init.method === "POST") {
      return new Response(JSON.stringify({ account_id: "acct_new", token: "sst1.new" }), { status: 201 });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }) as unknown as typeof fetch;
  assert.deepEqual(await createCreditsAccount(fn), { account_id: "acct_new", token: "sst1.new" });
  assert.equal(getCreditsSession()?.token, "sst1.new");
  await confirmAdult(fn);
  assert.equal(calls[1]!.init.body, JSON.stringify({ confirm: true }));
  assert.equal((calls[1]!.init.headers as Record<string, string>)["authorization"], "Bearer sst1.new");
  const bal = { balance_credits: 0, available_credits: 0, held_credits: 0, low: true, status: "active" };
  assert.equal(mayBuyCredits({ ...bal, adult: false }), false);
  assert.equal(mayBuyCredits({ ...bal, adult: true }), true);
  assert.equal(mayBuyCredits(null), false);
  await setAppleConsumptionConsent(true, fn);
  assert.ok(calls[2]!.url.endsWith("/billing/consent"));
  assert.equal(calls[2]!.init.body, JSON.stringify({ apple_consumption: true }));
  await deleteCreditsAccount(fn);
  assert.equal(calls[3]!.init.method, "DELETE");
  assert.equal(getCreditsSession(), null);
});

test("web checkout: packs for this platform, the checkout request, never on iOS", async () => {
  g.localStorage.setItem("splanc.flags.aiCredits", "1");
  g.localStorage.setItem("splanc.aiCredits.relay", "https://relay.example");
  setCreditsSession({ account_id: "acct_x", token: "sst1.session" });
  const calls: { url: string; init: RequestInit }[] = [];
  let checkoutUrl = "https://checkout.stripe.com/c/pay/cs_test_1";
  const fn = (async (url: string, init: RequestInit = {}) => {
    calls.push({ url, init });
    if (url.includes("/billing/pricing")) {
      return new Response(JSON.stringify({ packs: [{ sku: "web.credits.10", channel: "web", credits: 833, reference_price_usd: 10 }] }));
    }
    return new Response(JSON.stringify({ url: checkoutUrl, id: "cs_test_1" }), { status: 201 });
  }) as unknown as typeof fetch;
  const loc = { origin: "https://splanc.io", pathname: "/app/" };
  assert.equal(checkoutReturnUrl(loc), "https://splanc.io/app/#/credits/return");
  assert.deepEqual(await fetchCreditPacks(fn), [{ sku: "web.credits.10", channel: "web", credits: 833, reference_price_usd: 10 }]);
  assert.equal(calls[0]!.url, "https://relay.example/billing/pricing?channel=web");
  assert.equal(await startWebCheckout("web.credits.10", fn, loc), checkoutUrl);
  assert.equal(calls[1]!.url, "https://relay.example/billing/checkout");
  assert.equal(calls[1]!.init.body, JSON.stringify({ sku: "web.credits.10", return_url: "https://splanc.io/app/#/credits/return" }));
  assert.equal((calls[1]!.init.headers as Record<string, string>)["authorization"], "Bearer sst1.session");
  // Only Stripe's own checkout host is ever opened.
  checkoutUrl = "https://evil.example/pay";
  await assert.rejects(startWebCheckout("web.credits.10", fn, loc));
  // Inside the iOS app: no web checkout, and the packs asked for are Apple's.
  g.Capacitor = { isNativePlatform: () => true, getPlatform: () => "ios" };
  const before = calls.length;
  await assert.rejects(startWebCheckout("web.credits.10", fn, loc), /App Store/);
  assert.equal(calls.length, before);
  await fetchCreditPacks(fn);
  assert.equal(calls.at(-1)!.url, "https://relay.example/billing/pricing?channel=apple");
});

// -- D-149: on where it is on sale (creditsAvailability.ts) ----------------------------

function pricingFetch(status: number, body: unknown) {
  const urls: string[] = [];
  const fn = (async (url: string) => {
    urls.push(url);
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
  return { fn, urls };
}
const WEB_PACK = { sku: "web.credits.10", channel: "web", credits: 833, reference_price_usd: 10 };
const APPLE_PACK = { sku: "dev.splanc.app.credits.small", channel: "apple", credits: 356 };
const IOS = { isNativePlatform: () => true, getPlatform: () => "ios", isPluginAvailable: (n: string) => n === "StoreKitBridge" };

test("D-149: on by default once the relay sells credits in production (web)", async () => {
  const f = pricingFetch(200, { version: 1, environment: "production", packs: [WEB_PACK] });
  assert.equal(await refreshCreditsAvailability(f.fn), true);
  assert.match(f.urls[0]!, /\/billing\/pricing\?channel=web$/);
  assert.equal(aiCreditsEnabled(), true);
  assert.equal(creditsVisible(), true);
  assert.equal(paidTierEnabled(), true);
  assert.equal(normalizeConfig({ kind: "credits" }).kind, "credits");
  // The override still wins.
  g.localStorage.setItem("splanc.flags.aiCredits", "0");
  assert.equal(aiCreditsEnabled(), false);
  assert.equal(paidTierEnabled(), false);
});

test("D-149: a sandbox (test-money) relay, billing off or no pack keeps it off", async () => {
  assert.equal(await refreshCreditsAvailability(pricingFetch(200, { environment: "sandbox", packs: [WEB_PACK] }).fn), false);
  assert.equal(await refreshCreditsAvailability(pricingFetch(200, { environment: "production", packs: [] }).fn), false);
  assert.equal(await refreshCreditsAvailability(pricingFetch(200, { version: 1, packs: [WEB_PACK] }).fn), false, "a relay that predates billing modes");
  assert.equal(await refreshCreditsAvailability(pricingFetch(200, { environment: "production", packs: [{ ...WEB_PACK, enabled: false }] }).fn), false);
  await refreshCreditsAvailability(pricingFetch(200, { environment: "production", packs: [WEB_PACK] }).fn);
  assert.equal(await refreshCreditsAvailability(pricingFetch(503, { error: "not_configured" }).fn), false, "503 = billing off");
  // The sandbox smoke test still opts in by hand.
  g.localStorage.setItem("splanc.flags.aiCredits", "1");
  assert.equal(aiCreditsEnabled(), true);
});

test("D-149: offline keeps the last answer", async () => {
  await refreshCreditsAvailability(pricingFetch(200, { environment: "production", packs: [WEB_PACK] }).fn);
  const offline = (async () => {
    throw new TypeError("Failed to fetch");
  }) as unknown as typeof fetch;
  assert.equal(await refreshCreditsAvailability(offline), true);
  assert.equal(await refreshCreditsAvailability(pricingFetch(500, {}).fn), true, "a 5xx other than 503 keeps it too");
});

test("D-149: iOS stays off until the production pricing enables an Apple pack", async () => {
  g.Capacitor = IOS;
  try {
    // Production for the web, Apple packs disabled (the relay lists none for channel=apple).
    const f = pricingFetch(200, { environment: "production", packs: [] });
    assert.equal(await refreshCreditsAvailability(f.fn), false);
    assert.match(f.urls[0]!, /channel=apple$/);
    assert.equal(creditsVisible(), false);
    // A web pack leaking into the Apple answer, or a disabled Apple pack, is not "on sale".
    assert.equal(await refreshCreditsAvailability(pricingFetch(200, { environment: "production", packs: [WEB_PACK, { ...APPLE_PACK, enabled: false }] }).fn), false);
    // Apple packs on (`--apple-packs on`, after App Store Connect): on, through IAP only.
    assert.equal(await refreshCreditsAvailability(pricingFetch(200, { environment: "production", packs: [APPLE_PACK] }).fn), true);
    assert.equal(creditsVisible(), true);
    assert.equal(mayShowWebCheckout(), false);
    // The packs the flow lists drop disabled / other-channel ones.
    const listed = await fetchCreditPacks(pricingFetch(200, { packs: [APPLE_PACK, WEB_PACK, { ...APPLE_PACK, sku: "x", enabled: false }] }).fn);
    assert.deepEqual(listed.map((p) => p.sku), [APPLE_PACK.sku]);
  } finally {
    delete g.Capacitor;
  }
});

test("D-149: a production account on this device keeps working while nothing is on sale", async () => {
  await refreshCreditsAvailability(pricingFetch(200, { environment: "production", packs: [] }).fn);
  assert.equal(aiCreditsEnabled(), false);
  setCreditsSession({ account_id: "acct_x", token: "sst1.t" });
  assert.equal(aiCreditsEnabled(), true);
  await refreshCreditsAvailability(pricingFetch(200, { environment: "sandbox", packs: [WEB_PACK] }).fn);
  assert.equal(aiCreditsEnabled(), false, "not a sandbox session");
});
