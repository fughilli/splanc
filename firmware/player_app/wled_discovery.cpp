// WLED board discovery: see wled_discovery.h.
#include "wled_discovery.h"

// Arduino.h (via serial_log.h) before any lwIP header: IPAddress.h clashes
// with lwIP macros otherwise.
#include "serial_log.h"

#include <esp_heap_caps.h>
#include <freertos/FreeRTOS.h>
#include <freertos/idf_additions.h>
#include <stdio.h>
#include <string.h>

#include <errno.h>
#include <fcntl.h>

#include "lwip/sockets.h"
#include "eth_p4.h"
#include "freertos/FreeRTOS.h"
#include "freertos/event_groups.h"
#include "freertos/task.h"
#include "mdns.h"

namespace {

constexpr uint32_t kMdnsMs = 450;        // the mDNS answer window
constexpr int kHttpTimeoutMs = 400;      // per board
constexpr size_t kInfoMax = 3072;        // /json/info is ~1.5 KB on WLED 16
constexpr EventBits_t kStart = 1 << 0;   // a scan was asked for
constexpr EventBits_t kDone = 1 << 1;    // the scan's mDNS round finished
constexpr EventBits_t kRunning = 1 << 2;

portMUX_TYPE s_mux = portMUX_INITIALIZER_UNLOCKED;
NetoutController *s_found = nullptr;  // WLED_DISCOVERY_MAX of them, in PSRAM, from the first scan on
size_t s_n = 0;
EventGroupHandle_t s_ev = nullptr;
TaskHandle_t s_task = nullptr;
bool s_mdns = false;

// Add or update the board at `c.ip`.
void remember(const NetoutController &c) {
  taskENTER_CRITICAL(&s_mux);
  size_t i = 0;
  while (i < s_n && s_found[i].ip != c.ip) i++;
  if (i < s_n) {
    s_found[i] = c;
  } else if (s_n < WLED_DISCOVERY_MAX) {
    s_found[s_n++] = c;
  }
  taskEXIT_CRITICAL(&s_mux);
}

// Add the board at `ip` under its mDNS instance name unless it's known already
// (an earlier scan's /json/info record is better than a bare name).
void remember_seen(uint32_t ip, const char *instance) {
  taskENTER_CRITICAL(&s_mux);
  size_t i = 0;
  while (i < s_n && s_found[i].ip != ip) i++;
  if (i == s_n && s_n < WLED_DISCOVERY_MAX) {
    NetoutController &c = s_found[s_n++];
    memset(&c, 0, sizeof c);
    c.ip = ip;
    if (instance) strncpy(c.name, instance, sizeof c.name - 1);
  }
  taskEXIT_CRITICAL(&s_mux);
}

// GET http://<ip>/json/info into a WLED record. False if it isn't a WLED board.
// A plain HTTP/1.0 GET on an lwIP socket (no chunking, the server closes): not
// esp_http_client, whose transport links esp_tls and mbedtls's TLS layer: ~176 KB
// of the P4's OTA slot that nothing else on the P4 uses.
bool fetch_info(uint32_t ip, NetoutController *out) {
  char body[kInfoMax];  // on this task's stack: PSRAM
  const int fd = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
  if (fd < 0) return false;
  struct sockaddr_in sa = {};
  sa.sin_family = AF_INET;
  // Network byte order by hand: htonl/htons become __builtin_bswap32, a libcall here
  // that would resolve to the Rust staticlib's soft-float compiler_builtins copy.
  const uint8_t ipb[4] = {(uint8_t)(ip >> 24), (uint8_t)(ip >> 16), (uint8_t)(ip >> 8), (uint8_t)ip};
  const uint8_t portb[2] = {0, 80};
  memcpy(&sa.sin_addr.s_addr, ipb, 4);
  memcpy(&sa.sin_port, portb, 2);
  bool ok = false;
  // Connect within the timeout (non-blocking connect + select), then blocking I/O
  // with the same timeout on every read and write.
  fcntl(fd, F_SETFL, fcntl(fd, F_GETFL, 0) | O_NONBLOCK);
  int rc = connect(fd, reinterpret_cast<struct sockaddr *>(&sa), sizeof sa);
  if (rc != 0 && errno == EINPROGRESS) {
    fd_set w;
    FD_ZERO(&w);
    FD_SET(fd, &w);
    struct timeval tv = {kHttpTimeoutMs / 1000, (kHttpTimeoutMs % 1000) * 1000};
    int err = 0;
    socklen_t len = sizeof err;
    rc = (select(fd + 1, nullptr, &w, nullptr, &tv) == 1 &&
          getsockopt(fd, SOL_SOCKET, SO_ERROR, &err, &len) == 0 && err == 0)
             ? 0
             : -1;
  }
  if (rc == 0) {
    fcntl(fd, F_SETFL, fcntl(fd, F_GETFL, 0) & ~O_NONBLOCK);
    struct timeval tv = {kHttpTimeoutMs / 1000, (kHttpTimeoutMs % 1000) * 1000};
    setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof tv);
    setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &tv, sizeof tv);
    char req[96];
    const int n = snprintf(req, sizeof req, "GET /json/info HTTP/1.0\r\nHost: %u.%u.%u.%u\r\n\r\n",
                           (unsigned)(ip >> 24), (unsigned)((ip >> 16) & 0xFF),
                           (unsigned)((ip >> 8) & 0xFF), (unsigned)(ip & 0xFF));
    if (send(fd, req, n, 0) == n) {
      int got = 0;
      while (got < (int)sizeof body - 1) {
        const int r = recv(fd, body + got, sizeof body - 1 - got, 0);
        if (r <= 0) break;
        got += r;
      }
      body[got] = 0;
      // "HTTP/1.x 200 ..." then the headers, a blank line and the body.
      const char *end = strstr(body, "\r\n\r\n");
      if (got > 12 && strncmp(body, "HTTP/1.", 7) == 0 && strncmp(body + 8, " 200", 4) == 0 && end) {
        const char *b = end + 4;
        const size_t bn = (size_t)(body + got - b);
        ok = bn > 0 && netout_parse_wled_info(reinterpret_cast<const uint8_t *>(b), bn, out) == 1;
      }
    }
  }
  close(fd);
  return ok;
}

void scan_once() {
  if (!s_mdns) {
    if (mdns_init() != ESP_OK) {
      Log().printf("[wled] mdns init failed\n");
      xEventGroupSetBits(s_ev, kDone);
      return;
    }
    s_mdns = true;
  }
  mdns_result_t *results = nullptr;
  uint32_t ips[WLED_DISCOVERY_MAX];
  size_t n = 0;
  if (mdns_query_ptr("_wled", "_tcp", kMdnsMs, WLED_DISCOVERY_MAX, &results) == ESP_OK) {
    for (mdns_result_t *r = results; r && n < WLED_DISCOVERY_MAX; r = r->next) {
      for (mdns_ip_addr_t *a = r->addr; a && n < WLED_DISCOVERY_MAX; a = a->next) {
        if (a->addr.type != ESP_IPADDR_TYPE_V4) continue;
        const uint32_t ip = eth_from_nbo32(a->addr.u_addr.ip4.addr);
        bool dup = false;
        for (size_t k = 0; k < n; k++) dup = dup || ips[k] == ip;
        if (dup) continue;
        ips[n++] = ip;
        remember_seen(ip, r->instance_name);
      }
    }
    mdns_query_results_free(results);
  }
  // The request can answer now with what's cached; the info fetches below fill
  // in names and LED counts for the next one.
  xEventGroupSetBits(s_ev, kDone);
  for (size_t i = 0; i < n; i++) {
    NetoutController c = {};
    c.ip = ips[i];
    if (fetch_info(ips[i], &c)) remember(c);
  }
  Log().printf("[wled] scan: %u answered mDNS, %u known\n", (unsigned)n, (unsigned)s_n);
}

void discovery_task(void *) {
  for (;;) {
    xEventGroupWaitBits(s_ev, kStart, pdTRUE, pdFALSE, portMAX_DELAY);
    xEventGroupSetBits(s_ev, kRunning);
    scan_once();
    xEventGroupClearBits(s_ev, kRunning);
  }
}

}  // namespace

size_t wled_discover(uint32_t timeout_ms, NetoutController *out, size_t cap, const char **err) {
  if (err) *err = nullptr;
  if (!s_found)
    s_found = static_cast<NetoutController *>(
        heap_caps_calloc(WLED_DISCOVERY_MAX, sizeof *s_found, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT));
  if (!s_task) {
    if (!s_ev) s_ev = xEventGroupCreate();
    // Its stack in PSRAM: it only talks to the network, never to flash (p4_stack_bound_test).
    if (!s_ev || !s_found ||
        xTaskCreatePinnedToCoreWithCaps(discovery_task, "wled_disc", 9728, nullptr, 3, &s_task,
                                                 tskNO_AFFINITY, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT) != pdPASS) {
      if (err) *err = "no_ethernet";
      return 0;
    }
  }
  if (!eth_p4_ready()) {
    if (err) *err = "no_link";
  } else {
    // A scan already running counts: wait for its mDNS round instead.
    if (!(xEventGroupGetBits(s_ev) & kRunning)) {
      xEventGroupClearBits(s_ev, kDone);
      xEventGroupSetBits(s_ev, kStart);
    }
    xEventGroupWaitBits(s_ev, kDone, pdFALSE, pdFALSE, pdMS_TO_TICKS(timeout_ms));
  }
  taskENTER_CRITICAL(&s_mux);
  const size_t n = s_n < cap ? s_n : cap;
  memcpy(out, s_found, n * sizeof *out);
  taskEXIT_CRITICAL(&s_mux);
  return n;
}

void wled_discovery_forget(void) {
  taskENTER_CRITICAL(&s_mux);
  s_n = 0;
  taskEXIT_CRITICAL(&s_mux);
}
