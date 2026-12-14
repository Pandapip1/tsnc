#include "tsm_shim.h"

#include <errno.h>
#include <stdint.h>

#include "check.h"
#include "platform.h"

static int aligned(const void *base) {
  return ((uintptr_t)base & (TSM_PAGE_SIZE - 1)) == 0;
}

static int zeroed(const uint8_t *base, size_t length) {
  for (size_t i = 0; i < length; i += 4096) {
    if (base[i] != 0) return 0;
  }
  return base[length - 1] == 0;
}

static int writable(uint8_t *base, size_t length) {
  for (size_t i = 0; i < length; i += 4096) base[i] = (uint8_t)(i / 4096 + 1);
  base[length - 1] = 0xa5;
  for (size_t i = 0; i < length; i += 4096) {
    if (base[i] != (uint8_t)(i / 4096 + 1)) return 0;
  }
  return base[length - 1] == 0xa5;
}

static void run(size_t count) {
  size_t length = count * TSM_PAGE_SIZE;
  uint8_t *base = tsm_pages_map(count);
  check(base != NULL, "map", count);
  if (base == NULL) return;
  check(aligned(base), "aligned", count);
  check(tsm_test_mapped(base, length), "mapped", count);
  check(zeroed(base, length), "zeroed", count);
  check(writable(base, length), "writable", count);
  check(tsm_pages_unmap(base, count) == 0, "unmap", count);
  check(tsm_test_unmapped(base, length), "unmapped", count);
}

static void distinct(size_t count) {
  enum { many = 64 };
  uint8_t *bases[many];
  int ok = 1;
  for (size_t i = 0; i < many; i += 1) {
    bases[i] = tsm_pages_map(count);
    if (bases[i] == NULL || !aligned(bases[i])) ok = 0;
    if (bases[i] != NULL) bases[i][0] = (uint8_t)(i + 1);
  }
  for (size_t i = 0; i < many; i += 1) {
    for (size_t j = 0; j < many; j += 1) {
      if (i == j || bases[i] == NULL || bases[j] == NULL) continue;
      uintptr_t a = (uintptr_t)bases[i];
      uintptr_t b = (uintptr_t)bases[j];
      if (a < b + count * TSM_PAGE_SIZE && b < a + count * TSM_PAGE_SIZE) ok = 0;
    }
    if (bases[i] != NULL && bases[i][0] != (uint8_t)(i + 1)) ok = 0;
  }
  check(ok, "distinct", count);
  int freed = 1;
  for (size_t i = 0; i < many; i += 1) {
    if (bases[i] != NULL && tsm_pages_unmap(bases[i], count) != 0) freed = 0;
  }
  check(freed, "distinct unmap", count);
}

static void whole_runs(void) {
  uint8_t *base = tsm_pages_map(3);
  check(base != NULL, "map a run", 3);
  if (base == NULL) return;
  check(tsm_pages_unmap(base, 3) == 0, "unmap the whole run", 3);
  check(tsm_test_unmapped(base, 3 * TSM_PAGE_SIZE), "the whole run is unmapped", 3);
}

static void refusals(void) {
  check(tsm_pages_map(0) == NULL, "map zero pages refused", 0);
  check(tsm_pages_map(SIZE_MAX / TSM_PAGE_SIZE + 1) == NULL, "map overflowing count refused", 0);
  check(tsm_pages_map(SIZE_MAX / TSM_PAGE_SIZE) == NULL, "map beyond address space fails",
        SIZE_MAX / TSM_PAGE_SIZE);
  uint8_t *base = tsm_pages_map(2);
  check(base != NULL, "map for refusals", 2);
  if (base == NULL) return;
  check(tsm_pages_unmap(base + 4096, 1) == -EINVAL, "unaligned unmap refused", 1);
  check(tsm_pages_unmap(base, 0) == -EINVAL, "unmap zero pages refused", 0);
  check(tsm_pages_unmap(base, SIZE_MAX / TSM_PAGE_SIZE + 1) == -EINVAL,
        "unmap overflowing count refused", 0);
  check(tsm_test_mapped(base, 2 * TSM_PAGE_SIZE), "refused unmaps leave the run mapped", 2);
  check(tsm_pages_unmap(base, 2) == 0, "unmap after refusals", 2);
}

int main(void) {
  const size_t counts[] = {1, 2, 3, 16, 17, 256};
  for (size_t i = 0; i < sizeof counts / sizeof counts[0]; i += 1) {
    run(counts[i]);
    distinct(counts[i]);
  }
  whole_runs();
  refusals();
  return finish();
}
