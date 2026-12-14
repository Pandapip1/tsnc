#include "tsm_shim.h"

#include <errno.h>
#include <fcntl.h>
#include <io.h>
#include <windows.h>

#include "check.h"

int main(void) {
  enum { capacity = 4096 };
  HANDLE server = CreateNamedPipeA("\\\\.\\pipe\\tsm-no-progress", PIPE_ACCESS_OUTBOUND,
                                   PIPE_TYPE_BYTE | PIPE_NOWAIT, 1, capacity, capacity, 0, NULL);
  HANDLE client = CreateFileA("\\\\.\\pipe\\tsm-no-progress", GENERIC_READ, 0, NULL, OPEN_EXISTING,
                              0, NULL);
  check(server != INVALID_HANDLE_VALUE && client != INVALID_HANDLE_VALUE, "pipe setup", 0);
  int fd = _open_osfhandle((intptr_t)server, _O_WRONLY);
  static uint8_t data[1 << 20];
  size_t written = 0;
  int32_t result = tsm_write(fd, data, sizeof data, &written);
  check(result == TSM_ERROR_NO_PROGRESS, "a write that stops making progress is an error", sizeof data);
  check(written > 0 && written < sizeof data, "the bytes written before the stall are counted", written);
  HANDLE reader;
  HANDLE writer;
  check(CreatePipe(&reader, &writer, NULL, 0) && CloseHandle(reader), "pipe without a reader", 0);
  int broken = _open_osfhandle((intptr_t)writer, _O_WRONLY);
  size_t none = 99;
  int32_t refused = tsm_write(broken, data, 1, &none);
  check(refused == -EPIPE && none == 0,
        "a pipe without a reader is -EPIPE, through the C runtime's error mapping; n is -result",
        (size_t)-refused);
  return finish();
}
