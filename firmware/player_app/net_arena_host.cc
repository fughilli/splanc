// The host build of net_arena.h for link_sim (fake IDF): there is no shared internal heap to
// protect, so a scope routes nothing and the reserves stay empty.
#include "firmware/player_app/net_arena.h"

bool net_arena_init(lm_arena::Id, void *, size_t) { return false; }
bool net_arena_take_eth(size_t) { return false; }
bool net_arena_eth_fits(size_t) { return false; }
bool net_arena_ready(lm_arena::Id) { return false; }
void net_arena_stats(lm_arena::Id, NetArenaStats *out) { *out = NetArenaStats{}; }
void net_arena_begin(lm_arena::Id) {}
void net_arena_end(void) {}
