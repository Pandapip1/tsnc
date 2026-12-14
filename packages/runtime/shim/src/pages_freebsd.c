#include "tsm_shim.h"

#include <errno.h>
#include <stdint.h>
#include <sys/mman.h>

static int fits(size_t count) {
  return count > 0 && count <= SIZE_MAX / TSM_PAGE_SIZE;
}

void *tsm_pages_map(size_t count) {
  if (!fits(count)) return NULL;
  void *mapped = mmap(NULL, count * TSM_PAGE_SIZE, PROT_READ | PROT_WRITE,
                      MAP_PRIVATE | MAP_ANON | MAP_ALIGNED(TSM_PAGE_SHIFT), -1, 0);
  return mapped == MAP_FAILED ? NULL : mapped;
}

int32_t tsm_pages_unmap(void *base, size_t count) {
  if (!fits(count) || ((uintptr_t)base & (TSM_PAGE_SIZE - 1)) != 0) return -EINVAL;
  return munmap(base, count * TSM_PAGE_SIZE) == 0 ? 0 : -errno;
}
