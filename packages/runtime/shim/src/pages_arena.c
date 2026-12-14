#include "tsm_shim.h"

#include <errno.h>
#include <stdint.h>
#include <string.h>

#include "arena.h"

struct free_run {
  size_t count;
  struct free_run *next;
};

static struct free_run *free_runs = NULL;

static int fits(size_t count) {
  return count > 0 && count <= SIZE_MAX / TSM_PAGE_SIZE;
}

static uint8_t *end_of(const struct free_run *run) {
  return (uint8_t *)run + run->count * TSM_PAGE_SIZE;
}

static uint8_t *take(size_t count) {
  for (struct free_run **link = &free_runs; *link != NULL; link = &(*link)->next) {
    struct free_run *run = *link;
    if (run->count < count) continue;
    if (run->count == count) {
      *link = run->next;
    } else {
      struct free_run *rest = (struct free_run *)((uint8_t *)run + count * TSM_PAGE_SIZE);
      rest->count = run->count - count;
      rest->next = run->next;
      *link = rest;
    }
    memset(run, 0, count * TSM_PAGE_SIZE);
    return (uint8_t *)run;
  }
  return NULL;
}

void *tsm_pages_map(size_t count) {
  if (!fits(count)) return NULL;
  uint8_t *reused = take(count);
  return reused != NULL ? reused : tsm_arena_grow(count);
}

int32_t tsm_pages_unmap(void *base, size_t count) {
  if (!fits(count) || ((uintptr_t)base & (TSM_PAGE_SIZE - 1)) != 0) return -EINVAL;
  uint8_t *start = base;
  uint8_t *end = start + count * TSM_PAGE_SIZE;
  struct free_run *previous = NULL;
  struct free_run *next = free_runs;
  while (next != NULL && end_of(next) <= start) {
    previous = next;
    next = next->next;
  }
  struct free_run *run = base;
  run->count = count;
  run->next = next;
  if (previous == NULL) {
    free_runs = run;
  } else {
    previous->next = run;
  }
  if (next != NULL && end == (uint8_t *)next) {
    run->count += next->count;
    run->next = next->next;
  }
  if (previous != NULL && end_of(previous) == start) {
    previous->count += run->count;
    previous->next = run->next;
  }
  return 0;
}

int tsm_arena_is_free(const uint8_t *base, size_t length) {
  for (const struct free_run *run = free_runs; run != NULL; run = run->next) {
    if (base >= (const uint8_t *)run && base + length <= end_of(run)) return 1;
  }
  return 0;
}
