// Host tests for frontend_area.h: the slot -> area map, the image length found while an
// update streams in, and where each byte of the stream goes.
#include "firmware/p4/frontend_area/frontend_area.h"

#include <cassert>
#include <cstdint>
#include <cstring>
#include <vector>

#include "rr_case.h"

using namespace fe_area;

// An ESP app image: header, segments of the given sizes, checksum padding, hash.
static std::vector<uint8_t> image(std::vector<uint32_t> segs, bool hash) {
  std::vector<uint8_t> v(24, 0);
  v[0] = 0xE9;
  v[1] = (uint8_t)segs.size();
  v[23] = hash ? 1 : 0;
  for (uint32_t n : segs) {
    uint8_t h[8] = {0x00, 0x00, 0x00, 0x40, (uint8_t)n, (uint8_t)(n >> 8), (uint8_t)(n >> 16), (uint8_t)(n >> 24)};
    v.insert(v.end(), h, h + 8);
    v.insert(v.end(), n, 0xA5);
  }
  size_t len = (v.size() + 1 + 15) & ~(size_t)15;
  v.resize(len, 0);
  if (hash) v.insert(v.end(), 32, 0x5A);
  return v;
}

static void test_slot_areas() {
  assert(area_for_slot(0x10000) == 0x700000);
  assert(area_for_slot(0x400000) == 0x900000);
  assert(area_for_slot(0x310000) == 0);
  // The areas sit after the partition table's last partition (app1 ends at 0x700000) and
  // inside a 16 MB chip.
  assert(kArea0 >= kSlot1 + 0x300000 && kArea1 == kArea0 + kAreaSize && kArea1 + kAreaSize <= 0x1000000);
}

static void test_image_end() {
  for (bool hash : {false, true}) {
    for (auto segs : std::vector<std::vector<uint32_t>>{{4}, {0x1234, 0, 7}, {100000, 3, 65536, 1}}) {
      std::vector<uint8_t> img = image(segs, hash);
      std::vector<uint8_t> stream = img;
      stream.insert(stream.end(), 5000, 0xFF);  // what follows: padding, the bundle
      // Fed whole, or in awkward pieces: the same length, known before the stream ends.
      for (size_t piece : {stream.size(), (size_t)1, (size_t)7, (size_t)4096}) {
        ImageEnd e;
        size_t fed = 0;
        while (fed < stream.size()) {
          size_t n = piece < stream.size() - fed ? piece : stream.size() - fed;
          assert(e.feed(stream.data() + fed, n));
          fed += n;
        }
        assert(e.length() == img.size());
      }
    }
  }
}

static void test_image_end_rejects() {
  std::vector<uint8_t> img = image({16}, false);
  img[0] = 0xE8;
  ImageEnd e;
  assert(!e.feed(img.data(), img.size()) && e.bad() && e.length() == 0);
  std::vector<uint8_t> none = image({16}, false);
  none[1] = 0;  // no segments
  ImageEnd z;
  assert(!z.feed(none.data(), none.size()));
}

static void test_route() {
  bool area = true;
  uint32_t at = 1;
  // Before the image's end is known, everything goes to the slot.
  assert(route(5000000, 0, &area, &at) && !area && at == 5000000);
  const uint32_t b = bundle_offset(2000001);
  assert(b == 0x1E9000);
  assert(route(b - 1, b, &area, &at) && !area && at == b - 1);
  assert(route(b, b, &area, &at) && area && at == 0);
  assert(route(b + kAreaSize - 1, b, &area, &at) && area && at == kAreaSize - 1);
  assert(!route(b + kAreaSize, b, &area, &at));
}

static void test_areas_usable() {
  // The P4's own table (partitions_p4_ota.csv): nothing past 0x700000.
  const uint32_t table[][2] = {{0x9000, 0x5000},     {0xE000, 0x2000},     {0x10000, 0x300000},
                               {0x310000, 0xE0000},  {0x3F0000, 0x10000},  {0x400000, 0x300000}};
  assert(areas_usable(16u << 20, table, 6));
  assert(!areas_usable(8u << 20, table, 6));             // too small a flash
  assert(!areas_usable(0xAFFFFF, table, 6));             // one byte short of the second area's end
  const uint32_t more[][2] = {{0x10000, 0x300000}, {0x800000, 0x1000}};  // something in the first area
  assert(!areas_usable(16u << 20, more, 2));
  const uint32_t after[][2] = {{0xB00000, 0x100000}};    // after the areas: fine
  assert(areas_usable(16u << 20, after, 1));
}

// The bundle hash's chunked read: the 256 B fallback buffer and the 4 KB one feed the same
// bytes in the same order, for a length that is no multiple of either, and a failed read
// stops it.
static void test_chunks() {
  std::vector<uint8_t> flash(10000 + 4096 + 77);
  for (size_t i = 0; i < flash.size(); i++) flash[i] = (uint8_t)(i * 131 + (i >> 8));
  const uint32_t len = (uint32_t)flash.size();
  auto run = [&](uint32_t cap, uint32_t fail_at, std::vector<uint8_t> *fed, uint32_t *max_n) {
    std::vector<uint8_t> buf(cap);
    *max_n = 0;
    return for_each_chunk(
        len, buf.data(), cap,
        [&](uint32_t o, uint8_t *b, uint32_t n) {
          if (o + n > fail_at) return false;
          memcpy(b, flash.data() + o, n);
          return true;
        },
        [&](const uint8_t *b, uint32_t n) {
          fed->insert(fed->end(), b, b + n);
          if (n > *max_n) *max_n = n;
        });
  };
  for (uint32_t cap : {256u, 4096u, 1u}) {
    std::vector<uint8_t> fed;
    uint32_t max_n = 0;
    assert(run(cap, len, &fed, &max_n));
    assert(fed == flash);
    assert(max_n == cap);
  }
  std::vector<uint8_t> fed;
  uint32_t max_n = 0;
  assert(!run(256, 1000, &fed, &max_n));
  assert(fed.size() == 768);  // three whole chunks, then the read past 1000 fails
  assert(!run(0, len, &fed, &max_n));
}

// A bundle in the middle of a slot: found by its magic, its length from its own table.
static void test_bundle_in_a_slot() {
  std::vector<uint8_t> b(40 + 2 * 28, 0);
  memcpy(b.data(), "C6B1", 4);
  b[4] = 2;
  b[40 + 8] = 100;       // zsize of the first image
  b[40 + 28 + 9] = 1;    // 256 for the second
  const size_t len = b.size() + 100 + 256;
  b.resize(len, 0x11);
  std::vector<uint8_t> slot(1000, 'C');  // near misses of the magic
  slot.insert(slot.end(), b.begin(), b.end());
  slot.insert(slot.end(), 50, 0xFF);
  const uint8_t *at = find(slot.data(), slot.size(), "C6B1", 4);
  assert(at == slot.data() + 1000);
  assert(bundle_length(at, slot.size() - 1000) == len);
  assert(bundle_length(at, len) == len);
  assert(bundle_length(at, len - 1) == 0);  // cut off
  assert(bundle_length(at, 39) == 0);
  assert(find(slot.data(), 1003, "C6B1", 4) == nullptr);  // the last byte is outside
  assert(find(slot.data(), 1004, "C6B1", 4) == at);
  assert(find(slot.data(), 3, "C6B1", 4) == nullptr);
  slot[1004] = 0;  // no images
  assert(bundle_length(at, len) == 0);
  slot[1004] = 17;  // more than a bundle holds
  assert(bundle_length(at, len) == 0);
  std::vector<uint8_t> erased(4096, 0xFF);
  assert(bundle_length(erased.data(), erased.size()) == 0);
}

int main(int argc, char **argv) {
  return rr::RunCases(argc, argv, "frontend_area",
                      {
                          {"slot_areas", test_slot_areas},
                          {"image_end", test_image_end},
                          {"image_end_rejects", test_image_end_rejects},
                          {"route", test_route},
                          {"areas_usable", test_areas_usable},
                          {"chunks", test_chunks},
                          {"bundle_in_a_slot", test_bundle_in_a_slot},
                      });
}
