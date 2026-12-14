#include "tsm_shim.h"

#include <errno.h>
#include <signal.h>
#include <stdlib.h>
#include <sys/resource.h>
#include <unistd.h>

#include "check.h"

int main(void) {
  enum { limit = 100000, length = 300000 };
  uint8_t *data = calloc(length, 1);
  char path[] = "/tmp/tsm-write-XXXXXX";
  int fd = mkstemp(path);
  if (fd >= 0) unlink(path);
  check(data != NULL && fd >= 0, "setup", length);
  struct rlimit saved;
  getrlimit(RLIMIT_FSIZE, &saved);
  struct rlimit capped = {limit, saved.rlim_max};
  signal(SIGXFSZ, SIG_IGN);
  setrlimit(RLIMIT_FSIZE, &capped);
  size_t written = 0;
  int32_t result = tsm_write(fd, data, length, &written);
  setrlimit(RLIMIT_FSIZE, &saved);
  check(written == limit, "partial write counted", limit);
  check(result == -EFBIG, "error after a partial write returned", length);
  close(fd);
  free(data);
  return finish();
}
