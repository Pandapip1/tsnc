#include "tsm_shim.h"

#include <stdint.h>

#include "check.h"

static int zeroed(const uint8_t *base, size_t length) {
  for (size_t i = 0; i < length; i += 1) {
    if (base[i] != 0) return 0;
  }
  return 1;
}

int main(void) {
  uint8_t *a = tsm_pages_map(2);
  uint8_t *b = tsm_pages_map(1);
  uint8_t *c = tsm_pages_map(2);
  check(a != NULL && b != NULL && c != NULL, "three runs", 5);
  if (a == NULL || b == NULL || c == NULL) return finish();
  a[0] = 1;
  a[2 * TSM_PAGE_SIZE - 1] = 1;
  b[0] = 1;
  check(tsm_pages_unmap(a, 2) == 0 && tsm_pages_unmap(b, 1) == 0, "free two neighbours", 3);
  uint8_t *joined = tsm_pages_map(3);
  check(joined == a, "freed neighbours coalesce and are reused first", 3);
  check(joined != NULL && zeroed(joined, 3 * TSM_PAGE_SIZE), "reused pages are zeroed", 3);
  check(tsm_pages_unmap(joined, 3) == 0, "unmap the reused run", 3);
  uint8_t *head = tsm_pages_map(1);
  check(head == a, "a smaller request splits the free run", 1);
  uint8_t *tail = tsm_pages_map(2);
  check(tail == a + TSM_PAGE_SIZE, "the rest of the split run is reused", 2);
  check(tsm_pages_unmap(head, 1) == 0 && tsm_pages_unmap(tail, 2) == 0 &&
            tsm_pages_unmap(c, 2) == 0,
        "free everything", 5);
  check(tsm_pages_map(5) == a, "everything coalesces into one run", 5);
  return finish();
}
