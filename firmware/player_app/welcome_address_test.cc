// The address in the greeting of a direct Wi-Fi connection (#2168).
#include "firmware/player_app/welcome_address.h"
#include <vector>
#include "rr_case.h"

static const uint8_t kIp[4] = {192, 168, 50, 1};
using Bytes = std::vector<uint8_t>;

// ClientMessage{hello{client: "app", app_version: "1.23.0"}}, plus `extra` fields.
static Bytes hello(const Bytes &extra = {}) {
  Bytes h = {0x0A, 3, 'a', 'p', 'p', 0x12, 6, '1', '.', '2', '3', '.', '0'};
  h.insert(h.end(), extra.begin(), extra.end());
  Bytes m = {0x0A, uint8_t(h.size())};
  m.insert(m.end(), h.begin(), h.end());
  return m;
}
static bool wants(const Bytes &m) { return hello_wants_address(m.data(), m.size()); }

static void only_a_hello_that_asks() {
  RR_CHECK(wants(hello({0x18, 1})));
  RR_CHECK(!wants(hello()));  // every app up to 1.23.0, a bridge, the tools
  RR_CHECK(!wants(hello({0x18, 0})));
  RR_CHECK(!wants(Bytes{0x0A, 0}));
  RR_CHECK(wants(Bytes{0x0A, 2, 0x18, 1}));  // no names
  Bytes other = hello({0x18, 1});
  other[0] = 0x12;  // another message with the same body
  RR_CHECK(!wants(other));
}

static void malformed_hellos_are_refused() {
  const Bytes good = hello({0x18, 1});
  for (size_t n = 0; n < good.size(); n++) RR_CHECK(!wants(Bytes(good.begin(), good.begin() + n)));
  Bytes tail = good;
  tail.push_back(0x18);  // something behind the hello
  RR_CHECK(!wants(tail));
  RR_CHECK(!wants(Bytes{0x0A, 4, 0x0A, 100, 0x18, 1}));  // a name longer than the message
  RR_CHECK(!wants(Bytes{0x0A, 4, 0x2A, 0, 0x18, 1}));    // an unknown field
}

static void the_welcome_gets_the_address_behind_it() {
  uint8_t b[32] = {0x0A, 3, 0x22, 1, 'm'};  // welcome{mac: "m"}
  const int n = welcome_add_address(b, 5, sizeof b, kIp);
  // welcome{address: 0xC0A83201}: protobuf merges it into the first.
  const uint8_t want[] = {0x0A, 3, 0x22, 1, 'm', 0x0A, 6, 0xA5, 0x01, 0x01, 0x32, 0xA8, 0xC0};
  RR_CHECK(n == int(sizeof want));
  RR_CHECK(memcmp(b, want, sizeof want) == 0);
}

static void other_replies_stay_as_they_are() {
  uint8_t b[32] = {0x12, 1, 0};  // time_sync_pong
  RR_CHECK(welcome_add_address(b, 3, sizeof b, kIp) == 3);
  RR_CHECK(welcome_add_address(b, 0, sizeof b, kIp) == 0);
  RR_CHECK(welcome_add_address(b, -1, sizeof b, kIp) == -1);
  uint8_t w[12] = {0x0A, 3, 0x22, 1, 'm'};
  RR_CHECK(welcome_add_address(w, 5, sizeof w, kIp) == 5);  // no room: left out
  RR_CHECK(w[5] == 0);
}

int main(int argc, char **argv) {
  return rr::RunCases(argc, argv, "welcome_address", {
    {"only_a_hello_that_asks", only_a_hello_that_asks},
    {"malformed_hellos_are_refused", malformed_hellos_are_refused},
    {"the_welcome_gets_the_address_behind_it", the_welcome_gets_the_address_behind_it},
    {"other_replies_stay_as_they_are", other_replies_stay_as_they_are},
  });
}
