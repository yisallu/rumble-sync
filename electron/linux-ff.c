/*
 * Long-running stdin helper for Linux evdev force-feedback.
 * The Electron main process talks to it over tab-separated lines.
 *
 * Commands:
 *   OPEN <path>
 *   SET <strong 0..1> <weak 0..1>
 *   STOP
 *   PING
 *   STATUS
 *   QUIT
 *
 * Events (unsolicited):
 *   EVENT<TAB>CHORD
 *   EVENT<TAB>DISCONNECT
 */
#include <errno.h>
#include <fcntl.h>
#include <linux/input.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <sys/ioctl.h>
#include <sys/select.h>
#include <sys/time.h>
#include <time.h>

static int fd = -1;
static char opened_path[256];
static char opened_name[256];
static int effect_id = -1;
static int playing = 0;
static int dpad_down_latched = 0;
static double dpad_down_armed_at = 0;

static void sanitize(char *text) {
  if (!text) return;
  for (char *cursor = text; *cursor; cursor += 1) {
    if (*cursor == '\t' || *cursor == '\n' || *cursor == '\r') *cursor = ' ';
  }
}

static double monotonic_seconds(void) {
  struct timespec now;
  clock_gettime(CLOCK_MONOTONIC, &now);
  return (double)now.tv_sec + (double)now.tv_nsec / 1000000000.0;
}

static int hat_down(void) {
  struct input_absinfo hat;
  memset(&hat, 0, sizeof(hat));
  if (ioctl(fd, EVIOCGABS(ABS_HAT0Y), &hat) < 0) return 0;
  return hat.value > 0;
}

static void close_device(void) {
  if (fd < 0) return;
  if (effect_id >= 0) {
    struct input_event play;
    memset(&play, 0, sizeof(play));
    play.type = EV_FF;
    play.code = (uint16_t)effect_id;
    play.value = 0;
    (void)write(fd, &play, sizeof(play));
    (void)ioctl(fd, EVIOCRMFF, effect_id);
  }
  close(fd);
  fd = -1;
  effect_id = -1;
  playing = 0;
  dpad_down_latched = 0;
  dpad_down_armed_at = 0;
  opened_path[0] = 0;
  opened_name[0] = 0;
}

static int write_event(uint16_t type, uint16_t code, int32_t value) {
  struct input_event ev;
  memset(&ev, 0, sizeof(ev));
  ev.type = type;
  ev.code = code;
  ev.value = value;
  return write(fd, &ev, sizeof(ev)) == (ssize_t)sizeof(ev) ? 0 : -1;
}

static int open_device(const char *path) {
  close_device();
  int next = open(path, O_RDWR | O_NONBLOCK | O_CLOEXEC);
  if (next < 0) return -1;
  fd = next;
  snprintf(opened_path, sizeof(opened_path), "%s", path);
  memset(opened_name, 0, sizeof(opened_name));
  (void)ioctl(fd, EVIOCGNAME(sizeof(opened_name) - 1), opened_name);
  sanitize(opened_name);
  (void)write_event(EV_FF, FF_GAIN, 0xFFFF);
  return 0;
}

static uint16_t to_magnitude(double value) {
  if (value < 0) value = 0;
  if (value > 1) value = 1;
  return (uint16_t)(value * 65535.0 + 0.5);
}

static int set_levels(double strong, double weak) {
  if (fd < 0) {
    errno = ENODEV;
    return -1;
  }

  uint16_t strong_mag = to_magnitude(strong);
  uint16_t weak_mag = to_magnitude(weak);
  if (strong_mag == 0 && weak_mag == 0) {
    if (playing && effect_id >= 0) {
      (void)write_event(EV_FF, (uint16_t)effect_id, 0);
      playing = 0;
    }
    return 0;
  }

  struct ff_effect effect;
  memset(&effect, 0, sizeof(effect));
  effect.type = FF_RUMBLE;
  effect.id = (int16_t)effect_id;
  effect.u.rumble.strong_magnitude = strong_mag;
  effect.u.rumble.weak_magnitude = weak_mag;
  /* Finite length + renderer heartbeat keeps ff-memless (xpadneo) alive. */
  effect.replay.length = 1000;
  effect.replay.delay = 0;

  if (ioctl(fd, EVIOCSFF, &effect) < 0) {
    if (effect_id >= 0) {
      (void)ioctl(fd, EVIOCRMFF, effect_id);
      effect_id = -1;
      playing = 0;
      effect.id = -1;
      if (ioctl(fd, EVIOCSFF, &effect) < 0) return -1;
    } else {
      return -1;
    }
  }

  effect_id = effect.id;
  if (!playing) {
    if (write_event(EV_FF, (uint16_t)effect_id, 1) < 0) return -1;
    playing = 1;
  }
  return 0;
}

static int key_down(const unsigned char *bits, unsigned int code) {
  return (bits[code / 8] >> (code % 8)) & 1;
}

static void poll_keys(void) {
  unsigned char bits[96];
  if (fd < 0) return;
  memset(bits, 0, sizeof(bits));
  if (ioctl(fd, EVIOCGKEY(sizeof(bits)), bits) < 0) {
    if (errno == ENODEV || errno == ENOENT) {
      printf("EVENT\tDISCONNECT\n");
      fflush(stdout);
      close_device();
    }
    return;
  }
  int pressed = key_down(bits, BTN_DPAD_DOWN) || hat_down();
  if (pressed && !dpad_down_latched) {
    dpad_down_latched = 1;
    double now = monotonic_seconds();
    if (dpad_down_armed_at > 0 && now - dpad_down_armed_at <= 0.32) {
      dpad_down_armed_at = 0;
      printf("EVENT\tCHORD\n");
      fflush(stdout);
    } else {
      dpad_down_armed_at = now;
    }
  } else if (!pressed) {
    dpad_down_latched = 0;
  }
}

static void reply_err(const char *cmd) {
  printf("ERR\t%s\t%s\n", cmd, strerror(errno));
  fflush(stdout);
}

static int pulse(const char *path) {
  if (open_device(path) < 0) {
    perror("open");
    return 1;
  }
  if (set_levels(0.75, 0.5) < 0) {
    perror("set");
    close_device();
    return 1;
  }
  usleep(400 * 1000);
  (void)set_levels(0, 0);
  close_device();
  return 0;
}

int main(int argc, char **argv) {
  setvbuf(stdin, NULL, _IOLBF, 0);
  setvbuf(stdout, NULL, _IOLBF, 0);
  setvbuf(stderr, NULL, _IOLBF, 0);

  if (argc >= 2 && strcmp(argv[1], "--pulse") == 0) {
    if (argc < 3) {
      fprintf(stderr, "usage: linux-ff --pulse /dev/input/eventN\n");
      return 2;
    }
    return pulse(argv[2]);
  }

  char line[512];
  for (;;) {
    fd_set read_fds;
    FD_ZERO(&read_fds);
    FD_SET(STDIN_FILENO, &read_fds);
    struct timeval timeout;
    timeout.tv_sec = 0;
    timeout.tv_usec = 25000;
    int ready = select(STDIN_FILENO + 1, &read_fds, NULL, NULL, &timeout);
    if (ready < 0) {
      if (errno == EINTR) continue;
      break;
    }
    poll_keys();
    if (ready == 0) continue;
    if (!fgets(line, sizeof(line), stdin)) break;

    size_t length = strlen(line);
    while (length && (line[length - 1] == '\n' || line[length - 1] == '\r')) {
      line[--length] = 0;
    }
    if (!length) continue;

    if (strcmp(line, "QUIT") == 0) break;
    if (strcmp(line, "PING") == 0) {
      printf("OK\tPING\n");
      fflush(stdout);
      continue;
    }
    if (strcmp(line, "STOP") == 0) {
      if (set_levels(0, 0) < 0) reply_err("STOP");
      continue;
    }
    if (strcmp(line, "STATUS") == 0) {
      if (fd >= 0) {
        printf("OK\tSTATUS\t1\t%s\t%s\n", opened_path, opened_name);
      } else {
        printf("OK\tSTATUS\t0\n");
      }
      fflush(stdout);
      continue;
    }
    if (strncmp(line, "OPEN ", 5) == 0) {
      const char *path = line + 5;
      while (*path == ' ') path += 1;
      if (open_device(path) < 0) reply_err("OPEN");
      else {
        printf("OK\tOPEN\t%s\t%s\n", opened_path, opened_name);
        fflush(stdout);
      }
      continue;
    }
    if (strncmp(line, "SET ", 4) == 0) {
      double strong = 0;
      double weak = 0;
      if (sscanf(line + 4, "%lf %lf", &strong, &weak) < 2) {
        errno = EINVAL;
        reply_err("SET");
        continue;
      }
      if (set_levels(strong, weak) < 0) {
        reply_err("SET");
        if (errno == ENODEV) {
          printf("EVENT\tDISCONNECT\n");
          fflush(stdout);
          close_device();
        }
      }
      continue;
    }
  }

  close_device();
  return 0;
}
