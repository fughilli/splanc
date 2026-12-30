/**
 * Is this connection's certificate the one remembered for the lamp? For a transport that
 * knows which certificate the handshake proved (the iOS app's native socket): a browser
 * keeps that to itself and does its own check.
 *
 * Decided at the welcome, when only the app's hello has gone out: nothing else is sent to
 * a lamp that is refused (client.ts). The certificate of a new lamp is remembered then.
 */

import { deviceStore } from "../store/deviceStore";
import type { CertRefusal } from "./client";
import { deviceHostKey } from "./connectionRegistry";
import { LEGACY_SHARED_CERT_SHA256, certPins, decideCert, normFingerprint, type CertPinStore } from "./deviceTrust";

interface Welcome {
  mac: string;
  deviceName: string;
  features?: readonly string[];
}

/** The MAC of the lamp saved at `url`, if any. */
export function savedMacAt(url: string): string | undefined {
  const key = deviceHostKey(url).toLowerCase();
  return deviceStore.list().find((d) => deviceHostKey(d.wssUrl).toLowerCase() === key)?.bleMac;
}

export function vetLampCert(
  url: string,
  certSha256: string | undefined,
  w: Welcome,
  pins: CertPinStore = certPins,
  savedMac: string | undefined = savedMacAt(url),
): CertRefusal | null {
  const reported = normFingerprint(certSha256);
  const refuse = (kind: CertRefusal["kind"]): CertRefusal => ({ mac: w.mac, reported, deviceName: w.deviceName, kind });
  const own = w.mac ? pins.get(w.mac) : undefined;
  if (own) {
    // Not knowing it counts as changed too: the app tries again.
    if (!reported || decideCert(own, { certSha256: reported }).kind === "changed") return refuse("changed");
    pins.check(w.mac, { certSha256: reported });
    return null;
  }
  const saved = savedMac ? pins.get(savedMac) : undefined;
  if (saved && saved !== LEGACY_SHARED_CERT_SHA256 && saved !== reported) return refuse("other");
  if ((w.features ?? []).includes("tls_info")) pins.check(w.mac, { certSha256: reported });
  return null;
}

/** The question for a refused lamp that isn't the one saved at this address. */
export function otherLampCertMessage(label: string, deviceName: string): string {
  return (
    `A lamp this phone hasn't met before ("${deviceName || "no name"}") answers at the address of ${label}. ` +
    `Connect only if you added a lamp or your router gave out new addresses.`
  );
}
