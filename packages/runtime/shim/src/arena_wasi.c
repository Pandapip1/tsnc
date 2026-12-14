#include "tsm_shim.h"

#include <stdint.h>

#include "arena.h"

uint8_t *tsm_arena_grow(size_t count) {
  size_t previous = __builtin_wasm_memory_grow(0, count);
  return previous == SIZE_MAX ? NULL : (uint8_t *)(previous * TSM_PAGE_SIZE);
}
