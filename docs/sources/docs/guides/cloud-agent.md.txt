# Use Splanc from a cloud agent

AI agents that run in the cloud (Claude on claude.ai and its apps, ChatGPT, Claude Code on the
web, and similar hosted agents) can't see your home network, so they can't reach your Splanc
lights directly. A **bridge** fixes that: a small always-on computer on your network that
connects out to the **Splanc relay**, which the cloud agent talks to as an MCP connector.

```text
cloud agent ──▶ Splanc relay ──▶ your bridge (on your Wi-Fi) ──▶ your Splanc lights
```

Nothing on your network is opened to the internet: the bridge makes the connection outward,
like a phone app does. If your agent runs on your own computer (Claude Code, Claude Desktop,
Cursor…), you don't need any of this: use `splanc-agent` directly (see `/AGENTS.md` on
splanc.io).

## What you need

- A Splanc player on your Wi-Fi.
- A bridge: a computer on the same network that stays on. The easy option is a Raspberry Pi
  with the Splanc bridge image: the **Splanc Bridge Flasher** app writes it to a microSD card
  with your Wi-Fi, no terminal needed, and the Pi shows its state and pairing code on its screen
  ([Set up a Splanc bridge on a Raspberry Pi](../pi-bridge.md)). Any Linux, macOS or Windows
  machine with Node.js 20 or newer works too.
- The relay's address. The public Splanc relay is `https://splanc.pages.dev`,
  and bridges use it unless you name another. You can also run your own:
  see [Run your own relay with Tailscale](relay-tailscale.md).

Below, `<relay>` stands for that address.

## 1. Start the bridge

On the Pi image, the bridge starts by itself; its screen says **Ready to pair** and shows a code
like `ABCD-EFGH`. If you haven't made the card yet, see
[Set up a Splanc bridge on a Raspberry Pi](../pi-bridge.md).

On any other computer:

```sh
npx -y https://splanc.io/agent/splanc-agent.tgz bridge --relay <relay>
```

(`--relay` can be left out once the public relay's address is built in, or set `SPLANC_RELAY`.
On the Pi image, set it in the flasher's **Advanced ▸ Relay URL**, or as `SPLANC_RELAY=` in
`splanc-bridge.conf` on the card's boot partition; on a Raspberry Pi OS install it goes in
`/etc/splanc-bridge/bridge.env`.) It finds your players (mDNS,
then a scan of the local network), connects to the relay, and asks
for a pairing code. Without a screen, read the code over SSH. On the **Splanc Pi image**, which
has no Node, so no `npx`, use the bridge's own command:

```sh
ssh root@splanc-bridge.local splanc-bridge status
```

On any other machine running the bridge (Raspberry Pi OS install, a computer):

```sh
npx -y https://splanc.io/agent/splanc-agent.tgz bridge-ctl status
```

The code is under `status.pairing.code` (`ABCD-EFGH`). It lasts 10 minutes and works once. For
a new one: the Pi's button, `ssh root@splanc-bridge.local splanc-bridge new-code` on the Pi image,
or `npx -y https://splanc.io/agent/splanc-agent.tgz bridge-ctl new-code` elsewhere
(each prints the code). An unpaired bridge makes new codes by itself during its first hour, until
one is used; after that, ask for one. Off the Pi image, `bridge-ctl` finds the bridge's control
socket by itself (it falls back to `$XDG_RUNTIME_DIR/splanc-bridge/`, else `/tmp/splanc-bridge/`, when
`/run/splanc-bridge/` isn't writable); run it as the same user as the bridge.

Players discovery can't see (different subnet, multicast blocked): add `--host <ip>` (repeat it
for each; `<ip>:<port>` works too). Players found once are remembered, so later starts reconnect
without `--host`.

## 2. Add Splanc to your agent

The MCP server address is **`<relay>/mcp`**. When the agent asks you to sign in, a Splanc page
opens and asks for the pairing code: type the code from your bridge and press **Connect**. There
is no account and no password.

- **Claude (claude.ai, desktop and mobile apps)**: Settings → Connectors → Add custom
  connector. Name it "Splanc", paste `<relay>/mcp`, add it, then press Connect.
- **ChatGPT**: see [ChatGPT](#chatgpt) below.
- **Claude Code** (including on the web):

  ```sh
  claude mcp add --transport http splanc <relay>/mcp
  ```

  then run `/mcp` in Claude Code, pick `splanc`, and choose Authenticate.

- **Anything that takes a bearer token instead of a sign-in button**: open `<relay>/pair`, enter
  the code, and copy the token it shows (once). Give the client the URL `<relay>/mcp` and the
  header `Authorization: Bearer <token>`. That page also shows the exact `claude mcp add …
--header` command. A script calling `<relay>/mcp` directly must send its own `User-Agent`
  header: the relay's Cloudflare front end rejects some default library user agents (for
  example Python's `urllib`) with error 1010.

Each agent (or each person) pairs once with its own code: after the first one, get the next code
with the button or `new-code` (`splanc-bridge new-code` on the Pi image, `bridge-ctl new-code`
elsewhere). The bridge's screen shows **Paired** and how many cloud
sessions are connected.

### ChatGPT

1. Open [chatgpt.com/plugins](https://chatgpt.com/plugins), press **+**, then **Add custom MCP
   server**.
2. Give it a name ("Splanc") and a description ("My Splanc lights").
3. Under **Connection**, enter the server URL `<relay>/mcp` (the public relay:
   `https://splanc.pages.dev/mcp`).
4. Authentication: **OAuth**. Leave the client fields empty: ChatGPT registers itself (Client ID
   Metadata Document, or dynamic registration if you pick that). Review the warning and choose
   "I understand and want to continue".
5. Press **Create as a plugin**, check the discovered tools, and install it.
6. When ChatGPT asks you to sign in, the Splanc page opens: type the pairing code from your bridge
   and press **Connect**.

ChatGPT asks you to confirm each action that changes your lights (brightness, effects, saved
looks); reading (listing players, uniforms, keypoints, previews, compiling) runs without asking.
You can let it remember your answer for the rest of a conversation. It keeps its sign-in (a
refresh token), so you don't pair again unless you revoke access.

Which ChatGPT plans can add custom MCP servers is up to OpenAI, and some need **Developer mode**
switched on in ChatGPT's settings. Nothing has to be submitted to OpenAI for your own use:
submission is only for publishing a plugin in ChatGPT's directory. After a Splanc update that
changes the tools, press **Refresh** on the plugin and start a new conversation.

## 3. Ask

"Make the living room a slow ocean blue", "turn everything down to 30 %", "show me what the
fire effect would look like on the porch". The agent sees every player your bridge sees, rooms
and all, with the same tools a local agent gets (list players, effects, uniforms, keypoints,
previews). It can't re-flash, re-map or rewire anything.

## Effects library

Your installation keeps a private library of the effects your agents have made: what each looks
like, its tags and its knobs. When you ask for a new scene or mood, the agent searches the
library first and reuses or adapts an effect that worked before; anything it deploys is kept
(with a description), so the library grows with what you ask for. It starts with Splanc's
example effects. The library lives in the relay, so it works even while the bridge is off (the
agent can browse and edit it; it can't show anything until the bridge is back). It is yours
only: nothing in it is shared with other users. Ask the agent to "show my effects library",
"delete the party effect from the library", or "make a copy of the ocean effect but stormier".

## Managing access

- **Revoke everything**: the Pi's "revoke all" control, or
  `splanc-agent bridge-ctl revoke-all`. Every connected agent loses access at once and has to
  pair again with a new code.
- **Which light is which?** `splanc-agent bridge-ctl identify` blinks every fixture.
- **Moving the bridge** to another machine: pair again from the new one (the identity lives in
  `~/.local/state/splanc/bridge.json`, or `/var/lib/splanc-bridge/bridge.json` on the Pi;
  copying it moves the bridge with its pairings). Writing a Pi's card again with the flasher
  gives it a new identity, so pair again after that too.

## What the screen (status) means

| State    | Meaning                                                                       |
| -------- | ----------------------------------------------------------------------------- |
| Starting | Connecting to the relay for the first time.                                   |
| Offline  | Can't reach the relay (no internet, relay down). It keeps retrying by itself. |
| Unpaired | Connected, nobody paired yet, no code showing: ask for a code.                |
| Pairing  | A code is showing; enter it in your agent's sign-in page.                     |
| Paired   | At least one agent is connected to this bridge.                               |
| Error    | Something needs attention; the message says what.                             |

## Troubleshooting

- **The agent says the bridge is offline**: the bridge isn't running or has no internet. Check
  its screen or `bridge-ctl status`.
- **"That code isn't valid or has expired"**: codes last 10 minutes and work once. Get a new one.
- **"Too many wrong codes"**: wait 10 minutes.
- **The agent says the bridge disconnected mid-call**: the bridge restarted or lost its connection
  during a long tool (a ramp, a measurement). It reconnects by itself; ask again.
- **The bridge says another bridge using this identity connected**: two machines run the bridge
  with the same `bridge.json` (copied, or the old machine still running after a move). Stop one;
  the other reconnects within a few minutes.
- **The bridge says its signature was rejected**: the bridge computer's clock is off by more than
  5 minutes. Fix the time (NTP) and it reconnects.
- **No players listed**: the bridge must be on the same network as the players; try
  `--host <player ip>`.

## Privacy

The relay passes your agent's requests to your bridge and the answers back. It sees them (effect
code, the shape of your fixtures, player names and their local addresses) but doesn't store them,
apart from the effects library.

What it stores for your bridge:

- the [effects library](#effects-library): every effect your agents saved or deployed, with its
  code, name, description and settings;
- the names of the paired agents and apps, when they were paired and last used, and hashes of
  their access tokens (not the tokens);
- a random bridge id, the bridge's public key and the list of tools it offers.

It stores no passwords, Wi-Fi details or device keys. If you'd rather nothing leaves your own
machines, run your own relay with Tailscale.
The design and threat model are in `docs/design/cloud-relay.md`.
