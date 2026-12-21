# One agent UX: Acid Mode, the editor's agent, and your own agent over MCP

Status: in progress. The tool half is tracked in [#965](https://github.com/fughilli/splanc/issues/965).

Splanc has three AI surfaces:
- **Acid Mode**: the voice screen (`web/src/ui/screens/acidMode.ts`), with a kiosk "play" mode.
- **The effect editor's agent**: the AI Chat tab (`web/src/ui/screens/effectEditor.ts`).
- **A user's own agent over the Splanc MCP server** (`agent/src/server.ts`, the skill docs in `agent/skill/`).

They should feel like one agent. Each should have the same tools, the same instructions and the same context about the fixture, as far as each environment allows.

## Where they stand

- **Shared already.**
  - The two in-app surfaces share one prompt and one tool loop: `runChatTurn`, `CHAT_SYSTEM` and `selectTools` in `web/src/effects/ai/`. Each surface turns tools on by passing hooks.
  - The `file_bug` definition and the group outline (`geom/groupTree.ts`) are imported by both the app and the agent.
- **Tools differ** (#965).
  - The in-app agents have about 9 tools of their own (`set_script`, `capture_preview`, `set_live_uniforms`, …).
  - The MCP server has about 69 (`deploy_effect`, `preview_effect`, `set_uniforms`, …).
  - The free demo relay (`web/_worker.js`) accepts only 5 tools.
- **Instructions differ.**
  - The in-app agents get `SYSTEM_PROMPT`, which is generated from the compiler's language table.
  - MCP clients get `SERVER_INSTRUCTIONS` (`agent/src/annotations.ts`). The language comes from the hand-written `agent/skill/*.md`, which is not served over MCP.
  - Rules such as "integrate rate knobs", "SENT / NOT SENT" and "perf verdicts" are written twice, in different words.
- **Context differed** (fixed by this first change):
  - MCP clients could read `splanc://fixture/summary`. The in-app agents got nothing about the fixture except a preview image.
  - Acid Mode got no LED groups.

## Done

**Shared fixture context.**
- `web/src/geom/fixtureSummary.ts` is now the one definition of the fixture summary:
  - LED counts;
  - units and up axis;
  - bounding box;
  - `radius_m`, how far the LEDs sit from their centroid;
  - topology;
  - the groups tree.
- `splanc://fixture/summary` serves it, and both in-app agents get it as a FIXTURE block in the system prompt, next to FIXTURE GROUPS.
- The block says which map it describes: the connected fixture's own map, a library map that may not match the lights, or a sample layout.
- `web/src/ui/screens/aiFixture.ts` builds the turn's fixture for both screens. Groups come from the device when it stores them, otherwise from the previewed map.

**Acid Mode, brought level with the editor.**
- It follows the connected fixture's map, as the editor does, read-only through `deviceMaps.probe`. Before, it previewed the most recent library map, so the agent could be judging a different fixture from the one the lights are on.
- It gets the same FIXTURE and groups context.
- It gets `set_live_uniforms` with a configured provider. The colour swatches follow when the agent changes a colour.

**Demo relay.** The editor no longer offers `set_live_uniforms` to the free demo relay. The relay rejects any request with more than its five `DEMO_TOOLS`.

## Next

1. **Instructions.**
   - Serve `SYSTEM_PROMPT` over MCP, as a `splanc://language` resource and an MCP prompt, and point to it from `SERVER_INSTRUCTIONS`.
   - Serve `agent/skill/*.md` as resources too.
   - Move each shared rule into one exported string that both `chatPrompt.ts` and `annotations.ts` import.
   - Fix the `led.pos` summary in the compiler's language table: it says "roughly unit-box", but positions are in metres.
2. **Tools: #965.** One tool layer with two front ends, a test for every MCP tool, and converged names with aliases for a release. Front-end-only tools such as `capture_preview` are declared as such.
3. **Effect source on the device** (separate issue). Effects saved to a device keep only their bytecode, so another client can't list them by source or open them for editing. Ship the source, compressed, with the effect.
