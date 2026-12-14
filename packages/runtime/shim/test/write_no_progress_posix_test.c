#include "tsm_shim.h"

#include <sys/types.h>
#include <unistd.h>

#include "check.h"

static int calls = 0;
static const ssize_t progress[] = {3, 0};

ssize_t write(int fd, const void *data, size_t length) {
  (void)fd;
  (void)data;
  (void)length;
  ssize_t result = progress[calls];
  calls += 1;
  return result;
}

int main(void) {
  size_t written = 0;
  int32_t result = tsm_write(1, (const uint8_t *)"abcdef", 6, &written);
  check(result == TSM_ERROR_NO_PROGRESS, "a write that makes no progress is an error", 6);
  check(written == 3, "bytes before the stall are counted", 3);
  check(calls == 2, "no further write after the stall", 2);
  return finish();
}
