#ifndef TSM_CV_H
#define TSM_CV_H

#include <stddef.h>
#include <stdint.h>
#include <sys/socket.h>
#include <sys/types.h>

struct tsm_cv_outcome {
  uint64_t token;
  int64_t value;
  int32_t error;
};

int tsm_cv_issue_read(int fd, uint8_t *buffer, size_t length, uint64_t token);
int tsm_cv_issue_write(int fd, const uint8_t *buffer, size_t length, uint64_t token);
int tsm_cv_issue_accept(int fd, uint64_t token);
int tsm_cv_issue_connect(int fd, const struct sockaddr *address, socklen_t length, uint64_t token);
int tsm_cv_issue_timer(int64_t deadline_ns, uint64_t token);
int tsm_cv_issue_child(pid_t pid, uint64_t token);
int64_t tsm_cv_clock_ns(void);
int64_t tsm_cv_wait_outcomes(struct tsm_cv_outcome *out, size_t capacity);

#endif
