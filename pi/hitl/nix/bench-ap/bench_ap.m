// hitl-bench-ap: run a Mac's Wi-Fi as the HITL bench's WPA2 access point.
//
// macOS has no CLI for the Wi-Fi side of Internet Sharing (System Settings drives
// CoreWLAN's host-AP mode through a private API), so this calls it directly:
//   hitl-bench-ap start <ifname> <ssid> <channel> <psk-file>   (idempotent)
//   hitl-bench-ap status <ifname>                               (prints mode/ssid/channel)
//   hitl-bench-ap stop <ifname>
// Run as root. The PSK is read from a root-only file and never printed. Internet
// Sharing (com.apple.nat, SharingDevices = the Wi-Fi interface) then bridges the AP
// as bridge100 with DHCP; pi/hitl/nix/hitl-darwin.nix wires both.
#import <CoreWLAN/CoreWLAN.h>
#import <Foundation/Foundation.h>

static CWInterface *iface(const char *name) {
  CWInterface *i = [[CWWiFiClient sharedWiFiClient]
      interfaceWithName:[NSString stringWithUTF8String:name]];
  if (!i) {
    fprintf(stderr, "hitl-bench-ap: no Wi-Fi interface %s\n", name);
    exit(2);
  }
  return i;
}

static void status(CWInterface *i) {
  CWChannel *ch = [i wlanChannel];
  printf("mode=%ld ssid=%s channel=%ld band=%ld power=%d\n", (long)[i interfaceMode],
         [[i ssid] UTF8String] ?: "", (long)[ch channelNumber], (long)[ch channelBand],
         [i powerOn]);
}

int main(int argc, const char **argv) {
  @autoreleasepool {
    if (argc < 3) {
      fprintf(stderr, "usage: hitl-bench-ap start|status|stop <ifname> [ssid channel psk-file]\n");
      return 2;
    }
    NSString *cmd = [NSString stringWithUTF8String:argv[1]];
    CWInterface *i = iface(argv[2]);
    if ([cmd isEqualToString:@"status"]) {
      status(i);
      return 0;
    }
    if ([cmd isEqualToString:@"stop"]) {
      [i performSelector:NSSelectorFromString(@"stopHostAPMode")];
      return 0;
    }
    if (![cmd isEqualToString:@"start"] || argc != 6) {
      fprintf(stderr, "usage: hitl-bench-ap start <ifname> <ssid> <channel> <psk-file>\n");
      return 2;
    }
    NSString *ssid = [NSString stringWithUTF8String:argv[3]];
    NSInteger want = atoi(argv[4]);
    NSError *err = nil;
    NSString *psk = [[NSString stringWithContentsOfFile:[NSString stringWithUTF8String:argv[5]]
                                               encoding:NSUTF8StringEncoding
                                                  error:&err]
        stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
    if (!psk || psk.length < 8 || psk.length > 63) {
      fprintf(stderr, "hitl-bench-ap: PSK file unreadable or not 8..63 chars\n");
      return 2;
    }
    // Already serving on this channel: nothing to do. macOS 27 reports no SSID for a
    // host-AP interface (`status` prints `mode=3 ssid= channel=1`), so an SSID match
    // alone never held and the 60 s keeper tore the AP down and restarted it on every
    // run, each time under a new random BSSID. Phones re-joined; a C6 that missed the
    // teardown kept sending to the vanished BSSID (0% TX success, its wss reclaimed for
    // "no ACK 6s") until the next provision (hitl-rig-mac-2, 2026-12-20). An SSID that IS
    // reported must still match; an empty one counts as ours (only this tool starts it).
    NSString *cur = [i ssid];
    if ([i interfaceMode] == kCWInterfaceModeHostAP && (cur.length == 0 || [cur isEqualToString:ssid]) &&
        [[i wlanChannel] channelNumber] == want) {
      status(i);
      return 0;
    }
    CWChannel *chan = nil;
    for (CWChannel *c in [i supportedWLANChannels]) {
      if (c.channelNumber == want && c.channelWidth == kCWChannelWidth20MHz &&
          (want > 14 || c.channelBand == kCWChannelBand2GHz)) {
        chan = c;
        break;
      }
    }
    if (!chan) {
      fprintf(stderr, "hitl-bench-ap: channel %ld (20 MHz) not supported on %s\n", (long)want,
              argv[2]);
      return 2;
    }
    if ([i interfaceMode] == kCWInterfaceModeHostAP) {
      [i performSelector:NSSelectorFromString(@"stopHostAPMode")];
      sleep(2);
    }
    SEL sel = NSSelectorFromString(@"startHostAPModeWithSSID:securityType:channel:password:error:");
    if (![i respondsToSelector:sel]) {
      fprintf(stderr, "hitl-bench-ap: this macOS has no host-AP API on CWInterface\n");
      return 1;
    }
    NSData *ssidData = [ssid dataUsingEncoding:NSUTF8StringEncoding];
    // The host-AP API takes its own security bitmask, not CWSecurity: 128 is WPA2
    // Personal (found on macOS 27: phones scan it as [WPA2-PSK-CCMP][RSN-PSK-CCMP]);
    // CWSecurity's kCWSecurityWPA2Personal (4) is EINVAL here, and 2 starts an OPEN AP.
    unsigned long long sec = 128;
    __autoreleasing NSError *e = nil;
    NSError *__autoreleasing *ep = &e;
    NSMethodSignature *sig = [i methodSignatureForSelector:sel];
    NSInvocation *inv = [NSInvocation invocationWithMethodSignature:sig];
    [inv setSelector:sel];
    [inv setTarget:i];
    [inv setArgument:&ssidData atIndex:2];
    [inv setArgument:&sec atIndex:3];
    [inv setArgument:&chan atIndex:4];
    [inv setArgument:&psk atIndex:5];
    [inv setArgument:&ep atIndex:6];
    [inv invoke];
    BOOL ok = NO;
    [inv getReturnValue:&ok];
    if (!ok) {
      fprintf(stderr, "hitl-bench-ap: start failed: %s\n",
              [[e description] UTF8String] ?: "unknown error");
      return 1;
    }
    sleep(2);
    status(i);
    return 0;
  }
}
