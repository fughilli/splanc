# App Store Connect ▸ App Privacy answers

These are the answers to enter in **App Store Connect ▸ Splanc ▸ App Privacy**
for the iOS app (`dev.splanc.app`). They match [the privacy notice](../privacy.md)
as of 2026-12-30. A feature that isn't live has no row: sign in with Apple or Google
and device feedback get theirs when they ship.

**Ship gate.** Enter a row only once the build that collects it is in review:

| Row tag     | Ships with                                                                     |
| ----------- | ------------------------------------------------------------------------------ |
| **credits** | A Splanc AI account in the iOS app: buying, or restoring one bought on the web |
| **email**   | Optional recovery email (#557)                                                 |
| **bridge**  | Remote control through the cloud relay: already shipped                        |
| **reports** | AI problem reports (#539): already shipped                                     |
| **bugs**    | Bug reports via `POST /bugs`: already shipped                                  |

## Page 1: data collection

- **Do you or your third-party partners collect data from this app?** **Yes.**
- **Privacy Policy URL:** `https://splanc.io/privacy`.

## Page 2: data types

Apple asks, for each data type: is it **linked to the user's identity**, is it
**used for tracking**, and for which **purposes**. "Linked" is answered once per
data type, so a type that is linked anywhere is answered **Yes**.

**Tracking: No for every type.** There is no advertising, no data broker and no
cross-app tracking, so the app never shows the App Tracking Transparency prompt.

| Data type                               | Linked to the user | Tracking | Purposes          | What it is (source)                                                                                                                                                                                                                                                                              | Row tag         |
| --------------------------------------- | ------------------ | -------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------- |
| Contact Info ▸ **Email Address**        | **Yes**            | No       | App Functionality | Optional recovery email. We keep a keyed hash and a masked hint (`k•••@gmail.com`), not the address; Resend delivers the code (`agent/relay/src/billing/email.ts`, #557). Apple counts a hash of an email as email data.                                                                         | email           |
| Identifiers ▸ **User ID**               | **Yes**            | No       | App Functionality | The Splanc AI credits account id (`acct_…`) and its session token (`billing/account.ts`)                                                                                                                                                                                                         | credits         |
| Purchases ▸ **Purchase History**        | **Yes**            | No       | App Functionality | Transaction id, pack and channel per purchase, refunds; on the user's opt-in, the consumption answer to Apple's refund request (`billing/purchases.ts`, `ledger.ts`, `ai-billing.md` › Apple refund requests)                                                                                    | credits         |
| Usage Data ▸ **Product Interaction**    | **Yes**            | No       | App Functionality | The credits ledger's per-request entries (model, token counts, time), for billing                                                                                                                                                                                                                | credits         |
| User Content ▸ **Other User Content**   | **Yes**            | No       | App Functionality | Prompts and effect code sent to Anthropic through the relay for Splanc AI credits; Anthropic keeps them up to 30 days with the opaque account id (`billing/proxy.ts`, `ai-billing.md` › Privacy). With a cloud bridge: the effects library the relay keeps for it (`agent/relay/src/library.ts`) | credits, bridge |
| User Content ▸ **Customer Support**     | No                 | No       | App Functionality | AI problem reports: reasons, note, and (opt-in) conversation and effect code; bug reports the user confirms (`agent-feedback.md`, `agent-bug-reports.md`)                                                                                                                                        | reports, bugs   |
| Diagnostics ▸ **Other Diagnostic Data** | No                 | No       | App Functionality | Reports the user sends: the tool trace, app log, board, firmware, memory figures and recent connection events. Compile-error reports, off by default                                                                                                                                             | reports         |

Notes on the choices:

- **"App Functionality"** in Apple's definition includes preventing fraud,
  security, customer support and fixing crashes and performance, which covers
  the 18+ gate, caps and abuse suspension, and problem reports.
- **Business monitoring (#559) adds no row.** Its events have no identifiers
  and no user content (`agent/relay/src/ops.ts`, `OPS_SCHEMA`), so they are
  aggregate counts derived from the rows above.
- **The 18+ confirmation and the refund-information consent** are records on
  the credits account, not separate data types.

## Not collected

Answer **not collected** for:

- **Financial Info** (payment info, credit info, other financial info): Apple
  handles In-App Purchase payment, and the iOS app never offers the Stripe web
  checkout (`mayShowWebCheckout()`).
- **Contact Info** other than email (name, phone, physical address), **Health
  & Fitness**, **Location** (precise or coarse), **Sensitive Info**,
  **Contacts**, **Browsing History**, **Search History**.
- **User Content** ▸ Emails or Text Messages, Photos or Videos, Audio Data,
  Gameplay Content. Camera frames for mapping are processed on the device.
  Voice in Acid Mode is recognised by Apple's speech framework; Splanc only
  receives the text, as part of a prompt.
- **Usage Data** ▸ Advertising Data, Other Usage Data.
- **Other Data.**

## Data not counted as collected

- **The Free AI option and your own key** send prompts straight from the device
  to OpenRouter or the user's chosen provider, under the user's own account.
  Neither we nor a partner of ours receive them.
- **Rate-limit IP counters** (deleted within a day) and transient request
  handling are not used to locate or identify the user.
- **Bridge commands** pass through the cloud relay without being stored. The
  effects library it keeps is in the table (Other User Content).

## App Review notes

- **5.1.2(i), third-party AI:** credits requests go to Anthropic. The model
  setup sheet says so ("Requests go through Splanc's server to Anthropic
  (Claude)"). From app
  1.24.0 on, the app also asks once before the first credits request (#2357).
- **5.1.1(v), account deletion:** Settings ▸ AI ▸ Delete account, with the
  forfeit warning.
- **Privacy policy link in the app:** not built yet (#2348). Apple requires one.
