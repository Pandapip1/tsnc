#include "cv.h"

#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <stdlib.h>
#include <string.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

enum kind { op_read, op_write, op_accept, op_connect, op_timer, op_child };

struct op {
  enum kind kind;
  uint64_t token;
  uint64_t order;
  int fd;
  uint8_t *buffer;
  size_t length;
  int64_t deadline;
  pid_t pid;
};

struct ops {
  struct op *items;
  size_t count;
  size_t capacity;
};

struct outcomes {
  struct tsm_cv_outcome *items;
  size_t head;
  size_t count;
  size_t capacity;
};

static struct ops pending = {NULL, 0, 0};
static struct outcomes ready = {NULL, 0, 0, 0};
static uint64_t issued = 0;
static int child_pipe[2] = {-1, -1};

static int push_outcome(uint64_t token, int64_t value, int32_t error) {
  if (ready.head + ready.count == ready.capacity) {
    if (ready.head > 0) {
      memmove(ready.items, ready.items + ready.head, ready.count * sizeof *ready.items);
      ready.head = 0;
    } else {
      size_t capacity = ready.capacity == 0 ? 16 : ready.capacity * 2;
      struct tsm_cv_outcome *items = realloc(ready.items, capacity * sizeof *items);
      if (items == NULL) return -ENOMEM;
      ready.items = items;
      ready.capacity = capacity;
    }
  }
  ready.items[ready.head + ready.count] = (struct tsm_cv_outcome){token, value, error};
  ready.count += 1;
  return 0;
}

static int push_op(struct op op) {
  if (pending.count == pending.capacity) {
    size_t capacity = pending.capacity == 0 ? 16 : pending.capacity * 2;
    struct op *items = realloc(pending.items, capacity * sizeof *items);
    if (items == NULL) return -ENOMEM;
    pending.items = items;
    pending.capacity = capacity;
  }
  op.order = issued;
  issued += 1;
  pending.items[pending.count] = op;
  pending.count += 1;
  return 0;
}

static void remove_op(size_t index) {
  memmove(pending.items + index, pending.items + index + 1,
          (pending.count - index - 1) * sizeof *pending.items);
  pending.count -= 1;
}

static int nonblocking(int fd) {
  int flags = fcntl(fd, F_GETFL);
  if (flags == -1) return -errno;
  if ((flags & O_NONBLOCK) != 0) return 0;
  return fcntl(fd, F_SETFL, flags | O_NONBLOCK) == -1 ? -errno : 0;
}

static int would_block(int error) {
  return error == EAGAIN || error == EWOULDBLOCK;
}

enum attempt { attempt_done, attempt_wait };

static enum attempt attempt(struct op *op, int *failure) {
  ssize_t result;
  int error;
  do {
    switch (op->kind) {
      case op_read:
        result = read(op->fd, op->buffer, op->length);
        break;
      case op_write:
        result = write(op->fd, op->buffer, op->length);
        break;
      case op_accept:
        result = accept(op->fd, NULL, NULL);
        break;
      default:
        result = -1;
        errno = EINVAL;
        break;
    }
    error = errno;
  } while (result < 0 && error == EINTR);
  if (result < 0 && would_block(error)) return attempt_wait;
  if (result >= 0 && op->kind == op_accept) {
    int flags = fcntl((int)result, F_GETFD);
    if (flags == -1 || fcntl((int)result, F_SETFD, flags | FD_CLOEXEC) == -1) {
      error = errno;
      close((int)result);
      *failure = push_outcome(op->token, -1, error);
      return attempt_done;
    }
    int made = nonblocking((int)result);
    if (made != 0) {
      close((int)result);
      *failure = push_outcome(op->token, -1, -made);
      return attempt_done;
    }
  }
  *failure = result < 0 ? push_outcome(op->token, -1, error) : push_outcome(op->token, result, 0);
  return attempt_done;
}

static int issue_io(enum kind kind, int fd, uint8_t *buffer, size_t length, uint64_t token) {
  int made = nonblocking(fd);
  if (made != 0) return push_outcome(token, -1, -made);
  struct op op = {kind, token, 0, fd, buffer, length, 0, 0};
  int failure = 0;
  if (attempt(&op, &failure) == attempt_done) return failure;
  return push_op(op);
}

int tsm_cv_issue_read(int fd, uint8_t *buffer, size_t length, uint64_t token) {
  return issue_io(op_read, fd, buffer, length, token);
}

int tsm_cv_issue_write(int fd, const uint8_t *buffer, size_t length, uint64_t token) {
  return issue_io(op_write, fd, (uint8_t *)(uintptr_t)buffer, length, token);
}

int tsm_cv_issue_accept(int fd, uint64_t token) {
  return issue_io(op_accept, fd, NULL, 0, token);
}

int tsm_cv_issue_connect(int fd, const struct sockaddr *address, socklen_t length, uint64_t token) {
  int made = nonblocking(fd);
  if (made != 0) return push_outcome(token, -1, -made);
  int result;
  do {
    result = connect(fd, address, length);
  } while (result == -1 && errno == EINTR);
  if (result == 0) return push_outcome(token, 0, 0);
  if (errno != EINPROGRESS) return push_outcome(token, -1, errno);
  return push_op((struct op){op_connect, token, 0, fd, NULL, 0, 0, 0});
}

int64_t tsm_cv_clock_ns(void) {
  struct timespec now;
  clock_gettime(CLOCK_MONOTONIC, &now);
  return (int64_t)now.tv_sec * 1000000000 + now.tv_nsec;
}

int tsm_cv_issue_timer(int64_t deadline_ns, uint64_t token) {
  return push_op((struct op){op_timer, token, 0, -1, NULL, 0, deadline_ns, 0});
}

static void on_child(int signal) {
  (void)signal;
  int saved = errno;
  uint8_t byte = 0;
  ssize_t ignored = write(child_pipe[1], &byte, 1);
  (void)ignored;
  errno = saved;
}

static int watch_children(void) {
  if (child_pipe[0] != -1) return 0;
  int ends[2];
  if (pipe(ends) == -1) return -errno;
  for (int i = 0; i < 2; i += 1) {
    int made = nonblocking(ends[i]);
    int flags = fcntl(ends[i], F_GETFD);
    if (made != 0 || flags == -1 || fcntl(ends[i], F_SETFD, flags | FD_CLOEXEC) == -1) {
      close(ends[0]);
      close(ends[1]);
      return made != 0 ? made : -errno;
    }
  }
  child_pipe[0] = ends[0];
  child_pipe[1] = ends[1];
  struct sigaction action;
  memset(&action, 0, sizeof action);
  action.sa_handler = on_child;
  action.sa_flags = SA_RESTART | SA_NOCLDSTOP;
  sigemptyset(&action.sa_mask);
  return sigaction(SIGCHLD, &action, NULL) == -1 ? -errno : 0;
}

static enum attempt reap(const struct op *op, int *failure) {
  int status = 0;
  pid_t result;
  do {
    result = waitpid(op->pid, &status, WNOHANG);
  } while (result == -1 && errno == EINTR);
  if (result == 0) return attempt_wait;
  *failure = result == -1 ? push_outcome(op->token, -1, errno) : push_outcome(op->token, status, 0);
  return attempt_done;
}

int tsm_cv_issue_child(pid_t pid, uint64_t token) {
  int watched = watch_children();
  if (watched != 0) return watched;
  struct op op = {op_child, token, 0, -1, NULL, 0, 0, pid};
  int failure = 0;
  if (reap(&op, &failure) == attempt_done) return failure;
  return push_op(op);
}

static int earlier(const struct op *a, const struct op *b) {
  return a->deadline < b->deadline || (a->deadline == b->deadline && a->order < b->order);
}

static int complete_timers(int64_t now) {
  for (;;) {
    size_t best = pending.count;
    for (size_t i = 0; i < pending.count; i += 1) {
      struct op *op = &pending.items[i];
      if (op->kind != op_timer || op->deadline > now) continue;
      if (best == pending.count || earlier(op, &pending.items[best])) best = i;
    }
    if (best == pending.count) return 0;
    int failure = push_outcome(pending.items[best].token, 0, 0);
    remove_op(best);
    if (failure != 0) return failure;
  }
}

static int complete_connect(size_t index) {
  struct op *op = &pending.items[index];
  int error = 0;
  socklen_t size = sizeof error;
  if (getsockopt(op->fd, SOL_SOCKET, SO_ERROR, &error, &size) == -1) error = errno;
  int failure = push_outcome(op->token, error == 0 ? 0 : -1, error);
  remove_op(index);
  return failure;
}

static short events_of(enum kind kind) {
  return kind == op_read || kind == op_accept ? POLLIN : POLLOUT;
}

static int64_t timeout_ms(int64_t now) {
  int64_t earliest = -1;
  for (size_t i = 0; i < pending.count; i += 1) {
    const struct op *op = &pending.items[i];
    if (op->kind == op_timer && (earliest == -1 || op->deadline < earliest)) earliest = op->deadline;
  }
  if (earliest == -1) return -1;
  if (earliest <= now) return 0;
  int64_t milliseconds = (earliest - now + 999999) / 1000000;
  return milliseconds > 2147483647 ? 2147483647 : milliseconds;
}

static void drain_child_pipe(void) {
  uint8_t bytes[64];
  while (read(child_pipe[0], bytes, sizeof bytes) > 0) {
  }
}

static int poll_once(void) {
  size_t watched = 0;
  int children = 0;
  for (size_t i = 0; i < pending.count; i += 1) {
    if (pending.items[i].kind == op_child) children = 1;
    if (pending.items[i].kind != op_timer && pending.items[i].kind != op_child) watched += 1;
  }
  size_t slots = watched + (size_t)children;
  struct pollfd *fds = slots == 0 ? NULL : calloc(slots, sizeof *fds);
  if (slots != 0 && fds == NULL) return -ENOMEM;
  size_t next = 0;
  for (size_t i = 0; i < pending.count; i += 1) {
    const struct op *op = &pending.items[i];
    if (op->kind == op_timer || op->kind == op_child) continue;
    fds[next] = (struct pollfd){op->fd, events_of(op->kind), 0};
    next += 1;
  }
  if (children) fds[next] = (struct pollfd){child_pipe[0], POLLIN, 0};
  int result;
  do {
    result = poll(fds, (nfds_t)slots, (int)timeout_ms(tsm_cv_clock_ns()));
  } while (result == -1 && errno == EINTR);
  if (result == -1) {
    int error = errno;
    free(fds);
    return -error;
  }
  int failure = complete_timers(tsm_cv_clock_ns());
  size_t slot = 0;
  for (size_t i = 0; failure == 0 && i < pending.count;) {
    struct op *op = &pending.items[i];
    if (op->kind == op_timer) {
      i += 1;
      continue;
    }
    if (op->kind == op_child) {
      if (children && (fds[watched].revents & POLLIN) != 0 && reap(op, &failure) == attempt_done) {
        remove_op(i);
        continue;
      }
      i += 1;
      continue;
    }
    short revents = fds[slot].revents;
    slot += 1;
    if (revents == 0) {
      i += 1;
      continue;
    }
    if (op->kind == op_connect) {
      failure = complete_connect(i);
      continue;
    }
    if (attempt(op, &failure) == attempt_done) {
      remove_op(i);
      continue;
    }
    i += 1;
  }
  if (children && (fds[watched].revents & POLLIN) != 0) drain_child_pipe();
  free(fds);
  return failure;
}

int64_t tsm_cv_wait_outcomes(struct tsm_cv_outcome *out, size_t capacity) {
  while (ready.count == 0 && pending.count > 0) {
    int failure = poll_once();
    if (failure != 0) return failure;
  }
  size_t count = ready.count < capacity ? ready.count : capacity;
  memcpy(out, ready.items + ready.head, count * sizeof *out);
  ready.head += count;
  ready.count -= count;
  if (ready.count == 0) ready.head = 0;
  return (int64_t)count;
}
