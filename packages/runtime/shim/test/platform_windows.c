#include "platform.h"

#include <fcntl.h>
#include <io.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/stat.h>
#include <windows.h>

static int all(void *base, size_t length, DWORD state) {
  uint8_t *cursor = base;
  uint8_t *end = cursor + length;
  while (cursor < end) {
    MEMORY_BASIC_INFORMATION info;
    if (VirtualQuery(cursor, &info, sizeof info) == 0) return 0;
    if (info.State != state) return 0;
    cursor = (uint8_t *)info.BaseAddress + info.RegionSize;
  }
  return 1;
}

int tsm_test_mapped(void *base, size_t length) {
  return all(base, length, MEM_COMMIT);
}

int tsm_test_unmapped(void *base, size_t length) {
  return all(base, length, MEM_FREE);
}

int tsm_test_scratch(char *path, size_t size) {
  snprintf(path, size, "tsm-write-XXXXXX");
  if (_mktemp_s(path, size) != 0) return -1;
  return _open(path, _O_CREAT | _O_EXCL | _O_RDWR | _O_BINARY, _S_IREAD | _S_IWRITE);
}

int64_t tsm_test_read_at(int fd, uint8_t *data, size_t length) {
  if (_lseeki64(fd, 0, SEEK_SET) != 0) return -1;
  size_t done = 0;
  while (done < length) {
    int result = _read(fd, data + done, (unsigned int)(length - done));
    if (result <= 0) return result;
    done += (size_t)result;
  }
  return (int64_t)done;
}

void tsm_test_discard(int fd, const char *path) {
  _close(fd);
  _unlink(path);
}

int tsm_test_open_null(void) {
  return _open("NUL", _O_WRONLY | _O_BINARY);
}
