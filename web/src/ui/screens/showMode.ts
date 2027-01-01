/**
 * Show Mode — the live performance workspace. Cue two effects onto left/right
 * FX decks (A/B) and crossfade between them on the device, which runs both decks
 * concurrently and blends their per-LED output. Each deck also carries its
 * effect's device-stored uniform keypoints (pads + a morph fader, blended in
 * parameter space on the device — docs/design/uniform-keypoints.md). Every
 * transport control (crossfade, play/pause, blend mode, list navigation, cue,
 * keypoint morph / step / save) is MIDI-mappable via the Web-MIDI layer.
 *
 * The device is the render engine; this screen is the controller:
 *   - cueing an effect compiles it to .fxb and submit_effect(deck=A|B),
 *   - the crossfader pushes set_crossfade(position, mode),
 *   - keypoint pads / the morph fader push blend_keypoints(deck, weights),
 *   - play/pause is set_effect("", deck) / set_effect(id, deck).
 *
 * The effects list is its own scroll container (it never scrolls the page) and
 * a keyboard listbox. A per-deck MIDI encoder moves its highlight — endless in
 * a relative encoder mode (midi/encoder.ts), so it scrolls indefinitely — and
 * the encoder's push loads the highlighted effect onto that deck: cue, or take
 * (load + crossfade to it). midi/twister.ts can set a Midi Fighter Twister up
 * for this over SysEx (twisterSetup.ts). Folder tabs narrow the list to one of
 * the library's folders (showFolders.ts), so a set can be browsed on its own.
 *
 * The fixtures row picks which mesh members the show controls (showFixtures.ts) and shows
 * what comes out of each; the decks preview their effect on those fixtures
 * (showPreviews.ts). With nothing connected all of it still runs, in the previews alone.
 *
 * A cue is a scene (desk D-956): the Scenes list beside the effects cues a saved scene on
 * every lamp of the mesh from one instant (cue_scene, net/sceneWrite.ts), and says which
 * scene shows and this lamp's own entry. Scene cues are MIDI-mappable too (scene.prev /
 * scene.next / scene.cue); what each lamp answered goes to the lamp's Events.
 */

import { linkGroupsBeforeSend, toastGroupWarnings } from "../../fx/groupSend";
import { Button, Chip, IconButton, Sheet, EmptyState, confirmDialog, toast, icon } from "../kit";
import { effectStore, type StoredEffect } from "../../store/effectStore";
import { deviceEffects } from "../../store/deviceEffects";
import { deviceStore, type KnownDevice } from "../../store/deviceStore";
import { midiStore } from "../../store/midiStore";
import { attachShowMidi } from "../../midi/autoEnable";
import {
  midiManager,
  midiSupported,
  controlKey,
  controlLabel,
  raw7,
  type MidiControlEvent,
} from "../../midi/manager";
import {
  ENCODER_MODES,
  EncoderTracker,
  detectEncoderMode,
  isEncoderMode,
  type EncoderMode,
} from "../../midi/encoder";
import { listKeyAction, scrollTopToReveal, stepIndex } from "../../midi/listNav";
import { openTwisterSetup } from "./twisterSetup";
import {
  SHOW_ACTIONS,
  resolveShowAction,
  showActionKind,
  type ShowAction,
} from "../../midi/showRouter";
import { FxCompilerWorker } from "../../effects/editor/compiler";
import { KeypointStrip } from "./keypointStrip";
import { attachCrossfaderDrag, deckIsLive } from "./crossfaderDrag";
import { libraryViewControl } from "./libraryView";
import { installTileDrag } from "./showTileDrag";
import { EffectThumbnailLoops } from "./effectThumbnailLoops";
import { openFolderPicker } from "./folders";
import { folderTabs, inFolder, saveFolderView, savedFolderView, validView, type FolderTab, type FolderView } from "./showFolders";
import { createThumbnailWorker } from "../../fx/thumbnailStartup";
import { getAppearance, subscribeAppearance } from "../../store/appearance";
import {
  roomPlace,
  type ReportedPose,
  connectedFixtures, meshTargets, previewFixtures, savedMeshPick, savedPreviewPick, saveMeshPick, savePreviewPick, togglePick,
  otherFixtures, savedLampPick, saveLampPick,
  type MeshPick, type OtherLamp, type ShowFixture, type ShowMember,
} from "./showFixtures";
import { ShowPeers } from "./showPeers";
import { openShowFixtures, type ShowFixturesSheet } from "./showFixturesSheet";
import { allLamps, bridgePlayer, canControl, isReachable } from "../app/lampList";
import { bridgeHub } from "../../net/bridgeHub";
import { deviceProber } from "../../net/deviceProber";
import { DeckControls } from "./showDeckControls";
import { BLACK_ID, BLACK_SOURCE, EmptyDecks, startsWithoutBlack } from "./showEmptyDeck";
import { MAX_PREVIEWED, ShowPreviews } from "./showPreviews";
import { setShowDark } from "../../store/showDark";
import { LAMP_CLOCK_FEATURE, LampShowClock } from "./lampShowClock";
import type { FxUniform } from "../../fx/preview";
import type { UniformValueFlat } from "../../net/proto";
import type { FixtureLayout } from "./effectFixturePreview";
import { meshSectionModel, nodeLabel, type MeshSectionModel } from "./meshModel";
import { deviceCanGateway, deviceHasMesh, isBridgeFirmware, MESH_TARGET_NODES_MAX } from "../../net/mesh";
import { ServerErrorReply, SocketClosedError, UPLOAD_HELP_TOAST_MS, UploadUnansweredError, type LedMapperClient } from "../../net/client";
import { EffectNotPlayed, isReplaced, type EffectChoice } from "../../net/effectLane";
import { progressWords } from "../effectProgress";
import { ensureUnlocked, isMemberOf, type MeshAdminClient } from "../../net/meshAdmin";
import { meshAllPref, meshMemberName, meshSignerLookup } from "../../store/meshSession";
import type { MeshStateInfo } from "../../net/mesh";
import { meshStore } from "../../store/meshStore";
import { mapStore } from "../../store/mapStore";
import { deviceMap, learnDeviceMap, loadSceneLayout } from "../../store/previewMap";
import { appState } from "../app/state";
import type { Router, Screen } from "../app/router";
import { sceneStore, targetWords, type LampSetBook, type SceneRecord } from "../../store/sceneStore";
import { deviceEvents, sceneEvent } from "../../store/deviceEvents";
import { MESH_SCENES_FEATURE, type SceneState } from "../../net/scenes";
import { cueSceneOn, outcomeSummary, sceneOnMesh, type SceneClient } from "../../net/sceneWrite";
import { installSceneStyles } from "./scenes.css";

interface DeckState {
  effectId: string | null;
  name: string;
  playing: boolean;
  /** Its program, for the preview; null when this library doesn't have it. */
  source: string | null;
}

/** How a cue is getting on, for its deck and its button. */
interface CueState {
  id: string;
  name: string;
  text: string;
  busy: boolean;
  error?: boolean;
  choice: EffectChoice;
}

const EMPTY_DECK: DeckState = { effectId: null, name: "", playing: false, source: null };

/** How often the decks and the mesh are read back from the lamp while the screen is open. */
const POLL_MS = 2500;
/** Read where the mesh's members are every this many polls. */
const PLACE_POLLS = 8;

const ownPose = (c: LedMapperClient): ReportedPose | undefined =>
  (c.welcome as unknown as { pose?: ReportedPose } | null)?.pose;
/** After the values of a deck stopped moving to a keypoint, how long to go on reading them. */
const CHASE_MS = 900;
/** After a cue or a pause, how long the lamp may still answer with what it played before (a
 * mesh switches once every member has the effect). */
const SETTLE_MS = 15_000;

export function ShowModeScreen(_router: Router): Screen {
  installSceneStyles();
  const el = document.createElement("div");
  el.className = "screen show-screen";

  const compiler = new FxCompilerWorker();

  const decks: [DeckState, DeckState] = [
    { ...EMPTY_DECK },
    { ...EMPTY_DECK },
  ];
  let allEffects: StoredEffect[] = [];
  /** The effects listed now: those in the open folder. */
  let library: StoredEffect[] = [];
  let tabs: FolderTab[] = [];
  let view: FolderView = "all";
  let focusIndex = 0;
  let crossfade = 0; // 0..1 (0 = all A, 1 = all B)
  let mode = 0; // 0 = linear RGB, 1 = linear HSV
  // The deck whose encoder last moved the highlight (tints it; Enter loads there).
  let browseDeck: 0 | 1 = 0;
  const encoders = new EncoderTracker();

  // -- device push helpers --------------------------------------------------

  function connected(): boolean {
    return appState.client?.isConnected === true;
  }

  // Through the client's live-control channel: the last position wins and the
  // send rate follows the device (one update in flight, paced on its ack), so a
  // fast drag or a MIDI fader never queues up behind itself.
  function pushCrossfade(): void {
    previews.setFader(crossfade, mode);
    peers.setFader(crossfade, mode);
    if (connected()) appState.client?.sendCrossfade(crossfade, mode);
  }

  /** Black on the decks nothing plays on, so the other fades from and to the dark. */
  const empties = new EmptyDecks({
    load: async (deck) => {
      const c = appState.client;
      const r = await compiler.compile(BLACK_SOURCE);
      if (!r.ok || !c?.isConnected) throw new Error("no lamp to black out");
      // Something may play there that this screen hasn't read yet.
      const id = await lampEffect(c, deck);
      if (id === BLACK_ID) return;
      if (id !== null) throw new Error("the deck isn't empty");
      // The position on screen may not have been sent yet (see restFader).
      c.sendCrossfade(crossfade, mode);
      await c.submitEffect(BLACK_ID, r.bytecode, true, deck, false, { choice: c.effectBackground(deck) });
    },
    onChange: () => {
      showBlack();
      noteDark();
    },
  });
  /** Whether an empty `deck` can be black: always B, and A on firmware that won't start
   * with it (every member's: they get the black too). */
  function canBlack(deck: 0 | 1): boolean {
    return deck === 1 || !connected() ||
      startsWithoutBlack(appState.client?.welcome?.fwVersion, others.map((o) => o.firmware));
  }
  /** `deck` reaches the lights: by the fader, or alone beside a deck that can't be black. */
  function isLive(deck: 0 | 1): boolean {
    const other = deck === 0 ? 1 : 0;
    return deckIsLive(deck, crossfade) || (isEmpty(other) && !canBlack(other));
  }
  /** Remember that the lights are faded down to an empty deck: outside Show Mode the app
   * then says why they are dark (ui/app/showDarkNotice.ts). */
  function noteDark(): void {
    const c = appState.client;
    if (!c?.isConnected || unread[0] || unread[1]) return;
    const deck = ([0, 1] as const).find((d) => empties.isBlack(d) && deckIsLive(d, crossfade) && decks[d === 0 ? 1 : 0].playing);
    const members = c.meshTargetNodes.length > 0 ? c.meshTargetNodes : others.length > 0 && pick === "all" ? "all" : null;
    setShowDark(deviceStore.activeId(), deck === undefined ? null : { deck, members });
    for (const f of fixtures) {
      if (f.lamp && f.on && f.deviceId && peers.state(f.lamp) === "on") setShowDark(f.deviceId, deck === undefined ? null : { deck, members: null });
    }
  }
  /** What plays on a deck of the lamp now. */
  async function lampEffect(c: LedMapperClient, deck: 0 | 1): Promise<string | null> {
    for (let tries = 0; ; tries++) {
      try {
        return (await c.getEffectUniforms(undefined, deck, 1500)).effectId || null;
      } catch (err) {
        if (err instanceof ServerErrorReply && err.code === "no_effect") return null;
        if (tries >= 20 || !c.isConnected) throw err;
        await new Promise((r) => setTimeout(r, 50)); // the poll is asking the same thing
      }
    }
  }
  function showBlack(): void {
    for (const deck of [0, 1] as const) {
      previews.setBlack(deck, !connected() || empties.isBlack(deck));
      mirror(deck);
    }
  }
  const isEmpty = (deck: 0 | 1): boolean => decks[deck].effectId === null;

  /** The other lamps play what the connected one does. */
  function mirror(deck: 0 | 1): void {
    const { effectId, source, playing } = decks[deck];
    peers.setDeck(deck, effectId === null
      ? empties.isBlack(deck) ? { effectId: BLACK_ID, source: BLACK_SOURCE, playing: true } : null
      : source === null ? null : { effectId, source, playing });
  }

  /** A lamp shows a lone deck at full wherever its fader is: put ours on that deck, or
   * the first touch would jump. Not sent, since nothing changes on the lamp. */
  function restFader(): void {
    const lone = ([0, 1] as const).find((d) => decks[d].playing && isEmpty(d === 0 ? 1 : 0) && !empties.isBlack(d === 0 ? 1 : 0));
    if (lone === undefined || crossfade === lone) return;
    showFader(lone);
    previews.setFader(crossfade, mode);
    peers.setFader(crossfade, mode);
  }

  // -- fixtures and previews --------------------------------------------------

  /** The connected lamp's mesh, as last read (null: none, or not read yet). */
  let mesh: MeshSectionModel | null = null;
  let others: ShowMember[] = [];
  let pick: MeshPick = "all";
  let previewPick = savedPreviewPick();
  let fixtures: ShowFixture[] = [];
  /** The client this screen set targets on, to hand back to the Mesh switch on leaving. */
  let targeted: LedMapperClient | null = null;

  // -- the lamps beside the connected one and its mesh --------------------------

  let lampPick = savedLampPick();
  /** The app's lamps by their key (OtherLamp), as last listed. */
  let lampOf = new Map<string, KnownDevice>();
  const lampKey = (d: KnownDevice): string => d.bleMac.toUpperCase() || d.id;
  const peerClients = new Map<string, LedMapperClient>();
  const peers = new ShowPeers({
    open: (key, changed) => {
      const dev = lampOf.get(key);
      const link = dev ? appState.openPeer(dev, changed) : null;
      if (!link) return null;
      peerClients.set(key, link.client);
      return {
        client: link.client,
        close: () => {
          if (peerClients.get(key) === link.client) peerClients.delete(key);
          link.close();
        },
      };
    },
    compile: async (source) => {
      const r = await compiler.compile(source);
      return r.ok ? r.bytecode : null;
    },
    beforeSend: linkGroupsBeforeSend,
    onChange: () => {
      if (mounted) syncFixtures();
    },
    now: () => performance.now(),
  });

  /** Who holds this lamp for themselves, if somebody else does (at the bridge). */
  function lockedBy(dev: KnownDevice | undefined): string | null {
    const lock = dev && bridgePlayer(dev)?.lock;
    return lock && !lock.mine ? lock.by : null;
  }

  function otherLamps(): OtherLamp[] {
    const devs = allLamps();
    lampOf = new Map(devs.map((d) => [lampKey(d), d]));
    return devs.map((d) => {
      const key = lampKey(d);
      const c = peerClients.get(key);
      const by = lockedBy(d);
      const state = peers.state(key);
      return {
        key, name: d.label, deviceId: deviceStore.get(d.id) ? d.id : null,
        reachable: isReachable(d) && canControl(d),
        room: c?.isConnected ? roomPlace(ownPose(c)) : undefined,
        note: by ? `In use by ${by}` : state === "failed" ? "Can't play this" : bridgePlayer(d)?.new_identity ? "Was it reset?" : state === "connecting" ? "Connecting…" : undefined,
      };
    });
  }

  /** The client that controls a fixture itself (not through its mesh). */
  function clientOf(f: ShowFixture): LedMapperClient | null {
    const c = f.connected ? appState.client : f.lamp ? peerClients.get(f.lamp) : null;
    return c?.isConnected ? c : null;
  }

  const previews = new ShowPreviews(
    createThumbnailWorker,
    layoutOf,
    animatePreviews(),
    () => renderFixtures(),
  );

  function animatePreviews(): boolean {
    return getAppearance().animateEffectThumbnails && !window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
  }

  /** A fixture's map: its own copy of it (the connected one), else the one saved for it. */
  async function layoutOf(key: string): Promise<FixtureLayout | null> {
    const f = fixtures.find((x) => x.key === key);
    if (!f) return null;
    if (f.sampleMapId) return (await loadSceneLayout(f.sampleMapId)) ?? null;
    const c = clientOf(f);
    if (c) {
      const { deviceMaps } = await import("./deviceMapCard");
      const own = await deviceMaps.probe(c);
      if (own.kind === "none") return null;
      if (own.kind === "saved") {
        if (f.deviceId) learnDeviceMap(f.deviceId, own.local.id);
        return (await mapStore.get(own.local.id)) ?? null;
      }
      if (own.kind === "unsaved") {
        const { map, topology, groups } = own.bundle ?? (await deviceMaps.pull(c)).bundle;
        return map?.leds.length ? { map, topology, groups } : null;
      }
    }
    const saved = deviceMap(f.deviceId);
    const map = saved ? await mapStore.get(saved) : undefined;
    return map?.map.leds.length ? map : null;
  }

  /** `here`: changed on this screen, so the lamp may take a moment to say the same. */
  function setDeck(deck: 0 | 1, next: DeckState, here = true, cued?: FxUniform[]): void {
    decks[deck] = next;
    if (here) changedAt[deck] = performance.now();
    showDeck(deck);
    mirror(deck);
    if (cued) peers.restart(deck);
    void loadAdjust(deck, cued);
    render();
  }

  // -- adjusting the decks ----------------------------------------------------

  const adjust = ([0, 1] as const).map((deck) => new DeckControls(deck, {
    onChange: (slot, value) => {
      previews.setValues(deck, adjust[deck].values());
      peers.setValues(deck, adjust[deck].values());
      // A paused deck isn't running on the lamp: it gets its values when it plays again.
      if (connected() && decks[deck].playing) appState.client?.live.setUniform(slot, value, deck);
    },
    onCommit: () => {
      if (connected()) appState.client?.live.commit(deck);
      peers.commit(deck);
    },
    onToggle: (open) => adjust[deck === 0 ? 1 : 0].setOpen(open),
  })) as [DeckControls, DeckControls];
  /** The program each deck's adjustments are for. */
  const adjusting: [string | null, string | null] = [null, null];
  /** The lamp's values for the effect on each deck, as last read. */
  const lampValues: [UniformValueFlat[], UniformValueFlat[]] = [[], []];

  /** Show the adjustments of the effect on `deck`. `cued`: just cued with these, so it
   * starts over from its defaults. */
  async function loadAdjust(deck: 0 | 1, cued?: FxUniform[]): Promise<void> {
    const { effectId, source } = decks[deck];
    const program = effectId && source !== null ? `${effectId} ${source}` : null;
    if (!cued && program === adjusting[deck]) return;
    adjusting[deck] = program;
    if (cued) {
      lampValues[deck] = [];
      adjust[deck].load(cued);
      previews.setValues(deck, adjust[deck].values());
      return;
    }
    adjust[deck].clear(effectId !== null);
    if (source === null || program === null) return;
    const r = await compiler.compile(source).catch(() => null);
    if (!r?.ok || !mounted || adjusting[deck] !== program) return;
    adjust[deck].load(r.uniforms);
    adjust[deck].follow(lampValues[deck], performance.now());
    if (lampValues[deck].length > 0) peers.setValues(deck, lampValues[deck]);
  }

  /** Send a deck's values again, to a lamp that just (re)started its effect. */
  function resendValues(deck: 0 | 1): void {
    const values = adjust[deck].values();
    if (connected() && values.length > 0) appState.client?.live.setUniforms(values, { deck });
  }

  function showDeck(deck: 0 | 1): void {
    const { effectId, source, playing } = decks[deck];
    previews.setDeck(deck, effectId && source !== null ? { effectId, source, playing } : null);
  }

  /** Work out the fixtures again, and tell the client which of them to control. */
  function syncFixtures(): void {
    const c = appState.client;
    if (c?.isConnected) {
      const mac = c.welcome?.mac;
      const cannot = others.length === 0 || mesh?.canControl && deviceCanGateway(c.welcome)
        ? null
        : !deviceCanGateway(c.welcome)
          ? "The connected fixture's firmware can't pass changes on to the others."
          : mesh?.kind === "foreign"
            ? "Another phone or browser owns this mesh, so only the connected fixture can be controlled."
            : "This phone can't control the rest of the mesh on this connection.";
      const saved = savedMeshPick(pickKey());
      pick = saved ?? (c.meshAll || (mesh?.kind === "admin" && meshAllPref(mac)) ? "all" : []);
      const targets = meshTargets(saved, pick, mesh === null ? null : others.map((m) => m.node), cannot === null);
      if (targets !== null) {
        targeted = c;
        c.setMeshTargets(targets);
      } else {
        releaseTargets();
      }
      const others_ = otherFixtures(otherLamps(), mac?.toUpperCase() || deviceStore.activeId() || "", deviceStore.activeId(),
        cannot === null ? others.map((m) => m.node) : [], lampPick);
      peers.setLamps(others_.filter((f) => f.on).map((f) => f.lamp!));
      fixtures = connectedFixtures(
        { key: `lamp:${pickKey()}`, name: c.welcome?.deviceName || deviceStore.active()?.label || "This fixture", deviceId: deviceStore.activeId(), room: roomPlace(ownPose(c)) },
        others, pick, cannot,
      ).concat(others_);
    } else {
      peers.setLamps([]);
      fixtures = previewFixtures(deviceStore.list(), deviceStore.lastId(), previewPick);
      // One that is there can be controlled: a tap connects to it.
      const near = otherLamps().filter((l) => l.reachable);
      if (near.length > 0) fixtures = fixtures.filter((f) => !f.sampleMapId);
      for (const l of near) {
        const f = fixtures.find((x) => x.deviceId !== null && x.deviceId === l.deviceId);
        if (f) Object.assign(f, { lamp: l.key, note: "Tap to connect" });
        else fixtures.push({ key: `lamp:${l.key}`, name: l.name, deviceId: l.deviceId, on: false, fixed: null, lamp: l.key, note: "Tap to connect" });
      }
    }
    sheet?.update();
    const shown = fixtures.filter((f) => f.on);
    previews.setFixtures(shown);
    decksRow.classList.toggle("show-decks--one", shown.length === 1);
    renderFixtures();
  }

  /** What the choice is remembered by: the connected lamp's MAC, or its record (firmware
   * that doesn't say). */
  function pickKey(): string {
    return appState.client?.welcome?.mac || deviceStore.activeId() || "";
  }

  function releaseTargets(): void {
    targeted?.setMeshTargets(null);
    targeted = null;
  }

  function toggleFixture(f: ShowFixture): void {
    if (f.fixed !== null) {
      toast(f.fixed);
      return;
    }
    if (f.lamp !== undefined && !connected()) {
      const dev = lampOf.get(f.lamp);
      if (dev) appState.connect(dev.wssUrl, dev.label);
      return;
    }
    if (f.lamp !== undefined) {
      const key = f.lamp;
      lampPick = f.on ? lampPick.filter((k) => k !== key) : [...lampPick, key];
      saveLampPick(lampPick);
      syncFixtures();
      return;
    }
    if (f.node === undefined) {
      previewPick = fixtures.filter((x) => (x.key === f.key ? !x.on : x.on)).map((x) => x.key);
      savePreviewPick(previewPick);
      syncFixtures();
      return;
    }
    const next = togglePick(pick, f.node, others.map((m) => m.node));
    if (next === null) {
      toast(`Pick up to ${MESH_TARGET_NODES_MAX} other fixtures, or all of them`, { error: true });
      return;
    }
    saveMeshPick(pickKey(), next);
    syncFixtures();
    if (!f.on) void bringIn(f.node, f.name);
  }

  /** Put what the decks play on a fixture that just joined the show. */
  async function bringIn(node: number, name: string): Promise<void> {
    const c = appState.client;
    if (!c?.isConnected) return;
    try {
      for (const deck of [0, 1] as const) {
        const on = decks[deck];
        const { effectId, source } = empties.isBlack(deck) ? { effectId: BLACK_ID, source: BLACK_SOURCE } : on;
        if (!effectId || source === null || (!on.playing && effectId !== BLACK_ID)) continue;
        const r = await compiler.compile(source);
        if (!r.ok) continue;
        await c.meshShareEffect(effectId, r.bytecode, { deck, nodes: [node], skipGateway: true });
        resendValues(deck);
      }
      pushCrossfade();
    } catch (err) {
      toast(`Couldn't send the decks to ${name}: ${String(err)}`, { error: true });
    }
  }

  const fixtureEls = new Map<string, HTMLButtonElement>();
  function renderFixtures(): void {
    const on = fixtures.filter((f) => f.on).length;
    fixturesRow.setAttribute("aria-label", `${connected() ? "Fixtures in the show" : "Preview on"}: ${on} of ${fixtures.length}`);
    for (const key of [...fixtureEls.keys()]) if (!fixtures.some((f) => f.key === key)) fixtureEls.delete(key);
    const els = fixtures.map((f) => {
      let btn = fixtureEls.get(f.key);
      if (!btn) {
        btn = document.createElement("button");
        btn.type = "button";
        btn.className = "show-fixture";
        const out = document.createElement("span");
        out.className = "show-preview-tile";
        const tick = document.createElement("span");
        tick.className = "show-fixture-tick";
        tick.append(icon("check"));
        const nm = document.createElement("span");
        nm.className = "show-preview-name";
        const sub = document.createElement("span");
        sub.className = "show-fixture-sub";
        const text = document.createElement("span");
        text.className = "show-fixture-text";
        text.append(nm, sub);
        btn.append(out, tick, text);
        const key = f.key;
        btn.addEventListener("click", () => {
          const now = fixtures.find((x) => x.key === key);
          if (now) toggleFixture(now);
        });
        fixtureEls.set(f.key, btn);
      }
      const [out, , text] = [...btn.children] as HTMLElement[];
      const [nm, sub] = [...text!.children] as HTMLElement[];
      const canvas = f.on ? previews.output(f.key) : null;
      if (out!.firstChild !== canvas) out!.replaceChildren(...(canvas ? [canvas] : []));
      nm!.textContent = f.name;
      sub!.textContent = f.note ? f.note : f.on && previews.sampleShape(f.key) ? "No map" : f.connected ? "Connected" : !f.on ? "Off" : canvas ? "On" : "On, not previewed";
      btn.setAttribute("aria-pressed", String(f.on));
      btn.setAttribute("aria-disabled", String(f.fixed !== null));
      btn.title = f.fixed ?? (sub!.textContent === "No map" ? "No saved map for this fixture, so it is drawn as a sample shape" : "");
      return btn;
    });
    if (els.length !== fixturesRow.children.length || els.some((e, i) => fixturesRow.children[i] !== e)) {
      fixturesRow.replaceChildren(...els);
    }
  }

  // -- reading the lamp back --------------------------------------------------

  /** When each deck was last changed here. */
  const changedAt: [number, number] = [-Infinity, -Infinity];
  /** Not read yet on this connection: the lamp's answer wins over what was cued offline. */
  const unread: [boolean, boolean] = [false, false];
  let polling = false;
  let polls = 0;
  /** Where each mesh member is in the room, as last read. */
  let places = new Map<number, ReportedPose | undefined>();
  let pollTimer: ReturnType<typeof setInterval> | undefined;

  /** Follow the lamp: what its decks play (cued here, from another phone or by an agent),
   * their values, and who is in its mesh. */
  async function poll(): Promise<void> {
    const c = appState.client;
    if (!c?.isConnected) syncFixtures();
    if (polling || document.hidden || !c?.isConnected) return;
    polling = true;
    const gone = (): boolean => !mounted || appState.client !== c || !c.isConnected;
    try {
      if (deviceHasMesh(c.welcome)) {
        // Where the members are in the room comes with the topology, which is more to read.
        const placing = polls++ % PLACE_POLLS === 0;
        let state = placing ? await c.getMeshTopology() : await c.getMesh();
        if (placing) places = new Map((state.members ?? []).map((m) => [m.node, m.pose]));
        await meshStore.load().catch(() => undefined);
        const rec = state.on ? meshStore.peek(state.meshId) : undefined;
        // Unlock the mesh with the stored key, as the device sheet does (once per connection).
        if (rec && state.member && state.adminKey && !state.session && (await ensureUnlocked(c, meshSignerLookup, state))) {
          state = await c.getMesh();
        }
        if (gone()) return;
        mesh = meshSectionModel(state, rec, c.welcome?.deviceName ?? "");
        const bridges = new Set((state.members ?? []).filter((m) => isBridgeFirmware(m.firmware)).map((m) => m.node));
        const firmware = new Map((state.members ?? []).map((m) => [m.node, m.firmware]));
        others = mesh.members.filter((m) => !m.self && !bridges.has(m.node)).map((m) => ({
          node: m.node, name: m.name, deviceId: rec?.members.find((x) => x.node === m.node)?.deviceId || null,
          firmware: firmware.get(m.node),
          room: roomPlace(places.get(m.node), ownPose(c)),
        }));
      } else {
        mesh = null;
        others = [];
      }
      syncFixtures();
      // A member's map may be saved or learned meanwhile (not the connected one: that asks it).
      previews.retryLayouts(fixtures.filter((f) => f.on && !f.connected && (!f.lamp || clientOf(f))).map((f) => f.key));
      const first = unread[0];
      for (const deck of [0, 1] as const) {
        const asked = performance.now();
        const r = await c.getEffectUniforms(undefined, deck, 1500).catch((err: unknown) => {
          if (err instanceof ServerErrorReply && err.code === "no_effect") return null;
          throw err;
        });
        if (gone()) return;
        const id = r?.effectId || null;
        empties.read(deck, id, asked);
        followDeck(deck, id === BLACK_ID ? null : id, id === BLACK_ID ? [] : r?.current ?? [], asked, unread[deck], r?.unavailable !== undefined);
        unread[deck] = false;
      }
      if (first) restFader();
      if (peers.holding) {
        // What the show plays is known now: the other lamps may join.
        peers.setFader(crossfade, mode);
        peers.hold(false);
        syncFixtures();
      }
      peers.sync();
      noteDark();
      await followClock(c);
    } catch {
      // A missed read keeps what is shown; the next one catches up.
    } finally {
      polling = false;
    }
  }

  let lampClock: { client: LedMapperClient; clock: LampShowClock } | null = null;
  /** Keep the previews on the lamp's clock, in the same phase. */
  async function followClock(c: LedMapperClient): Promise<void> {
    if (!c.welcome?.features?.includes(LAMP_CLOCK_FEATURE)) return;
    if (lampClock?.client !== c) lampClock = { client: c, clock: new LampShowClock(c) };
    const asked = performance.now();
    const read = await lampClock.clock.read(decks.map((d) => (d.playing ? d.effectId : null)));
    if (!mounted || appState.client !== c) return;
    for (const sync of read) {
      // Not the state from before a cue or a pause made here meanwhile.
      if (!sync.lamp || asked > changedAt[sync.lamp.deck as 0 | 1]) previews.follow(sync);
      // (The other lamps' clocks are read against performance.now.)
      if (!sync.lamp) peers.setOrigin(sync.origin - performance.timeOrigin);
    }
  }

  function followDeck(
    deck: 0 | 1, id: string | null, values: { slot: number; value: number[] }[], asked: number, first: boolean,
    unsent = false,
  ): void {
    const d = decks[deck];
    if (id !== null && id === d.effectId) {
      if (!d.playing && asked - changedAt[deck] > SETTLE_MS) setDeck(deck, { ...d, playing: true }, false);
      // Not the values from before a cue or a change made here.
      if (asked < changedAt[deck]) return;
      if (unsent) return; // the lamp can't send them: keep what is shown
      lampValues[deck] = values;
      if (d.playing && adjust[deck].follow(values, asked)) {
        previews.setValues(deck, values);
        peers.setValues(deck, values);
      }
      return;
    }
    // Something changed here since, and the lamp may not have caught up.
    if (!first && asked - changedAt[deck] < SETTLE_MS) return;
    if (id === null) {
      // Nothing plays. A paused deck stays loaded; one cued before connecting isn't there.
      if (first && d.effectId) setDeck(deck, { ...EMPTY_DECK }, false);
      else if (d.playing) setDeck(deck, { ...d, playing: false }, false);
      return;
    }
    const e = allEffects.find((x) => x.id === id);
    lampValues[deck] = values;
    setDeck(deck, { effectId: id, name: e?.name ?? "An effect not in this library", playing: true, source: e?.source ?? null }, false);
    previews.setValues(deck, values);
    peers.setValues(deck, values);
    void strips[deck].refresh();
  }

  /** Keypoints are saved on the connected lamp, which blends to them by itself: read its
   * values while they move, for the other lamps and the sliders. */
  const chasing: [number, number] = [0, 0];
  async function chase(deck: 0 | 1): Promise<void> {
    if (!fixtures.some((f) => f.lamp && f.on)) return;
    const fresh = chasing[deck] === 0;
    chasing[deck] = performance.now();
    if (!fresh) return;
    const c = appState.client;
    let last = "";
    try {
      while (mounted && c?.isConnected && appState.client === c && performance.now() - chasing[deck] < CHASE_MS) {
        await new Promise((r) => setTimeout(r, 120));
        const asked = performance.now();
        const r = await c.getEffectUniforms(undefined, deck, 1500).catch(() => null);
        if (!r || r.effectId !== decks[deck].effectId) continue;
        const now = JSON.stringify(r.current);
        if (now !== last) chasing[deck] = asked;
        last = now;
        followDeck(deck, r.effectId, r.current ?? [], asked, false);
      }
    } finally {
      chasing[deck] = 0;
    }
  }

  /** On connect: take over the lamp's crossfader position, and read the rest. */
  function onConnected(): void {
    const w = appState.client?.welcome as { crossfade?: number; crossfadeMode?: number } | null | undefined;
    if (typeof w?.crossfade === "number") {
      cancelAnimationFrame(fadeRaf);
      crossfade = Math.min(1, Math.max(0, w.crossfade));
      mode = w.crossfadeMode === 1 ? 1 : 0;
      fader.value = String(crossfade);
      xfReadout.textContent = crossfadeLabel();
      showBlend();
      previews.setFader(crossfade, mode);
    }
    peers.hold(true);
    for (const d of [0, 1] as const) {
      const s = cueing_[d];
      showCue(d, s?.busy ? { ...s, text: `${s.name} didn't play: the connection was lost`, busy: false, error: true } : null);
    }
    empties.reset();
    showBlack();
    unread.fill(true);
    void poll();
  }

  const strips = [0, 1].map((d) =>
    KeypointStrip({ deck: d as 0 | 1, client: () => appState.client, onApplied: () => void chase(d as 0 | 1) }),
  ) as [ReturnType<typeof KeypointStrip>, ReturnType<typeof KeypointStrip>];

  const cueSeq: [number, number] = [0, 0];
  /** How the last cue to each deck is getting on. */
  const cueing_: [CueState | null, CueState | null] = [null, null];
  const cueButtons = new Map<HTMLButtonElement, { deck: 0 | 1; id: string }>();
  function showCue(deck: 0 | 1, s: CueState | null): void {
    cueing_[deck] = s;
    deckCards[deck]!.update();
    for (const b of cueButtons.keys()) paintCue(b);
  }
  function paintCue(b: HTMLButtonElement): void {
    const { deck, id } = cueButtons.get(b)!;
    const s = cueing_[deck];
    const busy = s?.busy === true && s.id === id;
    b.classList.toggle("is-busy", busy);
    b.setAttribute("aria-busy", String(busy));
  }
  /** The client whose progress shows here. */
  let following: LedMapperClient | null = null;
  let unfollow: (() => void) | null = null;
  function followProgress(c: LedMapperClient): void {
    if (following === c) return;
    unfollow?.();
    following = c;
    unfollow = c.onEffectProgress((p) => {
      const s = cueing_[p.deck];
      if (!s || s.choice !== p.choice || p.phase === "failed" || p.phase === "replaced") return;
      const text = progressWords(p, {
        effect: s.name, lamp: c.welcome?.deviceName || "this lamp",
        nameOf: (n) => meshMemberName(c, n) ?? nodeLabel(n), on: "On",
      });
      showCue(p.deck, { ...s, text, busy: p.phase !== "sent" });
    });
  }
  /** The open question about cueing to a deck that is on the lights. */
  let asking: { deck: 0 | 1; id: string; answer: (ok: boolean) => void } | null = null;
  async function sureToCue(deck: 0 | 1, e: StoredEffect): Promise<boolean> {
    if (!getAppearance().confirmLiveCue || !isLive(deck)) return true;
    if (asking?.deck === deck && asking.id === e.id) {
      asking.answer(true); // the same MIDI button again: the first cue goes ahead
      return false;
    }
    asking?.answer(false);
    const letter = deck === 0 ? "A" : "B";
    const alone = !deckIsLive(deck === 0 ? 1 : 0, crossfade);
    const lone = !deckIsLive(deck, crossfade);
    let mine: typeof asking = null;
    const ok = await confirmDialog({
      title: `Cue “${e.name}” to Deck ${letter}?`,
      message: lone
        ? `Nothing plays on Deck ${deck === 0 ? "B" : "A"}, so this changes the lights right away.`
        : alone
        ? `The crossfader is on Deck ${letter}, so this changes the lights right away.`
        : `The crossfader is between the decks (${crossfadeLabel()}), so this changes the lights right away.`,
      confirmLabel: `Cue to ${letter}`,
      onOpen: (answer) => { asking = mine = { deck, id: e.id, answer }; },
    });
    if (asking === mine) asking = null;
    return ok && mounted;
  }

  async function cueDeck(deck: 0 | 1, e: StoredEffect): Promise<boolean> {
    if (!(await sureToCue(deck, e))) return false;
    const c = appState.client;
    // The tap counts from here: a newer one takes its place, however long this one takes.
    const choice = c?.isConnected ? c.chooseEffect(deck) : null;
    const show = (text: string, more: Partial<CueState> = {}): void => {
      if (choice?.current) showCue(deck, { id: e.id, name: e.name, text, busy: false, choice, ...more });
    };
    if (c && choice) {
      followProgress(c);
      show("Starting…", { busy: true });
    }
    const r = await compiler.compile(e.source);
    if (choice && !choice.current) return false;
    if (!r.ok) {
      if (choice) show(`${e.name} has an error`, { error: true });
      else toast(`"${e.name}" has compile errors`, { error: true });
      return false;
    }
    if (!c?.isConnected || !choice) {
      setDeck(deck, { effectId: e.id, name: e.name, playing: true, source: e.source }, true, r.uniforms);
      return true;
    }
    const cue = ++cueSeq[deck];
    let groupWarns: Awaited<ReturnType<typeof linkGroupsBeforeSend>> | undefined;
    const cued = (): void => {
      if (groupWarns) toastGroupWarnings(groupWarns);
      deviceEffects.markSent(deviceStore.activeId(), e.id);
      setDeck(deck, { effectId: e.id, name: e.name, playing: true, source: e.source }, true, r.uniforms);
      void strips[deck].refresh(); // this effect's keypoints, off the device
    };
    try {
      groupWarns = await linkGroupsBeforeSend(c, r.bytecode);
      const other = deck === 0 ? 1 : 0;
      if (isEmpty(other) && canBlack(other)) await empties.fill(other); // or this deck shows at full until then
      await empties.cue(deck, () => c.submitEffect(e.id, r.bytecode, true, deck, false, { choice }));
      if (appState.client !== c) return false;
      cued();
      return true;
    } catch (err) {
      if (isReplaced(err)) return false;
      if (err instanceof UploadUnansweredError) {
        show("No answer", { error: true });
        toast(err.message, { error: true, ms: UPLOAD_HELP_TOAST_MS, until: err.late });
        // The lamp loaded it after all: say so, unless a newer cue reports for itself.
        void err.late.then(() => {
          if (cue === cueSeq[deck] && appState.client === c && c.isConnected) {
            cued();
            show(`On ${c.welcome?.deviceName || "this lamp"}`);
          }
        });
      } else if (!(err instanceof SocketClosedError)) {
        show(err instanceof EffectNotPlayed ? `${e.name} didn't play: the lamps were busy` : `${e.name} didn't play: ${err instanceof Error ? err.message : String(err)}`, { error: true });
      }
      return false;
    }
  }

  // Crossfade animation for "take" (load + fade to the deck).
  let fadeRaf = 0;
  function fadeTo(target: number, seconds: number): void {
    cancelAnimationFrame(fadeRaf);
    const from = crossfade;
    if (seconds <= 0 || from === target) {
      setCrossfade(target);
      return;
    }
    const t0 = performance.now();
    const tick = (now: number): void => {
      const t = Math.min(1, (now - t0) / (seconds * 1000));
      // Smoothstep: eases in/out so the cut isn't felt at either end.
      const k = t * t * (3 - 2 * t);
      setCrossfade(from + (target - from) * k);
      if (t < 1) fadeRaf = requestAnimationFrame(tick);
    };
    fadeRaf = requestAnimationFrame(tick);
  }

  /** Load the highlighted effect onto `deck`: cue it, or (take) also
   * crossfade to that deck. */
  async function loadHighlighted(deck: 0 | 1): Promise<void> {
    const e = library[focusIndex];
    if (!e) return;
    const ok = await cueDeck(deck, e);
    if (!ok) return;
    const o = midiStore.showOptions();
    if (o.loadBehavior === "take") fadeTo(deck === 0 ? 0 : 1, o.takeSeconds);
  }

  function playPauseDeck(deck: 0 | 1): void {
    const d = decks[deck];
    if (!d.effectId) return;
    setDeck(deck, { ...d, playing: !d.playing });
    const c = appState.client;
    if (c?.isConnected) {
      // "" parks the deck (keeps the other running); the id re-activates it.
      const playing = decks[deck].playing;
      void c.setEffect(playing ? d.effectId : "", deck).then(() => {
        if (playing) resendValues(deck);
      }).catch(() => undefined);
    }
  }

  function setCrossfade(v: number, fromUser = false): void {
    if (fromUser) cancelAnimationFrame(fadeRaf);
    showFader(v);
    pushCrossfade();
    if (!connected()) return;
    for (const deck of [0, 1] as const) {
      if (isEmpty(deck) && canBlack(deck) && !unread[deck] && decks[deck === 0 ? 1 : 0].playing) void empties.fill(deck);
    }
  }

  function showFader(v: number): void {
    crossfade = Math.min(1, Math.max(0, v));
    fader.value = String(crossfade);
    xfReadout.textContent = crossfadeLabel();
    noteDark();
  }

  function toggleMode(): void {
    mode = mode === 0 ? 1 : 0;
    showBlend();
    pushCrossfade(); // mode rides the same set_crossfade
  }

  function showBlend(): void {
    modeBtn.querySelector("span")!.textContent = mode === 0 ? "RGB" : "HSV";
  }

  function crossfadeLabel(): string {
    const pct = Math.round(crossfade * 100);
    return pct === 0 ? "A" : pct === 100 ? "B" : `${100 - pct} / ${pct}`;
  }

  /** Move the highlight by `delta` rows (wrapping for the prev/next buttons,
   * stopping at the ends for encoders and keys). */
  function moveFocus(delta: number, wrap = true): void {
    if (library.length === 0 || delta === 0) return;
    setFocus(stepIndex(focusIndex, delta, library.length, wrap));
  }

  /** Highlight row `i` and scroll ONLY the list (never the page) to show it. */
  function setFocus(i: number): void {
    if (library.length === 0) return;
    const prev = rowEls[focusIndex];
    focusIndex = Math.min(Math.max(0, i), library.length - 1);
    const row = rowEls[focusIndex];
    if (prev && prev !== row) {
      prev.classList.remove("show-row--focus");
      prev.setAttribute("aria-selected", "false");
    }
    if (!row) return;
    row.classList.add("show-row--focus");
    row.setAttribute("aria-selected", "true");
    listEl.setAttribute("aria-activedescendant", row.id);
    listEl.dataset["browse"] = String(browseDeck);
    const top = scrollTopToReveal(
      { scrollTop: listEl.scrollTop, height: listEl.clientHeight },
      { top: row.offsetTop - listEl.offsetTop, height: row.offsetHeight },
      Math.round(row.offsetHeight / 2),
    );
    if (top !== null) listEl.scrollTop = top;
  }

  // -- MIDI dispatch --------------------------------------------------------

  // Last raw value per trigger action, for rising-edge (button press) detection.
  const lastTrigger = new Map<string, number>();

  function dispatchMidi(ev: MidiControlEvent): void {
    const resolved = resolveShowAction(ev, midiStore.showBindings());
    if (!resolved) return;
    const { action, value } = resolved;
    const kind = showActionKind(action);
    if (kind === "encoder") {
      const steps = encoders.delta(action, raw7(ev), midiStore.showBindingMode(action));
      if (action === "deckA.browse") browseDeck = 0;
      else if (action === "deckB.browse") browseDeck = 1;
      moveFocus(steps, false);
      return;
    }
    if (kind === "value") {
      if (action === "crossfade") setCrossfade(value);
      else if (action === "deckA.morph") strips[0].setMorph(value);
      else if (action === "deckB.morph") strips[1].setMorph(value);
      return;
    }
    // Trigger: fire once on the rising edge (press), not on release.
    const prev = lastTrigger.get(action) ?? 0;
    lastTrigger.set(action, value);
    if (!(prev < 0.5 && value >= 0.5)) return;
    switch (action) {
      case "crossfadeMode":
        toggleMode();
        break;
      case "deckA.playPause":
        playPauseDeck(0);
        break;
      case "deckB.playPause":
        playPauseDeck(1);
        break;
      case "list.prev":
        moveFocus(-1);
        break;
      case "list.next":
        moveFocus(1);
        break;
      case "folder.prev":
        stepFolder(-1);
        break;
      case "folder.next":
        stepFolder(1);
        break;
      case "deckA.load":
        browseDeck = 0;
        void loadHighlighted(0);
        break;
      case "deckB.load":
        browseDeck = 1;
        void loadHighlighted(1);
        break;
      case "deckA.cue":
        if (library[focusIndex]) void cueDeck(0, library[focusIndex]!);
        break;
      case "deckB.cue":
        if (library[focusIndex]) void cueDeck(1, library[focusIndex]!);
        break;
      case "deckA.kpNext":
        strips[0].step(1);
        break;
      case "deckA.kpPrev":
        strips[0].step(-1);
        break;
      case "deckB.kpNext":
        strips[1].step(1);
        break;
      case "deckB.kpPrev":
        strips[1].step(-1);
        break;
      case "deckA.kpSave":
        void strips[0].saveQuick();
        break;
      case "deckB.kpSave":
        void strips[1].saveQuick();
        break;
      case "scene.prev":
        moveSceneFocus(-1);
        break;
      case "scene.next":
        moveSceneFocus(1);
        break;
      case "scene.cue":
        if (scenes[sceneFocus]) void cueScene(scenes[sceneFocus]!);
        break;
    }
  }

  // -- DOM ------------------------------------------------------------------

  const midiBtn = IconButton("midi", { title: "MIDI map", className: "show-midi-btn", onClick: openMidiSheet });

  // Fixtures in the show, each with what it shows now.
  const fixturesRow = document.createElement("div");
  fixturesRow.className = "show-fixtures-row";
  fixturesRow.setAttribute("role", "group");
  const topLine = document.createElement("div");
  topLine.className = "show-top";
  let sheet: ShowFixturesSheet | null = null;
  const fixturesBtn = IconButton("device", { title: "Fixtures", className: "show-midi-btn", onClick: () => {
    sheet ??= openShowFixtures({
      fixtures: () => fixtures,
      connected,
      toggle: toggleFixture,
      client: clientOf,
      player: (f) => {
        const dev = f.lamp ? lampOf.get(f.lamp) : f.connected ? deviceStore.active() : undefined;
        return dev && bridgeHub.usable(bridgePlayer(dev)) ? bridgePlayer(dev) : undefined;
      },
      onClose: () => { sheet = null; },
    });
  } });
  topLine.append(fixturesRow, fixturesBtn, midiBtn);

  // Deck cards: built once and updated in place, so a render can't interrupt a drag in one.
  function deckCard(deck: 0 | 1): { card: HTMLElement; update: () => void } {
    const card = document.createElement("div");
    card.className = "show-deck";
    card.dataset["deck"] = String(deck);
    const label = document.createElement("div");
    label.className = "show-deck-label";
    label.textContent = deck === 0 ? "A" : "B";
    label.title = `Deck ${label.textContent}`;
    const name = document.createElement("div");
    name.className = "show-deck-name";
    const title = document.createElement("div");
    title.className = "show-deck-title";
    title.append(label, name, adjust[deck].toggle);
    const state = document.createElement("div");
    state.className = "show-deck-state";
    state.setAttribute("role", "status");
    card.append(title, previews.decks[deck], state);
    const update = (): void => {
      const d = decks[deck];
      name.textContent = d.effectId ? d.name : "Empty";
      name.title = d.effectId ? d.name : "";
      name.classList.toggle("show-deck-name--empty", !d.effectId);
      const s = cueing_[deck];
      state.hidden = !connected();
      if (state.textContent !== (s?.text ?? "")) state.textContent = s?.text ?? "";
      state.classList.toggle("is-busy", s?.busy === true);
      state.classList.toggle("is-error", s?.error === true);
    };
    return { card, update };
  }
  const deckCards = [deckCard(0), deckCard(1)];
  // Each deck's adjustments and keypoints scroll in a pane of their own below its card.
  for (const deck of [0, 1] as const) adjust[deck].el.append(strips[deck].el);
  const decksRow = document.createElement("div");
  decksRow.className = "show-decks";
  decksRow.append(...deckCards.map((d) => d.card), ...adjust.map((a) => a.el));

  // Crossfader
  const xfWrap = document.createElement("div");
  xfWrap.className = "show-xfader";
  const aLbl = document.createElement("span");
  aLbl.textContent = "A";
  const xfReadout = document.createElement("span");
  xfReadout.className = "show-xfader-readout metric";
  xfReadout.textContent = crossfadeLabel();
  const bLbl = document.createElement("span");
  bLbl.textContent = "B";
  const fader = document.createElement("input");
  fader.type = "range";
  fader.min = "0";
  fader.max = "1";
  // Continuous: set_crossfade carries a double; no 101-step grid (D-541).
  fader.step = "any";
  fader.value = "0";
  fader.className = "show-xfader-input";
  fader.setAttribute("aria-label", "Crossfade A to B");
  fader.addEventListener("input", () => setCrossfade(Number(fader.value), true));
  // The ends and the fader are one drag target.
  const grab = document.createElement("div");
  grab.className = "show-xfader-grab";
  grab.append(aLbl, fader, bLbl, xfReadout);
  attachCrossfaderDrag(grab, fader, {
    value: () => crossfade,
    onGrab: () => cancelAnimationFrame(fadeRaf),
    onMove: (v) => setCrossfade(v, true),
  });
  const modeBtn = Button({ label: "RGB", variant: "quiet", onClick: toggleMode });
  modeBtn.classList.add("show-mode-btn");
  modeBtn.title = "Blend colour space: linear RGB vs linear HSV";
  xfWrap.append(grab, modeBtn);

  // Effect picker list
  const listWrap = document.createElement("div");
  listWrap.className = "show-list-wrap";
  const listHead = document.createElement("div");
  listHead.className = "show-list-head";
  listHead.id = "show-list-head";
  // Effects (cue a deck) or Scenes (cue the whole mesh).
  const listTabs = document.createElement("div");
  listTabs.className = "show-list-tabs";
  listTabs.setAttribute("role", "tablist");
  listTabs.setAttribute("aria-label", "Cue");
  const listTabBtns = (["effects", "scenes"] as const).map((k) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "scn-tab";
    b.setAttribute("role", "tab");
    b.dataset["kind"] = k;
    b.textContent = k === "effects" ? "Effects" : "Scenes";
    b.addEventListener("click", () => setListKind(k));
    return b;
  });
  listTabs.append(...listTabBtns);
  const moveBtn = IconButton("folder", {
    title: "Move the highlighted effect to a folder", className: "show-move-btn", onClick: () => void moveHighlighted(),
  });
  const folderRow = document.createElement("div");
  folderRow.className = "show-folders";
  folderRow.setAttribute("role", "group");
  folderRow.setAttribute("aria-label", "Folders");
  const listTools = document.createElement("div");
  listTools.className = "show-list-tools";
  listHead.append(listTabs, folderRow, listTools);
  const listEl = document.createElement("div");
  listEl.className = "show-list";
  // A listbox: focusable, arrow keys move the highlight; aria-activedescendant
  // keeps keyboard focus on the list itself while the highlight moves.
  listEl.tabIndex = 0;
  listEl.setAttribute("role", "listbox");
  listEl.setAttribute("aria-label", "Effects");
  listEl.addEventListener("keydown", (ev) => {
    if (ev.altKey || ev.ctrlKey || ev.metaKey) return;
    const rowH = rowEls[0]?.offsetHeight || 40;
    const across = tileView() ? getComputedStyle(listEl).gridTemplateColumns.split(" ").length : 1;
    const sideways = across === 1 ? 0 : ev.key === "ArrowRight" ? 1 : ev.key === "ArrowLeft" ? -1 : 0;
    const a = sideways ? { kind: "move" as const, steps: sideways }
      : listKeyAction(ev.key, library.length, listEl.clientHeight / rowH - 1);
    if (!a) return;
    ev.preventDefault();
    if (a.kind === "move") {
      const steps = sideways || a.steps * across;
      // Up from the first line, or down from the last, stays put.
      if (across === 1 || (focusIndex + steps >= 0 && focusIndex + steps < library.length)) moveFocus(steps, false);
    }
    else if (a.kind === "jump") setFocus(a.index);
    else void loadHighlighted(a.deck === "browse" ? browseDeck : a.deck);
  });
  let rowEls: HTMLElement[] = [];
  const tileView = (): boolean => listView.view() === "tiles";

  const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
  const animateTiles = (): boolean => getAppearance().animateEffectThumbnails && !reduceMotion?.matches;
  const liveTiles = (): boolean => getAppearance().effectPreviewQuality === "high";
  const tiles = new EffectThumbnailLoops(animateTiles(), createThumbnailWorker, liveTiles());
  const syncTileMotion = (): void => {
    tiles.setAnimate(animateTiles(), liveTiles());
    previews.setAnimate(animateTiles());
  };

  function renderFolders(): void {
    const refocus = folderRow.contains(document.activeElement);
    // Folders narrow the effects; scenes have none.
    folderRow.hidden = tabs.length === 0 || listKind !== "effects";
    folderRow.replaceChildren(
      ...tabs.map((t) => {
        const chip = Chip({ label: t.label, on: t.view === view, onClick: () => openFolder(t.view) });
        chip.setAttribute("aria-pressed", String(t.view === view));
        const count = document.createElement("span");
        count.className = "show-folder-count metric";
        count.textContent = String(t.count);
        chip.append(count);
        return chip;
      }),
    );
    // Bring the open folder into view, scrolling only the row of tabs.
    const on = folderRow.querySelector<HTMLElement>(".k-chip--on");
    if (refocus) on?.focus({ preventScroll: true });
    if (on) folderRow.scrollLeft = on.offsetLeft - folderRow.offsetLeft - (folderRow.clientWidth - on.offsetWidth) / 2;
  }

  /** List `next`'s effects, keeping the highlight on the same effect if it is there. */
  function openFolder(next: FolderView): void {
    const highlighted = library[focusIndex]?.id;
    view = next;
    saveFolderView(view);
    library = inFolder(allEffects, view);
    focusIndex = Math.max(0, library.findIndex((e) => e.id === highlighted));
    renderFolders();
    renderList();
    listEl.scrollTop = 0;
    setFocus(focusIndex);
  }

  function stepFolder(delta: number): void {
    if (tabs.length === 0) return;
    const at = tabs.findIndex((t) => t.view === view);
    openFolder(tabs[stepIndex(at, delta, tabs.length, true)]!.view);
  }

  async function moveHighlighted(): Promise<void> {
    const e = library[focusIndex];
    if (!e) return;
    const existing = await effectStore.folders();
    openFolderPicker({
      title: `Move “${e.name}” to folder`,
      current: e.folder ?? "",
      existing,
      onPick: (folder) => void effectStore.setFolder(e.id, folder).then(loadLibrary)
        .catch(() => toast("Couldn’t move the effect", { error: true })),
    });
  }

  function cueButton(deck: 0 | 1, e: StoredEffect): HTMLButtonElement {
    const letter = deck === 0 ? "A" : "B";
    const b = IconButton("cue", { title: `Cue → Deck ${letter}` });
    b.classList.add("show-cue", `show-cue-${letter.toLowerCase()}`);
    b.append(letter);
    b.tabIndex = -1;
    b.addEventListener("click", (ev) => {
      ev.stopPropagation();
      void cueDeck(deck, e);
    });
    cueButtons.set(b, { deck, id: e.id });
    paintCue(b);
    return b;
  }

  function renderList(): void {
    // One set of previews serves the effects or the scenes, whichever is listed.
    const showing = listKind === "effects";
    if (showing) tiles.reset();
    listEl.replaceChildren();
    cueButtons.clear();
    moveBtn.disabled = library.length === 0;
    rowEls = [];
    if (library.length === 0) {
      listEl.append(EmptyState({ icon: "sparkles", title: "No effects in your library yet" }));
      return;
    }
    library.forEach((e, i) => {
      const r = document.createElement("div");
      r.className = tileView() ? "show-tile" : "show-row";
      r.id = `show-row-${i}`;
      r.setAttribute("role", "option");
      r.setAttribute("aria-selected", String(i === focusIndex));
      if (i === focusIndex) r.classList.add("show-row--focus");
      const thumb = document.createElement("span");
      thumb.className = "map-thumb show-thumb";
      thumb.setAttribute("aria-hidden", "true");
      const cues = [cueButton(0, e), cueButton(1, e)];
      r.addEventListener("click", () => setFocus(i));
      if (tileView()) {
        // Previews only, as in the library; the highlighted one can also be cued by tapping.
        r.title = e.name;
        r.setAttribute("aria-label", e.name);
        const over = document.createElement("div");
        over.className = "show-tile-cues";
        over.append(...cues);
        r.append(thumb, over);
      } else {
        const nm = document.createElement("span");
        nm.className = "show-row-name";
        nm.textContent = e.name;
        r.append(thumb, nm, ...cues);
      }
      listEl.append(r);
      if (showing) tiles.observe(thumb, e.id, e.source, e.scene);
      rowEls.push(r);
    });
    listEl.dataset["browse"] = String(browseDeck);
    const row = rowEls[focusIndex];
    if (row) listEl.setAttribute("aria-activedescendant", row.id);
  }
  // -- scenes ---------------------------------------------------------------------------

  let listKind: "effects" | "scenes" = "effects";
  let scenes: SceneRecord[] = [];
  let sceneFocus = 0;
  let sceneState: SceneState | null = null;
  let sceneBook: LampSetBook | null = null;
  /** The scene just cued, until the lamps have answered. */
  let cueing: string | null = null;
  /** What came of the last cue: who took it, or why nobody did. */
  let cued: { scene: string; text: string; error: boolean } | null = null;
  const library_ = (): Map<string, string> => new Map(library.map((e) => [e.id, e.name]));
  const sceneEl = document.createElement("div");
  sceneEl.className = "show-scenes";
  sceneEl.hidden = true;

  const listView = libraryViewControl("show", [listEl, sceneEl], () => {
    renderList();
    renderScenes();
    setFocus(focusIndex);
  }, () => tiles.resize(), true);
  listTools.append(moveBtn, listView.button);
  const stopDrags = [
    installTileDrag(listEl, {
      decks: decksRow,
      onDrop: (tile, deck) => {
        const e = library[rowEls.indexOf(tile)];
        if (e) void cueDeck(deck, e);
      },
    }),
    installTileDrag(sceneEl, {
      decks: decksRow,
      whole: true, // a scene is for every lamp, not for one deck
      onDrop: (tile) => {
        const sc = scenes.find((s) => s.id === tile.dataset["scene"]);
        if (!sc) return;
        const why = sceneBlocked(sc);
        if (why) toast(why, { error: true });
        else void cueScene(sc);
      },
    }),
  ];

  function setListKind(k: "effects" | "scenes"): void {
    const changed = listKind !== k;
    listKind = k;
    if (changed) {
      tiles.reset();
      if (k === "effects") renderList();
    }
    for (const b of listTabBtns) b.setAttribute("aria-selected", String(b.dataset["kind"] === k));
    // .show-list sets its own display, which would beat the hidden attribute.
    listEl.style.display = k === "effects" ? "" : "none";
    sceneEl.hidden = k !== "scenes";
    folderRow.hidden = tabs.length === 0 || k !== "effects";
    moveBtn.hidden = k !== "effects";
    if (k === "scenes") void loadScenes();
  }

  const sceneClient = (): (SceneClient & Partial<MeshAdminClient>) | null => {
    const c = appState.client;
    return c?.isConnected ? (c as unknown as SceneClient & Partial<MeshAdminClient>) : null;
  };
  const lampHasScenes = (): boolean => (sceneClient()?.welcome?.features ?? []).includes(MESH_SCENES_FEATURE);
  const meshIdNow = (): number => {
    const s = sceneClient()?.meshState ?? null;
    return s && isMemberOf(s) ? (s.meshId ?? 0) >>> 0 : 0;
  };
  const lampName = (node: number): string => {
    const c = sceneClient();
    if (node === (c?.meshState?.node ?? -1)) return c?.welcome?.deviceName || "This lamp";
    return sceneBook?.names[String(node)] || nodeLabel(node);
  };
  const unlock = (): Promise<boolean> => {
    const c = sceneClient();
    return c && typeof c.getMesh === "function" && typeof c.meshAdmin === "function"
      ? ensureUnlocked(c as MeshAdminClient & object, meshSignerLookup)
      : Promise.resolve(true);
  };

  async function loadScenes(): Promise<void> {
    const c = sceneClient();
    const meshId = meshIdNow();
    scenes = await sceneStore.list(c ? meshId : undefined);
    sceneBook = await sceneStore.book(meshId);
    if (c && lampHasScenes()) sceneState = await c.getScenes().catch(() => sceneState);
    if (sceneFocus >= scenes.length) sceneFocus = 0;
    renderScenes();
  }

  /** "Showing Rock show · this lamp: entry 2, Lamp set Stage · Embers". */
  function nowLine(): HTMLElement {
    const box = document.createElement("div");
    box.className = "show-scene-now";
    box.setAttribute("aria-live", "polite");
    const st = sceneState;
    if (!sceneClient()) {
      box.textContent = "Connect a lamp to cue scenes.";
      return box;
    }
    if (!lampHasScenes()) {
      box.textContent = "This lamp's firmware doesn't keep scenes yet. Update it to cue scenes.";
      return box;
    }
    if (!st?.current) {
      box.textContent = "No scene showing. Cue one below: every lamp crossfades to its own part at the same moment.";
      return box;
    }
    const rec = scenes.find((s) => s.id === st.current);
    const strong = document.createElement("strong");
    strong.textContent = rec?.name || st.scene?.name || st.current;
    const parts: string[] = [];
    if (st.entry < 0) parts.push("this lamp: no entry names it, so it keeps what it showed");
    else {
      const e = rec?.entries[st.entry];
      const who = e ? targetWords(e.target, sceneBook, lampName, (rec?.entries.length ?? 0) === 1) : "";
      parts.push(`this lamp: entry ${st.entry + 1}${who ? `, ${who}` : ""}`);
      const lib = rec?.saved ? Object.entries(rec.saved.effectIds).find(([, sid]) => sid === st.effectId)?.[0] : undefined;
      const fx = lib ? library_().get(lib) : undefined;
      if (fx || st.effectId) parts.push(fx ?? st.effectId);
    }
    if (st.missing.length) parts.push(`${st.missing.length} effect${st.missing.length === 1 ? "" : "s"} missing on this lamp: save the scene again`);
    box.append("Showing ", strong, ` · ${parts.join(" · ")}`);
    return box;
  }

  /** Why `sc` can't be cued right now; "" if it can. */
  function sceneBlocked(sc: SceneRecord): string {
    if (!sceneClient()) return "Connect a lamp to cue scenes.";
    if (!lampHasScenes()) return "This lamp's firmware doesn't keep scenes yet. Update it to cue scenes.";
    if (!sc.saved) return "Not on the lamps yet: save it from the library";
    if (sceneState && !sceneState.ids.includes(sc.id)) return "Not on this lamp: save it again from the library";
    return cueing !== null ? "Another scene is still being cued." : "";
  }

  /** A scene as a tile: what its lamps will show, its name, and (highlighted) its cue button. */
  function sceneTile(sc: SceneRecord, i: number): HTMLElement {
    const t = document.createElement("div");
    t.className = "show-tile show-scene-tile";
    t.dataset["scene"] = sc.id;
    t.dataset["current"] = String(sceneState?.current === sc.id);
    t.classList.toggle("show-row--focus", i === sceneFocus);
    const label = sc.name || sc.id;
    t.title = label;
    const art = document.createElement("div");
    art.className = "show-scene-art";
    art.setAttribute("aria-hidden", "true");
    const effects = [...new Set(sc.entries.map((e) => e.effect))]
      .flatMap((id) => allEffects.filter((e) => e.id === id)).slice(0, 4);
    art.dataset["count"] = String(effects.length);
    for (const e of effects) {
      const thumb = document.createElement("span");
      thumb.className = "map-thumb show-thumb";
      art.append(thumb);
      if (listKind === "scenes") tiles.observe(thumb, e.id, e.source, e.scene);
    }
    const name = document.createElement("span");
    name.className = "show-tile-name";
    name.textContent = label;
    const over = document.createElement("div");
    over.className = "show-tile-cues";
    const cue = IconButton("cue", { title: `Cue ${label}`, className: "show-cue" });
    cue.disabled = sceneBlocked(sc) !== "";
    cue.classList.toggle("is-busy", cueing === sc.id);
    cue.addEventListener("click", (ev) => {
      ev.stopPropagation();
      void cueScene(sc);
    });
    over.append(cue);
    t.append(art, name, over);
    t.addEventListener("click", () => {
      sceneFocus = i;
      for (const other of sceneEl.querySelectorAll(".show-tile")) other.classList.toggle("show-row--focus", other === t);
    });
    return t;
  }

  function renderScenes(): void {
    if (listKind === "scenes") tiles.reset();
    sceneEl.replaceChildren(nowLine());
    if (cued && (cued.error || cued.scene === sceneState?.current)) {
      const p = document.createElement("p");
      p.className = `show-scene-result${cued.error ? " is-error" : ""}`;
      p.setAttribute("role", "status");
      p.textContent = cued.text;
      sceneEl.append(p);
    }
    if (scenes.length === 0) {
      sceneEl.append(EmptyState({ icon: "sparkles", title: "No scenes yet. Make one in the library (Effects ▸ Scenes)." }));
      return;
    }
    if (tileView()) {
      sceneEl.append(...scenes.map(sceneTile));
      return;
    }
    const ok = !!sceneClient() && lampHasScenes() && cueing === null;
    scenes.forEach((sc, i) => {
      const row = document.createElement("div");
      row.className = "show-scene-row";
      row.dataset["current"] = String(sceneState?.current === sc.id);
      row.dataset["focus"] = String(i === sceneFocus);
      const text = document.createElement("div");
      text.className = "show-scene-text";
      const name = document.createElement("span");
      name.className = "show-scene-name";
      name.textContent = sc.name || sc.id;
      const meta = document.createElement("span");
      meta.className = "show-scene-meta";
      const onLamp = !sceneState || sceneState.ids.includes(sc.id);
      meta.textContent = !sc.saved
        ? "Not on the lamps yet: save it from the library"
        : !onLamp
          ? "Not on this lamp: save it again from the library"
          : sceneState?.current === sc.id
            ? "Showing now"
            : `${sc.entries.length} ${sc.entries.length === 1 ? "entry" : "entries"}`;
      text.append(name, meta);
      const cue = Button({
        label: cueing === sc.id ? "Starting…" : sceneState?.current === sc.id ? "Cue again" : "Cue",
        icon: "cue",
        variant: sceneState?.current === sc.id ? "quiet" : "primary",
        disabled: !ok || !sc.saved || !onLamp,
        onClick: () => {
          sceneFocus = i;
          void cueScene(sc);
        },
      });
      row.addEventListener("click", (ev) => {
        if ((ev.target as HTMLElement).closest("button")) return;
        sceneFocus = i;
        renderScenes();
      });
      row.append(text, cue);
      sceneEl.append(row);
    });
  }

  function moveSceneFocus(delta: number): void {
    if (scenes.length === 0) return;
    sceneFocus = stepIndex(sceneFocus, delta, scenes.length, true);
    if (listKind !== "scenes") setListKind("scenes");
    else renderScenes();
  }

  async function cueScene(sc: SceneRecord): Promise<void> {
    const c = sceneClient();
    if (!c || cueing !== null) return;
    cueing = sc.id;
    cued = null;
    renderScenes();
    const deviceId = deviceStore.activeId();
    try {
      const r = await cueSceneOn(c, sc.id, sceneOnMesh(c) ? { unlock } : {});
      if (r.state) sceneState = r.state;
      r.outcome?.missRest((c as { meshState?: MeshStateInfo | null }).meshState);
      const sum = outcomeSummary("Cued", r.outcome, lampName);
      if (r.outcome) cued = { scene: sc.id, text: r.outcome.actionLine("Showing", lampName), error: !r.outcome.allOk };
      if (deviceId) void deviceEvents.record(sceneEvent(deviceId, { action: "cued", sceneId: sc.id, sceneName: sc.name, ok: sum.ok, line: sum.line, members: sum.members }, Date.now()));
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err);
      cued = { scene: sc.id, text: `Couldn't cue ${sc.name || sc.id}: ${why}`, error: true };
      if (deviceId) void deviceEvents.record(sceneEvent(deviceId, { action: "cued", sceneId: sc.id, sceneName: sc.name, ok: false, line: `Refused: ${why}` }, Date.now()));
    } finally {
      cueing = null;
      renderScenes();
    }
  }

  listWrap.append(listHead, listEl, sceneEl);

  function render(): void {
    for (const d of deckCards) d.update();
    renderFixtures();
  }

  el.append(topLine, decksRow, xfWrap, listWrap);

  // -- MIDI mapping sheet ---------------------------------------------------

  function openMidiSheet(): void {
    // Teardown for the learn listener; runs on EVERY close path (scrim/✕/prog)
    // via the Sheet's onClose hook.
    let unsub: () => void = () => {};
    let learnTimer: ReturnType<typeof setTimeout> | undefined;
    const sheet = Sheet("MIDI mapping — Show mode", {
      onClose: () => {
        unsub();
        clearTimeout(learnTimer);
      },
    });
    const body = sheet.body;
    if (!midiSupported()) {
      const p = document.createElement("p");
      p.className = "sheet-hint";
      p.textContent =
        "This browser has no Web MIDI support (iOS/iPadOS Safari has none). Use Chrome or Edge on a computer or Android, or the Splanc app on iPhone and iPad.";
      body.append(p);
      return;
    }

    let listening: string | null = null; // action id awaiting a control wiggle
    // After an encoder action is learned, keep watching that control for a
    // moment to guess its encoding from the values it sends.
    let sampling: { action: string; key: string; raws: number[] } | null = null;
    const guesses = new Map<string, string>(); // action -> reason shown in the row

    unsub = midiManager.onControl((ev) => {
      if (sampling && controlKey(ev.control) === sampling.key) {
        sampling.raws.push(raw7(ev));
        const g = detectEncoderMode(sampling.raws);
        if (g) {
          if (midiStore.showBindingMode(sampling.action) !== g.mode) {
            midiStore.setShowBindingMode(sampling.action, g.mode);
          }
          guesses.set(sampling.action, `Detected: ${g.reason}`);
          rebuild();
        }
        return;
      }
      if (listening === null) return;
      const action = listening;
      midiStore.setShowBinding(action, ev.control);
      listening = null;
      guesses.delete(action);
      if (showActionKind(action) === "encoder" && ev.control.kind === "cc") {
        sampling = { action, key: controlKey(ev.control), raws: [raw7(ev)] };
        guesses.set(action, "Keep turning slowly, both ways, to detect its mode…");
        clearTimeout(learnTimer);
        learnTimer = setTimeout(() => {
          if (sampling?.action === action && sampling.raws.length < 3) {
            guesses.set(action, "Couldn't tell its mode — pick it below.");
          }
          sampling = null;
          rebuild();
        }, 3000);
      }
      rebuild();
    });

    async function ensureEnabled(): Promise<void> {
      if (!midiManager.enabled) await midiManager.enable();
      rebuild();
    }

    function optionsBlock(): HTMLElement {
      const box = document.createElement("div");
      box.className = "show-midi-options";
      const twister = Button({
        label: "Set up Midi Fighter Twister",
        icon: "midi",
        variant: "quiet",
        onClick: () => openTwisterSetup({ onDone: rebuild }),
      });
      const o = midiStore.showOptions();
      const lbl = document.createElement("label");
      lbl.className = "show-midi-opt";
      const cap = document.createElement("span");
      cap.textContent = "Encoder push";
      const sel = document.createElement("select");
      sel.className = "show-midi-select";
      for (const [v, t] of [
        ["cue", "Cue — load onto the deck"],
        ["take", "Take — load + crossfade to it"],
      ] as const) {
        const op = document.createElement("option");
        op.value = v;
        op.textContent = t;
        op.selected = o.loadBehavior === v;
        sel.append(op);
      }
      sel.addEventListener("change", () =>
        midiStore.setShowOptions({ loadBehavior: sel.value === "take" ? "take" : "cue" }),
      );
      lbl.append(cap, sel);
      const secs = document.createElement("label");
      secs.className = "show-midi-opt";
      const cap2 = document.createElement("span");
      cap2.textContent = "Take fade (s)";
      const num = document.createElement("input");
      num.type = "number";
      num.min = "0";
      num.max = "30";
      num.step = "0.1";
      num.value = String(o.takeSeconds);
      num.className = "show-midi-num";
      num.addEventListener("change", () => {
        const v = Number(num.value);
        if (Number.isFinite(v) && v >= 0 && v <= 30) midiStore.setShowOptions({ takeSeconds: v });
      });
      secs.append(cap2, num);
      box.append(twister, lbl, secs);
      return box;
    }

    function rebuild(): void {
      body.replaceChildren();
      if (!midiManager.enabled) {
        body.append(
          Button({
            label: "Enable MIDI",
            icon: "midi",
            block: true,
            onClick: () => void ensureEnabled(),
          }),
        );
        return;
      }
      body.append(optionsBlock());
      const hint = document.createElement("p");
      hint.className = "sheet-hint";
      hint.textContent = listening
        ? "Move a control to bind it…"
        : "Tap an action, then move the knob/button to bind it. Encoders: turn slowly a few clicks so the mode can be detected.";
      body.append(hint);
      for (const a of SHOW_ACTIONS) {
        body.append(actionRow(a));
      }
    }

    function actionRow(a: ShowAction): HTMLElement {
      const row = document.createElement("div");
      row.className = "show-midi-row";
      if (listening === a.id) row.classList.add("show-midi-row--learn");
      const main = document.createElement("div");
      main.className = "show-midi-main";
      const label = document.createElement("div");
      label.className = "show-midi-label";
      label.textContent = a.label;
      const bound = midiStore.showBindingFor(a.id);
      const val = document.createElement("div");
      val.className = "show-midi-val metric";
      val.textContent = bound ? controlLabel(bound) : listening === a.id ? "waiting…" : "unmapped";
      const learn = Button({
        label: listening === a.id ? "…" : bound ? "Rebind" : "Learn",
        variant: "quiet",
        onClick: () => {
          listening = listening === a.id ? null : a.id;
          rebuild();
        },
      });
      const clear = IconButton("close", { title: "Clear mapping" });
      clear.disabled = !bound;
      clear.addEventListener("click", () => {
        midiStore.clearShowBinding(a.id);
        guesses.delete(a.id);
        rebuild();
      });
      main.append(label, val, learn, clear);
      row.append(main);

      // Encoder actions on a CC: how the control encodes its movement.
      if (a.kind === "encoder" && bound && bound.kind === "cc") {
        const sub = document.createElement("div");
        sub.className = "show-midi-sub";
        const sel = document.createElement("select");
        sel.className = "show-midi-select";
        sel.setAttribute("aria-label", `${a.label} — encoder mode`);
        const cur = midiStore.showBindingMode(a.id);
        for (const m of ENCODER_MODES) {
          const op = document.createElement("option");
          op.value = m.id;
          op.textContent = m.label;
          op.selected = m.id === cur;
          sel.append(op);
        }
        sel.addEventListener("change", () => {
          const m: EncoderMode = isEncoderMode(sel.value) ? sel.value : "absolute";
          midiStore.setShowBindingMode(a.id, m);
          if (sampling?.action === a.id) sampling = null; // manual choice wins
          guesses.delete(a.id);
          rebuild();
        });
        sub.append(sel);
        const note = guesses.get(a.id) ??
          (cur === "absolute" ? "Absolute knobs stop at the ends — a relative mode scrolls endlessly." : "");
        if (note) {
          const n = document.createElement("div");
          n.className = "show-midi-note";
          n.textContent = note;
          sub.append(n);
        }
        row.append(sub);
      }
      return row;
    }

    rebuild();
  }

  // -- lifecycle ------------------------------------------------------------

  let midiUnsub: (() => void) | null = null;
  let stateUnsub: (() => void) | null = null;
  let appearanceUnsub: (() => void) | null = null;
  let mounted = false;
  let sceneUnsub: (() => void) | null = null;
  let lampsUnsub: (() => void) | null = null;

  async function loadLibrary(): Promise<void> {
    const effects = await effectStore.list({ sort: "updated" });
    if (!mounted) return;
    allEffects = effects;
    // A deck read from the lamp before the library was in.
    for (const deck of [0, 1] as const) {
      const d = decks[deck];
      const e = d.source === null ? allEffects.find((x) => x.id === d.effectId) : undefined;
      if (e) setDeck(deck, { ...d, name: e.name, source: e.source }, false);
    }
    tabs = folderTabs(allEffects);
    openFolder(validView(tabs, savedFolderView()));
  }

  return {
    el,
    onMount: () => {
      mounted = true;
      reduceMotion?.addEventListener("change", syncTileMotion);
      appearanceUnsub = subscribeAppearance(syncTileMotion);
      syncFixtures();
      render();
      const library = loadLibrary();
      if (connected()) onConnected();
      pollTimer = setInterval(() => void poll(), POLL_MS);
      setListKind(/[?&]list=scenes\b/.test(location.hash) ? "scenes" : "effects");
      sceneUnsub = sceneStore.subscribe(() => void loadScenes());
      const lampsMoved = [bridgeHub.subscribe(syncFixtures), deviceProber.subscribe(syncFixtures)];
      if (bridgeHub.paired) lampsMoved.push(bridgeHub.use());
      lampsUnsub = () => lampsMoved.forEach((stop) => stop());
      // Route hardware MIDI into the show transport. The browser asks for access
      // here only if a control is already mapped.
      midiUnsub = attachShowMidi(dispatchMidi);
      // Re-read the decks' keypoints when the connection (re)appears only — app
      // state changes are frequent; the list itself only moves on save/delete/cue.
      let wasConnected = connected();
      let client = appState.client;
      stateUnsub = appState.subscribe(() => {
        render();
        if (connected() !== wasConnected || appState.client !== client) {
          wasConnected = connected();
          client = appState.client;
          mesh = null;
          others = [];
          peers.hold(true);
          syncFixtures();
          if (wasConnected) onConnected();
          else showBlack();
          void loadScenes();
          void strips[0].refresh();
          void strips[1].refresh();
        }
      });
      void strips[0].refresh();
      void strips[1].refresh();
      return library;
    },
    onUnmount: () => {
      mounted = false;
      asking?.answer(false);
      for (const stop of stopDrags) stop();
      reduceMotion?.removeEventListener("change", syncTileMotion);
      appearanceUnsub?.();
      appearanceUnsub = null;
      tiles.dispose();
      clearInterval(pollTimer);
      // Off the lamp again where that shows no change; else the app says why it is dark.
      noteDark();
      for (const deck of [0, 1] as const) {
        if (connected() && empties.isBlack(deck) && !deckIsLive(deck, crossfade)) {
          void appState.client?.setEffect("", deck).catch(() => undefined);
        }
      }
      unfollow?.();
      unfollow = following = null;
      releaseTargets();
      sheet?.close();
      const locked = fixtures.map((f) => f.lamp ? lampOf.get(f.lamp) : f.connected ? deviceStore.active() : undefined)
        .map((d) => d && bridgePlayer(d)).filter((p) => p?.lock?.mine).map((p) => p!.id);
      void bridgeHub.lock(false, locked).catch(() => undefined);
      peers.dispose(([0, 1] as const).filter((d) => empties.isBlack(d) && !deckIsLive(d, crossfade)));
      lampsUnsub?.();
      lampsUnsub = null;
      previews.dispose();
      for (const a of adjust) a.dispose();
      midiUnsub?.();
      midiUnsub = null;
      stateUnsub?.();
      stateUnsub = null;
      sceneUnsub?.();
      sceneUnsub = null;
      cancelAnimationFrame(fadeRaf);
      compiler.dispose();
    },
  };
}
