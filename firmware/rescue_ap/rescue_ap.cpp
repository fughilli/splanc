// Test-only: a C6 standing in for a phone hotspot (lockout rescue test, 1.20.0 C2/C3).
// Serial commands (newline-terminated):
//   STA <ssid> <psk>          join the rig's AP (uplink; the AP takes its channel)
//   AP <ssid> <psk> [random|same] [ch]  start a WPA2-PSK soft AP; "random" = a different BSSID;
//                             ch only without an uplink (with one the AP takes its channel)
//   OFF                       stop the soft AP (the stored network is gone)
//   MAP <ip> <port> <mport>   TCP port map: <sta ip>:<mport> -> <ip>:<port> on the AP side
//   LIST                      print the AP's stations and their leases
//   MDNS                      browse _splanc._tcp the way a phone on this AP would (both netifs)
// Prints "rap: ..." lines. NAPT gives AP clients a way out; the map gives the rig host a way in.
#include <Arduino.h>
#include <WiFi.h>
#include <esp_wifi.h>
#include <esp_netif.h>
#include "lwip/lwip_napt.h"
#include "lwip/tcpip.h"
#include "lwip/prot/ip.h"
#include "mdns.h"

static String g_line;

static void on_event(arduino_event_id_t ev, arduino_event_info_t info) {
  switch (ev) {
    case ARDUINO_EVENT_WIFI_STA_GOT_IP:
      Serial.printf("rap: sta ip %s ch %d\n", WiFi.localIP().toString().c_str(), WiFi.channel());
      break;
    case ARDUINO_EVENT_WIFI_STA_DISCONNECTED:
      Serial.printf("rap: sta disconnected reason %d\n", info.wifi_sta_disconnected.reason);
      break;
    case ARDUINO_EVENT_WIFI_AP_STACONNECTED: {
      const uint8_t *m = info.wifi_ap_staconnected.mac;
      Serial.printf("rap: ap station %02x:%02x:%02x:%02x:%02x:%02x joined\n", m[0], m[1], m[2], m[3], m[4], m[5]);
      break;
    }
    case ARDUINO_EVENT_WIFI_AP_STADISCONNECTED:
      Serial.printf("rap: ap station left\n");
      break;
    case ARDUINO_EVENT_WIFI_AP_STAIPASSIGNED: {
      esp_ip4_addr_t a = info.wifi_ap_staipassigned.ip;
      Serial.printf("rap: ap lease " IPSTR "\n", IP2STR(&a));
      break;
    }
    default:
      break;
  }
}

static void list() {
  wifi_sta_list_t sl = {};
  esp_wifi_ap_get_sta_list(&sl);
  Serial.printf("rap: list n=%d ap_ip=%s bssid=%s\n", sl.num, WiFi.softAPIP().toString().c_str(),
                WiFi.softAPmacAddress().c_str());
  for (int i = 0; i < sl.num; i++) {
    const uint8_t *m = sl.sta[i].mac;
    Serial.printf("rap: sta %02x:%02x:%02x:%02x:%02x:%02x rssi %d\n", m[0], m[1], m[2], m[3], m[4], m[5], sl.sta[i].rssi);
  }
}

static void handle(String l) {
  l.trim();
  if (!l.length()) return;
  char a[64] = {0}, b[80] = {0}, c[32] = {0};
  int want_ch = 0;
  if (l.startsWith("STA ")) {
    sscanf(l.c_str() + 4, "%63s %79s", a, b);
    WiFi.begin(a, b);
    Serial.printf("rap: sta joining %s\n", a);
  } else if (l.startsWith("AP ")) {
    sscanf(l.c_str() + 3, "%63s %79s %31s %d", a, b, c, &want_ch);
    if (!strcmp(c, "random")) {
      uint8_t mac[6];
      esp_fill_random(mac, 6);
      mac[0] = (mac[0] & 0xFC) | 0x02;  // locally administered unicast
      WiFi.softAPdisconnect(true);
      WiFi.mode(WIFI_AP_STA);
      esp_err_t e = esp_wifi_set_mac(WIFI_IF_AP, mac);
      Serial.printf("rap: ap mac set err=%d\n", e);
    }
    int ch = WiFi.status() == WL_CONNECTED ? WiFi.channel() : (want_ch > 0 ? want_ch : 6);
    bool ok = WiFi.softAP(a, b, ch, 0, 4, false, WIFI_AUTH_WPA2_PSK, WIFI_CIPHER_TYPE_CCMP);
    bool n = WiFi.AP.enableNAPT(true);
    Serial.printf("rap: ap %s ok=%d napt=%d ch=%d bssid=%s ip=%s\n", a, ok, n, ch,
                  WiFi.softAPmacAddress().c_str(), WiFi.softAPIP().toString().c_str());
  } else if (l == "OFF") {
    WiFi.AP.enableNAPT(false);
    bool ok = WiFi.softAPdisconnect(false);
    Serial.printf("rap: ap off ok=%d\n", ok);
  } else if (l.startsWith("MAP ")) {
    unsigned port = 0, mport = 0;
    sscanf(l.c_str() + 4, "%63s %u %u", a, &port, &mport);
    IPAddress d, m = WiFi.localIP();
    d.fromString(a);
    LOCK_TCPIP_CORE();
    ip_portmap_remove(IP_PROTO_TCP, mport);
    u8_t r = ip_portmap_add(IP_PROTO_TCP, (uint32_t)m, mport, (uint32_t)d, port);
    UNLOCK_TCPIP_CORE();
    Serial.printf("rap: map %s:%u -> %s:%u r=%u\n", m.toString().c_str(), mport, a, port, r);
  } else if (l == "MDNS") {
    static bool up = false;
    if (!up) up = mdns_init() == ESP_OK;
    mdns_result_t *res = nullptr;
    uint32_t t0 = millis();
    esp_err_t e = mdns_query_ptr("_splanc", "_tcp", 3000, 8, &res);
    int n = 0;
    for (mdns_result_t *r = res; r; r = r->next, n++) {
      char ip[20] = "-";
      if (r->addr && r->addr->addr.type == ESP_IPADDR_TYPE_V4)
        snprintf(ip, sizeof ip, IPSTR, IP2STR(&r->addr->addr.u_addr.ip4));
      const char *ifn = "?";
      if (r->esp_netif) esp_netif_get_netif_impl_name(r->esp_netif, (char *)c), ifn = c;
      Serial.printf("rap: mdns instance=%s host=%s port=%u ip=%s if=%s\n", r->instance_name ? r->instance_name : "-",
                    r->hostname ? r->hostname : "-", r->port, ip, ifn);
      for (size_t i = 0; i < r->txt_count; i++)
        Serial.printf("rap: mdns txt %s=%s\n", r->txt[i].key, r->txt[i].value ? r->txt[i].value : "");
    }
    if (res) mdns_query_results_free(res);
    Serial.printf("rap: mdns done err=%d n=%d in %lu ms\n", (int)e, n, (unsigned long)(millis() - t0));
  } else if (l == "LIST") {
    list();
  } else {
    Serial.printf("rap: ? %s\n", l.c_str());
  }
}

void setup() {
  Serial.begin(115200);
  WiFi.onEvent(on_event);
  WiFi.mode(WIFI_AP_STA);
  WiFi.setSleep(false);
  Serial.println("rap: ready (STA/AP/OFF/MAP/LIST)");
}

void loop() {
  while (Serial.available()) {
    char ch = Serial.read();
    if (ch == '\n' || ch == '\r') {
      handle(g_line);
      g_line = "";
    } else if (g_line.length() < 200) {
      g_line += ch;
    }
  }
  static uint32_t last = 0;
  if (millis() - last > 10000) {
    last = millis();
    Serial.printf("rap: alive sta=%d ap_n=%d\n", WiFi.status() == WL_CONNECTED, WiFi.softAPgetStationNum());
  }
  delay(5);
}
