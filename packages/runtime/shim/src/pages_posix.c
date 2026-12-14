#include "tsm_shim.h"

#include <errno.h>
#include <stdint.h>
#include <sys/mman.h>

static int fits(size_t count) {
  return count > 0 && count <= (SIZE_MAX - TSM_PAGE_SIZE) / TSM_PAGE_SIZE;
}

void *tsm_pages_map(size_t count) {
  if (!fits(count)) return NULL;
  size_t length = count * TSM_PAGE_SIZE;
  size_t span = length + TSM_PAGE_SIZE;
  void *mapped = mmap(NULL, span, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  if (mapped == MAP_FAILED) return NULL;
  uintptr_t raw = (uintptr_t)mapped;
  uintptr_t base = (raw + TSM_PAGE_SIZE - 1) & ~(uintptr_t)(TSM_PAGE_SIZE - 1);
  size_t head = (size_t)(base - raw);
  size_t tail = span - head - length;
  if (head > 0 && munmap(mapped, head) != 0) {
    munmap(mapped, span);
    return NULL;
  }
  if (munmap((void *)(base + length), tail) != 0) {
    munmap((void *)base, length + tail);
    return NULL;
  }
  return (void *)base;
}

int32_t tsm_pages_unmap(void *base, size_t count) {
  if (!fits(count) || ((uintptr_t)base & (TSM_PAGE_SIZE - 1)) != 0) return -EINVAL;
  return munmap(base, count * TSM_PAGE_SIZE) == 0 ? 0 : -errno;
}
