/*
 * Post for Pebble: your inbox on the wrist, like Gmail on a Wear OS watch.
 *
 *   Inbox     newest first: sender, subject, preview, time; unread in bold with an orange dot, stars and
 *             attachments marked. SELECT reads an email; hold SELECT for its actions; "Load more" at the end.
 *   Email     sender, time, subject, who it went to, and the text. SELECT: Reply, Reply all, React, Archive,
 *             Delete, Star or Unstar, Mark unread or read.
 *   Reply     a quick reply (set in Settings) or, on watches with a microphone, by voice. A short countdown lets
 *             BACK cancel before it goes.
 *   React     six hand-drawn emoji; the reaction shows in Gmail as a reaction, elsewhere as an emoji reply.
 *
 * The phone (src/pkjs/index.js) does the work over JMAP with a Mailflare device key, so every change happens on
 * the server and shows in Post everywhere. The inbox stays on the watch to open without the phone, and changes
 * made while the phone is away are sent when it's back.
 *
 * Copyright (C) 2026 supchris86.
 */
#include <pebble.h>

#if defined(PBL_PLATFORM_APLITE)
// The original Pebble and Pebble Steel have 24 KB for the whole app: a shorter inbox and email text.
#define MAX_ROWS 12
#define BODY_LEN 1150
#define PREV_LEN 33
#define MAX_REPLIES 8
#define REPLY_LEN 41
#define MAX_QUEUE 4
#define QTEXT_LEN 90
#else
#define MAX_ROWS 60
#define BODY_LEN 6200
#define PREV_LEN 65
#define MAX_REPLIES 10
#define REPLY_LEN 61
#define MAX_QUEUE 8
#define QTEXT_LEN 120
#endif
#define KEEP_ROWS (MAX_ROWS < 20 ? MAX_ROWS : 20)
#define KEY_LEN 8

#if PBL_DISPLAY_HEIGHT > 180
#define BIG 1
#define F_NAME FONT_KEY_GOTHIC_24_BOLD
#define F_TEXT FONT_KEY_GOTHIC_24
#define F_SUB FONT_KEY_GOTHIC_18
#define F_SUBB FONT_KEY_GOTHIC_18_BOLD
#else
#define F_NAME FONT_KEY_GOTHIC_18_BOLD
#define F_TEXT FONT_KEY_GOTHIC_18
#define F_SUB FONT_KEY_GOTHIC_14
#define F_SUBB FONT_KEY_GOTHIC_14_BOLD
#endif
#ifndef BIG
#define BIG 0
#endif

typedef struct { char key[KEY_LEN]; uint8_t flags; uint32_t time; char from[25]; char subject[49]; char preview[PREV_LEN]; } Row;
typedef struct { uint8_t cmd, arg; char key[KEY_LEN]; char text[QTEXT_LEN]; } Op;

// Row flags, as the phone sends them.
#define R_UNREAD 1
#define R_STAR 2
#define R_ATTACH 4
#define R_ANSWERED 8
#define M_MANY 16

enum { CMD_SYNC = 1, CMD_OPEN, CMD_ARCHIVE, CMD_DELETE, CMD_STAR, CMD_READ, CMD_REPLY, CMD_REACT, CMD_MORE, CMD_REPLIES };
enum { K_HEAD = 1, K_ROWS, K_END, K_BODY, K_MSG, K_REPLIES, K_DONE };
enum { ST_OK = 0, ST_SIGNED_OUT, ST_OFFLINE, ST_INFO, ST_ERROR };

static Row s_rows[MAX_ROWS];
static int s_nrows, s_in_rows;
static bool s_more, s_loading_more;
static int s_unread;
static char s_who[41];
static char s_status[90] = "Connecting...";
static int s_status_code = ST_INFO;
static char s_replies[MAX_REPLIES][REPLY_LEN];
static int s_nreplies;
static Op s_queue[MAX_QUEUE];
static int s_nqueue;

static GColor accent(void) { return PBL_IF_COLOR_ELSE(GColorOrange, GColorBlack); }
static GColor muted(void) { return PBL_IF_COLOR_ELSE(GColorDarkGray, GColorBlack); }

// ---------------------------------------------------------------------------------------------------------------
// Kept on the watch (persist values hold 256 bytes, so the rows go in pieces)
// ---------------------------------------------------------------------------------------------------------------

#define P_VERSION 2
#define P_HEAD 1
#define P_QUEUE 2
#define P_WHO 3
#define P_REPLIES 4
#define P_DATA 10
#define PCHUNK 240

static void save_rows(void) {
  int n = s_nrows < KEEP_ROWS ? s_nrows : KEEP_ROWS;
  uint8_t head[4] = { P_VERSION, n, s_more ? 1 : 0, s_unread > 255 ? 255 : s_unread };
  persist_write_data(P_HEAD, head, sizeof(head));
  const uint8_t *p = (const uint8_t *)s_rows;
  int len = n * sizeof(Row), k = P_DATA;
  for (int off = 0; off < len; off += PCHUNK) persist_write_data(k++, p + off, len - off < PCHUNK ? len - off : PCHUNK);
  persist_write_string(P_WHO, s_who);
}
static void save_queue(void) {
  if (!s_nqueue) { persist_delete(P_QUEUE); return; }
  // Only the newest few fit one persist value; older ones are already on their way.
  int n = (int)(256 / sizeof(Op)); if (n > s_nqueue) n = s_nqueue;
  persist_write_data(P_QUEUE, &s_queue[s_nqueue - n], n * sizeof(Op));
}
static void save_replies(void) {
  char buf[256]; int at = 0;
  for (int i = 0; i < s_nreplies && at < 250; i++) {
    int l = strlen(s_replies[i]);
    if (at + l + 1 >= 255) break;
    memcpy(buf + at, s_replies[i], l); at += l; buf[at++] = 0x1f;
  }
  buf[at] = 0;
  persist_write_string(P_REPLIES, buf);
}
static void split_replies(const char *src) {
  s_nreplies = 0;
  while (*src && s_nreplies < MAX_REPLIES) {
    const char *e = strchr(src, 0x1f); int l = e ? e - src : (int)strlen(src);
    if (l > REPLY_LEN - 1) l = REPLY_LEN - 1;
    if (l) { memcpy(s_replies[s_nreplies], src, l); s_replies[s_nreplies][l] = 0; s_nreplies++; }
    if (!e) break;
    src = e + 1;
  }
}
static void load_all(void) {
  uint8_t head[4];
  if (persist_read_data(P_HEAD, head, sizeof(head)) == sizeof(head) && head[0] == P_VERSION) {
    s_nrows = head[1] <= MAX_ROWS ? head[1] : 0; s_more = head[2]; s_unread = head[3];
    uint8_t *p = (uint8_t *)s_rows;
    int len = s_nrows * sizeof(Row), k = P_DATA;
    for (int off = 0; off < len; off += PCHUNK) persist_read_data(k++, p + off, len - off < PCHUNK ? len - off : PCHUNK);
  }
  persist_read_string(P_WHO, s_who, sizeof(s_who));
  if (persist_exists(P_QUEUE)) {
    int n = persist_get_size(P_QUEUE) / sizeof(Op);
    if (n > MAX_QUEUE) n = MAX_QUEUE;
    persist_read_data(P_QUEUE, s_queue, n * sizeof(Op));
    s_nqueue = n;
  }
  char buf[256] = "Thanks!\x1fSounds good.\x1fGot it, thanks.\x1fI'll take a look.\x1fOn my way.\x1f" "Can't talk now.\x1fYes\x1fNo";
  if (persist_exists(P_REPLIES)) persist_read_string(P_REPLIES, buf, sizeof(buf));
  split_replies(buf);
}

// ---------------------------------------------------------------------------------------------------------------
// Drawing: every icon is drawn here, on a 24-unit grid
// ---------------------------------------------------------------------------------------------------------------

static GPoint P(GRect r, int x, int y) { return GPoint(r.origin.x + x * r.size.w / 24, r.origin.y + y * r.size.h / 24); }
static void L(GContext *ctx, GRect r, int x0, int y0, int x1, int y1) { graphics_draw_line(ctx, P(r, x0, y0), P(r, x1, y1)); }
static int U(GRect r, int n) { return n * r.size.w / 24; }

static void fill_path(GContext *ctx, GRect r, const int *xy, int n, GColor fill, GColor line) {
  GPoint pts[12];
  for (int i = 0; i < n && i < 12; i++) pts[i] = P(r, xy[2 * i], xy[2 * i + 1]);
  GPathInfo info = { .num_points = n, .points = pts };
  GPath *path = gpath_create(&info);
  if (!gcolor_equal(fill, GColorClear)) { graphics_context_set_fill_color(ctx, fill); gpath_draw_filled(ctx, path); }
  graphics_context_set_stroke_color(ctx, line); gpath_draw_outline(ctx, path);
  gpath_destroy(path);
}

static void draw_star(GContext *ctx, GRect r, bool filled, GColor c) {
  static const int xy[] = { 12,1, 15,9, 23,9, 17,14, 19,22, 12,17, 5,22, 7,14, 1,9, 9,9 };
  fill_path(ctx, r, xy, 10, filled ? PBL_IF_COLOR_ELSE(GColorChromeYellow, c) : GColorClear, c);
}
static void draw_clip(GContext *ctx, GRect r, GColor c) {
  graphics_context_set_stroke_color(ctx, c);
  graphics_context_set_stroke_width(ctx, 1);
  L(ctx, r, 9, 20, 9, 6); L(ctx, r, 15, 20, 15, 4); L(ctx, r, 9, 6, 12, 3); L(ctx, r, 12, 3, 15, 4);
  L(ctx, r, 9, 20, 12, 23); L(ctx, r, 12, 23, 15, 20); L(ctx, r, 12, 8, 12, 18);
}
static void draw_envelope(GContext *ctx, GRect r, GColor c, GColor fill) {
  GRect b = GRect(P(r, 1, 5).x, P(r, 1, 5).y, U(r, 22), U(r, 15));
  graphics_context_set_fill_color(ctx, fill); graphics_fill_rect(ctx, b, U(r, 2), GCornersAll);
  graphics_context_set_stroke_color(ctx, c); graphics_context_set_stroke_width(ctx, 2);
  graphics_draw_round_rect(ctx, b, U(r, 2));
  L(ctx, r, 2, 6, 12, 14); L(ctx, r, 12, 14, 22, 6);
  graphics_context_set_stroke_width(ctx, 1);
}

// The six reactions, hand drawn: thumbs up, heart, laughing, surprised, sad, party.
static void face(GContext *ctx, GRect r) {
  graphics_context_set_fill_color(ctx, PBL_IF_COLOR_ELSE(GColorChromeYellow, GColorWhite));
  graphics_fill_circle(ctx, P(r, 12, 12), U(r, 11));
  graphics_context_set_stroke_color(ctx, PBL_IF_COLOR_ELSE(GColorWindsorTan, GColorBlack));
  graphics_context_set_stroke_width(ctx, 2);
  graphics_draw_circle(ctx, P(r, 12, 12), U(r, 11));
}
static void tear(GContext *ctx, GRect r, int x, int y) {
  static const int xy[] = { 0,0, 2,4, 1,6, -1,6, -2,4 };
  int pts[10]; for (int i = 0; i < 5; i++) { pts[2 * i] = x + xy[2 * i]; pts[2 * i + 1] = y + xy[2 * i + 1]; }
  fill_path(ctx, r, pts, 5, PBL_IF_COLOR_ELSE(GColorPictonBlue, GColorWhite), PBL_IF_COLOR_ELSE(GColorBlue, GColorBlack));
}
static void draw_emoji(GContext *ctx, GRect r, int which) {
  GColor ink = PBL_IF_COLOR_ELSE(GColorWindsorTan, GColorBlack);
  switch (which) {
    case 0: {   // thumbs up
      static const int thumb[] = { 8,11, 12,3, 15,4, 14,10, 21,10, 22,13, 20,21, 8,21 };
      fill_path(ctx, r, thumb, 8, PBL_IF_COLOR_ELSE(GColorChromeYellow, GColorWhite), ink);
      static const int cuff[] = { 2,10, 7,10, 7,22, 2,22 };
      fill_path(ctx, r, cuff, 4, PBL_IF_COLOR_ELSE(GColorBlueMoon, GColorBlack), PBL_IF_COLOR_ELSE(GColorDukeBlue, GColorBlack));
      graphics_context_set_stroke_color(ctx, ink);
      L(ctx, r, 15, 15, 21, 15); L(ctx, r, 15, 18, 20, 18);
      break;
    }
    case 1: {   // heart
      GColor red = PBL_IF_COLOR_ELSE(GColorRed, GColorBlack);
      graphics_context_set_fill_color(ctx, red);
      graphics_fill_circle(ctx, P(r, 8, 9), U(r, 6));
      graphics_fill_circle(ctx, P(r, 16, 9), U(r, 6));
      static const int tip[] = { 2,10, 22,10, 12,22 };
      fill_path(ctx, r, tip, 3, red, red);
      break;
    }
    case 2:     // laughing, with tears of joy
      face(ctx, r);
      graphics_context_set_stroke_color(ctx, ink); graphics_context_set_stroke_width(ctx, 2);
      L(ctx, r, 6, 10, 8, 8); L(ctx, r, 8, 8, 10, 10); L(ctx, r, 14, 10, 16, 8); L(ctx, r, 16, 8, 18, 10);
      { static const int mouth[] = { 6,14, 18,14, 12,20 };
        fill_path(ctx, r, mouth, 3, PBL_IF_COLOR_ELSE(GColorBulgarianRose, GColorBlack), ink); }
      graphics_context_set_stroke_width(ctx, 1);
      tear(ctx, r, 3, 11); tear(ctx, r, 21, 11);
      break;
    case 3:     // surprised
      face(ctx, r);
      graphics_context_set_fill_color(ctx, ink);
      graphics_fill_circle(ctx, P(r, 8, 9), U(r, 2)); graphics_fill_circle(ctx, P(r, 16, 9), U(r, 2));
      graphics_context_set_stroke_color(ctx, ink); graphics_context_set_stroke_width(ctx, 2);
      graphics_draw_circle(ctx, P(r, 12, 17), U(r, 3));
      graphics_context_set_stroke_width(ctx, 1);
      break;
    case 4:     // sad, one tear
      face(ctx, r);
      graphics_context_set_fill_color(ctx, ink);
      graphics_fill_circle(ctx, P(r, 8, 10), U(r, 1) + 1); graphics_fill_circle(ctx, P(r, 16, 10), U(r, 1) + 1);
      graphics_context_set_stroke_color(ctx, ink); graphics_context_set_stroke_width(ctx, 2);
      L(ctx, r, 7, 19, 9, 16); L(ctx, r, 9, 16, 15, 16); L(ctx, r, 15, 16, 17, 19);
      L(ctx, r, 5, 7, 9, 6); L(ctx, r, 15, 6, 19, 7);
      graphics_context_set_stroke_width(ctx, 1);
      tear(ctx, r, 17, 12);
      break;
    default: {  // party popper and confetti
      static const int cone[] = { 2,22, 7,9, 15,17 };
      fill_path(ctx, r, cone, 3, PBL_IF_COLOR_ELSE(GColorChromeYellow, GColorWhite), ink);
      graphics_context_set_stroke_color(ctx, ink);
      L(ctx, r, 5, 15, 9, 19); L(ctx, r, 6, 12, 12, 18);
      graphics_context_set_fill_color(ctx, PBL_IF_COLOR_ELSE(GColorMagenta, GColorBlack)); graphics_fill_circle(ctx, P(r, 16, 5), 2);
      graphics_context_set_fill_color(ctx, PBL_IF_COLOR_ELSE(GColorBlueMoon, GColorBlack)); graphics_fill_circle(ctx, P(r, 21, 10), 2);
      graphics_context_set_fill_color(ctx, PBL_IF_COLOR_ELSE(GColorIslamicGreen, GColorBlack)); graphics_fill_circle(ctx, P(r, 11, 3), 2);
      graphics_context_set_fill_color(ctx, PBL_IF_COLOR_ELSE(GColorRed, GColorBlack)); graphics_fill_circle(ctx, P(r, 20, 17), 2);
      graphics_context_set_stroke_color(ctx, PBL_IF_COLOR_ELSE(GColorOrange, GColorBlack)); graphics_context_set_stroke_width(ctx, 2);
      L(ctx, r, 15, 9, 19, 6); L(ctx, r, 16, 13, 22, 13);
      graphics_context_set_stroke_width(ctx, 1);
      break;
    }
  }
}
static const char *const EMOJI_NAMES[] = { "Thumbs up", "Love", "Haha", "Wow", "Sad", "Hooray" };

static void draw_check(GContext *ctx, GRect r, GColor c) {
  graphics_context_set_stroke_color(ctx, c); graphics_context_set_stroke_width(ctx, PBL_IF_COLOR_ELSE(5, 3));
  L(ctx, r, 4, 13, 10, 19); L(ctx, r, 10, 19, 21, 6);
  graphics_context_set_stroke_width(ctx, 1);
}
static void draw_cross(GContext *ctx, GRect r, GColor c) {
  graphics_context_set_stroke_color(ctx, c); graphics_context_set_stroke_width(ctx, PBL_IF_COLOR_ELSE(5, 3));
  L(ctx, r, 5, 5, 19, 19); L(ctx, r, 19, 5, 5, 19);
  graphics_context_set_stroke_width(ctx, 1);
}
static void draw_clock(GContext *ctx, GRect r, GColor c) {
  graphics_context_set_stroke_color(ctx, c); graphics_context_set_stroke_width(ctx, 3);
  graphics_draw_circle(ctx, P(r, 12, 12), U(r, 10));
  L(ctx, r, 12, 12, 12, 6); L(ctx, r, 12, 12, 16, 15);
  graphics_context_set_stroke_width(ctx, 1);
}

// "2:14 PM" today, "Yesterday", a weekday this week, else "Dec 3".
static void when_text(uint32_t t, char *buf, int n) {
  if (!t) { buf[0] = 0; return; }
  time_t now = time(NULL), when = t;
  struct tm *tm = localtime(&now);
  time_t midnight = now - (tm->tm_hour * 3600 + tm->tm_min * 60 + tm->tm_sec);
  struct tm w = *localtime(&when);
  if (when >= midnight) strftime(buf, n, clock_is_24h_style() ? "%H:%M" : "%I:%M %p", &w);
  else if (when >= midnight - 86400) snprintf(buf, n, "Yesterday");
  else if (when >= midnight - 6 * 86400) strftime(buf, n, "%a", &w);
  else strftime(buf, n, "%b %d", &w);
  // "02:14 PM" -> "2:14 PM", "Dec 03" -> "Dec 3"
  if (buf[0] == '0' && buf[1] != ':') memmove(buf, buf + 1, strlen(buf));
  for (char *z = buf; *z && z[1]; z++) if (z[0] == ' ' && z[1] == '0') { memmove(z + 1, z + 2, strlen(z + 1)); break; }
}

// ---------------------------------------------------------------------------------------------------------------
// Talking to the phone
// ---------------------------------------------------------------------------------------------------------------

static bool s_phone_up = true;

#ifdef POST_DEMO
static void demo_command(uint8_t cmd, const char *key, int arg, const char *text);
#endif

static bool send_cmd(uint8_t cmd, const char *key, int arg, const char *text) {
#ifdef POST_DEMO
  demo_command(cmd, key, arg, text);
  return true;
#endif
  DictionaryIterator *it;
  if (app_message_outbox_begin(&it) != APP_MSG_OK) return false;
  dict_write_uint8(it, MESSAGE_KEY_CMD, cmd);
  if (key) dict_write_cstring(it, MESSAGE_KEY_KEY, key);
  dict_write_int32(it, MESSAGE_KEY_ARG, arg);
  if (text) dict_write_cstring(it, MESSAGE_KEY_TEXT, text);
  return app_message_outbox_send() == APP_MSG_OK;
}

static void enqueue(uint8_t cmd, const char *key, int arg, const char *text) {
  if (s_nqueue == MAX_QUEUE) { memmove(s_queue, s_queue + 1, sizeof(Op) * (MAX_QUEUE - 1)); s_nqueue--; }
  Op *o = &s_queue[s_nqueue++];
  memset(o, 0, sizeof(*o));
  o->cmd = cmd; o->arg = arg;
  strncpy(o->key, key, KEY_LEN - 1);
  if (text) strncpy(o->text, text, QTEXT_LEN - 1);
  save_queue();
}

static void flush_queue(void) {
  if (!s_nqueue || !s_phone_up) return;
  Op *o = &s_queue[0];
  if (send_cmd(o->cmd, o->key, o->arg, o->text[0] ? o->text : NULL)) {
    memmove(s_queue, s_queue + 1, sizeof(Op) * (s_nqueue - 1));
    s_nqueue--;
    save_queue();
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Inbox
// ---------------------------------------------------------------------------------------------------------------

static Window *s_inbox_window;
static MenuLayer *s_menu;
static int find_row(const char *key) {
  for (int i = 0; i < s_nrows; i++) if (!strncmp(s_rows[i].key, key, KEY_LEN)) return i;
  return -1;
}

static int extra_rows(void) { return (s_more || s_loading_more) ? 1 : 0; }

static uint16_t num_rows(MenuLayer *m, uint16_t section, void *ctx) {
  if (!s_nrows) return 1;
  return s_nrows + extra_rows();
}
static int16_t header_height(MenuLayer *m, uint16_t section, void *ctx) { return PBL_IF_ROUND_ELSE(36, BIG ? 34 : 26); }
static void draw_header(GContext *ctx, const Layer *cell, uint16_t section, void *data) {
  GRect b = layer_get_bounds(cell);
  graphics_context_set_fill_color(ctx, accent());
  graphics_fill_rect(ctx, b, 0, GCornerNone);
  graphics_context_set_text_color(ctx, GColorWhite);
  char buf[40];
  if (s_status_code == ST_OFFLINE || s_status_code == ST_ERROR) snprintf(buf, sizeof(buf), "Inbox \xc2\xb7 offline");
  else if (s_status_code == ST_INFO && s_status[0] && !s_nrows) snprintf(buf, sizeof(buf), "Inbox");
  else if (s_unread) snprintf(buf, sizeof(buf), "Inbox \xc2\xb7 %d unread", s_unread);
  else snprintf(buf, sizeof(buf), "Inbox");
  GRect t = GRect(PBL_IF_ROUND_ELSE(0, BIG ? 34 : 27), PBL_IF_ROUND_ELSE(10, -2), b.size.w - PBL_IF_ROUND_ELSE(0, 38), b.size.h);
  graphics_draw_text(ctx, buf, fonts_get_system_font(BIG ? FONT_KEY_GOTHIC_24_BOLD : FONT_KEY_GOTHIC_18_BOLD), t,
                     GTextOverflowModeTrailingEllipsis, PBL_IF_ROUND_ELSE(GTextAlignmentCenter, GTextAlignmentLeft), NULL);
#ifndef PBL_ROUND
  int s = BIG ? 22 : 18;
  draw_envelope(ctx, GRect(4, (b.size.h - s) / 2, s, s), GColorWhite, accent());
#endif
}

static int16_t cell_height(MenuLayer *m, MenuIndex *idx, void *ctx) {
  if (!s_nrows) return PBL_IF_ROUND_ELSE(120, BIG ? 140 : 110);
  if (idx->row >= s_nrows) return BIG ? 44 : 36;
#if defined(PBL_PLATFORM_APLITE)
  return 62;
#else
  return PBL_IF_ROUND_ELSE(menu_layer_is_index_selected(m, idx) ? 86 : 62, BIG ? 98 : 80);
#endif
}

static void draw_cell(GContext *ctx, const Layer *cell, MenuIndex *idx, void *data) {
  GRect b = layer_get_bounds(cell);
  bool hi = menu_cell_layer_is_highlighted(cell);
  GColor fg = hi ? GColorWhite : GColorBlack;
  GColor sub = hi ? GColorWhite : muted();
  graphics_context_set_text_color(ctx, fg);
  int inset = PBL_IF_ROUND_ELSE(b.size.w / 9, 0);

  if (!s_nrows) {   // signed out, loading, or inbox zero
    const char *msg = s_status_code == ST_OK ? "You're all caught up." : s_status;
    int s = BIG ? 40 : 32;
    draw_envelope(ctx, GRect((b.size.w - s) / 2, 6, s, s), hi ? GColorWhite : accent(), hi ? accent() : GColorWhite);
    graphics_draw_text(ctx, s_status_code == ST_OK ? "Inbox zero" : "Post", fonts_get_system_font(F_NAME),
                       GRect(6 + inset, s + 6, b.size.w - 12 - 2 * inset, 30), GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);
    graphics_context_set_text_color(ctx, sub);
    graphics_draw_text(ctx, msg, fonts_get_system_font(F_SUB), GRect(6 + inset, s + (BIG ? 34 : 28), b.size.w - 12 - 2 * inset, b.size.h - s - 30),
                       GTextOverflowModeWordWrap, GTextAlignmentCenter, NULL);
    return;
  }
  if (idx->row >= s_nrows) {
    graphics_context_set_text_color(ctx, hi ? GColorWhite : accent());
    graphics_draw_text(ctx, s_loading_more ? "Loading..." : "Load more", fonts_get_system_font(F_NAME),
                       GRect(0, BIG ? 6 : 4, b.size.w, 30), GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);
    return;
  }
  Row *r = &s_rows[idx->row];
  bool unread = r->flags & R_UNREAD;
  int left = 6 + inset, right = b.size.w - 4 - inset;
  // Unread: an orange dot at the left edge, and the sender and subject in bold.
  if (unread) {
    graphics_context_set_fill_color(ctx, hi ? GColorWhite : accent());
    graphics_fill_circle(ctx, GPoint(left + 2, BIG ? 17 : 13), 3);
    left += 9;
  }
  char when[12]; when_text(r->time, when, sizeof(when));
  GFont tf = fonts_get_system_font(unread ? F_SUBB : F_SUB);
  GSize ws = graphics_text_layout_get_content_size(when, tf, GRect(0, 0, 100, 30), GTextOverflowModeFill, GTextAlignmentRight);
  ws.w += 4;
  graphics_context_set_text_color(ctx, unread ? (hi ? GColorWhite : accent()) : sub);
  graphics_draw_text(ctx, when, tf, GRect(right - ws.w, BIG ? 4 : 2, ws.w + 2, 30),
                     GTextOverflowModeFill, GTextAlignmentRight, NULL);
  int name_w = right - left - ws.w - 6;
  int icons = 0;
  if (r->flags & R_STAR) icons += 14;
  if (r->flags & R_ATTACH) icons += 12;
  graphics_context_set_text_color(ctx, fg);
  graphics_draw_text(ctx, r->from, fonts_get_system_font(unread ? F_NAME : F_TEXT), GRect(left, -3, name_w, BIG ? 30 : 22),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
  int y2 = BIG ? 25 : 18;
  graphics_draw_text(ctx, r->subject, fonts_get_system_font(unread ? F_SUBB : F_SUB), GRect(left, y2, right - left - icons, BIG ? 24 : 18),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
  int ix = right - 12;
  if (r->flags & R_STAR) { draw_star(ctx, GRect(ix, y2 + (BIG ? 6 : 4), 12, 12), true, hi ? GColorWhite : PBL_IF_COLOR_ELSE(GColorWindsorTan, GColorBlack)); ix -= 13; }
  if (r->flags & R_ATTACH) draw_clip(ctx, GRect(ix, y2 + (BIG ? 6 : 4), 12, 12), sub);
#if !defined(PBL_PLATFORM_APLITE)
  graphics_context_set_text_color(ctx, sub);
  graphics_draw_text(ctx, r->preview, fonts_get_system_font(F_SUB), GRect(left, y2 + (BIG ? 21 : 16), right - left, b.size.h - y2 - (BIG ? 22 : 17)),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
#else
  graphics_context_set_text_color(ctx, sub);
  graphics_draw_text(ctx, r->preview, fonts_get_system_font(F_SUB), GRect(left, y2 + 16, right - left, 18),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
#endif
}

static void reload_inbox(void) { if (s_menu) menu_layer_reload_data(s_menu); }

// ---------------------------------------------------------------------------------------------------------------
// Result window: a big check (done), clock (waiting for the phone) or cross (failed)
// ---------------------------------------------------------------------------------------------------------------

static Window *s_result_window;
static Layer *s_result_layer;
static char s_result_text[64];
static int s_result_kind;        // 0 done, 1 waiting, 2 failed, 3 working
static AppTimer *s_result_timer;
static bool s_result_pops_message;
static Window *s_msg_window;

static void result_close(void *data) {
  s_result_timer = NULL;
  if (s_result_window && window_stack_contains_window(s_result_window)) window_stack_remove(s_result_window, true);
  if (s_result_pops_message && s_msg_window && window_stack_contains_window(s_msg_window)) window_stack_remove(s_msg_window, false);
  s_result_pops_message = false;
}
static void result_update(Layer *layer, GContext *ctx) {
  GRect b = layer_get_bounds(layer);
  GColor bg = s_result_kind == 2 ? PBL_IF_COLOR_ELSE(GColorDarkCandyAppleRed, GColorBlack) : s_result_kind == 1 ? PBL_IF_COLOR_ELSE(GColorDarkGray, GColorBlack) : accent();
  graphics_context_set_fill_color(ctx, bg);
  graphics_fill_rect(ctx, b, 0, GCornerNone);
  int s = b.size.w / 3;
  GRect ir = GRect((b.size.w - s) / 2, b.size.h / 2 - s + 4, s, s);
  if (s_result_kind == 0) draw_check(ctx, ir, GColorWhite);
  else if (s_result_kind == 2) draw_cross(ctx, ir, GColorWhite);
  else if (s_result_kind == 1) draw_clock(ctx, ir, GColorWhite);
  else draw_envelope(ctx, ir, GColorWhite, bg);
  graphics_context_set_text_color(ctx, GColorWhite);
  graphics_draw_text(ctx, s_result_text, fonts_get_system_font(BIG ? FONT_KEY_GOTHIC_28_BOLD : FONT_KEY_GOTHIC_24_BOLD),
                     GRect(8 + PBL_IF_ROUND_ELSE(14, 0), b.size.h / 2 + 10, b.size.w - 16 - PBL_IF_ROUND_ELSE(28, 0), b.size.h / 2 - 10),
                     GTextOverflowModeWordWrap, GTextAlignmentCenter, NULL);
}
static void result_load(Window *w) {
  Layer *root = window_get_root_layer(w);
  s_result_layer = layer_create(layer_get_bounds(root));
  layer_set_update_proc(s_result_layer, result_update);
  layer_add_child(root, s_result_layer);
}
static void result_unload(Window *w) { layer_destroy(s_result_layer); s_result_layer = NULL; }

// kind 3 ("working") stays until the phone answers; the others close themselves.
static void show_result(int kind, const char *text, bool pops_message) {
  s_result_kind = kind;
  strncpy(s_result_text, text, sizeof(s_result_text) - 1);
  s_result_pops_message = s_result_pops_message || pops_message;
  if (!s_result_window) {
    s_result_window = window_create();
    window_set_window_handlers(s_result_window, (WindowHandlers) { .load = result_load, .unload = result_unload });
  }
  if (!window_stack_contains_window(s_result_window)) window_stack_push(s_result_window, true);
  else if (s_result_layer) layer_mark_dirty(s_result_layer);
  if (s_result_timer) { app_timer_cancel(s_result_timer); s_result_timer = NULL; }
  if (kind != 3) s_result_timer = app_timer_register(kind == 2 ? 2500 : 1300, result_close, NULL);
  else s_result_timer = app_timer_register(15000, result_close, NULL);   // the phone never answered
  if (kind == 0) vibes_short_pulse();
}

// ---------------------------------------------------------------------------------------------------------------
// Doing things to an email
// ---------------------------------------------------------------------------------------------------------------

static char s_msg_key[KEY_LEN];
static Layer *s_msg_head;          // (the open message's header; defined with the message window below)
static uint8_t s_msg_flags;

static void act(uint8_t cmd, const char *key, int arg, const char *text, const char *done_text, bool pops) {
  int i = find_row(key);
  // The watch changes at once, as in Gmail; the phone makes the same change on the server.
  if (i >= 0) {
    Row *r = &s_rows[i];
    if (cmd == CMD_ARCHIVE || cmd == CMD_DELETE) {
      if (r->flags & R_UNREAD && s_unread > 0) s_unread--;
      memmove(&s_rows[i], &s_rows[i + 1], sizeof(Row) * (s_nrows - i - 1));
      s_nrows--;
    } else if (cmd == CMD_STAR) { r->flags = arg ? (r->flags | R_STAR) : (r->flags & ~R_STAR); }
    else if (cmd == CMD_READ) {
      bool was = r->flags & R_UNREAD;
      r->flags = arg ? (r->flags & ~R_UNREAD) : (r->flags | R_UNREAD);
      if (was && arg && s_unread > 0) s_unread--;
      if (!was && !arg) s_unread++;
    } else if (cmd == CMD_REPLY || cmd == CMD_REACT) r->flags |= R_ANSWERED;
    save_rows();
    reload_inbox();
  }
  // The open message keeps its own flags: star it there and its actions offer Unstar (and its header shows the star).
  if (cmd == CMD_STAR && strncmp(key, s_msg_key, KEY_LEN) == 0) {
    s_msg_flags = arg ? (s_msg_flags | R_STAR) : (s_msg_flags & ~R_STAR);
    if (s_msg_head) layer_mark_dirty(s_msg_head);
  }
  bool sent = s_phone_up && send_cmd(cmd, key, arg, text);
  if (!sent) enqueue(cmd, key, arg, text);
  if (cmd == CMD_REPLY || cmd == CMD_REACT) show_result(sent ? 3 : 1, sent ? "Sending..." : "Will send when connected", false);
  else if (done_text) show_result(sent ? 0 : 1, sent ? done_text : "Saved. Syncs when connected", pops);
}

// ---------------------------------------------------------------------------------------------------------------
// Sending, with a moment to cancel
// ---------------------------------------------------------------------------------------------------------------

static Window *s_send_window;
static Layer *s_send_layer;
static AppTimer *s_send_timer;
static int s_send_step, s_send_cmd, s_send_arg;
static char s_send_key[KEY_LEN];
static char s_send_text[QTEXT_LEN];
#define SEND_STEPS 20

static void send_update(Layer *layer, GContext *ctx) {
  GRect b = layer_get_bounds(layer);
  graphics_context_set_fill_color(ctx, GColorWhite);
  graphics_fill_rect(ctx, b, 0, GCornerNone);
  int pad = PBL_IF_ROUND_ELSE(24, 8);
  graphics_context_set_text_color(ctx, muted());
  graphics_draw_text(ctx, s_send_cmd == CMD_REACT ? "Reacting with" : s_send_arg ? "Reply all" : "Reply",
                     fonts_get_system_font(F_SUBB), GRect(pad, PBL_IF_ROUND_ELSE(22, 6), b.size.w - 2 * pad, 20),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);
  int top = PBL_IF_ROUND_ELSE(46, 30);
  if (s_send_cmd == CMD_REACT) {
    int s = b.size.w / 3;
    draw_emoji(ctx, GRect((b.size.w - s) / 2, top + 4, s, s), s_send_arg);
    graphics_context_set_text_color(ctx, GColorBlack);
    graphics_draw_text(ctx, EMOJI_NAMES[s_send_arg], fonts_get_system_font(F_NAME), GRect(pad, top + s + 8, b.size.w - 2 * pad, 30),
                       GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);
  } else {
    graphics_context_set_text_color(ctx, GColorBlack);
    graphics_draw_text(ctx, s_send_text, fonts_get_system_font(BIG ? FONT_KEY_GOTHIC_28_BOLD : FONT_KEY_GOTHIC_24_BOLD),
                       GRect(pad, top, b.size.w - 2 * pad, b.size.h - top - 48), GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);
  }
  // The countdown: a bar that fills; BACK cancels.
  int bw = b.size.w - 2 * pad - PBL_IF_ROUND_ELSE(20, 0), bx = (b.size.w - bw) / 2, by = b.size.h - PBL_IF_ROUND_ELSE(48, 34);
  graphics_context_set_fill_color(ctx, PBL_IF_COLOR_ELSE(GColorLightGray, GColorWhite));
  graphics_fill_rect(ctx, GRect(bx, by, bw, 6), 3, GCornersAll);
  graphics_context_set_stroke_color(ctx, GColorBlack);
  PBL_IF_BW_ELSE(graphics_draw_round_rect(ctx, GRect(bx, by, bw, 6), 3), (void)0);
  graphics_context_set_fill_color(ctx, accent());
  graphics_fill_rect(ctx, GRect(bx, by, bw * s_send_step / SEND_STEPS, 6), 3, GCornersAll);
  graphics_context_set_text_color(ctx, muted());
  graphics_draw_text(ctx, "Sending \xc2\xb7 BACK to cancel", fonts_get_system_font(FONT_KEY_GOTHIC_14), GRect(pad, by + 6, b.size.w - 2 * pad, 18),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);
}
static void send_tick(void *data) {
  s_send_timer = NULL;
  if (++s_send_step < SEND_STEPS) {
    layer_mark_dirty(s_send_layer);
    s_send_timer = app_timer_register(100, send_tick, NULL);
    return;
  }
  window_stack_remove(s_send_window, false);
  act(s_send_cmd, s_send_key, s_send_arg, s_send_cmd == CMD_REPLY ? s_send_text : NULL, NULL, false);
}
static void send_load(Window *w) {
  Layer *root = window_get_root_layer(w);
  s_send_layer = layer_create(layer_get_bounds(root));
  layer_set_update_proc(s_send_layer, send_update);
  layer_add_child(root, s_send_layer);
}
static void send_unload(Window *w) {
  if (s_send_timer) { app_timer_cancel(s_send_timer); s_send_timer = NULL; }
  layer_destroy(s_send_layer); s_send_layer = NULL;
}
static void start_send(int cmd, const char *key, int arg, const char *text) {
  s_send_cmd = cmd; s_send_arg = arg; s_send_step = 0;
  strncpy(s_send_key, key, KEY_LEN - 1); s_send_key[KEY_LEN - 1] = 0;
  s_send_text[0] = 0;
  if (text) { strncpy(s_send_text, text, QTEXT_LEN - 1); s_send_text[QTEXT_LEN - 1] = 0; }
  if (!s_send_window) {
    s_send_window = window_create();
    window_set_window_handlers(s_send_window, (WindowHandlers) { .load = send_load, .unload = send_unload });
  }
  window_stack_push(s_send_window, true);
  s_send_timer = app_timer_register(150, send_tick, NULL);
}

// ---------------------------------------------------------------------------------------------------------------
// Reactions: six hand-drawn emoji in a grid
// ---------------------------------------------------------------------------------------------------------------

static Window *s_react_window;
static Layer *s_react_layer;
static int s_react_sel;
static char s_react_key[KEY_LEN];

static void react_update(Layer *layer, GContext *ctx) {
  GRect b = layer_get_bounds(layer);
  graphics_context_set_fill_color(ctx, GColorWhite);
  graphics_fill_rect(ctx, b, 0, GCornerNone);
  int top = PBL_IF_ROUND_ELSE(30, 22), side = PBL_IF_ROUND_ELSE(22, 4);
  graphics_context_set_text_color(ctx, GColorBlack);
  graphics_draw_text(ctx, EMOJI_NAMES[s_react_sel], fonts_get_system_font(F_SUBB), GRect(0, PBL_IF_ROUND_ELSE(8, 0), b.size.w, 20),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);
  int cw = (b.size.w - 2 * side) / 3, ch = (b.size.h - top - PBL_IF_ROUND_ELSE(26, 4)) / 2;
  int s = (cw < ch ? cw : ch) * 7 / 10;
  for (int i = 0; i < 6; i++) {
    int cx = side + (i % 3) * cw, cy = top + (i / 3) * ch;
    if (i == s_react_sel) {
      graphics_context_set_fill_color(ctx, PBL_IF_COLOR_ELSE(GColorMelon, GColorBlack));
      graphics_fill_rect(ctx, GRect(cx + 2, cy + 2, cw - 4, ch - 4), 10, GCornersAll);
      PBL_IF_BW_ELSE((graphics_context_set_fill_color(ctx, GColorWhite), graphics_fill_rect(ctx, GRect(cx + 4, cy + 4, cw - 8, ch - 8), 8, GCornersAll)), (void)0);
    }
    draw_emoji(ctx, GRect(cx + (cw - s) / 2, cy + (ch - s) / 2, s, s), i);
  }
}
static void react_move(int d) { s_react_sel = (s_react_sel + d + 6) % 6; layer_mark_dirty(s_react_layer); }
static void react_up(ClickRecognizerRef r, void *c) { react_move(-1); }
static void react_down(ClickRecognizerRef r, void *c) { react_move(1); }
static void react_select(ClickRecognizerRef r, void *c) {
  window_stack_remove(s_react_window, false);
  start_send(CMD_REACT, s_react_key, s_react_sel, NULL);
}
static void react_clicks(void *c) {
  window_single_repeating_click_subscribe(BUTTON_ID_UP, 150, react_up);
  window_single_repeating_click_subscribe(BUTTON_ID_DOWN, 150, react_down);
  window_single_click_subscribe(BUTTON_ID_SELECT, react_select);
}
static void react_load(Window *w) {
  Layer *root = window_get_root_layer(w);
  s_react_layer = layer_create(layer_get_bounds(root));
  layer_set_update_proc(s_react_layer, react_update);
  layer_add_child(root, s_react_layer);
}
static void react_unload(Window *w) { layer_destroy(s_react_layer); s_react_layer = NULL; }
static void open_react(const char *key) {
  strncpy(s_react_key, key, KEY_LEN - 1); s_react_key[KEY_LEN - 1] = 0;
  s_react_sel = 0;
  if (!s_react_window) {
    s_react_window = window_create();
    window_set_click_config_provider(s_react_window, react_clicks);
    window_set_window_handlers(s_react_window, (WindowHandlers) { .load = react_load, .unload = react_unload });
  }
  window_stack_push(s_react_window, true);
}

// ---------------------------------------------------------------------------------------------------------------
// Voice replies (watches with a microphone)
// ---------------------------------------------------------------------------------------------------------------

#if defined(PBL_MICROPHONE)
static DictationSession *s_dictation;
static char s_dictate_key[KEY_LEN];
static int s_dictate_all;
static void dictated(DictationSession *session, DictationSessionStatus status, char *text, void *ctx) {
  if (status == DictationSessionStatusSuccess && text && text[0]) start_send(CMD_REPLY, s_dictate_key, s_dictate_all, text);
}
static void dictate(const char *key, int all) {
  strncpy(s_dictate_key, key, KEY_LEN - 1); s_dictate_key[KEY_LEN - 1] = 0;
  s_dictate_all = all;
  if (!s_dictation) s_dictation = dictation_session_create(QTEXT_LEN, dictated, NULL);
  if (s_dictation) dictation_session_start(s_dictation);
}
#endif

// ---------------------------------------------------------------------------------------------------------------
// The actions menu for an email (from the inbox with a long press, or SELECT while reading)
// ---------------------------------------------------------------------------------------------------------------

typedef enum { A_REPLY_VOICE, A_REPLY_QUICK, A_REACT, A_ARCHIVE, A_DELETE, A_STAR, A_READ } ActionKind;
typedef struct { ActionKind kind; int arg; } ActionItem;
#define MAX_ACTION_ITEMS (2 * (MAX_REPLIES + 1) + 6)
static ActionItem s_action_items[MAX_ACTION_ITEMS];
static int s_naction_items;
static char s_action_key[KEY_LEN];
static ActionMenuLevel *s_action_root;
static ActionMenu *s_action_menu;
static bool s_action_from_message;

static ActionItem *new_item(ActionKind k, int arg) {
  ActionItem *it = &s_action_items[s_naction_items++];
  it->kind = k; it->arg = arg;
  return it;
}

static void action_performed(ActionMenu *menu, const ActionMenuItem *item, void *ctx) {
  ActionItem *it = action_menu_item_get_action_data(item);
  const char *k = s_action_key;
  int row = find_row(k);
  bool pops = s_action_from_message;
  switch (it->kind) {
    case A_REPLY_QUICK: start_send(CMD_REPLY, k, it->arg >> 8, s_replies[it->arg & 0xff]); break;
#if defined(PBL_MICROPHONE)
    case A_REPLY_VOICE: dictate(k, it->arg); break;
#else
    case A_REPLY_VOICE: break;
#endif
    case A_REACT: open_react(k); break;
    case A_ARCHIVE: act(CMD_ARCHIVE, k, 0, NULL, "Archived", pops); break;
    case A_DELETE: act(CMD_DELETE, k, 0, NULL, "Deleted", pops); break;
    case A_STAR: act(CMD_STAR, k, it->arg, NULL, it->arg ? "Starred" : "Unstarred", false); break;
    case A_READ: act(CMD_READ, k, it->arg, NULL, it->arg ? "Marked read" : "Marked unread", pops && !it->arg); break;
  }
  (void)row;
}

static void action_closed(ActionMenu *menu, const ActionMenuItem *performed, void *ctx) {
  action_menu_hierarchy_destroy(action_menu_get_root_level(menu), NULL, NULL);
  s_action_root = NULL; s_action_menu = NULL;
}

static ActionMenuLevel *reply_level(int all) {
  int n = s_nreplies + PBL_IF_MICROPHONE_ELSE(1, 0);
  ActionMenuLevel *lvl = action_menu_level_create(n ? n : 1);
#if defined(PBL_MICROPHONE)
  action_menu_level_add_action(lvl, "Speak a reply", action_performed, new_item(A_REPLY_VOICE, all));
#endif
  for (int i = 0; i < s_nreplies; i++) action_menu_level_add_action(lvl, s_replies[i], action_performed, new_item(A_REPLY_QUICK, (all << 8) | i));
  return lvl;
}

static void open_actions(const char *key, bool from_message, bool many, int flags) {
  strncpy(s_action_key, key, KEY_LEN - 1); s_action_key[KEY_LEN - 1] = 0;
  s_action_from_message = from_message;
  s_naction_items = 0;
  s_action_root = action_menu_level_create(7);
  action_menu_level_add_child(s_action_root, reply_level(0), "Reply");
  if (many) action_menu_level_add_child(s_action_root, reply_level(1), "Reply all");
  action_menu_level_add_action(s_action_root, "React", action_performed, new_item(A_REACT, 0));
  action_menu_level_add_action(s_action_root, "Archive", action_performed, new_item(A_ARCHIVE, 0));
  action_menu_level_add_action(s_action_root, "Delete", action_performed, new_item(A_DELETE, 0));
  bool star = flags & R_STAR, unread = flags & R_UNREAD;
  action_menu_level_add_action(s_action_root, star ? "Unstar" : "Star", action_performed, new_item(A_STAR, star ? 0 : 1));
  action_menu_level_add_action(s_action_root, unread ? "Mark read" : "Mark unread", action_performed, new_item(A_READ, unread ? 1 : 0));
  ActionMenuConfig cfg = {
    .root_level = s_action_root,
    .colors = { .background = accent(), .foreground = GColorWhite },
    .align = ActionMenuAlignCenter,
    .did_close = action_closed,
  };
  s_action_menu = action_menu_open(&cfg);
}

// ---------------------------------------------------------------------------------------------------------------
// Reading an email
// ---------------------------------------------------------------------------------------------------------------

static ScrollLayer *s_scroll;
static Layer *s_msg_head;
static TextLayer *s_msg_subject, *s_msg_body;
static char s_head[4][91];        // sender name, address, subject, "to me, Sarah"
static char s_body[BODY_LEN];
static uint8_t s_msg_flags;
static uint32_t s_msg_time;
static int s_body_parts, s_body_got;
static bool s_msg_loaded, s_msg_failed;

static int head_height(void) { return BIG ? 66 : 52; }

static void head_update(Layer *layer, GContext *ctx) {
  GRect b = layer_get_bounds(layer);
  int pad = PBL_IF_ROUND_ELSE(26, 6);
  int a = BIG ? 40 : 32;
  // Avatar: the sender's initial in an orange circle, as in Gmail.
  graphics_context_set_fill_color(ctx, accent());
  graphics_fill_circle(ctx, GPoint(pad + a / 2, 8 + a / 2), a / 2);
  char initial[2] = { s_head[0][0] ? s_head[0][0] : '?', 0 };
  if (initial[0] >= 'a' && initial[0] <= 'z') initial[0] -= 32;
  if ((uint8_t)initial[0] >= 0x80) initial[0] = '@';
  graphics_context_set_text_color(ctx, GColorWhite);
  graphics_draw_text(ctx, initial, fonts_get_system_font(BIG ? FONT_KEY_GOTHIC_28_BOLD : FONT_KEY_GOTHIC_24_BOLD),
                     GRect(pad, 8 + a / 2 - (BIG ? 19 : 17), a, a), GTextOverflowModeFill, GTextAlignmentCenter, NULL);
  int x = pad + a + 6, w = b.size.w - x - PBL_IF_ROUND_ELSE(18, 4);
  graphics_context_set_text_color(ctx, GColorBlack);
  graphics_draw_text(ctx, s_head[0][0] ? s_head[0] : s_head[1], fonts_get_system_font(F_NAME), GRect(x, 2, w, BIG ? 30 : 24),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
  // "10:51 · to me, Dom, Olivia", as Gmail shows it under the sender.
  char when[16], line[120]; when_text(s_msg_time, when, sizeof(when));
  snprintf(line, sizeof(line), "%s%s%s", when, s_head[3][0] && when[0] ? " \xc2\xb7 " : "", s_head[3]);
  graphics_context_set_text_color(ctx, muted());
  graphics_draw_text(ctx, line, fonts_get_system_font(F_SUB), GRect(x, BIG ? 28 : 22, w - ((s_msg_flags & R_STAR) ? 16 : 0), BIG ? 22 : 18),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
  if (s_msg_flags & R_STAR) draw_star(ctx, GRect(b.size.w - PBL_IF_ROUND_ELSE(40, 18), BIG ? 31 : 25, 14, 14), true, PBL_IF_COLOR_ELSE(GColorWindsorTan, GColorBlack));
}

static void layout_message(void) {
  if (!s_scroll) return;
  GRect b = layer_get_bounds(scroll_layer_get_layer(s_scroll));
  int pad = PBL_IF_ROUND_ELSE(22, 6), w = b.size.w - 2 * pad;
  int y = head_height();
  text_layer_set_text(s_msg_subject, s_head[2]);
  layer_set_frame(text_layer_get_layer(s_msg_subject), GRect(pad, y, w, 400));
  GSize ss = text_layer_get_content_size(s_msg_subject);
  layer_set_frame(text_layer_get_layer(s_msg_subject), GRect(pad, y, w, ss.h + 6));
  y += ss.h + 10;
  const char *body = s_msg_failed ? "Couldn't load this email. Check the phone's connection." :
                     !s_msg_loaded ? "Loading..." : s_body;
  text_layer_set_text(s_msg_body, body);
  layer_set_frame(text_layer_get_layer(s_msg_body), GRect(pad, y, w, 20000));
  GSize bs = text_layer_get_content_size(s_msg_body);
  layer_set_frame(text_layer_get_layer(s_msg_body), GRect(pad, y, w, bs.h + 8));
  y += bs.h + PBL_IF_ROUND_ELSE(60, 24);
  scroll_layer_set_content_size(s_scroll, GSize(b.size.w, y));
  layer_mark_dirty(s_msg_head);
}

static void msg_select(ClickRecognizerRef r, void *ctx) {
  open_actions(s_msg_key, true, s_msg_flags & M_MANY, s_msg_flags);
}
static void msg_clicks(void *ctx) { window_single_click_subscribe(BUTTON_ID_SELECT, msg_select); }

static void msg_load(Window *w) {
  Layer *root = window_get_root_layer(w);
  GRect b = layer_get_bounds(root);
  window_set_background_color(w, GColorWhite);
  s_scroll = scroll_layer_create(b);
  scroll_layer_set_callbacks(s_scroll, (ScrollLayerCallbacks) { .click_config_provider = msg_clicks });
  scroll_layer_set_click_config_onto_window(s_scroll, w);
  scroll_layer_set_shadow_hidden(s_scroll, true);
  PBL_IF_ROUND_ELSE(scroll_layer_set_paging(s_scroll, true), (void)0);
  s_msg_head = layer_create(GRect(0, PBL_IF_ROUND_ELSE(16, 0), b.size.w, head_height()));
  layer_set_update_proc(s_msg_head, head_update);
  scroll_layer_add_child(s_scroll, s_msg_head);
  s_msg_subject = text_layer_create(GRect(0, 0, b.size.w, 40));
  text_layer_set_font(s_msg_subject, fonts_get_system_font(F_NAME));
  text_layer_set_overflow_mode(s_msg_subject, GTextOverflowModeWordWrap);
  PBL_IF_ROUND_ELSE(text_layer_set_text_alignment(s_msg_subject, GTextAlignmentCenter), (void)0);
  scroll_layer_add_child(s_scroll, text_layer_get_layer(s_msg_subject));
  s_msg_body = text_layer_create(GRect(0, 0, b.size.w, 40));
  text_layer_set_font(s_msg_body, fonts_get_system_font(F_TEXT));
  text_layer_set_overflow_mode(s_msg_body, GTextOverflowModeWordWrap);
  scroll_layer_add_child(s_scroll, text_layer_get_layer(s_msg_body));
  layer_add_child(root, scroll_layer_get_layer(s_scroll));
#if defined(PBL_ROUND)
  // Text follows the round screen's edge instead of running off it.
  text_layer_enable_screen_text_flow_and_paging(s_msg_subject, 4);
  text_layer_enable_screen_text_flow_and_paging(s_msg_body, 4);
#endif
  layout_message();
}
static void msg_unload(Window *w) {
  text_layer_destroy(s_msg_body); text_layer_destroy(s_msg_subject);
  layer_destroy(s_msg_head); scroll_layer_destroy(s_scroll);
  s_scroll = NULL; s_msg_head = NULL; s_msg_body = s_msg_subject = NULL;
}

static void open_message(int i) {
  Row *r = &s_rows[i];
  strncpy(s_msg_key, r->key, KEY_LEN); s_msg_key[KEY_LEN - 1] = 0;
  // What the inbox already knows shows at once; the phone fills in the rest.
  strncpy(s_head[0], r->from, sizeof(s_head[0]) - 1);
  s_head[1][0] = 0;
  strncpy(s_head[2], r->subject, sizeof(s_head[2]) - 1);
  s_head[3][0] = 0;
  strncpy(s_body, r->preview, BODY_LEN - 1);
  s_msg_flags = r->flags & ~R_UNREAD;
  s_msg_time = r->time;
  s_msg_loaded = false; s_msg_failed = false; s_body_parts = s_body_got = 0;
  if (r->flags & R_UNREAD) {     // opening reads it, as in Gmail (the phone marks it read on the server)
    r->flags &= ~R_UNREAD;
    if (s_unread > 0) s_unread--;
    reload_inbox();
  }
  if (!s_msg_window) {
    s_msg_window = window_create();
    window_set_window_handlers(s_msg_window, (WindowHandlers) { .load = msg_load, .unload = msg_unload });
  }
  window_stack_push(s_msg_window, true);
  if (!(s_phone_up && send_cmd(CMD_OPEN, s_msg_key, 0, NULL))) {
    s_msg_loaded = true;
    snprintf(s_body, BODY_LEN, "%s\n\nConnect your phone to read the whole email.", r->preview);
    layout_message();
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Inbox window
// ---------------------------------------------------------------------------------------------------------------

static void select_click(MenuLayer *m, MenuIndex *idx, void *ctx) {
  if (!s_nrows) { s_status_code = ST_INFO; strcpy(s_status, "Checking for mail..."); reload_inbox(); send_cmd(CMD_SYNC, NULL, 0, NULL); return; }
  if (idx->row >= s_nrows) {
    if (!s_loading_more && send_cmd(CMD_MORE, NULL, 0, NULL)) { s_loading_more = true; reload_inbox(); }
    return;
  }
  open_message(idx->row);
}
static void long_click(MenuLayer *m, MenuIndex *idx, void *ctx) {
  if (idx->row >= s_nrows) { send_cmd(CMD_SYNC, NULL, 0, NULL); return; }
  Row *r = &s_rows[idx->row];
  // From the inbox the watch can't tell if others were copied, so Reply all is offered too.
  open_actions(r->key, false, true, r->flags);
}

static void inbox_load(Window *w) {
  Layer *root = window_get_root_layer(w);
  s_menu = menu_layer_create(layer_get_bounds(root));
  menu_layer_set_callbacks(s_menu, NULL, (MenuLayerCallbacks) {
    .get_num_rows = num_rows, .get_cell_height = cell_height, .draw_row = draw_cell,
    .get_header_height = header_height, .draw_header = draw_header,
    .select_click = select_click, .select_long_click = long_click,
  });
  menu_layer_set_click_config_onto_window(s_menu, w);
  menu_layer_set_highlight_colors(s_menu, accent(), GColorWhite);
  menu_layer_set_normal_colors(s_menu, GColorWhite, GColorBlack);
  PBL_IF_ROUND_ELSE(menu_layer_set_center_focused(s_menu, true), (void)0);
  layer_add_child(root, menu_layer_get_layer(s_menu));
}
static void inbox_unload(Window *w) { menu_layer_destroy(s_menu); s_menu = NULL; }

// ---------------------------------------------------------------------------------------------------------------
// Messages from the phone
// ---------------------------------------------------------------------------------------------------------------

static void read_str(const uint8_t **p, const uint8_t *end, char *dst, int max) {
  int n = (*p < end) ? *(*p)++ : 0;
  int k = n < max - 1 ? n : max - 1;
  if (*p + n > end) { n = k = 0; }
  memcpy(dst, *p, k); dst[k] = 0;
  *p += n;
}
static void parse_rows(const uint8_t *p, int len) {
  const uint8_t *end = p + len;
  while (p + 12 <= end && s_in_rows < MAX_ROWS) {
    Row *r = &s_rows[s_in_rows++];
    memcpy(r->key, p, 7); r->key[7] = 0; p += 7;
    r->flags = *p++;
    r->time = p[0] | (p[1] << 8) | (p[2] << 16) | ((uint32_t)p[3] << 24); p += 4;
    read_str(&p, end, r->from, sizeof(r->from));
    read_str(&p, end, r->subject, sizeof(r->subject));
    read_str(&p, end, r->preview, sizeof(r->preview));
  }
}
static void split_head(const char *src) {
  for (int i = 0; i < 4; i++) {
    const char *e = strchr(src, 0x1f);
    int l = e ? e - src : (int)strlen(src);
    if (l > 90) l = 90;
    memcpy(s_head[i], src, l); s_head[i][l] = 0;
    if (!e) { for (int j = i + 1; j < 4; j++) s_head[j][0] = 0; break; }
    src = e + 1;
  }
}

static AppTimer *s_info_timer;
static void info_clear(void *d) { s_info_timer = NULL; if (s_status_code == ST_INFO) { s_status_code = ST_OK; reload_inbox(); } }

static void inbox_received(DictionaryIterator *iter, void *ctx) {
  s_phone_up = true;
  Tuple *t;
  if ((t = dict_find(iter, MESSAGE_KEY_STATUS))) {
    s_status_code = t->value->int32;
    Tuple *tx = dict_find(iter, MESSAGE_KEY_TEXT);
    strncpy(s_status, tx ? tx->value->cstring : "", sizeof(s_status) - 1);
    if (s_status_code == ST_INFO) {
      if (s_info_timer) app_timer_cancel(s_info_timer);
      s_info_timer = app_timer_register(4000, info_clear, NULL);
    }
    if (s_status_code == ST_SIGNED_OUT) { s_loading_more = false; }
    reload_inbox();
    flush_queue();
    return;
  }
  if (!(t = dict_find(iter, MESSAGE_KEY_KIND))) return;
  Tuple *key = dict_find(iter, MESSAGE_KEY_KEY), *text = dict_find(iter, MESSAGE_KEY_TEXT), *arg = dict_find(iter, MESSAGE_KEY_ARG);
  switch (t->value->int32) {
    case K_HEAD: {
      s_in_rows = 0;
      Tuple *c = dict_find(iter, MESSAGE_KEY_IDX), *w = dict_find(iter, MESSAGE_KEY_WHO);
      if (c) s_unread = c->value->int32;
      s_more = arg && arg->value->int32;
      if (w) strncpy(s_who, w->value->cstring, sizeof(s_who) - 1);
      break;
    }
    case K_ROWS: {
      Tuple *d = dict_find(iter, MESSAGE_KEY_DATA);
      if (d) parse_rows(d->value->data, d->length);
      break;
    }
    case K_END:
      s_nrows = s_in_rows;
      s_loading_more = false;
      if (s_status_code == ST_INFO && s_nrows) s_status_code = ST_OK;
      save_rows();
      reload_inbox();
      flush_queue();
      break;
    case K_MSG:
      if (!key || strncmp(key->value->cstring, s_msg_key, KEY_LEN)) break;
      if (arg && arg->value->int32 == 255) { s_msg_failed = true; layout_message(); break; }
      if (text) split_head(text->value->cstring);
      { Tuple *c = dict_find(iter, MESSAGE_KEY_COUNT), *due = dict_find(iter, MESSAGE_KEY_DUE);
        s_body_parts = c ? c->value->int32 : 0;
        if (due) s_msg_time = due->value->uint32;
        if (arg) s_msg_flags = arg->value->int32 & ~R_UNREAD; }
      s_body[0] = 0; s_body_got = 0;
      if (!s_body_parts) s_msg_loaded = true;
      layout_message();
      break;
    case K_BODY:
      if (!key || strncmp(key->value->cstring, s_msg_key, KEY_LEN) || !text) break;
      { int have = strlen(s_body), add = strlen(text->value->cstring);
        if (have + add >= BODY_LEN) add = BODY_LEN - 1 - have;
        if (add > 0) { memcpy(s_body + have, text->value->cstring, add); s_body[have + add] = 0; } }
      if (++s_body_got >= s_body_parts) { s_msg_loaded = true; layout_message(); }
      break;
    case K_REPLIES:
      if (text) { split_replies(text->value->cstring); save_replies(); }
      break;
    case K_DONE:
      if (text) {
        int a = arg ? arg->value->int32 : 0;
        bool reply = s_result_window && window_stack_contains_window(s_result_window) && s_result_kind == 3;
        if (reply || a) show_result(a == 0 ? 0 : a == 1 ? 1 : 2, text->value->cstring, false);
      }
      break;
  }
}
static void outbox_failed(DictionaryIterator *iter, AppMessageResult reason, void *ctx) { s_phone_up = false; }
static void outbox_sent(DictionaryIterator *iter, void *ctx) { s_phone_up = true; if (s_nqueue) flush_queue(); }
static void connection(bool connected) {
  s_phone_up = connected;
  if (connected) { flush_queue(); send_cmd(CMD_SYNC, NULL, 0, NULL); }
}

// ---------------------------------------------------------------------------------------------------------------
// Demo (POST_DEMO=1 pebble build): a sample inbox touring the screens, for the store screenshots
// ---------------------------------------------------------------------------------------------------------------

#ifdef POST_DEMO
static void demo_row(int i, const char *k, int flags, int min_ago, const char *from, const char *subj, const char *prev) {
  Row *r = &s_rows[i];
  strncpy(r->key, k, KEY_LEN - 1); r->flags = flags; r->time = time(NULL) - min_ago * 60;
  strncpy(r->from, from, sizeof(r->from) - 1); strncpy(r->subject, subj, sizeof(r->subject) - 1); strncpy(r->preview, prev, sizeof(r->preview) - 1);
}
static void load_demo(void) {
  demo_row(0, "d1", R_UNREAD, 0, "Rakuten (Buy.com)", "CYBER MONDAY | Free Shipping", "Free Shipping on All Email Deals! Ends tonight.");
  demo_row(1, "d2", R_UNREAD | R_STAR, 22, "Sarah Williams", "Dinner Saturday?", "Mom and Dad can come at 6. Can you pick up dessert?");
  demo_row(2, "d3", R_ATTACH, 95, "Dom", "Science fair photos", "Here are the pictures from today, 4 attached.");
  demo_row(3, "d4", 0, 60 * 20, "Olivia", "Soccer practice moved", "Coach says Thursday at 5 instead of Wednesday.");
  demo_row(4, "d5", R_ANSWERED, 60 * 30, "Pebble Repair", "Your Steel is ready", "Pick-up is any time after 10 AM.");
  demo_row(5, "d6", 0, 60 * 50, "Cloudflare", "Your weekly summary", "Requests were up 12% this week.");
  s_nrows = 6; s_unread = 2; s_more = true;
  strcpy(s_who, "you@example.com");
  s_status_code = ST_OK;
}
static void demo_command(uint8_t cmd, const char *key, int arg, const char *text) {
  if (cmd == CMD_OPEN) {
    s_msg_loaded = true;
    split_head(!strcmp(key, "d2") ? "Sarah Williams\x1fsarah@williamsfyi.com\x1f" "Dinner Saturday?\x1fto me, Dom, Olivia"
                                  : "Rakuten (Buy.com)\x1f" "deals@buy.com\x1f" "CYBER MONDAY | Free Shipping\x1fto me");
    s_msg_flags = !strcmp(key, "d2") ? (R_STAR | M_MANY) : 0;
    strcpy(s_body, !strcmp(key, "d2")
      ? "Hi all,\n\nMom and Dad can come at 6 on Saturday. Can you pick up dessert on the way home? Dom wants the chocolate one.\n\nThanks!\nSarah"
      : "Free Shipping on All Email Deals!\n\nToday only: free shipping on everything in our Cyber Monday sale, plus 15% back in points.\n\nclick.newsletter.rakuten.com/...");
    layout_message();
  }
  if (cmd == CMD_REPLY || cmd == CMD_REACT) show_result(0, cmd == CMD_REACT ? "Reaction sent" : "Sent", false);
}
static int s_demo_step;
static void demo_tick(void *data) {
  switch (s_demo_step++) {
    case 0: menu_layer_set_selected_index(s_menu, (MenuIndex) { 0, 1 }, MenuRowAlignCenter, false); break;
    case 1: open_message(1); break;
    case 2: scroll_layer_set_content_offset(s_scroll, GPoint(0, -PBL_DISPLAY_HEIGHT / 2), false); break;
    case 3: open_actions("d2", true, true, R_STAR); break;
    case 4: if (s_action_menu) action_menu_close(s_action_menu, false); open_react("d2"); s_react_sel = 1; layer_mark_dirty(s_react_layer); break;
    case 5: window_stack_remove(s_react_window, false); show_result(0, "Reaction sent", false);
            app_timer_cancel(s_result_timer); s_result_timer = NULL; break;
    default: return;
  }
  app_timer_register(8000, demo_tick, NULL);
}
#endif

// ---------------------------------------------------------------------------------------------------------------

static void init(void) {
#ifdef POST_DEMO
  load_demo();
  split_replies("Thanks!\x1fSounds good.\x1fGot it, thanks.\x1fOn my way.");
#else
  load_all();
  if (s_nrows) { s_status_code = ST_OK; s_status[0] = 0; }
#endif
  s_inbox_window = window_create();
  window_set_window_handlers(s_inbox_window, (WindowHandlers) { .load = inbox_load, .unload = inbox_unload });
  window_stack_push(s_inbox_window, true);
#ifdef POST_DEMO
  app_timer_register(8000, demo_tick, NULL);
#else
  app_message_register_inbox_received(inbox_received);
  app_message_register_outbox_failed(outbox_failed);
  app_message_register_outbox_sent(outbox_sent);
#if defined(PBL_PLATFORM_APLITE)
  const uint32_t want = 512;
#else
  const uint32_t want = 1024;
#endif
  uint32_t in = app_message_inbox_size_maximum();
  app_message_open(in > want ? want : in, 256);
  connection_service_subscribe((ConnectionHandlers) { .pebble_app_connection_handler = connection });
#endif
}

static void deinit(void) {
  if (s_msg_window) window_destroy(s_msg_window);
  if (s_send_window) window_destroy(s_send_window);
  if (s_react_window) window_destroy(s_react_window);
  if (s_result_window) window_destroy(s_result_window);
  window_destroy(s_inbox_window);
#if defined(PBL_MICROPHONE)
  if (s_dictation) dictation_session_destroy(s_dictation);
#endif
}

int main(void) {
  init();
  app_event_loop();
  deinit();
}
