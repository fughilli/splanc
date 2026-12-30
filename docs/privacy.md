# Splanc privacy notice

Last updated: 2026-12-30.

This notice covers:

- the Splanc app on the web (splanc.io/app), on iPhone and iPad, and on Android
  (the web app in Chrome);
- Splanc lights (the firmware on your boards) and the Splanc bridge;
- the Splanc cloud services: AI credits, the website's AI demo, problem reports
  and remote control;
- the splanc.io website, including preorders.

Splanc is made by Fug Studio, a trade name of **Fughilli Industries, LLC**,
1475 Yosemite Ave, San Francisco, CA 94124, United States. Fughilli Industries,
LLC is the controller of the data described here ("we", "us").
Privacy contact: **<privacy@fug.studio>**.

## The short version

- **Splanc runs on your own network.** Your maps, device names and Wi-Fi details
  stay on your devices unless you use a feature below that sends them.
- **There are no ads, analytics trackers or automatic crash reports** in the app,
  on the website or in the lights. We don't sell your data or track you across
  apps and websites.
- **We receive data only when you use a feature that needs our servers.** Each
  one is listed below.
- **AI requests go to an AI provider.** Which one depends on the option you
  choose. The free options may let the provider keep and train on your prompts.
- **You can delete your AI credits account in the app.** For anything else,
  write to us.

## What stays on your devices

The app and the lights store these themselves. We don't get a copy unless you
use one of the features named in brackets:

- fixture maps, effects and saved looks (remote control, AI requests);
- device names, rooms and positions (remote control);
- Wi-Fi names and passwords: they go from the app to your light or bridge over
  Bluetooth, USB or your local network, never to us;
- camera pictures used for mapping: processed in the app, never sent to us;
- AI chat history (AI requests, problem reports);
- API keys you enter for your own AI provider. The app sends them only to that
  provider;
- your rough location, if you make a sunrise or sunset schedule. The app rounds
  it to about 10 km and stores it on the light. It isn't sent to us.

Share links carry their content in the part of the link that browsers don't send
to servers. We don't see it. The messaging app you send the link with does.

## What we receive, and when

| Feature                                            | When                                           | What we receive                                                               | Kept                                                                          |
| -------------------------------------------------- | ---------------------------------------------- | ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| [AI credits account](#splanc-ai-credits)           | You use Splanc AI credits                      | A random account id, balance, purchases, usage numbers, your 18+ confirmation | Until you delete the account; purchase and usage records: 7 years             |
| [Recovery email](#recovery-email)                  | You add one                                    | A scrambled copy and a masked hint, not the address                           | Until you remove it or delete the account                                     |
| [AI requests](#ai-requests)                        | You ask the AI something                       | Depends on the AI option                                                      | We don't store prompts or replies                                             |
| [Problem reports](#problem-reports)                | You send one, or turn on compile-error reports | The parts of the report you leave switched on                                 | 90 days                                                                       |
| [Bug reports](#bug-reports)                        | You agree to file one                          | The text you approve; it becomes a **public** GitHub issue                    | As long as the issue exists                                                   |
| [Remote control](#remote-control-through-a-bridge) | You connect a bridge to the cloud relay        | Commands to your lights and the answers; the effects library                  | Commands: not stored. The rest: see [below](#remote-control-through-a-bridge) |
| [Preorders](#preorders)                            | You fill in the preorder form                  | Your email address and what you want to order                                 | At most 24 months after your last change; see [below](#preorders)             |
| [Running the services](#running-the-services)      | You use any cloud feature                      | Your IP address and technical logs                                            | IP counters: at most about a day; logs: at most 7 days                        |

## Splanc AI credits

Credits let you pay for AI in the app without your own API key. They are on sale
in the web app (including Android) in the United States. The iPhone and iPad app
doesn't sell credits today.

**What we keep:**

- **An anonymous account:** a random account id. The matching sign-in token is
  stored on your device. The account holds no name and no device name.
- **Your 18+ confirmation:** that you confirmed it, and when.
- **Purchase and usage records:** each purchase, refund and AI request, as
  numbers: credits, token counts, the model, the time and a request id. They
  never contain your prompts or the AI's replies.

**Payment:** you pay on Stripe's checkout page. Stripe collects your payment
details, email address and the billing address it needs for sales tax. We never
receive your card details. Stripe tells us the payment's status, the amount and
the pack, and any refund or dispute, linked to your account id. We use the
country your IP address points to only to check that credits are on sale there.

**Deleting the account** (Settings ▸ AI): any credits left are lost and not
refunded; the app warns you first. The account is closed, the recovery email is
erased and every device is signed out. The purchase and usage records, which hold
no name or contact details, are kept for 7 years for tax and accounting.

### Recovery email

Without an email, an account lives only in the app's storage. If you clear the
app's data or change phones, the credits are gone. You can add an email to get
them back. It is optional.

- We keep a scrambled copy of the address (a keyed hash) and a hint such as
  `k•••@example.com`. We don't keep the address itself.
- To check the address we send a 6-digit code. It works once and for 10 minutes.
- Our email provider, Resend, receives the address and the message to deliver
  it, and may keep its own delivery records.
- You can remove the email in Settings ▸ AI.
- Recovering an account can sign it out on your other devices.

## AI requests

A request contains what you type, the effect code you are working on, a
description of your fixture (such as LED count and layout), and sometimes a
picture of the effect preview. Don't put personal information in it.

Before the first Splanc AI credits request, the app asks you once per account
and device whether your requests may go to Anthropic. If you say no, nothing is
sent.

| AI option                                                         | Where your request goes                                                          | Who can keep it                                                                                                                             |
| ----------------------------------------------------------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| **Splanc AI credits**                                             | Through our server to **Anthropic** (Claude), with your random account id        | We store no content. Anthropic doesn't train on it and keeps it for up to 30 days, or up to 2 years if it is flagged for breaking its rules |
| **Free** (OpenRouter)                                             | Straight from your device to **OpenRouter**, under your own OpenRouter account   | OpenRouter and the model's provider. Providers of free models may keep prompts and train on them                                            |
| **Your own key or endpoint**                                      | Straight from your device to the provider you choose                             | That provider, under your agreement with it                                                                                                 |
| **On-device model**                                               | Nowhere. The model file is downloaded from its public host, such as Hugging Face | Nobody                                                                                                                                      |
| **AI demo**: the website demo, and Acid Mode when no AI is set up | Through our server to free models at **OpenRouter**, under our account           | We store no content. The models' providers may keep prompts and train on them                                                               |

**Voice input** in Acid Mode is turned into text by Apple's speech recognition on
iPhone and iPad, or by your browser's (in Chrome, Google's). Your speech may be
sent to Apple or Google for that. We receive only the text, as part of the
request, and only if the AI option you chose goes through our server.

**Reading replies aloud** uses your device's own voice. If you download the
optional better voice, it comes from Hugging Face and jsDelivr and then runs on
your device.

## Problem reports

Nothing is reported automatically unless you turn it on. There are three kinds:

- **A report on an AI reply.** You see what will be sent before you send it. Your
  conversation and the effect code are switched off unless you switch them on.
- **A report on a light that restarted or lost its connection.** It can contain
  what happened and when, the board, firmware version, memory figures and recent
  connection events. You see it before you send it and can switch parts off.
- **Compile-error reports. Off by default.** If you turn them on in Settings ▸ AI,
  the app sends a short report when the AI writes effect code that doesn't
  compile: the kind of error, whether the next try fixed it, versions, the AI
  model and the three lines around the error, with comments and text removed. A
  second switch adds the effect code and the conversation. The `splanc-agent`
  command-line tool has the same setting, also off by default.

Reports also contain the app version, a rough browser label (such as "Chrome 131
on Android") and any note you write. The app and our server remove keys,
passwords, network addresses and known device names. This is automatic and can
miss something you typed yourself.

To stop floods we keep a hash made from the sender's IP address, or from the
bridge, with each report. Reports are stored privately and deleted after 90 days.
To delete one sooner, write to us and tell us roughly when you sent it and what
it was about, so that we can find it.

You can also delete a report yourself, on the device you sent it from: Settings
▸ AI ▸ Sent reports.

## Bug reports

If you agree when the app or an AI assistant offers to file a bug, the text you
approve becomes a **public issue** on GitHub. It contains app and firmware
versions and board details. Read it before you agree: anyone can see it. The app
first searches GitHub for similar issues, so GitHub receives the title and your
IP address.

## Remote control through a bridge

A Splanc bridge can connect to our cloud relay, so that an AI assistant (such as
Claude or ChatGPT) or the app can control your lights from elsewhere.

- **Commands pass through.** They can include effect code, the shape of your
  fixtures, and your lights' names and local addresses. The relay doesn't store
  them, except for the effects described next.
- **The effects library is stored.** The relay keeps effects that were sent to
  your lights this way, so that an assistant can find them again: the code, name,
  description, tags, settings, speed figures and when it was used. Only
  assistants and apps paired with your bridge can read it. It holds up to 500
  effects. Your assistant can delete them one at a time when you ask it to.
- **Pairing records are stored:** a random bridge id, the bridge's public key,
  the names of paired apps and assistants, when they were paired and last used,
  and hashes of their access tokens. On the bridge you can remove one paired app,
  or all of them. The relay also keeps the list of commands the bridge offers.

**Deleting a bridge's data:** write to us with the bridge's id, and we delete
everything the relay stores for it. We ask for the pairing code it shows at that
moment, so that nobody else can ask for your bridge. Switch the bridge off first;
one that is still on registers again as a new one. Problem reports are stored
separately and are deleted as described [above](#problem-reports). Cloudflare's
recovery copies can still contain deleted data for up to 30 days.

The AI assistant's own provider handles what you type there under its own privacy
policy. You can also
[run your own relay](https://github.com/fughilli/splanc/blob/main/docs/guides/cloud-agent.md).

## Preorders

The [preorder form](https://splanc.io/preorder) sends us your email address, how
many of each product you want, and whether you want launch news. No payment is
taken. We use this to confirm the preorder, to write to you when the products are
ready and, if the box is ticked, to send you news.

- **Where it is stored:** in a database on our sign-up server at Cloudflare, with
  the date and how often you signed up.
- **Mail:** our email provider, Resend, sends you the confirmation and sends us a
  copy of each preorder. If you want launch news, your address is also on our
  news list at Resend.
- **Your IP address** is stored with the time, to stop floods. It is removed
  within about two hours.
- **How long:** we delete a preorder 90 days after we have written to you with the
  ship date, and at the latest 24 months after your last change. If you then buy,
  the order and its payment records are kept as the law requires. Launch news
  continues until you stop it.
- **Changes:** reply to the confirmation to change or cancel a preorder, to stop
  the news, or to have your address deleted. Cloudflare's recovery copies can
  still contain deleted entries for up to 30 days.

## Running the services

- **Technical logs.** Our servers log a sample of requests, and events such as
  errors and purchases. Logs can contain your IP address, account id, token
  counts and status codes, never prompts or replies. They are kept at Cloudflare
  for at most 7 days.
- **Counts.** We send counts to a private Grafana Cloud workspace: for example AI
  requests, credits bought, costs, errors and reports received. A filter lets
  through only numbers and short labels: no account ids, IP addresses, emails,
  names, prompts or effect code. They are kept for 31 days.
- **Rate limits.** To stop abuse we count requests per IP address. The counters
  are deleted soon after their window ends, which is a day at most. The preorder
  form keeps them for about two hours at most.

## Services your devices contact directly

These receive your IP address, as any web server does. We don't get their logs.

- **GitHub** hosts splanc.io, the app, and downloads of firmware and bridge
  software. The bridge looks for updates there regularly.
- **Google Fonts** supplies the splanc.io website's fonts.
- **OpenStreetMap** supplies the map if you pick a schedule's location on a map.
  It can see which area you look at.
- **NTP time servers** (pool.ntp.org, or your network's own) tell a light the
  time.
- **Hugging Face and jsDelivr** supply on-device AI models and voices, if you
  download them.
- **Apple**, if you install the app from TestFlight or the App Store. Depending on
  your settings, Apple may pass crash reports and feedback on to us.

## Who processes data for us

| Provider                                            | What for                                                           | What it receives                                                                       |
| --------------------------------------------------- | ------------------------------------------------------------------ | -------------------------------------------------------------------------------------- |
| **Cloudflare**                                      | Runs our servers and stores their data                             | Requests to our servers, including your IP address, and what this notice says we store |
| **Anthropic**                                       | Answers AI credits requests                                        | Your request and your random account id                                                |
| **OpenRouter** and the providers of its free models | Answer AI demo requests                                            | Your request                                                                           |
| **Stripe**                                          | Payments and sales tax                                             | What you enter at checkout, and your random account id                                 |
| **Resend**                                          | Sends recovery codes and preorder mail; keeps the launch news list | Your email address and the message                                                     |
| **Google**                                          | Runs our mailbox                                                   | Mail you send us                                                                       |
| **Grafana Labs**                                    | Counts and alerts                                                  | Numbers and short labels                                                               |
| **GitHub**                                          | Public bug reports                                                 | The text you approve                                                                   |

These companies process data in the United States and other countries.

## Why we may use it

Where the law asks for a legal basis (for example in the UK and the EU), these
are ours:

- **To provide what you asked for (contract):** AI credits, AI requests, remote
  control, preorders and bug reports.
- **Your consent:** problem reports, the recovery email and launch news. You can
  withdraw it at any time.
- **The law:** keeping tax and accounting records.
- **Our legitimate interests:** keeping the services secure and working, and
  counting how much they are used, without identifying anyone.

## Your rights

You can ask us for a copy of your data, to correct or delete it, or to stop using
it. Write to **<privacy@fug.studio>**. Because accounts are anonymous, we may ask
you to show that an account or bridge is yours. In the app you can delete your AI
credits account and remove the recovery email (Settings ▸ AI).

You can also complain to your local data protection authority.

## Children

Splanc is not directed at children, and buying AI credits is for people aged 18
or older.

## Changes

We update this notice before a change in what we collect takes effect, and change
the date at the top.
