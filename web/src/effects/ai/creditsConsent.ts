/**
 * Asked once, before the first Splanc AI credits request: may this go to Anthropic?
 * (docs/design/ai-billing.md › Privacy; Apple 5.1.2(i).) The credits provider calls
 * requireCreditsConsent() before every request, so no screen can forget it. The app
 * registers the dialog at boot; without one nothing is sent.
 *
 * The answer is kept per account on this device: a different account is asked again.
 */

const KEY = "splanc.aiCredits.anthropicConsent";
/** Raise it when what is sent, or to whom, changes: everybody is asked again. */
const VERSION = 1;

export const CREDITS_CONSENT = {
  title: "Send requests to Anthropic?",
  message:
    "Splanc AI credits use Claude, made by Anthropic. Each request goes through Splanc's server to Anthropic: what you type, the effect code, " +
    "a description of your fixture and sometimes a picture of the preview. Splanc doesn't store it. Anthropic doesn't train on it and keeps it " +
    "for up to 30 days, or up to 2 years if it's flagged for breaking its rules.",
  confirmLabel: "Agree and send",
  cancelLabel: "Don't send",
} as const;

/** The user said no: nothing was sent. Not a fault, so screens don't call it an error. */
export class CreditsConsentDeclined extends Error {
  constructor() {
    super("Nothing was sent. Splanc AI credits need your OK to send requests to Anthropic; you'll be asked again next time. You can also choose another AI in Settings ▸ AI.");
    this.name = "CreditsConsentDeclined";
  }
}

/** Shows the question; `signal` closes it unanswered (the request was cancelled). */
export type ConsentAsker = (signal?: AbortSignal) => Promise<boolean>;

let asker: ConsentAsker | null = null;
let asking: Promise<boolean> | null = null;

export function setCreditsConsentAsker(f: ConsentAsker | null): void {
  asker = f;
}

function store(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

export function hasCreditsConsent(accountId: string): boolean {
  try {
    const c = JSON.parse(store()?.getItem(KEY) ?? "null") as { v?: number; account?: string } | null;
    return c?.v === VERSION && c.account === accountId;
  } catch {
    return false;
  }
}

/** Resolves when this account may send; throws CreditsConsentDeclined otherwise. */
export async function requireCreditsConsent(accountId: string, signal?: AbortSignal): Promise<void> {
  if (hasCreditsConsent(accountId)) return;
  // Two requests at once ask one question.
  asking ??= (asker ? asker(signal) : Promise.resolve(false)).finally(() => (asking = null));
  const yes = await asking;
  signal?.throwIfAborted();
  if (!yes) throw new CreditsConsentDeclined();
  store()?.setItem(KEY, JSON.stringify({ v: VERSION, account: accountId, at: new Date().toISOString() }));
}
