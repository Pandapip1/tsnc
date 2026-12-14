#ifndef TSM_SHIM_H
#define TSM_SHIM_H

#include <stddef.h>
#include <stdint.h>

enum { TSM_PAGE_SHIFT = 16, TSM_PAGE_SIZE = 1 << TSM_PAGE_SHIFT };

enum { TSM_ERROR_NO_PROGRESS = 1 };

void *tsm_pages_map(size_t count);
int32_t tsm_pages_unmap(void *base, size_t count);

int32_t tsm_write(int32_t fd, const uint8_t *data, size_t length, size_t *written);
_Noreturn void tsm_exit(int32_t status);

#endif
