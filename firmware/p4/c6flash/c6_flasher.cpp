// See c6_flasher.h. The SDIO register map and the SIP / stub packet conventions follow
// esp-serial-flasher's protocol_sdio.c (Apache-2.0), which was the reference; the code
// here is ours.
#include "firmware/p4/c6flash/c6_flasher.h"

#include <driver/gpio.h>
#include <driver/sdmmc_host.h>
#include <esp_heap_caps.h>
#include <esp_timer.h>
#include <freertos/FreeRTOS.h>
#include <esp_rom_md5.h>
#include <freertos/task.h>
#include <miniz.h>
#include <sdmmc_cmd.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "firmware/p4/c6flash/c6_bundle_format.h"
#include "firmware/p4/c6flash/rv_addr.h"

extern "C" {
extern const unsigned char c6_stub_text[];
extern const unsigned char c6_stub_data[];
extern const uint32_t c6_stub_text_len, c6_stub_data_len, c6_stub_text_start, c6_stub_data_start, c6_stub_entry;
}

namespace {

// --- SDIO / SLC registers of the C6 (function 1 addresses) ---------------------------
constexpr uint32_t kStateW0 = 0x64;   // SLCHOST_STATE_W0: register-window read data
constexpr uint32_t kConfW5 = 0x80;    // SLCHOST_CONF_W5: register-window write data + cmd
constexpr uint32_t kWinCmd = 0x84;    // SLCHOST_WIN_CMD
constexpr uint32_t kPacketSpaceEnd = 0x1f800;  // a packet of n bytes is written at end - n
constexpr uint32_t kSlcConf1 = 0x70;  // SLC registers, through the window
constexpr uint32_t kSlcLenConf = 0xF4;
constexpr uint32_t kTxStitch = 1u << 5, kRxStitch = 1u << 6, kTxPacketLoad = 1u << 24;
// The stub's mailbox (function 1).
constexpr uint32_t kTokenRdata = 0x44;  // bits 16..27: receive buffers free (512 B each)
constexpr uint32_t kIntSt = 0x58;
constexpr uint32_t kIntClr = 0xD4;
constexpr uint32_t kConfW0 = 0x6C;      // the stub's outgoing packet length
constexpr uint32_t kIntNewPacket = 1u << 23;
constexpr uint32_t kMaxTransaction = 16647;
constexpr size_t kBlock = 512;

// --- SIP (the ROM's SDIO boot protocol) ----------------------------------------------
constexpr size_t kSipPacket = 256;
constexpr uint8_t kSipCmdWriteMemory = 1, kSipCmdBootup = 5, kSipFlagSync = 0x4;
struct __attribute__((packed)) SipHeader {
  uint8_t fc[2];
  uint16_t len;  // whole packet, multiple of 4
  uint32_t cmdid;
  uint32_t seq;
};

// --- esptool commands (stub) ---------------------------------------------------------
enum : uint8_t {
  kFlashDeflBegin = 0x10,
  kFlashDeflData = 0x11,
  kFlashDeflEnd = 0x12,
  kSpiFlashMd5 = 0x13,
  kEraseRegion = 0xD1,  // stub only
};
struct __attribute__((packed)) CmdHeader {
  uint8_t direction;  // 0 = to the target
  uint8_t command;
  uint16_t size;      // bytes after this header
  uint32_t checksum;
};

struct Ctx {
  sdmmc_card_t card;
  int (*log)(const char*, ...);
  uint32_t sip_seq;
  uint8_t* dma;  // kMaxTransaction + slack, DMA-capable
  uint8_t* stage;  // kMaxTransaction, PSRAM: a command packet before it goes out
  bool own_dma;    // rom_open allocated dma (no borrowed buffer): rom_close frees it
  uint32_t block;  // flash data per FLASH_DEFL_DATA: what the stub's receive buffers hold
};

#define LOG(c, ...) \
  do {               \
    if ((c).log) (c).log(__VA_ARGS__); \
  } while (0)

esp_err_t rd(Ctx& c, uint32_t fn, uint32_t addr, void* out, size_t n) {
  esp_err_t e = sdmmc_io_read_bytes(&c.card, fn, addr, c.dma, n);
  if (e == ESP_OK) memcpy(out, c.dma, n);
  return e;
}

esp_err_t wr(Ctx& c, uint32_t fn, uint32_t addr, const void* in, size_t n) {
  memcpy(c.dma, in, n);
  return sdmmc_io_write_bytes(&c.card, fn, addr, c.dma, n);
}

bool wait_ready(Ctx& c, int timeout_ms) {
  const int64_t end = esp_timer_get_time() + timeout_ms * 1000LL;
  do {
    uint8_t r = 0;
    if (sdmmc_io_read_byte(&c.card, 0, 0x03, &r) == ESP_OK && (r & 0x02)) return true;
  } while (esp_timer_get_time() < end);
  return false;
}

esp_err_t win_read(Ctx& c, uint32_t reg, uint32_t* v) {
  const uint8_t b[4] = {(uint8_t)((reg >> 2) & 0x7f), 0x80, 0, 0};
  esp_err_t e = wr(c, 1, kWinCmd, b, sizeof b);
  return e == ESP_OK ? rd(c, 1, kStateW0, v, 4) : e;
}

esp_err_t win_write(Ctx& c, uint32_t reg, uint32_t v) {
  uint8_t b[8] = {};
  memcpy(b, &v, 4);
  b[4] = (reg >> 2) & 0x7f;
  b[5] = 0xC0;
  return wr(c, 1, kConfW5, b, sizeof b);
}

void drive_low(int pin) {
  if (pin < 0) return;
  gpio_reset_pin((gpio_num_t)pin);
  gpio_set_direction((gpio_num_t)pin, GPIO_MODE_OUTPUT);
  gpio_set_level((gpio_num_t)pin, 0);
}

// An input with its pull-up and no pull-down: a released strap must read high at the C6 (the
// board's 51k pull-ups lose to a pull-down left on from reset).
void release(int pin) {
  if (pin < 0) return;
  gpio_set_direction((gpio_num_t)pin, GPIO_MODE_INPUT);
  gpio_pulldown_dis((gpio_num_t)pin);
  gpio_pullup_en((gpio_num_t)pin);
}

// The DFU strap (c6-sdio-dfu.md §1.2): SDIO D2 low (C6 GPIO22), and the IO9 bodge pin too
// where there is one. The front end's boot check needs it low for 20 ms; the rescue app
// polls for it.
void strap(const C6Pins& p, bool on) {
  if (on) {
    drive_low(p.d2);
    drive_low(p.boot);
  } else {
    release(p.d2);
    release(p.boot);
  }
}

void pulse_en(const C6Pins& p) {
  gpio_reset_pin((gpio_num_t)p.en);
  gpio_set_direction((gpio_num_t)p.en, GPIO_MODE_OUTPUT);
  gpio_set_level((gpio_num_t)p.en, 0);
  vTaskDelay(pdMS_TO_TICKS(50));
  gpio_set_level((gpio_num_t)p.en, 1);
}

// Put the C6 on its way to the ROM downloader: IO9 (the bodge wire) low across an EN pulse.
// D2 low with it: a C6 already on the front end restarts into the flasher instead, and
// answers nothing here (c6_flash reports C6_FLASH_NO_CARD; c6dfu_* takes it from there).
void enter_download(const C6Pins& p) {
  strap(p, true);
  pulse_en(p);
  // ROM (IO9 latched at reset), with margin.
  vTaskDelay(pdMS_TO_TICKS(1500));
  strap(p, false);
  vTaskDelay(pdMS_TO_TICKS(300));  // the ROM brings its SDIO slave up
}

bool host_up(Ctx& c, const C6Pins& p) {
  sdmmc_host_t host = SDMMC_HOST_DEFAULT();
  host.slot = SDMMC_HOST_SLOT_1;
  host.max_freq_khz = SDMMC_FREQ_DEFAULT;
  host.flags = SDMMC_HOST_FLAG_4BIT | SDMMC_HOST_FLAG_ALLOC_ALIGNED_BUF;
  sdmmc_slot_config_t slot = SDMMC_SLOT_CONFIG_DEFAULT();
  slot.clk = (gpio_num_t)p.clk;
  slot.cmd = (gpio_num_t)p.cmd;
  slot.d0 = (gpio_num_t)p.d0;
  slot.d1 = (gpio_num_t)p.d1;
  slot.d2 = (gpio_num_t)p.d2;
  slot.d3 = (gpio_num_t)p.d3;
  slot.d4 = slot.d5 = slot.d6 = slot.d7 = GPIO_NUM_NC;
  slot.width = 4;
  slot.flags = SDMMC_SLOT_FLAG_INTERNAL_PULLUP;
  sdmmc_host_deinit();  // whoever had it (the link, ESP-Hosted) let go of the slot, not the host
  if (sdmmc_host_init() != ESP_OK || sdmmc_host_init_slot(SDMMC_HOST_SLOT_1, &slot) != ESP_OK) return false;
  for (int i = 0; i < 5; i++) {
    memset(&c.card, 0, sizeof c.card);
    if (sdmmc_card_init(&host, &c.card) == ESP_OK) return true;
    vTaskDelay(pdMS_TO_TICKS(100));
  }
  return false;
}

// Function 1 on, and the SLC set up for packets (stitching, TX packet load).
bool link_up(Ctx& c) {
  if (!wait_ready(c, 200)) return false;
  uint8_t en = 0;
  if (sdmmc_io_read_byte(&c.card, 0, 0x02, &en) != ESP_OK) return false;
  en |= 0x02;
  if (sdmmc_io_write_byte(&c.card, 0, 0x02, en, nullptr) != ESP_OK) return false;
  // Who is there: the CIS's manufacturer tuple (0x20) says Espressif (0x0092) and the
  // chip (0x100D = C6).
  uint8_t p[3];
  for (int i = 0; i < 3; i++) sdmmc_io_read_byte(&c.card, 0, 0x09 + i, &p[i]);
  uint32_t cis = p[0] | p[1] << 8 | p[2] << 16;
  for (uint32_t a = cis; a < cis + 32;) {
    uint8_t code = 0, len = 0;
    sdmmc_io_read_byte(&c.card, 0, a, &code);
    sdmmc_io_read_byte(&c.card, 0, a + 1, &len);
    if (code == 0x20 && len == 4) {
      uint8_t id[4];
      for (int i = 0; i < 4; i++) sdmmc_io_read_byte(&c.card, 0, a + 2 + i, &id[i]);
      LOG(c, "c6flash: SDIO vendor 0x%04x device 0x%04x\n", id[0] | id[1] << 8, id[2] | id[3] << 8);
      break;
    }
    a += 2 + len;
  }
  uint32_t r = 0;
  if (!wait_ready(c, 200) || win_read(c, kSlcConf1, &r) != ESP_OK) return false;
  if (win_write(c, kSlcConf1, r | kTxStitch | kRxStitch) != ESP_OK) return false;
  uint32_t back = 0;
  if (win_read(c, kSlcConf1, &back) != ESP_OK || back != (r | kTxStitch | kRxStitch)) return false;
  if (!wait_ready(c, 200) || win_read(c, kSlcLenConf, &r) != ESP_OK) return false;
  return win_write(c, kSlcLenConf, r | kTxPacketLoad) == ESP_OK;
}

bool sip_write_memory(Ctx& c, uint32_t addr, const uint8_t* data, uint32_t size) {
  if (!wait_ready(c, 200)) return false;
  uint8_t pkt[kSipPacket];
  constexpr uint32_t kOverhead = sizeof(SipHeader) + 8;
  for (uint32_t done = 0; done < size;) {
    uint32_t n = size - done < kSipPacket - kOverhead ? size - done : kSipPacket - kOverhead;
    n = (n + 3) & ~3u;
    SipHeader h = {};
    h.fc[0] = 0;  // CTRL
    h.len = (uint16_t)(kOverhead + n);
    h.cmdid = kSipCmdWriteMemory;
    h.seq = c.sip_seq++;
    const uint32_t cmd[2] = {addr + done, n};
    memset(pkt, 0, sizeof pkt);
    memcpy(pkt, &h, sizeof h);
    memcpy(pkt + sizeof h, cmd, sizeof cmd);
    memcpy(pkt + kOverhead, data + done, size - done < n ? size - done : n);
    if (wr(c, 1, kPacketSpaceEnd - h.len, pkt, h.len) != ESP_OK) return false;
    done += n;
  }
  return true;
}

bool sip_bootup(Ctx& c, uint32_t entry) {
  if (!wait_ready(c, 200)) return false;
  SipHeader h = {};
  h.fc[1] = kSipFlagSync;
  h.len = sizeof(SipHeader) + 8;
  h.cmdid = kSipCmdBootup;
  uint8_t pkt[sizeof(SipHeader) + 8];
  const uint32_t cmd[2] = {entry, 1};  // boot address, discard the link
  memcpy(pkt, &h, sizeof h);
  memcpy(pkt + sizeof h, cmd, sizeof cmd);
  return wr(c, 1, kPacketSpaceEnd - h.len, pkt, h.len) == ESP_OK;
}

// One packet from the stub (a response, or its "OHAI" hello).
int stub_read(Ctx& c, uint8_t* out, size_t cap, int timeout_ms) {
  const int64_t end = esp_timer_get_time() + timeout_ms * 1000LL;
  uint32_t st = 0;
  while (true) {
    if (rd(c, 1, kIntSt, &st, 4) != ESP_OK) return -1;
    if (st & kIntNewPacket) break;
    if (esp_timer_get_time() > end) return -2;
    vTaskDelay(1);
  }
  uint32_t n = 0;
  if (rd(c, 1, kConfW0, &n, 4) != ESP_OK) return -1;
  const uint32_t clr = kIntNewPacket;
  if (n == 0 || n > cap) {
    wr(c, 1, kIntClr, &clr, 4);
    return -3;
  }
  for (uint32_t got = 0; got < n;) {
    const size_t k = n - got < kBlock ? n - got : kBlock;
    if (rd(c, 1, kPacketSpaceEnd - n + got, out + got, k) != ESP_OK) return -1;
    got += k;
  }
  wr(c, 1, kIntClr, &clr, 4);
  return (int)n;
}

uint8_t checksum(const uint8_t* p, size_t n) {
  uint8_t s = 0xEF;
  while (n--) s ^= *p++;
  return s;
}

// One esptool command (header + args, then optional data) and its response. On success
// copies any response data (between the 8-byte header and the 2-byte status) to `resp`.
int stub_cmd(Ctx& c, uint8_t command, const void* args, size_t args_len, const uint8_t* data, size_t data_len,
             uint8_t* resp, size_t resp_cap, int timeout_ms) {
  CmdHeader h = {0, command, (uint16_t)(args_len + data_len), data ? checksum(data, data_len) : 0u};
  const size_t total = sizeof h + args_len + data_len;
  if (total > kMaxTransaction) return -10;
  // Room in the stub's receive buffers: it frees them as it erases and writes, so a
  // block can wait as long as the command itself.
  const int64_t end = esp_timer_get_time() + timeout_ms * 1000LL;
  while (true) {
    uint32_t tok = 0;
    if (rd(c, 1, kTokenRdata, &tok, 4) != ESP_OK) return -11;
    if (((tok >> 16) & 0x0fff) * kBlock >= total) break;
    if (esp_timer_get_time() > end) return -12;
    vTaskDelay(1);
  }
  // Stage the whole packet, then write it in 512-byte pieces from end - total upward.
  // One staging buffer for the whole flash (c6_flash): not a fresh ~16 KB one per block.
  if (total > kMaxTransaction) return -13;
  uint8_t* pkt = c.stage;
  memcpy(pkt, &h, sizeof h);
  memcpy(pkt + sizeof h, args, args_len);
  if (data_len) memcpy(pkt + sizeof h + args_len, data, data_len);
  const uint32_t base = kPacketSpaceEnd - total;
  int rc = 0;
  for (size_t off = 0; off < total && rc == 0;) {
    const size_t k = total - off < kBlock ? total - off : kBlock;
    if (wr(c, 1, base + off, pkt + off, k) != ESP_OK) rc = -14;
    off += k;
  }
  if (rc) return rc;
  uint8_t r[8 + 64 + 2];
  const int n = stub_read(c, r, sizeof r, timeout_ms);
  if (n < 10) return n < 0 ? n : -15;
  if (r[0] != 1 || r[1] != command) return -16;
  if (r[n - 2] != 0) {
    LOG(c, "c6flash: command 0x%02x failed, error 0x%02x\n", command, r[n - 1]);
    return -17;
  }
  const size_t rn = (size_t)n - 10;
  if (resp) memcpy(resp, r + 8, rn < resp_cap ? rn : resp_cap);
  return (int)rn;
}

struct Image {
  uint32_t offset, size, zsize;
  const uint8_t* md5;
  const uint8_t* z;
};

int flash_md5(Ctx& c, uint32_t offset, uint32_t size, uint8_t md5[16]) {
  const uint32_t md5args[4] = {offset, size, 0, 0};
  const int rc = stub_cmd(c, kSpiFlashMd5, md5args, sizeof md5args, nullptr, 0, md5, 16, 5000 + (int)(size >> 10) * 4);
  return rc < 16 ? (rc < 0 ? rc : -18) : 0;
}

// 1 = the region already holds the image (not written), 0 = written and verified, < 0 failed.
int write_image(Ctx& c, const Image& im) {
  uint8_t md5[16];
  if (flash_md5(c, im.offset, im.size, md5) == 0 && memcmp(md5, im.md5, 16) == 0) return 1;
  const uint32_t blocks = (im.zsize + c.block - 1) / c.block;
  const uint32_t begin[4] = {im.size, blocks, c.block, im.offset};
  // Erase happens in begin: allow ~3 s per MB.
  int rc = stub_cmd(c, kFlashDeflBegin, begin, sizeof begin, nullptr, 0, nullptr, 0, 1000 + 3 * (int)(im.size >> 10));
  if (rc < 0) return rc;
  for (uint32_t b = 0; b < blocks; b++) {
    const uint32_t off = b * c.block;
    const uint32_t n = im.zsize - off < c.block ? im.zsize - off : c.block;
    const uint32_t args[4] = {n, b, 0, 0};
    rc = stub_cmd(c, kFlashDeflData, args, sizeof args, im.z + off, n, nullptr, 0, 10000);
    if (rc < 0) {
      LOG(c, "c6flash: block %u/%u at 0x%x: %d\n", (unsigned)b, (unsigned)blocks, (unsigned)im.offset, rc);
      return rc;
    }
  }
  rc = flash_md5(c, im.offset, im.size, md5);
  if (rc) return rc;
  if (memcmp(md5, im.md5, 16) != 0) {
    LOG(c, "c6flash: MD5 mismatch at 0x%x\n", (unsigned)im.offset);
    return -19;
  }
  return 0;
}

// IO9 strap + EN pulse into the ROM downloader, SDIO up, the stub uploaded and started.
// 0, or a C6_FLASH_NO_* result. rom_close() in either case.
//
// `dma`, when given (internal, DMA-capable, at least c6_flash_dma_size() bytes), is the
// SDIO bounce buffer, borrowed (the link's idle receive buffer); else one is allocated. The
// command staging buffer is in PSRAM. rom_close frees what this allocated: nothing outlives
// the call (firmware-v1.19.0: per-flash and per-block internal allocs mid-boot left a
// 1620-LED fixture's internal RAM too fragmented for the next big allocation).
int rom_open(Ctx& c, const C6Pins& pins, uint8_t* dma = nullptr, size_t dma_cap = 0) {
  c.own_dma = !(dma && dma_cap >= c6_flash_dma_size());
  c.dma = c.own_dma ? static_cast<uint8_t*>(heap_caps_malloc(c6_flash_dma_size(), MALLOC_CAP_DMA | MALLOC_CAP_INTERNAL))
                    : dma;
  if (!c.dma) return -2;
  c.stage = static_cast<uint8_t*>(heap_caps_malloc(kMaxTransaction, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT));
  if (!c.stage) return -2;
  const int64_t t0 = esp_timer_get_time();
  LOG(c, "c6flash: C6 to its ROM downloader (IO9 strap + reset)\n");
  enter_download(pins);
  if (!host_up(c, pins)) {
    LOG(c, "c6flash: no SDIO answer from the C6 ROM\n");
    return C6_FLASH_NO_CARD;
  }
  if (!link_up(c)) {
    LOG(c, "c6flash: SDIO link setup failed\n");
    return C6_FLASH_NO_LINK;
  }
  if (!sip_write_memory(c, c6_stub_text_start, c6_stub_text, c6_stub_text_len) ||
      (c6_stub_data_len && !sip_write_memory(c, c6_stub_data_start, c6_stub_data, c6_stub_data_len)) ||
      !sip_bootup(c, c6_stub_entry)) {
    LOG(c, "c6flash: stub upload failed\n");
    return C6_FLASH_NO_SIP;
  }
  uint8_t ohai[8];
  const int n = stub_read(c, ohai, sizeof ohai, 1000);
  if (n != 4 || memcmp(ohai, "OHAI", 4) != 0) {
    LOG(c, "c6flash: the stub didn't start (%d): not the ROM downloader\n", n);
    return C6_FLASH_NO_STUB;
  }
  // Size the data blocks to the stub's receive buffers (512 B each), less the command
  // header and arguments, in whole KB.
  uint32_t tok = 0;
  rd(c, 1, kTokenRdata, &tok, 4);
  const uint32_t room = ((tok >> 16) & 0x0fff) * kBlock;
  c.block = room > 1024 + 64 ? ((room - 64) / 1024) * 1024 : 1024;
  if (c.block > 0x4000) c.block = 0x4000;
  LOG(c, "c6flash: stub running (%u ms); %u B of receive buffers, %u B blocks\n",
      (unsigned)((esp_timer_get_time() - t0) / 1000), (unsigned)room, (unsigned)c.block);
  return 0;
}

// Let go of the SDMMC host and boot whatever is in flash now.
void rom_close(Ctx& c, const C6Pins& pins) {
  sdmmc_host_deinit();
  heap_caps_free(c.stage);
  c.stage = nullptr;
  if (c.own_dma) heap_caps_free(c.dma);
  c.dma = nullptr;
  c6_reset_normal(pins);
}

}  // namespace

const uint8_t* c6_bundle_app_sha(const C6Bundle& b) { return c6b::valid(b.data, b.len) ? b.data + 8 : nullptr; }

uint32_t c6_bundle_count(const C6Bundle& b) { return c6_bundle_app_sha(b) ? c6b::le32(b.data + 4) : 0; }

uint32_t c6_bundle_offset(const C6Bundle& b, uint32_t i) {
  c6b::Entry e;
  return c6b::entry(b.data, b.len, i, &e) ? e.offset : 0xffffffffu;
}

namespace {
bool find_image(const C6Bundle& b, uint32_t offset, c6b::Entry* e) {
  for (uint32_t i = 0; c6b::entry(b.data, b.len, i, e); i++)
    if (e->offset == offset) return true;
  return false;
}
}  // namespace

bool c6_bundle_image(const C6Bundle& b, uint32_t offset, uint32_t* size) {
  c6b::Entry e;
  if (!c6_bundle_app_sha(b) || !find_image(b, offset, &e)) return false;
  *size = e.size;
  return true;
}

bool c6_bundle_md5(const C6Bundle& b, uint32_t offset, const uint8_t** md5) {
  c6b::Entry e;
  if (!c6_bundle_app_sha(b) || !find_image(b, offset, &e)) return false;
  *md5 = e.md5;
  return true;
}

// The lent block holds miniz's inflater state (~11 KB) first, then the image.
static uint8_t* g_lent = nullptr;
static size_t g_lent_cap = 0;
constexpr size_t kInflater = (sizeof(tinfl_decompressor) + 15) & ~(size_t)15;

void c6_unpack_lend(uint8_t* block, size_t cap) {
  g_lent = block;
  g_lent_cap = block ? cap : 0;
}

void c6_unpack_free(uint8_t* p) {
  if (p && !(g_lent && p == g_lent + kInflater)) free(p);
}

size_t c6_unpack_need(const C6Bundle& b) {
  uint32_t size = 0;
  return c6_bundle_image(b, c6_bundle_front_end_offset(b), &size) ? kInflater + c6b::stored_len(size) : 0;
}

uint8_t* c6_bundle_inflate(const C6Bundle& b, uint32_t offset, uint32_t* size, const uint8_t** md5, size_t gap) {
  c6b::Entry e;
  if (!c6_bundle_app_sha(b) || !find_image(b, offset, &e)) return nullptr;
  *size = e.size;
  *md5 = e.md5;
  const bool lent = g_lent && kInflater + gap + e.size <= g_lent_cap;
  uint8_t* buf = lent ? g_lent + kInflater
                      : static_cast<uint8_t*>(heap_caps_malloc(gap + e.size, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT));
  if (!buf) buf = static_cast<uint8_t*>(malloc(gap + e.size));
  if (!buf) return nullptr;
  uint8_t* img = buf + gap;
  // miniz's inflater with its ~11 KB state on the heap (tinfl_decompress_mem_to_mem keeps it
  // on the stack: more than a loop task has).
  // In PSRAM: not a ~11 KB internal alloc/free per image in the middle of boot.
  tinfl_decompressor* inf =
      lent ? reinterpret_cast<tinfl_decompressor*>(g_lent)
           : static_cast<tinfl_decompressor*>(
                 heap_caps_malloc(sizeof(tinfl_decompressor), MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT));
  if (!inf) inf = static_cast<tinfl_decompressor*>(malloc(sizeof(tinfl_decompressor)));
  const int64_t t0 = esp_timer_get_time();
  size_t in_n = e.zsize, out_n = 0;
  if (inf) {
    tinfl_init(inf);
    out_n = e.size;
    const tinfl_status st = tinfl_decompress(inf, e.z, &in_n, img, img, &out_n,
                                             TINFL_FLAG_PARSE_ZLIB_HEADER | TINFL_FLAG_USING_NON_WRAPPING_OUTPUT_BUF);
    if (st != TINFL_STATUS_DONE) out_n = 0;
    if (!lent) free(inf);
  }
  bool ok = out_n == e.size;
  const int64_t t1 = esp_timer_get_time();
  if (ok && e.packing == c6b::kZlibRvAddr) {
    const size_t rest = e.zsize - in_n;
    ok = rest % 4 == 0 && rv_addr::decode(img, e.size, e.z + in_n, rest / 4);
  }
  const int64_t t2 = esp_timer_get_time();
  // The image's own MD5, before anyone erases anything on the C6 for it.
  if (ok) {
    uint8_t got[16];
    md5_context_t c;
    esp_rom_md5_init(&c);
    esp_rom_md5_update(&c, img, e.size);
    esp_rom_md5_final(got, &c);
    ok = memcmp(got, e.md5, 16) == 0;
  }
  printf("[c6] unpacked 0x%x: %u -> %u B, inflate %lu us, addresses %lu us, md5 %lu us: %s\n", (unsigned)e.offset,
         (unsigned)e.zsize, (unsigned)e.size, (unsigned long)(t1 - t0), (unsigned long)(t2 - t1),
         (unsigned long)(esp_timer_get_time() - t2), ok ? "ok" : "BAD, not used");
  if (!ok) {
    c6_unpack_free(buf);
    return nullptr;
  }
  return buf;
}

uint32_t c6_bundle_front_end_offset(const C6Bundle& b) {
  const uint8_t* md5;
  if (c6_bundle_md5(b, C6_APP0_OFFSET, &md5)) return C6_APP0_OFFSET;
  return c6_bundle_md5(b, C6_HUGE_APP_APP0, &md5) ? C6_HUGE_APP_APP0 : 0;
}

bool c6_card_answers(const C6Pins& pins) {
  Ctx c = {};
  const bool up = host_up(c, pins);
  sdmmc_host_deinit();
  return up;
}

void c6_reset_normal(const C6Pins& pins) {
  // D2 driven high through the reset and the C6's boot, until its front end's strap check
  // has passed: a released D2 read low at the C6 on rig-5 board B, so every "normal" reset
  // (the player's at boot, too) sent the front end into the flasher.
  strap(pins, false);
  if (pins.d2 >= 0) {
    gpio_reset_pin((gpio_num_t)pins.d2);
    gpio_set_direction((gpio_num_t)pins.d2, GPIO_MODE_OUTPUT);
    gpio_set_level((gpio_num_t)pins.d2, 1);
  }
  pulse_en(pins);
  vTaskDelay(pdMS_TO_TICKS(1000));
  release(pins.d2);
}

size_t c6_flash_dma_size() { return kMaxTransaction + 64; }

int c6_flash(const C6Pins& pins, const C6Bundle& bundle, int (*log)(const char*, ...), uint8_t* dma, size_t dma_cap) {
  Ctx c = {};
  c.log = log;
  if (!c6_bundle_app_sha(bundle)) {
    LOG(c, "c6flash: not a C6 bundle\n");
    return -1;
  }
  if (pins.boot < 0) {
    LOG(c, "c6flash: this board has no IO9 wire: the ROM downloader is out of reach\n");
    return C6_FLASH_NO_CARD;
  }
  c6b::Entry e;
  for (uint32_t i = 0; c6b::entry(bundle.data, bundle.len, i, &e); i++) {
    if (e.packing == c6b::kZlib) continue;
    LOG(c, "c6flash: 0x%06x isn't plain zlib: the stub can't unpack it\n", (unsigned)e.offset);
    return -1;
  }
  const int64_t t0 = esp_timer_get_time();
  int rc = rom_open(c, pins, dma, dma_cap);
  if (rc == 0) {
    {
      for (uint32_t i = 0; rc == 0 && c6b::entry(bundle.data, bundle.len, i, &e); i++) {
        const Image im = {e.offset, e.size, e.zsize, e.md5, e.z};
        const int64_t t = esp_timer_get_time();
        rc = write_image(c, im);
        LOG(c, "c6flash: 0x%06x %u B (%u compressed): %s, %u ms\n", (unsigned)im.offset, (unsigned)im.size,
            (unsigned)im.zsize, rc == 1 ? "already there (MD5), not written" : rc == 0 ? "written, MD5 ok" : "FAILED",
            (unsigned)((esp_timer_get_time() - t) / 1000));
        rc = rc == 1 ? 0 : rc ? -100 + rc : 0;
      }
    }
  }
  rom_close(c, pins);
  LOG(c, "c6flash: %s in %u ms\n", rc == 0 ? "done" : "failed", (unsigned)((esp_timer_get_time() - t0) / 1000));
  return rc;
}

// The MD5 of huge_app's five entries (the first 160 B of its table at 0x8000; the same
// digest the table's own MD5 row carries): nvs, otadata, app0 at 0x10000 (3 MB), spiffs,
// coredump. layout_test.py checks it against @embedded//libs/vendor:partitions_huge_app.
static const uint8_t kHugeAppEntriesMd5[16] = {0x98, 0xf4, 0x92, 0xa4, 0x71, 0xb5, 0x42, 0xa1,
                                               0x57, 0x2d, 0x58, 0xe3, 0x3e, 0x61, 0x4d, 0xc8};
static constexpr uint32_t kTableOffset = 0x8000, kHugeAppEntriesLen = 5 * 32;

int c6_flash_huge_app(const C6Pins& pins, const C6Bundle& bundle, int (*log)(const char*, ...), uint8_t* dma,
                      size_t dma_cap, void (*rom_answered)()) {
  Ctx c = {};
  c.log = log;
  if (!c6_bundle_app_sha(bundle)) {
    LOG(c, "c6flash: not a C6 bundle\n");
    return -1;
  }
  if (pins.boot < 0) {
    LOG(c, "c6flash: this board has no IO9 wire: the ROM downloader is out of reach\n");
    return C6_FLASH_NO_CARD;
  }
  // The front end, written at huge_app's app0.
  Image im = {};
  c6b::Entry e;
  const uint32_t from = c6_bundle_front_end_offset(bundle);
  if (from != 0 && find_image(bundle, from, &e)) im = {C6_HUGE_APP_APP0, e.size, e.zsize, e.md5, e.z};
  if (!im.z) {
    LOG(c, "c6flash: the bundle has no front end\n");
    return -1;
  }
  const int64_t t0 = esp_timer_get_time();
  int rc = rom_open(c, pins, dma, dma_cap);
  if (rc == 0) {
    if (rom_answered) rom_answered();
    uint8_t md5[16];
    rc = flash_md5(c, kTableOffset, kHugeAppEntriesLen, md5);
    if (rc == 0 && memcmp(md5, kHugeAppEntriesMd5, 16) != 0) {
      LOG(c, "c6flash: the C6's partition table isn't huge_app: not writing\n");
      rc = C6_FLASH_WRONG_LAYOUT;
    } else if (rc == 0) {
      const int64_t t = esp_timer_get_time();
      if (e.packing == c6b::kZlib) {
        rc = write_image(c, im);
      } else if (flash_md5(c, im.offset, im.size, md5) == 0 && memcmp(md5, im.md5, 16) == 0) {
        rc = 1;
      } else {
        // The stub unpacks zlib only: unpacked here and sent as a zlib stream that isn't
        // compressed. Nothing is erased yet: without the memory, or damaged, the C6 keeps
        // its front end. The packed bytes themselves never go to the stub.
        uint32_t size;
        const uint8_t* want;
        const size_t len = c6b::stored_len(im.size);
        uint8_t* own = c6_bundle_inflate(bundle, e.offset, &size, &want, len - im.size);
        if (own) {
          c6b::store(own, im.size);
          im.z = own;
          im.zsize = (uint32_t)len;
        }
        rc = own ? write_image(c, im) : -2;
        c6_unpack_free(own);
      }
      LOG(c, "c6flash: huge_app app0 0x%06x %u B (%u sent): %s, %u ms\n", (unsigned)im.offset,
          (unsigned)im.size, (unsigned)im.zsize,
          rc == 1 ? "already there (MD5), not written" : rc == 0 ? "written, MD5 ok" : "FAILED",
          (unsigned)((esp_timer_get_time() - t) / 1000));
      rc = rc == 1 ? 0 : rc ? -100 + rc : 0;
    } else {
      rc = -100 + rc;
    }
  }
  rom_close(c, pins);
  LOG(c, "c6flash: %s in %u ms\n", rc == 0 ? "done" : "failed", (unsigned)((esp_timer_get_time() - t0) / 1000));
  return rc;
}

int c6_rom_erase(const C6Pins& pins, uint32_t offset, uint32_t len, int (*log)(const char*, ...)) {
  Ctx c = {};
  c.log = log;
  if (pins.boot < 0) {
    LOG(c, "c6flash: this board has no IO9 wire: the ROM downloader is out of reach\n");
    return C6_FLASH_NO_CARD;
  }
  if ((offset | len) & 0xfff) return -1;
  const int64_t t0 = esp_timer_get_time();
  int rc = rom_open(c, pins);
  const uint32_t span = len ? len : 0x1000;
  uint8_t md5[16];
  if (rc == 0 && flash_md5(c, offset, span, md5) == 0) {
    LOG(c, "c6flash: md5 0x%x+0x%x before: ", (unsigned)offset, (unsigned)span);
    for (int i = 0; i < 16; i++) LOG(c, "%02x", md5[i]);
    LOG(c, "\n");
  }
  if (rc == 0 && len) {
    const uint32_t args[2] = {offset, len};
    const int64_t t = esp_timer_get_time();
    const int e = stub_cmd(c, kEraseRegion, args, sizeof args, nullptr, 0, nullptr, 0, 5000 + 30 * (int)(len >> 10));
    LOG(c, "c6flash: erase 0x%x+0x%x: rc %d in %u ms\n", (unsigned)offset, (unsigned)len, e,
        (unsigned)((esp_timer_get_time() - t) / 1000));
    if (e < 0) rc = -100 + e;
    if (rc == 0 && flash_md5(c, offset, len, md5) == 0) {
      LOG(c, "c6flash: md5 after: ");
      for (int i = 0; i < 16; i++) LOG(c, "%02x", md5[i]);
      LOG(c, "\n");
    }
  }
  rom_close(c, pins);
  LOG(c, "c6flash: ROM %s %s in %u ms\n", len ? "erase" : "probe", rc == 0 ? "done" : "failed",
      (unsigned)((esp_timer_get_time() - t0) / 1000));
  return rc;
}
