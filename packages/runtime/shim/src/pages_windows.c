#include "tsm_shim.h"

#include <errno.h>
#include <stdint.h>
#include <windows.h>

static int fits(size_t count) {
  return count > 0 && count <= SIZE_MAX / TSM_PAGE_SIZE;
}

void *tsm_pages_map(size_t count) {
  if (!fits(count)) return NULL;
  return VirtualAlloc(NULL, count * TSM_PAGE_SIZE, MEM_RESERVE | MEM_COMMIT, PAGE_READWRITE);
}

int32_t tsm_pages_unmap(void *base, size_t count) {
  if (!fits(count) || ((uintptr_t)base & (TSM_PAGE_SIZE - 1)) != 0) return -EINVAL;
  return VirtualFree(base, 0, MEM_RELEASE) ? 0 : -EINVAL;
}
