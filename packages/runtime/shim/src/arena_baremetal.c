#include "tsm_shim.h"

#include <stdint.h>
#include <string.h>

#include "arena.h"

extern uint8_t tsm_heap_start[];
extern uint8_t tsm_heap_end[];

static uintptr_t top = 0;

static uintptr_t first(void) {
  return ((uintptr_t)tsm_heap_start + TSM_PAGE_SIZE - 1) & ~(uintptr_t)(TSM_PAGE_SIZE - 1);
}

uint8_t *tsm_arena_grow(size_t count) {
  if (top == 0) top = first();
  uintptr_t end = (uintptr_t)tsm_heap_end;
  if (top > end || count > (end - top) / TSM_PAGE_SIZE) return NULL;
  uint8_t *base = (uint8_t *)top;
  top += count * TSM_PAGE_SIZE;
  memset(base, 0, count * TSM_PAGE_SIZE);
  return base;
}
