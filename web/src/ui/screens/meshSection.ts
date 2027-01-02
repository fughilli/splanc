/**
 * Device settings: the "Mesh" section (docs/design/mesh.md §9, mesh M5 + M7 membership).
 * Only for players advertising "mesh" (deviceSheet.ts gates it; older firmware never sees
 * a mesh message).
 *
 *  - Not in a mesh: "Create a mesh" (the dedicated flow, meshFlow.ts) and, when this app
 *    already administers a mesh, "Add to <mesh>".
 *  - In a mesh: its mode (closed, or open = show mode, mesh.md §7.3a). The owner (the admin
 *    key on this phone, not shared access) has the "Open mesh (show mode)" switch.
 *  - In a mesh this app administers: the connection is unlocked with the stored admin key
 *    automatically; the members (name, time sync, signal), "Show the mesh map"
 *    (#/mesh/topology), fixtures waiting to join with Admit, "Add a fixture to this mesh", "Remove from mesh", and the "Control the whole
 *    mesh" switch (M5).
 *  - In a closed mesh another phone administers: its status and where to manage it.
 *  - A dev mesh (no admin key): the M5 status + switch, as before.
 */

import { Button, Sheet, Switch, confirmDialog, toast } from "../kit";
import { deviceCanGateway, deviceHasWayOut, isBridgeFirmware, MESH_GATEWAY_LAMPS, WAY_OUT_STEPS, type MeshAdminOp, type MeshAdminResultInfo, type MeshStateInfo } from "../../net/mesh";
import { admitPending, canInvite, ejectMember, ensureUnlocked, inviteNearby, leaveMesh, leaveMeshAsAdmin, revokeMembers, setMeshMode, watchNearby, MeshAdminFailure } from "../../net/meshAdmin";
import { keepRevoked, meshStore, type MeshRecord } from "../../store/meshStore";
import { lastMeshResult, meshSignerLookup, onMeshResults, rememberMeshAll } from "../../store/meshSession";
import { cantJoinLine, keyChangeWarning, lampsNotAnswering, meshModeLine, meshResultSummary, meshSectionModel, nodeLabel, pendingLabel, checkAgain, CHECK_FOR_MS, inviteExpired, withInvites, OlderKeyWait, type InviteTry, type MeshListenNote, type MeshMemberRow, type MeshResultSummary, type MeshSectionModel } from "./meshModel";
import { installMeshStyles } from "./meshUi.css";
import { toHex } from "../../net/meshKeys";
import { openShareMeshSheet } from "./shareMeshSheet";
import { bridgePaired } from "./bridgeMeshFlow";
import { deviceHasLog, type DeviceLogClient } from "../../net/deviceLog";
import { subscribeMeshTelemetry } from "../../net/meshTelemetry";
import { deviceEvents } from "../../store/deviceEvents";
import { memberRestartEvent } from "../../store/meshTelemetryEvents";
import { frontEndOf, type FrontEndInfo } from "../../net/frontEnd";

export interface MeshSectionClient {
  getMesh(timeoutMs?: number): Promise<MeshStateInfo>;
  meshAdmin(op: MeshAdminOp, timeoutMs?: number): Promise<MeshAdminResultInfo>;
  readonly meshAll: boolean;
  setMeshAll(on: boolean): void;
  /** The fixture's welcome (its MAC keys the remembered whole-mesh switch; its features say
   * whether it can pass changes on to the others: net/mesh.ts deviceCanGateway). */
  readonly welcome?: { mac?: string; features?: string[] } | null;
  /** A member's device log, read through this gateway (net/deviceLog.ts; feature
   * "device_log"). Absent: no "Device log" in a member's sheet. */
  getDeviceLog?: DeviceLogClient["getDeviceLog"];
}

export interface MeshSectionOpts {
  /** The connected fixture's saved-device id and name. */
  deviceId: string;
  deviceName: string;
  onChange?: (on: boolean) => void;
  onShown?: (shown: boolean) => void;
  /** Why it can't join a mesh by itself (null: nothing in the way), for the lamp's details. */
  onListenNote?: (note: MeshListenNote | null) => void;
  /** Leave the sheet for a route (the flow). */
  navigate?: (hash: string) => void;
  /** Switch the app to another saved fixture of this mesh (its own connection), by its
   * saved-device id; null when that fixture is not saved here (no address to reach). */
  connectTo?: (deviceId: string) => (() => void) | null;
  /** Connect to a member this app never saved, at the address it told the mesh (it is
   * saved on connecting). */
  connectUrl?: (url: string, name: string) => () => void;
}

/** How often the open section re-reads the mesh (joiners, sync, members). */
const POLL_MS = 3000;
/** How often the open section renews the gateway's Nearby watch (it lapses after 60 s). */
const WATCH_MS = 30_000;

/** Per connection: how long its fixture has had an older key, or has not got into its mesh. */
const waits = new WeakMap<object, { olderKey: OlderKeyWait; cantJoin: OlderKeyWait }>();

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/** Why this lamp can't join a mesh by itself, and what to do (meshListenNote). */
export function meshListenNoteEl(n: MeshListenNote): HTMLElement {
  installMeshStyles();
  const box = h("div", `mesh-listen-note mesh-listen-note--${n.tone}`);
  box.setAttribute("role", n.tone === "warn" ? "alert" : "status");
  box.append(h("div", "mesh-listen-note-title", n.title), h("div", "mesh-listen-note-body", n.body));
  return box;
}

export function MeshSection(client: MeshSectionClient, opts: MeshSectionOpts): HTMLElement {
  installMeshStyles();
  const el = h("div", "mesh-section");
  el.hidden = true;
  const go = (hash: string): void => (opts.navigate ? opts.navigate(hash) : void (location.hash = hash));
  let lastKey = "";
  let busy = false;
  /** The invites sent from this section, by node. */
  const tries = new Map<number, InviteTry>();
  let watchedAt = 0;

  const render = (
    m: MeshSectionModel,
    rec: MeshRecord | undefined,
    meshes: MeshRecord[],
    last: MeshResultSummary | null,
    held: { meshId: number; node: number } | null,
  ): void => {
    // Re-render only on a visible change (the poll must not reset a focused button).
    const key = JSON.stringify([m, meshes.map((x) => [x.meshId, x.name]), last, held, rec?.role, rec?.delegates]);
    if (key === lastKey) return;
    lastKey = key;
    el.replaceChildren();
    el.hidden = false;
    opts.onShown?.(true);
    el.append(h("div", "device-detail-cap", m.kind === "none" ? "Mesh" : m.meshName));
    el.append(h("div", "mesh-status-line", m.status));
    if (m.listenNote) el.append(meshListenNoteEl(m.listenNote));
    opts.onListenNote?.(m.listenNote);

    if (m.kind === "none") {
      const actions = h("div", "mesh-actions");
      const from = encodeURIComponent(opts.deviceId);
      for (const x of meshes) {
        actions.append(Button({ label: `Add to “${x.name}”`, icon: "plus", onClick: () => go(`#/mesh/add/${x.meshId}?from=${from}`) }));
      }
      actions.append(
        Button({
          label: "Create a mesh",
          icon: "graph",
          variant: meshes.length ? "quiet" : "primary",
          onClick: () => go(`#/mesh/new?from=${from}`),
        }),
        Button({ label: "Use a mesh from another phone", variant: "quiet", onClick: () => openImportSheet() }),
      );
      el.append(actions);
      return;
    }
    if (m.kind === "joining") {
      // Its mesh may never answer (it is off, or out of reach): the way out is here too.
      if (rec) el.append(removeSelfRow({ name: opts.deviceName, node: m.node, meshName: m.meshName }, rec, m.cantJoin ? "danger" : "quiet"));
      else if (held) el.append(leaveWithTokenRow(held));
      else if (m.wayOut) el.append(...wayOutBox(m.wayOut));
      return;
    }
    if (m.olderKey && rec) {
      el.append(meshListenNoteEl({ tone: "warn", title: "This lamp has an older mesh key.", body: "Remove it and add it again." }));
      el.append(removeSelfRow({ name: opts.deviceName, node: m.node, meshName: m.meshName }, rec));
    }
    if (m.mode) el.append(h("div", "mesh-row-hint", meshModeLine(m.mode)));

    if (m.canControl) el.append(deviceCanGateway(client.welcome) ? controlRow(m.members.length - 1) : noGatewayRow(frontEndOf(client.welcome)));

    el.append(h("div", "mesh-sub", "Fixtures in this mesh"));
    const list = h("ul", "mesh-members");
    for (const row of m.members) list.append(memberItem(row, m, rec));
    el.append(list);

    // The mesh map (#/mesh/topology): where each fixture is, its links and its health.
    const mapRow = h("div", "mesh-actions");
    mapRow.append(Button({ label: "Show the mesh map", icon: "graph", variant: "quiet", onClick: () => go("#/mesh/topology") }));
    el.append(mapRow);

    if (last && (m.kind === "admin" || m.kind === "dev")) el.append(lastChange(last));

    if (m.pending.length) {
      const box = h("div", "mesh-pending");
      box.append(h("div", "mesh-pending-title", m.pending.length === 1 ? "A new fixture wants to join" : `${m.pending.length} new fixtures want to join`));
      for (const p of m.pending) {
        const row = h("div", "mesh-pending-row");
        const text = h("div", "mesh-row-text");
        const bridge = isBridgeFirmware(p.firmware);
        text.append(
          h("span", "mesh-row-title", pendingLabel(p)),
          h("span", "mesh-row-hint", bridge ? "A Splanc bridge, asking to join on its own radio. Admit it only if it is yours." : "Nearby, asking to join. Admit it only if it is yours."),
        );
        const admit = Button({
          label: "Admit",
          variant: "primary",
          onClick: () =>
            void act(admit, async () => {
              await admitPending(client, p);
              if (rec && p.node && p.keyHash) {
                await meshStore.putMember(rec.meshId, { deviceId: "", label: pendingLabel(p), node: p.node, keyHash: toHex(p.keyHash) });
              }
              toast(`${pendingLabel(p)} admitted`);
            }),
        });
        row.append(text, admit);
        box.append(row);
      }
      el.append(box);
    }

    if (m.kind === "admin" && rec?.role === "admin") el.append(nearbyBox(m, rec));

    if (m.kind === "foreign") {
      el.append(
        h(
          "div",
          "mesh-row-hint",
          "This mesh was created on another phone or browser, which holds its admin key. Manage it there, " +
            "or bring it here with that phone's mesh backup.",
        ),
      );
      if (m.wayOut && !held) el.append(...wayOutBox(m.wayOut));
      const actions = h("div", "mesh-actions");
      if (held) {
        // A fixture shared on its own (a "fixture" share link): its token lets this phone
        // take it out of the mesh, though another phone administers the mesh.
        el.append(leaveWithTokenRow(held));
      }
      actions.append(Button({ label: "Use a mesh from another phone", variant: "quiet", onClick: () => openImportSheet() }));
      el.append(actions);
      return;
    }
    if (m.kind === "admin" && rec) {
      const actions = h("div", "mesh-actions");
      actions.append(
        Button({ label: "Add a fixture to this mesh", icon: "plus", onClick: () => go(`#/mesh/add/${rec.meshId}`) }),
      );
      // The paired Splanc bridge joins on its own radio (desk D-629; bridgeMeshFlow.ts).
      if (rec.role === "admin" && !m.bridgeMember && bridgePaired()) {
        actions.append(
          Button({ label: "Add bridge to mesh", icon: "wifi", onClick: () => go(`#/mesh/bridge/${rec.meshId}?from=${encodeURIComponent(opts.deviceId)}`) }),
        );
      }
      // (With an older key the button is above, next to why.)
      if (!m.olderKey) actions.append(Button({ label: "Remove from mesh", variant: "quiet", onClick: () => openMemberSheet(m.members[0]!, m, rec) }));
      if (rec.role === "delegate") {
        // Revocable access someone shared (docs/design/share-links.md): no blocking, backups
        // or sharing on; the owner can take it back.
        el.append(
          h(
            "div",
            "mesh-row-hint",
            `Shared with you by this mesh's owner${rec.delegateUntil ? ` until ${new Date(rec.delegateUntil).toLocaleDateString()}` : ""}. ` +
              "They can take it back. Blocking fixtures and sharing the mesh stay with them.",
          ),
        );
      } else {
        actions.append(
          Button({ label: "Share admin access", icon: "share", variant: "quiet", onClick: () => void shareMesh(rec) }),
          Button({ label: "Back up this mesh", variant: "quiet", onClick: () => void openBackupSheet(rec) }),
        );
      }
      el.append(actions);
      // Show mode is the owner's alone (mesh.md §7.3a): a delegate's gateway refuses it.
      if (rec.role === "admin") el.append(openModeRow(m, rec));
      if (rec.role === "admin" && rec.delegates.length) el.append(peopleBox(rec));
    }
  };

  /** "Open mesh (show mode)": the owner switches the whole mesh open (any Splanc fixture
   * nearby that is in no mesh joins by itself, as a full member) or closed again. */
  const openModeRow = (m: MeshSectionModel, rec: MeshRecord): HTMLElement => {
    const row = h("div", "mesh-row");
    const text = h("div", "mesh-row-text");
    const title = h("span", "mesh-row-title", "Open mesh (show mode)");
    title.id = "mesh-open-title";
    text.append(
      title,
      h(
        "span",
        "mesh-row-hint",
        "For a show or a workshop: any Splanc fixture nearby that is not in a mesh joins this one by itself and plays along. " +
          "Only this phone can turn it on or off.",
      ),
    );
    const open = m.mode === "open";
    const sw = Switch({
      on: open,
      label: "Open mesh (show mode)",
      onChange: (v) =>
        void (async () => {
          if (busy) return sw.set(!v);
          if (v) {
            const ok = await confirmDialog({
              title: `Open “${rec.name}” to every fixture nearby?`,
              message:
                "Any Splanc fixture nearby that is not in a mesh will join this mesh by itself, without asking you, " +
                "and play everything you send to the mesh. It can't administer the mesh. Turn this off to stop new " +
                "fixtures joining; the ones that joined stay until you remove them.",
              confirmLabel: "Open the mesh",
            });
            if (!ok) return sw.set(false);
          }
          busy = true;
          try {
            await setMeshMode(client, v ? "open" : "closed");
            toast(v ? `“${rec.name}” is open: fixtures nearby that are not in a mesh join it` : `“${rec.name}” is closed again`);
          } catch (e) {
            sw.set(!v);
            toast(e instanceof MeshAdminFailure ? `The fixture said: ${e.message}` : `Couldn't do that: ${(e as Error).message}`, { error: true });
          } finally {
            busy = false;
            lastKey = "";
            void refresh().catch(() => undefined);
          }
        })(),
    });
    sw.el.setAttribute("aria-labelledby", title.id);
    row.append(text, sw.el);
    return row;
  };

  /** The mesh's admin access as a share link (docs/design/share-links.md): revocable
   * access for one person (the default) or the full admin secret. */
  const shareMesh = async (rec: MeshRecord): Promise<void> => {
    if (!(await meshStore.exportable(rec.meshId))) {
      toast("This mesh was made before it could be shared. Create it again to share it.", { error: true });
      return;
    }
    openShareMeshSheet(rec, async () => (await client.getMesh().catch(() => null))?.meshS ?? null);
  };

  /** "People with access": revocable access this phone shared, each revocable. */
  const peopleBox = (rec: MeshRecord): HTMLElement => {
    const box = h("div", "mesh-section");
    box.append(h("div", "mesh-sub", "People with access"));
    const ul = h("ul", "mesh-people");
    for (const d of rec.delegates) {
      const li = h("li", "mesh-person");
      const text = h("div", "mesh-row-text");
      const expired = !!d.expiresAt && Date.parse(d.expiresAt) <= Date.now();
      const status = d.revoked
        ? "Revoked"
        : expired
          ? "Expired"
          : d.expiresAt
            ? `Until ${new Date(d.expiresAt).toLocaleDateString()}`
            : "Until you revoke it";
      text.append(h("span", "mesh-row-title", d.label), h("span", "mesh-row-hint", status));
      li.append(text);
      if (!d.revoked && !expired) {
        const revoke = Button({ label: "Revoke", variant: "danger", onClick: () => void revokePerson(revoke, rec, d.keyHash, d.label) });
        li.append(revoke);
      } else if (expired && !d.revoked) {
        li.append(Button({ label: "Remove", variant: "quiet", onClick: () => void meshStore.dropDelegate(rec.meshId, d.keyHash).then(() => ((lastKey = ""), refresh())) }));
      }
      ul.append(li);
    }
    box.append(ul);
    return box;
  };

  /** Ask before the mesh changes its keys, naming the lamps that would miss it. The list follows
   * the mesh while the question is open, so it shows when a lamp is back. */
  const confirmKeyChange = async (
    rec: MeshRecord,
    q: { title: string; message: string; confirmLabel: string },
    except = 0,
  ): Promise<boolean> => {
    const silent = async (): Promise<string[] | null> => {
      const s = await client.getMesh().catch(() => null);
      return s && lampsNotAnswering(s, rec, except);
    };
    const first = await silent();
    let warned = !first || first.length > 0;
    const full = (names: string[] | null): string => {
      warned ||= !names || names.length > 0;
      const more = !names
        ? "A lamp that is off now misses the new keys and has to be removed from the mesh and added again. Switch them all on first."
        : keyChangeWarning(names) || (warned ? "Every lamp of this mesh answers now." : "");
      return more ? `${q.message}\n\n${more}` : q.message;
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    let open = true;
    try {
      return await confirmDialog({
        ...q,
        message: full(first),
        danger: true,
        onOpen: (_answer, say) => {
          const again = async (): Promise<void> => {
            const names = await silent();
            if (!open) return;
            if (names) say(full(names)); // no answer: what it said before stays
            timer = setTimeout(() => void again(), POLL_MS);
          };
          timer = setTimeout(() => void again(), POLL_MS);
        },
      });
    } finally {
      open = false;
      clearTimeout(timer);
    }
  };

  const revokePerson = async (btn: HTMLButtonElement, rec: MeshRecord, keyHash: string, label: string): Promise<void> => {
    const ok = await confirmKeyChange(rec, {
      title: `Revoke ${label}'s access?`,
      message: "The mesh changes its keys and every fixture stops taking their commands within a minute.",
      confirmLabel: "Revoke",
    });
    if (!ok) return;
    await act(btn, async () => {
      const signer = await meshStore.signer(rec.meshId);
      const r = await revokeMembers(client, signer, rec, [{ node: 0, keyHash }], undefined, keepRevoked(rec));
      try {
        await meshStore.rotated(rec.meshId, r);
      } finally {
        r.siteSecret.fill(0);
      }
      await meshStore.markDelegateRevoked(rec.meshId, keyHash);
      toast(`${label}'s access revoked; the mesh has new keys`);
    });
  };

  const leaveWithTokenRow = (held: { meshId: number; node: number }): HTMLElement => {
    const row = h("div", "mesh-actions");
    const out = Button({ label: "Take it out of this mesh", variant: "danger", onClick: () => void leaveWithToken(out, held) });
    row.append(out);
    return row;
  };

  /** "Remove from mesh" for the connected fixture, on a row of its own. */
  const removeSelfRow = (self: { name: string; node: number; meshName: string }, rec: MeshRecord, variant: "danger" | "quiet" = "danger"): HTMLElement => {
    const row = h("div", "mesh-actions");
    const out = Button({ label: "Remove from mesh", variant, onClick: () => void removeSelf(out, self, rec) });
    row.append(out);
    return row;
  };

  /** Take the connected fixture out of its mesh, over its own connection, once confirmed. */
  const removeSelf = async (btn: HTMLButtonElement, self: { name: string; node: number; meshName: string }, rec: MeshRecord, done?: () => void): Promise<void> => {
    const ok = await confirmDialog({
      title: `Remove ${self.name}?`,
      message: `It leaves “${self.meshName}” and turns its mesh off. You can add it again later.`,
      confirmLabel: "Remove",
      danger: true,
    });
    if (!ok) return;
    await act(btn, async () => {
      const tok = await meshStore.provisionerToken(rec.meshId, self.node).catch(() => null);
      try {
        await leaveMeshAsAdmin(client, rec.meshId, tok, meshSignerLookup);
      } finally {
        tok?.fill(0);
      }
      const device = rec.members.find((x) => x.node === self.node)?.deviceId ?? "";
      await meshStore.dropMember(rec.meshId, self.node);
      void deviceEvents.dropMissed(device);
      toast(`${self.name} removed from the mesh`);
      done?.();
    });
  };

  /** The way out of a mesh whose key is gone: what opens it, or the button while it is open. */
  const wayOutBox = (w: "open" | "steps" | "update"): HTMLElement[] => {
    if (w === "update") return [h("div", "mesh-row-hint", "If that phone is gone, update this fixture first: newer firmware lets you take it out of the mesh here.")];
    if (w === "steps") return [h("div", "mesh-row-hint", `If that phone is gone, you can take the fixture out of the mesh yourself. ${WAY_OUT_STEPS} Then come back here.`)];
    const actions = h("div", "mesh-actions");
    const out = Button({ label: "Take it out of this mesh", variant: "danger", onClick: () => void leaveByWayOut(out) });
    actions.append(out);
    return [h("div", "mesh-row-hint", "It was switched off and on 6 times: for 2 minutes you can take it out of its mesh here."), actions];
  };

  const leaveByWayOut = async (btn: HTMLButtonElement): Promise<void> => {
    const ok = await confirmDialog({
      title: `Take ${opts.deviceName} out of this mesh?`,
      message: "It leaves the mesh and turns its mesh off. The other fixtures keep playing. You can add it to a mesh of your own afterwards.",
      confirmLabel: "Take it out",
      danger: true,
    });
    if (!ok) return;
    await act(btn, async () => {
      await leaveMesh(client);
      toast(`${opts.deviceName} left the mesh`);
    });
  };

  const leaveWithToken = async (btn: HTMLButtonElement, held: { meshId: number; node: number }): Promise<void> => {
    const ok = await confirmDialog({
      title: `Take ${opts.deviceName} out of this mesh?`,
      message: "It leaves the mesh and turns its mesh off. The other fixtures keep playing. You can add it to a mesh of your own afterwards.",
      confirmLabel: "Take it out",
      danger: true,
    });
    if (!ok) return;
    await act(btn, async () => {
      const tok = await meshStore.provisionerToken(held.meshId, held.node);
      try {
        await leaveMesh(client, tok);
      } finally {
        tok?.fill(0);
      }
      await meshStore.dropFixtureToken(held.meshId, held.node);
      toast(`${opts.deviceName} left the mesh`);
    });
  };

  /** D-442: the mesh's admin secret (and site secret) as one text, for a second phone. */
  const openBackupSheet = async (rec: MeshRecord): Promise<void> => {
    const sheet = Sheet(`Back up “${rec.name}”`);
    const body = h("div", "mesh-sheet");
    if (!(await meshStore.exportable(rec.meshId))) {
      body.append(h("div", "mesh-row-hint", "This mesh was made before backups existed. Create it again to back it up."));
      sheet.body.append(body);
      return;
    }
    const text = await meshStore.exportBackup(rec.meshId);
    body.append(
      h(
        "div",
        "mesh-row-hint",
        "Whoever has this text can add, remove and control every fixture in this mesh. Keep it like a password: " +
          "in a password manager, or a file only you can open. On another phone, open a fixture's Mesh section and " +
          "choose “Use a mesh from another phone”.",
      ),
    );
    const area = h("textarea", "mesh-backup-text");
    area.readOnly = true;
    area.value = text;
    area.rows = 5;
    area.setAttribute("aria-label", "Mesh backup");
    const actions = h("div", "mesh-actions");
    actions.append(
      Button({
        label: "Copy",
        variant: "primary",
        onClick: () =>
          void navigator.clipboard
            ?.writeText(text)
            .then(() => toast("Mesh backup copied"))
            .catch(() => toast("Couldn't copy: select the text and copy it", { error: true })),
      }),
      Button({
        label: "Save as a file",
        variant: "quiet",
        onClick: () => {
          const a = document.createElement("a");
          a.href = URL.createObjectURL(new Blob([text + "\n"], { type: "text/plain" }));
          a.download = `${rec.name.replace(/[^A-Za-z0-9 _-]+/g, "").trim() || "mesh"}.splanc-mesh.txt`;
          a.click();
          setTimeout(() => URL.revokeObjectURL(a.href), 1000);
        },
      }),
    );
    body.append(area, actions);
    sheet.body.append(body);
  };

  /** D-442: a mesh backed up on another phone (openBackupSheet), pasted here. */
  const openImportSheet = (): void => {
    const sheet = Sheet("Use a mesh from another phone");
    const body = h("div", "mesh-sheet");
    body.append(h("div", "mesh-row-hint", "Paste the mesh backup made on the other phone (“Back up this mesh”). This phone can then add, remove and control the mesh's fixtures too."));
    const area = h("textarea", "mesh-backup-text");
    area.rows = 5;
    area.placeholder = "splanc-mesh-1:…";
    area.setAttribute("aria-label", "Mesh backup");
    const actions = h("div", "mesh-actions");
    const add = Button({
      label: "Add this mesh",
      variant: "primary",
      onClick: () =>
        void (async () => {
          try {
            const rec = await meshStore.importBackup(area.value);
            area.value = "";
            toast(`“${rec.name}” added to this phone`);
            sheet.close();
            lastKey = "";
            await refresh();
          } catch (e) {
            toast((e as Error).message, { error: true });
          }
        })(),
    });
    actions.append(add);
    body.append(area, actions);
    sheet.body.append(body);
  };

  /** Which fixtures got the last whole-mesh change (an effect, a slider, brightness). */
  const lastChange = (sum: MeshResultSummary): HTMLElement => {
    const box = h("div", "mesh-last");
    box.setAttribute("aria-live", "polite");
    box.append(h("div", "mesh-sub", "Last change sent to the mesh"), h("div", sum.allOk ? "mesh-last-line" : "mesh-last-line mesh-last-line--warn", sum.partial ? `${sum.line} so far` : sum.line));
    const ul = h("ul", "mesh-last-rows");
    for (const r of sum.rows) {
      const li = h("li", r.ok ? "mesh-last-row" : "mesh-last-row mesh-last-row--bad");
      const dot = h("span", r.ok ? "mesh-member-dot mesh-member-dot--ok" : "mesh-member-dot mesh-member-dot--bad");
      li.append(dot, h("span", "mesh-last-name", r.name), h("span", "mesh-member-detail", r.text));
      ul.append(li);
    }
    box.append(ul);
    return box;
  };

  // Fixtures in no mesh that the mesh hears (docs/design/mesh-discovery-invite.md): one row
  // each, its own Join button. The invite goes out from the mesh, not from this phone.
  const nearbyBox = (m: MeshSectionModel, rec: MeshRecord): HTMLElement => {
    const box = h("div", "mesh-nearby");
    box.append(h("div", "mesh-sub", "Nearby fixtures"));
    if (!m.nearby.length) {
      box.append(h("div", "mesh-row-hint", "Looking for Splanc fixtures nearby that are in no mesh. New ones show up here within a minute."));
    }
    for (const n of m.nearby) {
      const row = h("div", "mesh-nearby-row");
      const text = h("div", "mesh-row-text");
      const hint = h("span", n.invite === "gaveUp" ? "mesh-row-hint mesh-row-hint--strong" : "mesh-row-hint", n.hint);
      hint.setAttribute("aria-live", "polite");
      text.append(h("span", "mesh-row-title", n.title));
      if (n.detail) text.append(h("span", "mesh-row-hint", n.detail));
      text.append(hint);
      row.append(text);
      box.append(row);
      if (!n.action || !n.info) continue;
      const join = Button({
        label: n.action,
        variant: n.canJoin ? "primary" : "quiet",
        onClick: () =>
          void act(join, async () => {
            // The row says how it goes from here on, until it has joined or gave up.
            const t: InviteTry = { node: n.node, title: n.title, needsTouch: n.needsTouch, atMs: Date.now() };
            // Its entry as the gateway has it now: a fixture honours a nonce for 3 to 4 minutes,
            // and this row may be older (the phone was in a pocket).
            await ask(t, await client.getMesh(), rec);
            tries.set(n.node, t);
          }),
      });
      join.disabled = !n.canJoin;
      join.setAttribute("aria-label", n.invite === "asking" ? `${n.title} is joining` : n.invite === "checking" ? `Checking ${n.title} again` : `${n.invite === "gaveUp" ? "Try again: join" : "Join"} ${n.title} to this mesh`);
      row.append(join);
    }
    if (m.nearbyMeshes) {
      box.append(h("div", "mesh-row-hint", m.nearbyMeshes === 1 ? "One other mesh is in range." : `${m.nearbyMeshes} other meshes are in range.`));
    }
    return box;
  };

  const controlRow = (others: number): HTMLElement => {
    const row = h("div", "mesh-row");
    const text = h("div", "mesh-row-text");
    const title = h("span", "mesh-row-title", "Control the whole mesh");
    title.id = "mesh-all-title";
    text.append(
      title,
      h(
        "span",
        "mesh-row-hint",
        `Effects, sliders, brightness and crossfades also go to the ${others} other fixture${others === 1 ? "" : "s"}. ` +
          "Each change lands on the same frame; a slider being dragged follows within a few milliseconds.",
      ),
    );
    const sw = Switch({
      on: client.meshAll,
      label: "Control the whole mesh",
      onChange: (v) => {
        client.setMeshAll(v);
        rememberMeshAll(client.welcome?.mac, v);
        opts.onChange?.(v);
      },
    });
    sw.el.setAttribute("aria-labelledby", title.id);
    row.append(text, sw.el);
    return row;
  };

  // A lamp that can't pass changes on (an ESP32-P4 lamp on firmware before "mesh_gw"): no
  // switch that would do nothing; say why, and which lamps can.
  // When the lamp's firmware can, but its Wi-Fi chip (the C6 front end, net/frontEnd.ts) still
  // runs older firmware: say that, and how the chip gets updated, not "update the firmware".
  const noGatewayRow = (fe: FrontEndInfo | null): HTMLElement => {
    const row = h("div", "mesh-row");
    const text = h("div", "mesh-row-text");
    text.append(
      h("span", "mesh-row-title", "Control the whole mesh"),
      h(
        "span",
        "mesh-row-hint",
        fe?.stale || fe?.updateDue
          ? "Not from this lamp yet: its Wi-Fi chip runs older firmware that can't pass changes on to the other fixtures. Effects, sliders, brightness and crossfades change this lamp only" +
            (fe.updateDue
              ? " until the chip is updated; the lamp tries that by itself once no phone is connected."
              : fe.usbOnly
                ? ". The chip can only be updated over USB."
                : " until the chip is updated; the lamp tries that again by itself with the next firmware update.")
          : `Not from this lamp: its firmware can't pass changes on to the other fixtures, so effects, sliders, brightness and crossfades change this lamp only. ${MESH_GATEWAY_LAMPS}`,
      ),
    );
    row.append(text);
    return row;
  };

  const memberItem = (row: MeshMemberRow, m: MeshSectionModel, rec: MeshRecord | undefined): HTMLElement => {
    const li = h("li", "");
    const b = h("button", "mesh-member");
    b.type = "button";
    const dot = h("span", row.synced ? "mesh-member-dot mesh-member-dot--ok" : "mesh-member-dot");
    const text = h("span", "mesh-row-text");
    text.append(h("span", "mesh-member-name", row.self ? `${row.name} (this one)` : row.name), h("span", "mesh-member-detail", row.detail));
    b.setAttribute("aria-haspopup", "dialog");
    b.append(dot, text);
    b.addEventListener("click", () => openMemberSheet(row, m, rec));
    li.append(b);
    return li;
  };

  const openMemberSheet = (row: MeshMemberRow, m: MeshSectionModel, rec: MeshRecord | undefined): void => {
    const sheet = Sheet(row.self ? `${row.name} (this one)` : row.name);
    const body = h("div", "mesh-sheet");
    const kv = (k: string, v: string): HTMLElement => {
      const r = h("div", "mesh-kv");
      r.append(h("span", "", k), h("span", "", v));
      return r;
    };
    body.append(kv("Mesh", m.meshName), kv("Status", row.detail), ...(row.advice ? [h("div", "mesh-row-hint", row.advice)] : []), kv("Mesh node", nodeLabel(row.node).replace("Fixture ", "")));
    // Its own connection (field, 2026-12-23: "once in a mesh it wouldn't let me connect to
    // them individually"): a member is a fixture like any other, and this sheet is where a
    // user looks for it. A member this app saved connects here; the mesh keeps playing.
    const memberDevice = rec?.members.find((x) => x.node === row.node)?.deviceId ?? "";
    if (!row.self) {
      const deviceId = memberDevice;
      // A member added over the mesh (Admit, Nearby, an invite) is not saved here, and a
      // browser can't find it on the LAN: it tells the mesh its address (lan_ipv4).
      const connect =
        (deviceId ? opts.connectTo?.(deviceId) ?? null : null) ??
        (row.lanUrl && opts.connectUrl ? opts.connectUrl(row.lanUrl, row.name) : null);
      const own = h("div", "mesh-actions");
      if (connect) {
        own.append(Button({
          label: `Connect to ${row.name}`,
          icon: "plug",
          variant: "quiet",
          onClick: () => {
            sheet.close();
            connect();
          },
        }));
        body.append(own);
      }
      // No address for it: nothing here. A member with no Wi-Fi link of its own (invited,
      // camping) is reached through this gateway (its relayed controls below).
    }
    // Its health and device log, read through this gateway at the mesh's lowest priority (L3).
    if (!row.self && client.getDeviceLog && deviceHasLog(client.welcome as never)) {
      const logRow = h("div", "mesh-actions");
      logRow.append(Button({
        label: "Health",
        icon: "performance",
        variant: "quiet",
        onClick: () =>
          void import("./meshHealthSheet").then((mod) =>
            mod.openMeshHealthSheet({
              client: client as unknown as DeviceLogClient,
              name: row.name,
              node: row.node,
              via: opts.deviceName,
            }),
          ),
      }));
      logRow.append(Button({
        label: "Device log",
        icon: "docs",
        variant: "quiet",
        onClick: () =>
          void import("./deviceLogSheet").then((mod) =>
            mod.openDeviceLogSheet({
              client: client as unknown as Parameters<typeof mod.openDeviceLogSheet>[0]["client"],
              name: row.name,
              node: row.node,
              via: opts.deviceName,
            }),
          ),
      }));
      body.append(logRow);
    }
    if (m.kind !== "admin" || !rec) {
      body.append(h("div", "mesh-row-hint", "Only the phone or browser that created this mesh can remove fixtures from it."));
      sheet.body.append(body);
      return;
    }
    const actions = h("div", "mesh-actions");
    const canEject = row.self || row.keyHash !== null;
    if (!canEject) {
      body.append(h("div", "mesh-row-hint", "This app did not add this fixture, so it does not know its key. Connect to it and remove it from its own Mesh section."));
    }
    const remove = Button({
      label: row.self ? "Remove this fixture from the mesh" : "Remove from mesh",
      variant: "danger",
      disabled: !canEject,
      onClick: () =>
        void (async () => {
          if (row.self) return removeSelf(remove, { name: row.name, node: row.node, meshName: m.meshName }, rec, () => sheet.close());
          const ok = await confirmDialog({
            title: `Remove ${row.name}?`,
            message: `It leaves “${m.meshName}” and turns its mesh off. The other fixtures keep playing. You can add it again later.`,
            confirmLabel: "Remove",
            danger: true,
          });
          if (!ok) return;
          await act(remove, async () => {
            await ejectMember(client, row.node, row.keyHash!);
            await meshStore.dropMember(rec.meshId, row.node);
            void deviceEvents.dropMissed(memberDevice);
            toast(`${row.name} removed from the mesh`);
            sheet.close();
          });
        })(),
    });
    actions.append(remove);
    if (!row.self && row.keyHash !== null && rec.role === "admin") {
      const block = Button({
        label: "Block it for good…",
        variant: "quiet",
        onClick: () =>
          void (async () => {
            const ok = await confirmKeyChange(
              rec,
              {
                title: `Block ${row.name} for good?`,
                message:
                  "For a lost or given-away fixture. The mesh changes its keys and this fixture can never rejoin, even with a reset. " +
                  "Its mesh turns useless within a minute; the others keep playing.",
                confirmLabel: "Block for good",
              },
              row.node,
            );
            if (!ok) return;
            await act(block, async () => {
              const signer = await meshStore.signer(rec.meshId);
              const r = await revokeMembers(client, signer, rec, [{ node: row.node, keyHash: row.keyHash! }], undefined, keepRevoked(rec));
              try {
                await meshStore.rotated(rec.meshId, r);
              } finally {
                r.siteSecret.fill(0);
              }
              void deviceEvents.dropMissed(memberDevice);
              toast(`${row.name} blocked; the mesh has new keys`);
              sheet.close();
            });
          })(),
      });
      actions.append(block);
    }
    body.append(actions);
    sheet.body.append(body);
  };

  const act = async (btn: HTMLButtonElement, fn: () => Promise<void>): Promise<void> => {
    if (busy) return;
    busy = true;
    btn.disabled = true;
    try {
      await fn();
      lastKey = "";
      await refresh();
    } catch (e) {
      toast(e instanceof MeshAdminFailure ? `The fixture said: ${e.message}` : `Couldn't do that: ${(e as Error).message}`, { error: true });
    } finally {
      busy = false;
      btn.disabled = false;
    }
  };

  const hide = (): void => {
    el.hidden = true;
    opts.onShown?.(false);
  };

  // Invite `t` with its entry in `s`. If that is too old to name (or the mesh has not heard the
  // fixture again yet), the mesh is listening for it: `renew` asks once more when it has.
  const ask = async (t: InviteTry, s: MeshStateInfo, rec: MeshRecord): Promise<void> => {
    const n = s.nearby?.find((x) => x.node === t.node);
    if (n && canInvite(n)) {
      try {
        await inviteNearby(client, await meshStore.signer(rec.meshId), s, n);
        t.atMs = Date.now();
        delete t.checkingMs;
        // `s` still says how the last invite went.
        if (s.invites) s.invites = s.invites.filter((i) => i.node !== t.node);
        return;
      } catch (e) {
        if (!(e instanceof MeshAdminFailure) || e.code !== "MESH_ADMIN_STALE_NONCE") throw e;
      }
    }
    checkAgain(t, n?.nonce, Date.now());
    watchedAt = Date.now();
    await watchNearby(client, true).catch(() => undefined);
  };

  // An invite that was refused or expired for its old nonce: asked again, once, with the
  // fixture's entry of now.
  const renew = async (s: MeshStateInfo, rec: MeshRecord): Promise<void> => {
    for (const t of tries.values()) {
      if (t.unheard) continue;
      const n = s.nearby?.find((x) => x.node === t.node);
      if (t.checkingMs === undefined) {
        if (t.renewed || !inviteExpired(t.node, s)) continue;
        checkAgain(t, undefined, Date.now());
      }
      if (n && canInvite(n) && n.nonce !== t.oldNonce) {
        try {
          await ask(t, s, rec);
        } catch (e) {
          // The mesh is busy: the next poll asks.
          console.warn(`mesh section: inviting ${t.title} again failed: ${(e as Error)?.message ?? String(e)}`);
        }
      }
      if (t.checkingMs !== undefined && Date.now() - t.checkingMs > CHECK_FOR_MS) checkAgain(t, undefined, Date.now());
    }
  };

  const refresh = async (): Promise<void> => {
    let s = await client.getMesh().catch((e: unknown) => {
      waits.delete(client); // it may have restarted: give it the time again
      throw e;
    });
    const meshes = await meshStore.list().catch(() => [] as MeshRecord[]);
    const rec = s.on ? meshes.find((x) => x.meshId === (s.meshId ?? 0) >>> 0) : undefined;
    // Unlock this connection with the stored key (once per connection; renewed near expiry).
    if (rec && s.member && s.adminKey) {
      const before = s.session;
      if ((await ensureUnlocked(client as unknown as MeshSectionClient & object, meshSignerLookup, s)) && !before) {
        s = await client.getMesh();
      }
    }
    // Keep the gateway's Nearby list open while the owner looks at this section.
    if (rec?.role === "admin" && s.session && Date.now() - watchedAt > WATCH_MS) {
      watchedAt = Date.now();
      await watchNearby(client, true).catch(() => undefined);
    }
    const lr = lastMeshResult(client);
    const last = lr ? meshResultSummary(lr, (n) => rec?.members.find((x) => x.node === n)?.label ?? nodeLabel(n), s.node ? { node: s.node, name: opts.deviceName } : undefined) : null;
    let held: { meshId: number; node: number } | null = null;
    if (s.on && !rec && s.meshId && s.node) {
      const tok = await meshStore.provisionerToken(s.meshId, s.node).catch(() => null);
      if (tok) held = { meshId: s.meshId >>> 0, node: s.node };
      tok?.fill(0);
    }
    if (rec?.role === "admin") await renew(s, rec);
    const model = meshSectionModel(s, rec, opts.deviceName, deviceHasWayOut(client.welcome));
    let wait = waits.get(client);
    if (!wait) waits.set(client, (wait = { olderKey: new OlderKeyWait(), cantJoin: new OlderKeyWait() }));
    model.olderKey = wait.olderKey.due(model.olderKey, Date.now());
    // Only where this app can take it out of the mesh; otherwise the way out below says how.
    model.cantJoin = wait.cantJoin.due(model.cantJoin && !!(rec || held), Date.now());
    if (model.cantJoin) model.status = cantJoinLine(model.meshName);
    if (model.kind === "admin" && rec?.role === "admin") model.nearby = withInvites(model.nearby, tries.values(), s, Date.now());
    render(model, rec, s.on ? [] : meshes, last, held);
    watchMembers(model);
  };

  // Member telemetry (#1424): while the section is open, every member is read in turn through
  // this gateway (behind controls), and a member's restart goes into this lamp's Events.
  let members: { node: number; name: string }[] = [];
  let sub: { stop: () => void } | null = null;
  const watchMembers = (m: MeshSectionModel): void => {
    members = m.members.filter((r) => !r.self).map((r) => ({ node: r.node, name: r.name }));
    if (sub || !client.getDeviceLog || !deviceHasLog(client.welcome as never) || members.length === 0) return;
    sub = subscribeMeshTelemetry(client as unknown as DeviceLogClient, {
      nodes: () => (el.isConnected ? members.map((x) => x.node) : []),
      onRecord: () => undefined,
      onReboot: (r) => {
        const name = members.find((x) => x.node === r.node)?.name ?? nodeLabel(r.node);
        void deviceEvents.record(memberRestartEvent(opts.deviceId, r, name));
      },
      gapMs: 1000,
    });
  };

  const tick = (): void => {
    if (!el.isConnected) {
      sub?.stop();
      sub = null;
      return; // the sheet re-rendered or closed
    }
    if (!busy) void refresh().catch(() => (lastKey === "" ? hide() : undefined));
    setTimeout(tick, POLL_MS);
  };
  // A new per-member result: show it without waiting for the poll.
  const unsub = onMeshResults((c) => {
    if (!el.isConnected && lastKey !== "") return unsub();
    if (c === client && !busy) void refresh().catch(() => undefined);
  });
  // Poll on even when the first read fails: right after a page reload the fixture's
  // connection may still be settling (a gateway session closing and the admin unlock
  // redone), and a section hidden by one failed first read must come back on the next
  // poll, not stay hidden until the sheet is reopened.
  void refresh()
    .catch((e: unknown) => {
      console.warn(`mesh section: first read failed, polling on: ${(e as Error)?.message ?? String(e)}`);
      hide();
    })
    .finally(() => setTimeout(tick, POLL_MS));
  return el;
}
