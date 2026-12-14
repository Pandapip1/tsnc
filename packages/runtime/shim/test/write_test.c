#include "tsm_shim.h"

#include <errno.h>
#include <stdint.h>
#include <string.h>

#include "check.h"
#include "platform.h"

static void whole(void) {
  enum { length = 1 << 20 };
  uint8_t *data = tsm_pages_map(length / TSM_PAGE_SIZE);
  uint8_t *back = tsm_pages_map(length / TSM_PAGE_SIZE);
  char path[64];
  int fd = tsm_test_scratch(path, sizeof path);
  check(data != NULL && back != NULL && fd >= 0, "whole setup", length);
  if (data == NULL || back == NULL || fd < 0) return;
  for (size_t i = 0; i < length; i += 1) data[i] = (uint8_t)(i * 7);
  size_t written = 99;
  check(tsm_write(fd, data, length, &written) == 0 && written == length, "whole write", length);
  check(tsm_test_read_at(fd, back, length) == length && memcmp(back, data, length) == 0,
        "whole write reads back", length);
  tsm_test_discard(fd, path);
  tsm_pages_unmap(data, length / TSM_PAGE_SIZE);
  tsm_pages_unmap(back, length / TSM_PAGE_SIZE);
}

static void empty(void) {
  size_t written = 99;
  check(tsm_write(1, (const uint8_t *)"", 0, &written) == 0 && written == 0, "empty write", 0);
}

static void bad_descriptor(void) {
  size_t written = 99;
  check(tsm_write(-1, (const uint8_t *)"x", 1, &written) == -EBADF && written == 0,
        "error returned with nothing written", 1);
}

static void longer_than_int_max(void) {
  size_t pages = ((size_t)1 << 31) / TSM_PAGE_SIZE + 1;
  size_t length = pages * TSM_PAGE_SIZE;
  uint8_t *data = tsm_pages_map(pages);
  int fd = tsm_test_open_null();
  size_t written = 0;
  check(data != NULL && fd >= 0 && tsm_write(fd, data, length, &written) == 0 && written == length,
        "a write longer than INT_MAX completes in chunks the OS accepts", length);
  if (data != NULL) tsm_pages_unmap(data, pages);
}

int main(void) {
  whole();
  empty();
  bad_descriptor();
  longer_than_int_max();
  return finish();
}
