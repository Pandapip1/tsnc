#include "tsm_shim.h"

#include <errno.h>
#include <unistd.h>

enum { write_chunk = 1 << 30 };

int32_t tsm_write(int32_t fd, const uint8_t *data, size_t length, size_t *written) {
  *written = 0;
  while (*written < length) {
    size_t remaining = length - *written;
    size_t chunk = remaining > write_chunk ? write_chunk : remaining;
    ssize_t result = write(fd, data + *written, chunk);
    if (result < 0 && errno == EINTR) continue;
    if (result < 0) return -errno;
    if (result == 0) return TSM_ERROR_NO_PROGRESS;
    *written += (size_t)result;
  }
  return 0;
}
