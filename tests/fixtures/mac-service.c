#include <mach/mach.h>
#include <servers/bootstrap.h>
#include <stdio.h>
#include <string.h>

// serve NAME FILE: a macOS service that writes FILE whenever it gets a message.
// ask NAME: sends that service one message.
// find NAME...: prints 1 for each service that may be reached, 0 for each that may not.
typedef struct {
  mach_msg_header_t head;
  char rest[128];
} message;

int main(int count, char **args) {
  mach_port_t port;
  if (count < 3) return 2;
  if (!strcmp(args[1], "serve")) {
    if (bootstrap_check_in(bootstrap_port, args[2], &port)) return 1;
    puts("up");
    fflush(stdout);
    for (;;) {
      message got;
      if (mach_msg(&got.head, MACH_RCV_MSG | MACH_RCV_TIMEOUT, 0, sizeof got, port, 60000, 0)) return 0;
      FILE *file = fopen(args[3], "w");
      if (file) fclose(file);
      mach_msg_destroy(&got.head);
    }
  }
  if (!strcmp(args[1], "find")) {
    for (int i = 2; i < count; i++) printf("%d", bootstrap_look_up(bootstrap_port, args[i], &port) == 0);
    return 0;
  }
  if (bootstrap_look_up(bootstrap_port, args[2], &port)) return puts("refused"), 0;
  mach_msg_header_t ask = {MACH_MSGH_BITS(MACH_MSG_TYPE_COPY_SEND, 0), sizeof ask, port, 0, 0, 1};
  puts(mach_msg(&ask, MACH_SEND_MSG, sizeof ask, 0, 0, 0, 0) ? "failed" : "sent");
}
