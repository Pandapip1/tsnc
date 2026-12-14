#include "tsm_shim.h"

#include <errno.h>
#include <io.h>
#include <windows.h>

#include "os_error_windows.h"

enum { write_chunk = 1 << 30 };

int32_t tsm_write(int32_t fd, const uint8_t *data, size_t length, size_t *written) {
  *written = 0;
  HANDLE handle = (HANDLE)_get_osfhandle(fd);
  if (handle == INVALID_HANDLE_VALUE) return -EBADF;
  while (*written < length) {
    size_t remaining = length - *written;
    DWORD chunk = remaining > write_chunk ? write_chunk : (DWORD)remaining;
    DWORD done = 0;
    if (!WriteFile(handle, data + *written, chunk, &done, NULL)) {
      return -tsm_errno_from_os_error(GetLastError());
    }
    if (done == 0) return TSM_ERROR_NO_PROGRESS;
    *written += done;
  }
  return 0;
}
