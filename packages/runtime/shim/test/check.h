#ifndef TSM_TEST_CHECK_H
#define TSM_TEST_CHECK_H

#include <stdio.h>

static int tsm_test_failures = 0;
static int tsm_test_checks = 0;

static void check(int passed, const char *name, size_t count) {
  tsm_test_checks += 1;
  if (!passed) tsm_test_failures += 1;
  printf("%s %d %s n=%llu\n", passed ? "ok" : "not ok", tsm_test_checks, name,
         (unsigned long long)count);
}

static int finish(void) {
  printf("1..%d\n", tsm_test_checks);
  return tsm_test_failures == 0 ? 0 : 1;
}

#endif
