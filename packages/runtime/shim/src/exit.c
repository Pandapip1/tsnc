#include "tsm_shim.h"

#include <stdlib.h>

_Noreturn void tsm_exit(int32_t status) {
  exit(status);
}
