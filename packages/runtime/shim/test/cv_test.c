#include "../src/cv.h"

#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <sys/wait.h>
#include <unistd.h>

#include "check.h"

static struct tsm_cv_outcome outcomes[16];

static int64_t wait_all(size_t expected) {
  size_t got = 0;
  while (got < expected) {
    int64_t count = tsm_cv_wait_outcomes(outcomes + got, expected - got);
    if (count <= 0) return count < 0 ? count : (int64_t)got;
    got += (size_t)count;
  }
  return (int64_t)got;
}

static void nothing_pending(void) {
  check(tsm_cv_wait_outcomes(outcomes, 16) == 0, "waiting with nothing issued returns at once", 0);
}

static void pipe_round_trip(void) {
  int ends[2];
  check(pipe(ends) == 0, "pipe", 0);
  uint8_t in[8] = {0};
  check(tsm_cv_issue_read(ends[0], in, sizeof in, 1) == 0, "issue a read on an empty pipe", 1);
  check(tsm_cv_issue_write(ends[1], (const uint8_t *)"hello", 5, 2) == 0, "issue a write", 2);
  check(wait_all(2) == 2, "two completions", 2);
  check(outcomes[0].token == 2 && outcomes[0].value == 5 && outcomes[0].error == 0,
        "the write completes first, at issue", 2);
  check(outcomes[1].token == 1 && outcomes[1].value == 5 && memcmp(in, "hello", 5) == 0,
        "the read completes when the pipe becomes readable", 1);
  close(ends[0]);
  close(ends[1]);
}

static void ready_read(void) {
  int ends[2];
  check(pipe(ends) == 0 && write(ends[1], "ab", 2) == 2, "pipe with data", 0);
  uint8_t in[4] = {0};
  check(tsm_cv_issue_read(ends[0], in, sizeof in, 3) == 0, "issue a read on a ready pipe", 3);
  check(wait_all(1) == 1 && outcomes[0].token == 3 && outcomes[0].value == 2, "it completes at issue",
        3);
  close(ends[1]);
  check(tsm_cv_issue_read(ends[0], in, sizeof in, 4) == 0, "issue a read at end of file", 4);
  check(wait_all(1) == 1 && outcomes[0].token == 4 && outcomes[0].value == 0,
        "end of file completes with 0", 4);
  close(ends[0]);
}

static void errors(void) {
  uint8_t in[1];
  check(tsm_cv_issue_read(-1, in, 1, 5) == 0, "issue a read on a bad descriptor", 5);
  check(wait_all(1) == 1 && outcomes[0].token == 5 && outcomes[0].value == -1 &&
            outcomes[0].error == EBADF,
        "the error is a completion", 5);
}

static void timers(void) {
  int64_t start = tsm_cv_clock_ns();
  check(tsm_cv_issue_timer(start + 30000000, 10) == 0, "timer at 30 ms", 10);
  check(tsm_cv_issue_timer(start + 10000000, 11) == 0, "timer at 10 ms", 11);
  check(tsm_cv_issue_timer(start + 10000000, 12) == 0, "a second timer at 10 ms", 12);
  check(wait_all(3) == 3, "three timer completions", 3);
  check(outcomes[0].token == 11 && outcomes[1].token == 12 && outcomes[2].token == 10,
        "timers complete in deadline order, then issue order", 3);
  check(tsm_cv_clock_ns() - start >= 30000000, "not before the last deadline", 3);
}

static void sockets(void) {
  struct sockaddr_un address;
  memset(&address, 0, sizeof address);
  address.sun_family = AF_UNIX;
  snprintf(address.sun_path, sizeof address.sun_path, "/tmp/tsm-cv-%d", (int)getpid());
  unlink(address.sun_path);
  int listener = socket(AF_UNIX, SOCK_STREAM, 0);
  check(listener >= 0 && bind(listener, (struct sockaddr *)&address, sizeof address) == 0 &&
            listen(listener, 4) == 0,
        "listening socket", 0);
  check(tsm_cv_issue_accept(listener, 20) == 0, "issue an accept", 20);
  int client = socket(AF_UNIX, SOCK_STREAM, 0);
  check(tsm_cv_issue_connect(client, (struct sockaddr *)&address, sizeof address, 21) == 0,
        "issue a connect", 21);
  check(wait_all(2) == 2, "two completions", 2);
  int accepted = -1;
  int connected = 0;
  for (int i = 0; i < 2; i += 1) {
    if (outcomes[i].token == 20 && outcomes[i].error == 0) accepted = (int)outcomes[i].value;
    if (outcomes[i].token == 21 && outcomes[i].error == 0 && outcomes[i].value == 0) connected = 1;
  }
  check(accepted >= 0 && connected, "accept gives a descriptor and connect succeeds", 2);
  check(accepted >= 0 && (fcntl(accepted, F_GETFL) & O_NONBLOCK) != 0 &&
            (fcntl(accepted, F_GETFD) & FD_CLOEXEC) != 0,
        "the accepted descriptor is nonblocking and close-on-exec", 1);
  close(accepted);
  close(client);
  close(listener);
  unlink(address.sun_path);
  int refused = socket(AF_UNIX, SOCK_STREAM, 0);
  check(tsm_cv_issue_connect(refused, (struct sockaddr *)&address, sizeof address, 22) == 0,
        "issue a connect to nothing", 22);
  check(wait_all(1) == 1 && outcomes[0].token == 22 && outcomes[0].error != 0,
        "the failed connect is a completion with its error", 22);
  close(refused);
}

static void children(void) {
  pid_t pid = fork();
  if (pid == 0) {
    usleep(20000);
    _exit(3);
  }
  check(pid > 0, "fork", 0);
  check(tsm_cv_issue_child(pid, 30) == 0, "issue a child wait", 30);
  int completed = wait_all(1) == 1;
  int status = (int)outcomes[0].value;
  check(completed && outcomes[0].token == 30 && outcomes[0].error == 0 && WIFEXITED(status) &&
            WEXITSTATUS(status) == 3,
        "the child's exit status is the completion", 30);
}

int main(void) {
  nothing_pending();
  pipe_round_trip();
  ready_read();
  errors();
  timers();
  sockets();
  children();
  return finish();
}
