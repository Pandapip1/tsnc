#define _GNU_SOURCE

#include "tsm_shim.h"

#include <errno.h>
#include <stdint.h>
#include <sys/mman.h>
#include <sys/syscall.h>
#include <unistd.h>

#include "check.h"
#include "platform.h"

enum fault { none, head, tail };

static enum fault fault = none;
static uint8_t *returned = NULL;
static size_t requested = 0;

void *mmap(void *address, size_t length, int protection, int flags, int fd, off_t offset) {
  uintptr_t raw = (uintptr_t)syscall(SYS_mmap, address, length + TSM_PAGE_SIZE, protection, flags,
                                     fd, offset);
  if ((void *)raw == MAP_FAILED) return MAP_FAILED;
  uintptr_t aligned = (raw + TSM_PAGE_SIZE - 1) & ~(uintptr_t)(TSM_PAGE_SIZE - 1);
  uintptr_t start = aligned + 4096;
  if (start > raw) syscall(SYS_munmap, raw, start - raw);
  syscall(SYS_munmap, start + length, raw + length + TSM_PAGE_SIZE - start - length);
  returned = (uint8_t *)start;
  requested = length;
  return returned;
}

int munmap(void *address, size_t length) {
  int is_head = (uint8_t *)address == returned && length < requested - TSM_PAGE_SIZE;
  int is_tail = (uint8_t *)address > returned;
  if ((fault == head && is_head) || (fault == tail && is_tail)) {
    fault = none;
    errno = EINVAL;
    return -1;
  }
  return (int)syscall(SYS_munmap, address, length);
}

static void failing(enum fault which, const char *name) {
  fault = which;
  void *base = tsm_pages_map(1);
  check(fault == none, "the fault was hit", 1);
  check(base == NULL, name, 1);
  check(tsm_test_unmapped(returned, requested), "a failed map releases what it mapped", 1);
}

int main(void) {
  void *base = tsm_pages_map(1);
  check(base != NULL && ((uintptr_t)base & (TSM_PAGE_SIZE - 1)) == 0, "map with a head to trim", 1);
  check(base != NULL && tsm_pages_unmap(base, 1) == 0, "unmap", 1);
  failing(head, "head trim failure reported");
  failing(tail, "tail trim failure reported");
  return finish();
}
