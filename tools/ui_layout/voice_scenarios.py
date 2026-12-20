"""Layout-guard scenarios: voice in the FX editor (D-541 PR 8, #683).

The Voice card in Settings > AI, the push-to-talk / read-aloud row under the
editor's chat input, and the first-use sheet that offers the Kokoro download
when read-aloud is turned on before the model is on the device. Nothing is
downloaded: the guard blocks every off-origin request.
"""

from __future__ import annotations

from editor_scenarios import TO_EDITOR
from layout_guard import Scenario

TO_CHAT = [
    *TO_EDITOR,
    ("click_if", "button[data-pane='chat']:visible"),
    ("wait_for", ".fxvoice-bar", 15000),
    ("wait", 400),
]
FIRST_USE = ".k-sheet:has(.vset-actions--sheet)"

SCENARIOS = [
    Scenario(
        "voice-1-settings",
        "#/settings/ai",
        steps=[("wait_for", ".vset", 15000), ("hover", ".vset")],
        root=".vset",
        expect=".vset .settings-row",
    ),
    Scenario(
        "voice-2-chat",
        "#/effects",
        steps=TO_CHAT,
        root=".fxvoice-bar",
        expect=".fxvoice-speak",
    ),
    Scenario(
        "voice-3-first-use",
        "#/effects",
        steps=[*TO_CHAT, ("click", ".fxvoice-speak"), ("wait_for", FIRST_USE, 8000), ("wait", 500)],
        root=FIRST_USE,
        expect=f"{FIRST_USE} .vset-actions--sheet",
    ),
]
