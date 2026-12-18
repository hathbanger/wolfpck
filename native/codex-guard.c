// Hold the membership lock until the confined Codex process exits. A pipe from
// the supervising Node process closes even when the supervisor receives SIGKILL.
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <poll.h>
#include <signal.h>
#include <stdlib.h>
#include <string.h>
#include <sys/file.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#ifdef CLOCK_UPTIME_RAW
#define GUARD_CLOCK CLOCK_UPTIME_RAW
#else
#define GUARD_CLOCK CLOCK_MONOTONIC
#endif

int main(int argc, char **argv) {
    if (argc < 3) return 64;
    int check = strcmp(argv[1], "check") == 0;
    if (!check && (strcmp(argv[1], "run") != 0 || argc < 6 || fcntl(3, F_GETFD) == -1)) return 64;
    int lock = open(argv[2], O_RDWR | O_CREAT | O_NOFOLLOW, 0600);
    if (lock < 0 || flock(lock, LOCK_EX | LOCK_NB) != 0) return 75;
    if (check) return 0;
    char *end;
    long remaining_ms = strtol(argv[3], &end, 10);
    if (*end || remaining_ms <= 0 || remaining_ms > INT_MAX) return 64;
    pid_t child = fork();
    if (child == -1) return 71;
    if (child == 0) {
        close(3);
        // Inherit the kernel lock in case the monitor itself terminates.
#if defined(__linux__)
        // Put the launcher and namespace init in a private session with no
        // controlling terminal. Bubblewrap must not create a second session.
        // It holds fd 4 via --sync-fd for the sandbox lifetime.
        if (setsid() == -1 || dup2(lock, 4) == -1) _exit(71);
        if (lock != 4) close(lock);
        execv("/usr/bin/bwrap", argv + 4);
#elif defined(__APPLE__)
        execv("/usr/bin/sandbox-exec", argv + 4);
#endif
        _exit(71);
    }
    struct pollfd supervisor = { .fd = 3, .events = POLLIN };
    struct timespec start, now;
    clock_gettime(GUARD_CLOCK, &start);
    int status = 0;
    for (;;) {
        pid_t result = waitpid(child, &status, WNOHANG);
        if (result == child) return WIFEXITED(status) ? WEXITSTATUS(status) : 70;
        if (result < 0 && errno != EINTR) return 70;
        int ready = poll(&supervisor, 1, 100);
        clock_gettime(GUARD_CLOCK, &now);
        long elapsed_ms = (now.tv_sec - start.tv_sec) * 1000 + (now.tv_nsec - start.tv_nsec) / 1000000;
        int expired = elapsed_ms >= remaining_ms;
        if (ready > 0 || (ready < 0 && errno != EINTR) || expired) {
            kill(child, SIGKILL);
#if defined(__linux__)
            // Killing only the launcher can leave the namespace init holding
            // the inherited lock. Kill its group before reaping the launcher,
            // while its PID cannot be reused. Before setsid there is no group
            // yet, but the direct signal already stops the child at startup.
            kill(-child, SIGKILL);
#endif
            while (waitpid(child, &status, 0) < 0 && errno == EINTR) {}
            return expired ? 124 : 70;
        }
    }
}
