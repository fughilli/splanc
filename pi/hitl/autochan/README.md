# hitl-autochan

Automatic, fleet-coordinated 2.4 GHz channel selection for the rigs' provisioning
APs. One agent per rig host (`agent.py`, deployed by `../nix/hitl-autochan.nix`):

1. **Measure**, only behind the idle gate: `iw survey dump` (busy time minus the
   AP's own tx) and `iw scan` (neighbour BSSes weighted by RSSI, channel overlap
   and advertised utilisation), into time-decayed estimates per channel.
2. **Learn DUT link health**: after each main / merge-queue HITL run, CI runs
   `linkhealth.py`, which parses the DUT serial logs' `[net]` stats (duplicate TCP
   segments, retried/failed frames) and pushes each rig's rates to its agent
   (`POST :8089/link-health`). The agent files them under its current channel.
3. **Plan** with its peers (`GET :8089/state`): every rig computes the same
   assignment (`model.py`). It weighs channel congestion, co-channel pairs scaled
   by each rig's sensitivity (the RTL8851BU dongle APs on rig-4/5 count double,
   more if their DUTs suffer), and each rig's past link health per channel. Moves
   are damped by hysteresis, a 12 h minimum dwell and a 1 h settle window, and
   only one rig moves at a time.
4. **Switch**, mode `on` only: only with 0 active + 0 queued reservations, inside
   the agent's own cordon (`POST /maintenance`) and the AP airtime flock, via
   `nmcli` on the `hitl-ap` profile. It then checks that the DUT stations come
   back, and otherwise rolls back, quarantines the channel and alerts.

Metrics: `hitl_autochan_*` through Alloy's textfile collector, plus the dashboard
`../observability/dashboards/hitl-autochan.json`. Events: journald lines starting
with `autochan_event`.

## Off-channel commands: idle gate only

**`iw survey dump` is not a passive read on the Pi 5 rigs.** brcmfmac implements it
by retuning the radio to every channel in turn for 80 ms
(`brcmf_cfg80211_dump_survey` sets the chanspec, measures, and moves on). One dump
takes the AP off its channel for about 3.3 s across 2.4 and 5 GHz, while its DUTs
are associated. `iw scan` leaves the channel for several seconds on every driver
(5.4 s on rig-4's rtw89).

So neither may run while a test could be using the AP: the agent runs them only
through `Agent.gated()`, which requires:

- 0 active and 0 queued reservations for at least 2 min;
- no operator cordon;
- its own cordon still holding with nothing active.

`SurveyGateTest` in `autochan_test.py` pins this. By hand, run them only on a rig
you have drained.

The RTL8851BU's out-of-tree driver returns no survey data at all, and neither
driver reports per-station tx retries. That is why DUT link health comes from the
DUT side.

## Why idle-gated and not CSA

- The AP is NetworkManager's wpa_supplicant AP, which has no hostapd `chan_switch`.
- brcmfmac has no `channel_switch`.
- The C6 netstack firmware does not parse the Channel Switch Announcement element,
  so its DUTs would simply lose the AP.

## Modes

Set per rig in `../nix/hitl-autochan.nix` (`autochanByHost`):

- `off`: no agent.
- `observe` (the default): measure, publish and plan, but never switch.
- `on`: switch according to the plan.

`POST /reset` (loopback only) re-enables switching after two failed switches in a
row have disabled it.

## Tests

```sh
bazel test //pi/hitl/autochan:autochan_test
```
