#ifndef TSM_TEST_PLATFORM_H
#define TSM_TEST_PLATFORM_H

#include <stddef.h>
#include <stdint.h>

int tsm_test_mapped(void *base, size_t length);
int tsm_test_unmapped(void *base, size_t length);
int tsm_test_scratch(char *path, size_t size);
int64_t tsm_test_read_at(int fd, uint8_t *data, size_t length);
void tsm_test_discard(int fd, const char *path);
int tsm_test_open_null(void);

#endif
