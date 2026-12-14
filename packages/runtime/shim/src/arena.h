#ifndef TSM_ARENA_H
#define TSM_ARENA_H

#include <stddef.h>
#include <stdint.h>

uint8_t *tsm_arena_grow(size_t count);
int tsm_arena_is_free(const uint8_t *base, size_t length);

#endif
