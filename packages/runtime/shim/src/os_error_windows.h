#ifndef TSM_OS_ERROR_WINDOWS_H
#define TSM_OS_ERROR_WINDOWS_H

#include <windows.h>

int tsm_errno_from_os_error(DWORD error);

#endif
