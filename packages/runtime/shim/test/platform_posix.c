#include "platform.h"

#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <unistd.h>
#include <sys/mman.h>

int tsm_test_mapped(void *base, size_t length) {
  return msync(base, length, MS_ASYNC) == 0;
}

int tsm_test_unmapped(void *base, size_t length) {
  return msync(base, length, MS_ASYNC) == -1 && errno == ENOMEM;
}

int tsm_test_scratch(char *path, size_t size) {
  snprintf(path, size, "/tmp/tsm-write-XXXXXX");
  return mkstemp(path);
}

int64_t tsm_test_read_at(int fd, uint8_t *data, size_t length) {
  size_t done = 0;
  while (done < length) {
    ssize_t result = pread(fd, data + done, length - done, (off_t)done);
    if (result <= 0) return result;
    done += (size_t)result;
  }
  return (int64_t)done;
}

void tsm_test_discard(int fd, const char *path) {
  close(fd);
  unlink(path);
}

int tsm_test_open_null(void) {
  return open("/dev/null", O_WRONLY);
}
