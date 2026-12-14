#include "platform.h"

#include "../src/arena.h"
#include "tsm_shim.h"

int tsm_test_mapped(void *base, size_t length) {
  return !tsm_arena_is_free(base, length);
}

int tsm_test_unmapped(void *base, size_t length) {
  return tsm_arena_is_free(base, length);
}
