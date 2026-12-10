/*
 * Tasks & Notes for Pebble — Mailflare's Tasks & Notes on the wrist.
 *
 * The same reminders lists, scheduled and completed reminders, and notes as the Tasks & Notes web app
 * (notes.williamsfyi.com), kept in sync through Mailflare Drive by the phone (src/pkjs/index.js), which signs in
 * with Mailflare's own sign-in and 2-factor.
 *
 *   Home        Scheduled, Completed, each list (with its open count and a progress bar), Notes
 *               hold SELECT: sync now, new list, new note
 *   A list      SELECT checks a reminder off (repeating ones roll on to their next date, as in the web app)
 *               hold SELECT: details, delete; "+ Add reminder" by voice; "Clear completed"
 *   Scheduled   every reminder with a due date, soonest first
 *   Completed   checked-off reminders; SELECT puts one back
 *   Notes       newest first; SELECT reads one; hold SELECT deletes; "+ New note" by voice
 *   Alerts      a reminder's due time wakes the watch: SELECT done, DOWN snooze 10 minutes
 *
 * The lists and notes are kept on the watch, so they open without the phone; ticks made offline are sent when
 * the phone is back. Every icon is drawn from the Tasks & Notes web app's own icon set.
 *
 * Copyright (C) 2026 supchris86.
 */
#include <pebble.h>

#if defined(PBL_PLATFORM_APLITE)
#define MAX_LISTS 12
#define MAX_ITEMS 40
#define MAX_NOTES 14
#define DETAIL_LEN 900
#else
#define MAX_LISTS 16
#define MAX_ITEMS 80
#define MAX_NOTES 30
#endif
#define KEY_LEN 11
#define MAX_QUEUE 12
#ifndef DETAIL_LEN
#define DETAIL_LEN 1400
#endif

typedef struct { char key[KEY_LEN]; char name[24]; uint8_t fam, open, total; } List;
typedef struct { char key[KEY_LEN]; char title[40]; uint8_t list, flags; uint32_t due; } Item;
typedef struct { char key[KEY_LEN]; char title[32]; uint8_t fam; uint32_t date; } Note;
typedef struct { uint8_t cmd, arg; char key[KEY_LEN]; } Op;

// Item flags, as the phone sends them.
#define F_DONE 1
#define F_REPEAT(f) (((f) >> 1) & 7)
#define F_PRIO(f) (((f) >> 4) & 3)
#define F_FAM 64
#define F_NOTES 128

enum { CMD_SYNC = 1, CMD_TOGGLE, CMD_DELETE_ITEM, CMD_ADD_ITEM, CMD_NEW_NOTE, CMD_DELETE_NOTE, CMD_DETAIL,
       CMD_NEW_LIST, CMD_CLEAR_DONE, CMD_SNOOZE };

static List s_lists[MAX_LISTS];
static Item s_items[MAX_ITEMS];
static Note s_notes[MAX_NOTES];
static int s_nlists, s_nitems, s_nnotes;
static int s_in_lists, s_in_items, s_in_notes;   // filling during a snapshot
static Op s_queue[MAX_QUEUE];
static int s_nqueue;
static char s_status[80] = "Connecting to Mailflare...";
static int s_status_code = 3;                     // 0 ok, 1 signed out, 2 error, 3 syncing
static char s_who[41];
static char s_detail[DETAIL_LEN];
static char s_detail_key[KEY_LEN];
static bool s_phone_up;

// ---------------------------------------------------------------------------------------------------------------
// Keeping it all on the watch (persist values hold 256 bytes: the arrays are written in chunks)
// ---------------------------------------------------------------------------------------------------------------

#define P_VERSION 1
#define P_HEAD 1
#define P_QUEUE 2
#define P_WHO 3
#define P_DATA 10
#define CHUNK 240
#define KEEP_ITEMS (MAX_ITEMS < 40 ? MAX_ITEMS : 40)
#define KEEP_NOTES (MAX_NOTES < 12 ? MAX_NOTES : 12)

static void write_blob(int *key, const void *data, int len) {
  const uint8_t *p = data;
  for (int off = 0; off < len; off += CHUNK) {
    int n = len - off < CHUNK ? len - off : CHUNK;
    persist_write_data((*key)++, p + off, n);
  }
}
static void read_blob(int *key, void *data, int len) {
  uint8_t *p = data;
  for (int off = 0; off < len; off += CHUNK) {
    int n = len - off < CHUNK ? len - off : CHUNK;
    persist_read_data((*key)++, p + off, n);
  }
}

static void save_all(void) {
  int ni = s_nitems < KEEP_ITEMS ? s_nitems : KEEP_ITEMS, nn = s_nnotes < KEEP_NOTES ? s_nnotes : KEEP_NOTES;
  uint8_t head[4] = { P_VERSION, s_nlists, ni, nn };
  persist_write_data(P_HEAD, head, sizeof(head));
  int k = P_DATA;
  write_blob(&k, s_lists, sizeof(List) * s_nlists);
  write_blob(&k, s_items, sizeof(Item) * ni);
  write_blob(&k, s_notes, sizeof(Note) * nn);
  persist_write_string(P_WHO, s_who);
}

static void __attribute__((unused)) load_all(void) {
  uint8_t head[4];
  if (persist_read_data(P_HEAD, head, sizeof(head)) != sizeof(head) || head[0] != P_VERSION) return;
  s_nlists = head[1] <= MAX_LISTS ? head[1] : 0;
  s_nitems = head[2] <= MAX_ITEMS ? head[2] : 0;
  s_nnotes = head[3] <= MAX_NOTES ? head[3] : 0;
  int k = P_DATA;
  read_blob(&k, s_lists, sizeof(List) * s_nlists);
  read_blob(&k, s_items, sizeof(Item) * s_nitems);
  read_blob(&k, s_notes, sizeof(Note) * s_nnotes);
  persist_read_string(P_WHO, s_who, sizeof(s_who));
  if (persist_exists(P_QUEUE)) {
    int n = persist_get_size(P_QUEUE) / sizeof(Op);
    if (n > MAX_QUEUE) n = MAX_QUEUE;
    persist_read_data(P_QUEUE, s_queue, n * sizeof(Op));
    s_nqueue = n;
  }
  if (s_nlists || s_nnotes) { s_status_code = 0; s_status[0] = '\0'; }
}

static void save_queue(void) {
  if (s_nqueue) persist_write_data(P_QUEUE, s_queue, s_nqueue * sizeof(Op));
  else persist_delete(P_QUEUE);
}

// ---------------------------------------------------------------------------------------------------------------
// Hand-drawn icons, traced from the Tasks & Notes web app's icon set (24-unit grid, drawn at any size)
// ---------------------------------------------------------------------------------------------------------------

typedef enum { IC_LIST, IC_FAMILY, IC_SCHED, IC_DONE, IC_NOTES, IC_NOTE, IC_PLUS, IC_SYNC, IC_TASKS, IC_TRASH, IC_INFO,
               IC_CLEAR, IC_SNOOZE } Icon;

static GPoint P(GRect r, int x, int y) {                       // a point on the 24-unit grid
  return GPoint(r.origin.x + x * r.size.w / 24, r.origin.y + y * r.size.h / 24);
}
static void L(GContext *ctx, GRect r, int x0, int y0, int x1, int y1) { graphics_draw_line(ctx, P(r, x0, y0), P(r, x1, y1)); }
static void C(GContext *ctx, GRect r, int x, int y, int rad) { graphics_draw_circle(ctx, P(r, x, y), rad * r.size.w / 24); }
static void R(GContext *ctx, GRect r, int x0, int y0, int x1, int y1, int corner) {
  GPoint a = P(r, x0, y0), b = P(r, x1, y1);
  graphics_draw_round_rect(ctx, GRect(a.x, a.y, b.x - a.x, b.y - a.y), corner * r.size.w / 24);
}

static void draw_icon(GContext *ctx, Icon icon, GRect r, GColor color) {
  graphics_context_set_stroke_color(ctx, color);
  graphics_context_set_fill_color(ctx, color);
  graphics_context_set_stroke_width(ctx, r.size.w >= 20 ? 2 : 1);
  switch (icon) {
    case IC_LIST:     // three dots and three lines
      for (int i = 0; i < 3; i++) {
        graphics_fill_circle(ctx, P(r, 4, 6 + i * 6), r.size.w >= 20 ? 2 : 1);
        L(ctx, r, 9, 6 + i * 6, 20, 6 + i * 6);
      }
      break;
    case IC_FAMILY:   // two heads and shoulders
      C(ctx, r, 9, 8, 3); C(ctx, r, 17, 9, 2);
      L(ctx, r, 3, 20, 5, 15); L(ctx, r, 5, 15, 9, 13); L(ctx, r, 9, 13, 13, 15); L(ctx, r, 13, 15, 15, 20);
      L(ctx, r, 15, 15, 18, 14); L(ctx, r, 18, 14, 21, 19);
      break;
    case IC_SCHED:    // calendar with a mark
      R(ctx, r, 4, 5, 21, 21, 3); L(ctx, r, 8, 3, 8, 7); L(ctx, r, 16, 3, 16, 7); L(ctx, r, 4, 10, 21, 10);
      L(ctx, r, 8, 14, 11, 14);
      break;
    case IC_DONE:     // circle with a tick
      C(ctx, r, 12, 12, 9); L(ctx, r, 8, 12, 11, 15); L(ctx, r, 11, 15, 16, 9);
      break;
    case IC_NOTES:    // page with lines
      R(ctx, r, 5, 4, 19, 20, 1); L(ctx, r, 8, 8, 16, 8); L(ctx, r, 8, 12, 16, 12); L(ctx, r, 8, 16, 13, 16);
      break;
    case IC_NOTE:     // page with a folded corner
      L(ctx, r, 6, 3, 15, 3); L(ctx, r, 15, 3, 19, 7); L(ctx, r, 19, 7, 19, 21); L(ctx, r, 19, 21, 6, 21); L(ctx, r, 6, 21, 6, 3);
      L(ctx, r, 15, 3, 15, 7); L(ctx, r, 15, 7, 19, 7); L(ctx, r, 9, 12, 16, 12); L(ctx, r, 9, 16, 16, 16);
      break;
    case IC_PLUS:
      L(ctx, r, 12, 5, 12, 19); L(ctx, r, 5, 12, 19, 12);
      break;
    case IC_SYNC:     // two turning arrows
      C(ctx, r, 12, 12, 7);
      L(ctx, r, 19, 5, 19, 10); L(ctx, r, 19, 10, 14, 10); L(ctx, r, 5, 19, 5, 14); L(ctx, r, 5, 14, 10, 14);
      break;
    case IC_TASKS:    // rounded square with a tick: the app's own mark
      R(ctx, r, 4, 4, 21, 21, 3); L(ctx, r, 8, 12, 11, 15); L(ctx, r, 11, 15, 16, 9);
      break;
    case IC_TRASH:
      L(ctx, r, 4, 7, 20, 7); L(ctx, r, 9, 7, 9, 4); L(ctx, r, 9, 4, 15, 4); L(ctx, r, 15, 4, 15, 7);
      L(ctx, r, 6, 7, 7, 20); L(ctx, r, 7, 20, 17, 20); L(ctx, r, 17, 20, 18, 7); L(ctx, r, 10, 11, 10, 17); L(ctx, r, 14, 11, 14, 17);
      break;
    case IC_INFO:
      C(ctx, r, 12, 12, 9); L(ctx, r, 12, 11, 12, 16); graphics_fill_circle(ctx, P(r, 12, 8), 1);
      break;
    case IC_CLEAR:    // circle with a tick and a line through it, for "clear completed"
      C(ctx, r, 12, 12, 9); L(ctx, r, 6, 18, 18, 6);
      break;
    case IC_SNOOZE:   // a clock face
      C(ctx, r, 12, 13, 8); L(ctx, r, 12, 13, 12, 9); L(ctx, r, 12, 13, 15, 15); L(ctx, r, 4, 5, 7, 3); L(ctx, r, 20, 5, 17, 3);
      break;
  }
  graphics_context_set_stroke_width(ctx, 1);
}

// The iOS 6 Reminders checkbox, also from the web app: an empty ring, or a filled ring with a tick.
static void draw_check(GContext *ctx, GPoint c, int rad, bool done, GColor fg, GColor bg) {
  graphics_context_set_stroke_color(ctx, fg);
  graphics_context_set_stroke_width(ctx, 2);
  graphics_draw_circle(ctx, c, rad);
  if (done) {
    graphics_context_set_fill_color(ctx, PBL_IF_COLOR_ELSE(GColorIslamicGreen, fg));
    graphics_fill_circle(ctx, c, rad);
    graphics_context_set_stroke_color(ctx, PBL_IF_COLOR_ELSE(GColorWhite, bg));
    graphics_draw_line(ctx, GPoint(c.x - rad / 2, c.y), GPoint(c.x - rad / 6, c.y + rad / 2));
    graphics_draw_line(ctx, GPoint(c.x - rad / 6, c.y + rad / 2), GPoint(c.x + rad / 2, c.y - rad / 3));
  }
  graphics_context_set_stroke_width(ctx, 1);
}

// ---------------------------------------------------------------------------------------------------------------
// Words
// ---------------------------------------------------------------------------------------------------------------

static void due_text(uint32_t due, char *buf, int n) {
  if (!due) { buf[0] = '\0'; return; }
  time_t t = due, now = time(NULL);
  struct tm tm_due = *localtime(&t);
  struct tm tm_now = *localtime(&now);
  char tbuf[12];
  strftime(tbuf, sizeof(tbuf), clock_is_24h_style() ? "%H:%M" : "%l:%M %p", &tm_due);
  const char *tp = tbuf[0] == ' ' ? tbuf + 1 : tbuf;
  int days = (tm_due.tm_year - tm_now.tm_year) * 366 + tm_due.tm_yday - tm_now.tm_yday;
  if (days == 0) snprintf(buf, n, "Today, %s", tp);
  else if (days == 1) snprintf(buf, n, "Tomorrow, %s", tp);
  else if (days == -1) snprintf(buf, n, "Yesterday, %s", tp);
  else {
    char d[20];
    strftime(d, sizeof(d), "%a %b %e", &tm_due);
    snprintf(buf, n, "%s, %s", d, tp);
  }
}

static void date_text(uint32_t when, char *buf, int n) {
  if (!when) { buf[0] = '\0'; return; }
  time_t t = when, now = time(NULL);
  struct tm a = *localtime(&t), b = *localtime(&now);
  if (a.tm_year == b.tm_year && a.tm_yday == b.tm_yday) strftime(buf, n, clock_is_24h_style() ? "%H:%M" : "%l:%M %p", &a);
  else if (a.tm_year == b.tm_year && b.tm_yday - a.tm_yday == 1) snprintf(buf, n, "Yesterday");
  else if (a.tm_year == b.tm_year && b.tm_yday - a.tm_yday < 7) strftime(buf, n, "%A", &a);
  else strftime(buf, n, "%m/%d/%y", &a);
  if (buf[0] == ' ') memmove(buf, buf + 1, strlen(buf));
}

// ---------------------------------------------------------------------------------------------------------------
// Talking to the phone (ticks and deletes made offline wait in a queue)
// ---------------------------------------------------------------------------------------------------------------

static bool send_cmd(uint8_t cmd, const char *key, int arg, const char *text) {
#ifdef TN_DEMO
  return true;
#endif
  DictionaryIterator *out;
  if (app_message_outbox_begin(&out) != APP_MSG_OK) return false;
  dict_write_uint8(out, MESSAGE_KEY_CMD, cmd);
  if (key) dict_write_cstring(out, MESSAGE_KEY_KEY, key);
  dict_write_int32(out, MESSAGE_KEY_ARG, arg);
  if (text) dict_write_cstring(out, MESSAGE_KEY_TEXT, text);
  return app_message_outbox_send() == APP_MSG_OK;
}

static void enqueue(uint8_t cmd, const char *key, int arg) {
  if (s_nqueue >= MAX_QUEUE) memmove(s_queue, s_queue + 1, sizeof(Op) * --s_nqueue);
  Op *op = &s_queue[s_nqueue++];
  op->cmd = cmd; op->arg = arg;
  snprintf(op->key, KEY_LEN, "%s", key);
  save_queue();
}

static void flush_queue(void) {
  if (!s_nqueue || !s_phone_up) return;
  Op op = s_queue[0];
  if (send_cmd(op.cmd, op.key, op.arg, NULL)) {
    memmove(s_queue, s_queue + 1, sizeof(Op) * --s_nqueue);
    save_queue();
  }
}

// A change the phone must make in Drive: sent now, or queued for when the phone is back.
static void act(uint8_t cmd, const char *key, int arg) {
  if (s_nqueue || !send_cmd(cmd, key, arg, NULL)) enqueue(cmd, key, arg);
}

// ---------------------------------------------------------------------------------------------------------------
// Windows
// ---------------------------------------------------------------------------------------------------------------

typedef enum { V_HOME, V_LIST, V_SCHED, V_DONE, V_NOTES } View;

typedef struct {
  Window *window;
  MenuLayer *menu;
  View view;
  int list;                 // V_LIST: which list
  int rows[MAX_ITEMS > MAX_NOTES ? MAX_ITEMS : MAX_NOTES];
  int nrows;
  bool extra;               // a first "+ Add" row
} Screen;

#define MAX_SCREENS 3
static Screen s_screens[MAX_SCREENS];
static int s_nscreens;
static Window *s_text_window;
static ScrollLayer *s_text_scroll;
static TextLayer *s_text_title, *s_text_body;
static char s_text_title_buf[48];
static char s_text_key[KEY_LEN];
static bool s_text_is_note;

static GColor accent(void) { return PBL_IF_COLOR_ELSE(GColorIslamicGreen, GColorBlack); }

static void build_rows(Screen *s) {
  s->nrows = 0;
  s->extra = false;
  if (s->view == V_LIST) {
#if defined(PBL_MICROPHONE)
    s->extra = true;
#endif
    for (int i = 0; i < s_nitems; i++) if (s_items[i].list == s->list && !(s_items[i].flags & F_DONE)) s->rows[s->nrows++] = i;
    for (int i = 0; i < s_nitems; i++) if (s_items[i].list == s->list && (s_items[i].flags & F_DONE)) s->rows[s->nrows++] = i;
  } else if (s->view == V_SCHED) {
    for (int i = 0; i < s_nitems; i++) if (s_items[i].due && !(s_items[i].flags & F_DONE)) s->rows[s->nrows++] = i;
    for (int a = 1; a < s->nrows; a++)                       // soonest first
      for (int b = a; b > 0 && s_items[s->rows[b]].due < s_items[s->rows[b - 1]].due; b--) {
        int t = s->rows[b]; s->rows[b] = s->rows[b - 1]; s->rows[b - 1] = t;
      }
  } else if (s->view == V_DONE) {
    for (int i = 0; i < s_nitems; i++) if (s_items[i].flags & F_DONE) s->rows[s->nrows++] = i;
  } else if (s->view == V_NOTES) {
#if defined(PBL_MICROPHONE)
    s->extra = true;
#endif
    for (int i = 0; i < s_nnotes; i++) s->rows[s->nrows++] = i;
  }
}

static void reload_all(void) {
  for (int i = 0; i < s_nscreens; i++) {
    build_rows(&s_screens[i]);
    menu_layer_reload_data(s_screens[i].menu);
  }
}

static Screen *screen_of(MenuLayer *menu) {
  for (int i = 0; i < s_nscreens; i++) if (s_screens[i].menu == menu) return &s_screens[i];
  return &s_screens[0];
}

// Home rows: [status] Scheduled, Completed, lists..., Notes
static int home_count(void) { return 3 + s_nlists + (s_status_code ? 1 : 0); }
typedef enum { H_STATUS, H_SCHED, H_DONE, H_LIST, H_NOTES } HomeRow;
static HomeRow home_row(int row, int *list) {
  if (s_status_code) { if (row == 0) return H_STATUS; row--; }
  if (row == 0) return H_SCHED;
  if (row == 1) return H_DONE;
  if (row - 2 < s_nlists) { *list = row - 2; return H_LIST; }
  return H_NOTES;
}

static uint16_t num_sections(MenuLayer *m, void *ctx) { return 1; }

static uint16_t num_rows(MenuLayer *m, uint16_t section, void *ctx) {
  Screen *s = screen_of(m);
  if (s->view == V_HOME) return home_count();
  int n = s->nrows + (s->extra ? 1 : 0);
  if (s->view == V_LIST) n++;                                 // "Clear completed" at the end
  return n ? n : 1;
}

static int16_t header_height(MenuLayer *m, uint16_t section, void *ctx) { return PBL_IF_ROUND_ELSE(32, 26); }

static void draw_header(GContext *ctx, const Layer *cell, uint16_t section, void *data) {
  Screen *s = screen_of((MenuLayer *)data);
  GRect b = layer_get_bounds(cell);
  graphics_context_set_fill_color(ctx, accent());
  graphics_fill_rect(ctx, b, 0, GCornerNone);
  const char *title = "Tasks & Notes";
  char buf[32];
  if (s->view == V_LIST && s->list < s_nlists) { snprintf(buf, sizeof(buf), "%s", s_lists[s->list].name); title = buf; }
  else if (s->view == V_SCHED) title = "Scheduled";
  else if (s->view == V_DONE) title = "Completed";
  else if (s->view == V_NOTES) title = "Notes";
  int ix = PBL_IF_ROUND_ELSE(b.size.w / 2 - 60, 6);
  draw_icon(ctx, s->view == V_HOME ? IC_TASKS : s->view == V_SCHED ? IC_SCHED : s->view == V_DONE ? IC_DONE :
            s->view == V_NOTES ? IC_NOTES : (s->list < s_nlists && s_lists[s->list].fam) ? IC_FAMILY : IC_LIST,
            GRect(ix, b.size.h / 2 - 8, 16, 16), GColorWhite);
  graphics_context_set_text_color(ctx, GColorWhite);
  graphics_draw_text(ctx, title, fonts_get_system_font(FONT_KEY_GOTHIC_18_BOLD),
                     GRect(ix + 22, b.size.h / 2 - 13, b.size.w - ix - 28, 22), GTextOverflowModeTrailingEllipsis,
                     GTextAlignmentLeft, NULL);
}

static int16_t cell_height(MenuLayer *m, MenuIndex *idx, void *ctx) {
#if defined(PBL_ROUND)
  if (menu_layer_is_index_selected(m, idx)) return 62;
#endif
  return PBL_IF_ROUND_ELSE(44, 46);
}

// One row: an icon (or checkbox), a title, a line under it, and an optional progress bar.
static void draw_row(GContext *ctx, const Layer *cell, Icon icon, bool check, bool done, const char *title,
                     const char *sub, int progress_of, int progress_done, bool highlighted) {
  GRect b = layer_get_bounds(cell);
  GColor fg = highlighted ? GColorWhite : GColorBlack;
  GColor bg = highlighted ? PBL_IF_COLOR_ELSE(GColorIslamicGreen, GColorBlack) : GColorWhite;
  int pad = PBL_IF_ROUND_ELSE(b.size.w / 8, 4);
  int ix = pad + 2, tx = pad + 30;
  if (check) draw_check(ctx, GPoint(ix + 11, b.size.h / 2), 8, done, fg, bg);
  else draw_icon(ctx, icon, GRect(ix, b.size.h / 2 - 11, 22, 22), highlighted ? GColorWhite : accent());
  GColor tc = done && !highlighted ? PBL_IF_COLOR_ELSE(GColorDarkGray, GColorBlack) : fg;
  graphics_context_set_text_color(ctx, tc);
  int w = b.size.w - tx - pad;
  bool two = sub && sub[0];
  graphics_draw_text(ctx, title, fonts_get_system_font(FONT_KEY_GOTHIC_18_BOLD),
                     GRect(tx, two ? 1 : b.size.h / 2 - 13, w, 22), GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
  if (two) {
    graphics_context_set_text_color(ctx, highlighted ? GColorWhite : PBL_IF_COLOR_ELSE(GColorDarkGray, GColorBlack));
    graphics_draw_text(ctx, sub, fonts_get_system_font(FONT_KEY_GOTHIC_14), GRect(tx, 21, w, 18),
                       GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
  }
  if (done && !highlighted) {                                // struck through, like a ticked reminder
    graphics_context_set_stroke_color(ctx, tc);
    int sw = graphics_text_layout_get_content_size(title, fonts_get_system_font(FONT_KEY_GOTHIC_18_BOLD),
                                                   GRect(0, 0, w, 22), GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft).w;
    int sy = two ? 13 : b.size.h / 2 - 1;
    graphics_draw_line(ctx, GPoint(tx, sy), GPoint(tx + sw, sy));
  }
  if (progress_of > 0) {                                     // the list's progress row
    int pw = w - 4, py = b.size.h - 6;
    graphics_context_set_stroke_color(ctx, fg);
    graphics_draw_round_rect(ctx, GRect(tx, py, pw, 4), 2);
    graphics_context_set_fill_color(ctx, highlighted ? GColorWhite : accent());
    graphics_fill_rect(ctx, GRect(tx, py, pw * progress_done / progress_of, 4), 2, GCornersAll);
  }
}

static void item_sub(Item *it, char *buf, int n, bool with_list) {
  char due[40];
  due_text(it->due, due, sizeof(due));
  const char *bang = F_PRIO(it->flags) == 3 ? "!!!" : F_PRIO(it->flags) == 2 ? "!!" : F_PRIO(it->flags) == 1 ? "!" : "";
  const char *list = with_list && it->list < s_nlists ? s_lists[it->list].name : "";
  buf[0] = '\0';
  const char *parts[4] = { bang, due, F_REPEAT(it->flags) ? "repeats" : "", list };
  for (int i = 0; i < 4; i++) {
    if (!parts[i][0]) continue;
    int len = strlen(buf);
    snprintf(buf + len, n - len, "%s%s", len ? (i == 1 ? " " : " - ") : "", parts[i]);
  }
}

static void draw_cell(GContext *ctx, const Layer *cell, MenuIndex *idx, void *data) {
  MenuLayer *m = data;
  Screen *s = screen_of(m);
  bool hl = menu_cell_layer_is_highlighted(cell);
  char sub[64];
  int row = idx->row;
  if (s->view == V_HOME) {
    int li = 0;
    switch (home_row(row, &li)) {
      case H_STATUS:
        draw_row(ctx, cell, IC_SYNC, false, false, s_status_code == 1 ? "Sign in" : s_status_code == 3 ? "Syncing..." : "Offline",
                 s_status, 0, 0, hl);
        return;
      case H_SCHED: {
        int n = 0;
        for (int i = 0; i < s_nitems; i++) if (s_items[i].due && !(s_items[i].flags & F_DONE)) n++;
        snprintf(sub, sizeof(sub), n == 1 ? "1 reminder" : "%d reminders", n);
        draw_row(ctx, cell, IC_SCHED, false, false, "Scheduled", sub, 0, 0, hl);
        return;
      }
      case H_DONE: {
        int n = 0;
        for (int i = 0; i < s_nitems; i++) if (s_items[i].flags & F_DONE) n++;
        snprintf(sub, sizeof(sub), "%d done", n);
        draw_row(ctx, cell, IC_DONE, false, false, "Completed", sub, 0, 0, hl);
        return;
      }
      case H_LIST: {
        List *l = &s_lists[li];
        snprintf(sub, sizeof(sub), "%d of %d left%s", l->open, l->total, l->fam ? " - Family" : "");
        draw_row(ctx, cell, l->fam ? IC_FAMILY : IC_LIST, false, false, l->name, sub, l->total, l->total - l->open, hl);
        return;
      }
      case H_NOTES:
        snprintf(sub, sizeof(sub), s_nnotes == 1 ? "1 note" : "%d notes", s_nnotes);
        draw_row(ctx, cell, IC_NOTES, false, false, "Notes", sub, 0, 0, hl);
        return;
    }
  }
  if (s->extra) {
    if (row == 0) {
      draw_row(ctx, cell, IC_PLUS, false, false, s->view == V_NOTES ? "New note" : "Add reminder", "Speak it", 0, 0, hl);
      return;
    }
    row--;
  }
  if (s->view == V_LIST && row == s->nrows) {
    draw_row(ctx, cell, IC_CLEAR, false, false, "Clear completed", NULL, 0, 0, hl);
    return;
  }
  if (row >= s->nrows) {
    draw_row(ctx, cell, s->view == V_NOTES ? IC_NOTE : IC_DONE, false, false,
             s->view == V_NOTES ? "No notes" : s->view == V_DONE ? "Nothing completed" : "No reminders", NULL, 0, 0, hl);
    return;
  }
  if (s->view == V_NOTES) {
    Note *n = &s_notes[s->rows[row]];
    char d[20];
    date_text(n->date, d, sizeof(d));
    snprintf(sub, sizeof(sub), "%s%s", d, n->fam ? " - Family" : "");
    draw_row(ctx, cell, IC_NOTE, false, false, n->title, sub, 0, 0, hl);
    return;
  }
  Item *it = &s_items[s->rows[row]];
  item_sub(it, sub, sizeof(sub), s->view != V_LIST);
  draw_row(ctx, cell, IC_DONE, true, it->flags & F_DONE, it->title, sub, 0, 0, hl);
}

// ---------------------------------------------------------------------------------------------------------------
// Reading a note or a reminder's details
// ---------------------------------------------------------------------------------------------------------------

static void text_window_update(void) {
  if (!s_text_window) return;
  GRect b = layer_get_bounds(window_get_root_layer(s_text_window));
  int pad = PBL_IF_ROUND_ELSE(b.size.w / 8, 6);
  int w = b.size.w - 2 * pad;
  text_layer_set_text(s_text_title, s_text_title_buf);
  GSize ts = text_layer_get_content_size(s_text_title);
  layer_set_frame(text_layer_get_layer(s_text_title), GRect(pad, PBL_IF_ROUND_ELSE(18, 4), w, ts.h + 6));
  bool have = strcmp(s_detail_key, s_text_key) == 0;
  text_layer_set_text(s_text_body, have ? (s_detail[0] ? s_detail : (s_text_is_note ? "" : "No details.")) : "Loading...");
  int y = PBL_IF_ROUND_ELSE(18, 4) + ts.h + 10;
  layer_set_frame(text_layer_get_layer(s_text_body), GRect(pad, y, w, 2000));
  GSize bs = text_layer_get_content_size(s_text_body);
  layer_set_frame(text_layer_get_layer(s_text_body), GRect(pad, y, w, bs.h + 8));
  scroll_layer_set_content_size(s_text_scroll, GSize(b.size.w, y + bs.h + PBL_IF_ROUND_ELSE(40, 16)));
}

static void text_window_load(Window *w) {
  Layer *root = window_get_root_layer(w);
  GRect b = layer_get_bounds(root);
  s_text_scroll = scroll_layer_create(b);
  scroll_layer_set_click_config_onto_window(s_text_scroll, w);
#if defined(PBL_ROUND)
  scroll_layer_set_paging(s_text_scroll, true);
#endif
  s_text_title = text_layer_create(GRect(0, 0, b.size.w, 40));
  text_layer_set_font(s_text_title, fonts_get_system_font(FONT_KEY_GOTHIC_24_BOLD));
  text_layer_set_text_color(s_text_title, PBL_IF_COLOR_ELSE(GColorIslamicGreen, GColorBlack));
  text_layer_set_background_color(s_text_title, GColorClear);
  s_text_body = text_layer_create(GRect(0, 40, b.size.w, 2000));
  text_layer_set_font(s_text_body, fonts_get_system_font(FONT_KEY_GOTHIC_18));
  text_layer_set_background_color(s_text_body, GColorClear);
#if defined(PBL_ROUND)
  text_layer_set_text_alignment(s_text_title, GTextAlignmentCenter);
  text_layer_set_text_alignment(s_text_body, GTextAlignmentCenter);
#endif
  scroll_layer_add_child(s_text_scroll, text_layer_get_layer(s_text_title));
  scroll_layer_add_child(s_text_scroll, text_layer_get_layer(s_text_body));
  layer_add_child(root, scroll_layer_get_layer(s_text_scroll));
  text_window_update();
}

static void text_window_unload(Window *w) {
  text_layer_destroy(s_text_title);
  text_layer_destroy(s_text_body);
  scroll_layer_destroy(s_text_scroll);
  window_destroy(s_text_window);
  s_text_window = NULL;
}

static void open_text(const char *key, const char *title, const char *subtitle, bool note) {
  snprintf(s_text_key, KEY_LEN, "%s", key);
  snprintf(s_text_title_buf, sizeof(s_text_title_buf), "%s", title);
  s_text_is_note = note;
  if (strcmp(s_detail_key, key) != 0) {
    s_detail_key[0] = '\0';
    s_detail[0] = '\0';
  }
  if (!note && subtitle && subtitle[0]) {
    // Shown at once from what the watch knows; the phone adds the list, repeat and notes.
    snprintf(s_detail, sizeof(s_detail), "%s", subtitle);
  }
  send_cmd(CMD_DETAIL, key, note ? 1 : 0, NULL);
  s_text_window = window_create();
  window_set_window_handlers(s_text_window, (WindowHandlers){ .load = text_window_load, .unload = text_window_unload });
  window_stack_push(s_text_window, true);
}

// ---------------------------------------------------------------------------------------------------------------
// Voice: new reminders, notes and lists (watches with a microphone)
// ---------------------------------------------------------------------------------------------------------------

#if defined(PBL_MICROPHONE)
static DictationSession *s_dictation;
static int s_dictate_cmd;
static char s_dictate_key[KEY_LEN];
static void dictated(DictationSession *session, DictationSessionStatus status, char *text, void *ctx) {
  if (status != DictationSessionStatusSuccess || !text || !text[0]) return;
  send_cmd(s_dictate_cmd, s_dictate_key[0] ? s_dictate_key : NULL, 0, text);
  snprintf(s_status, sizeof(s_status), "Saving to Mailflare...");
}
static void dictate(int cmd, const char *key) {
  if (!s_dictation) s_dictation = dictation_session_create(500, dictated, NULL);
  if (!s_dictation) return;
  s_dictate_cmd = cmd;
  snprintf(s_dictate_key, KEY_LEN, "%s", key ? key : "");
  dictation_session_start(s_dictation);
}
#endif

// ---------------------------------------------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------------------------------------------

static void push_screen(View view, int list);

static void toggle(int i) {
  Item *it = &s_items[i];
  bool done = !(it->flags & F_DONE);
  it->flags = done ? (it->flags | F_DONE) : (it->flags & ~F_DONE);
  if (it->list < s_nlists) {
    if (done && s_lists[it->list].open) s_lists[it->list].open--;
    else if (!done) s_lists[it->list].open++;
  }
  if (done) vibes_short_pulse();
  act(CMD_TOGGLE, it->key, done ? 1 : 0);
  save_all();
  for (int k = 0; k < s_nscreens; k++) layer_mark_dirty(menu_layer_get_layer(s_screens[k].menu));
}

static void select_click(MenuLayer *m, MenuIndex *idx, void *ctx) {
  Screen *s = screen_of(m);
  int row = idx->row;
  if (s->view == V_HOME) {
    int li = 0;
    switch (home_row(row, &li)) {
      case H_STATUS: send_cmd(CMD_SYNC, NULL, 0, NULL); return;
      case H_SCHED: push_screen(V_SCHED, 0); return;
      case H_DONE: push_screen(V_DONE, 0); return;
      case H_LIST: push_screen(V_LIST, li); return;
      case H_NOTES: push_screen(V_NOTES, 0); return;
    }
  }
  if (s->extra) {
    if (row == 0) {
#if defined(PBL_MICROPHONE)
      if (s->view == V_NOTES) dictate(CMD_NEW_NOTE, NULL);
      else dictate(CMD_ADD_ITEM, s_lists[s->list].key);
#endif
      return;
    }
    row--;
  }
  if (s->view == V_LIST && row == s->nrows) {
    act(CMD_CLEAR_DONE, s_lists[s->list].key, 0);
    // Gone from the watch at once; the phone removes them from Drive.
    int w = 0;
    for (int i = 0; i < s_nitems; i++) if (!(s_items[i].list == s->list && (s_items[i].flags & F_DONE))) s_items[w++] = s_items[i];
    s_lists[s->list].total = s_lists[s->list].open;
    s_nitems = w;
    save_all();
    reload_all();
    return;
  }
  if (row >= s->nrows) return;
  if (s->view == V_NOTES) {
    Note *n = &s_notes[s->rows[row]];
    open_text(n->key, n->title, NULL, true);
    return;
  }
  toggle(s->rows[row]);
}

// Hold SELECT: the actions for the row (or the screen).
static ActionMenuLevel *s_action_root;
static ActionMenu *s_action_menu;
typedef struct { int kind; int index; } ActionCtx;
static ActionCtx s_action_ctx;
enum { A_SYNC = 1, A_NEW_LIST, A_NEW_NOTE, A_DETAILS, A_DELETE_ITEM, A_DELETE_NOTE, A_ADD_ITEM };

static void action_performed(ActionMenu *menu, const ActionMenuItem *item, void *ctx) {
  int kind = (int)action_menu_item_get_action_data(item);
  int i = s_action_ctx.index;
  switch (kind) {
    case A_SYNC: s_status_code = 3; snprintf(s_status, sizeof(s_status), "Syncing..."); send_cmd(CMD_SYNC, NULL, 0, NULL); reload_all(); break;
#if defined(PBL_MICROPHONE)
    case A_NEW_LIST: dictate(CMD_NEW_LIST, NULL); break;
    case A_NEW_NOTE: dictate(CMD_NEW_NOTE, NULL); break;
    case A_ADD_ITEM: dictate(CMD_ADD_ITEM, s_lists[i].key); break;
#endif
    case A_DETAILS: {
      Item *it = &s_items[i];
      char sub[64];
      item_sub(it, sub, sizeof(sub), false);
      open_text(it->key, it->title, sub, false);
      break;
    }
    case A_DELETE_ITEM: {
      act(CMD_DELETE_ITEM, s_items[i].key, 0);
      int l = s_items[i].list;
      if (l < s_nlists) { if (!(s_items[i].flags & F_DONE) && s_lists[l].open) s_lists[l].open--; if (s_lists[l].total) s_lists[l].total--; }
      memmove(&s_items[i], &s_items[i + 1], sizeof(Item) * (s_nitems - i - 1));
      s_nitems--;
      save_all();
      reload_all();
      break;
    }
    case A_DELETE_NOTE:
      act(CMD_DELETE_NOTE, s_notes[i].key, 0);
      memmove(&s_notes[i], &s_notes[i + 1], sizeof(Note) * (s_nnotes - i - 1));
      s_nnotes--;
      save_all();
      reload_all();
      break;
  }
}

static void long_click(MenuLayer *m, MenuIndex *idx, void *ctx) {
  Screen *s = screen_of(m);
  int row = idx->row;
  if (s_action_root) action_menu_hierarchy_destroy(s_action_root, NULL, NULL);
  s_action_root = action_menu_level_create(4);
  s_action_ctx.index = 0;
  if (s->view == V_HOME) {
    action_menu_level_add_action(s_action_root, "Sync now", action_performed, (void *)A_SYNC);
#if defined(PBL_MICROPHONE)
    action_menu_level_add_action(s_action_root, "New list", action_performed, (void *)A_NEW_LIST);
    action_menu_level_add_action(s_action_root, "New note", action_performed, (void *)A_NEW_NOTE);
    int li = 0;
    if (home_row(row, &li) == H_LIST) {
      s_action_ctx.index = li;
      action_menu_level_add_action(s_action_root, "Add reminder", action_performed, (void *)A_ADD_ITEM);
    }
#endif
  } else {
    if (s->extra) row--;
    if (row < 0 || row >= s->nrows) { action_menu_level_add_action(s_action_root, "Sync now", action_performed, (void *)A_SYNC); }
    else if (s->view == V_NOTES) {
      s_action_ctx.index = s->rows[row];
      action_menu_level_add_action(s_action_root, "Delete note", action_performed, (void *)A_DELETE_NOTE);
    } else {
      s_action_ctx.index = s->rows[row];
      action_menu_level_add_action(s_action_root, "Details", action_performed, (void *)A_DETAILS);
      action_menu_level_add_action(s_action_root, "Delete", action_performed, (void *)A_DELETE_ITEM);
    }
  }
  ActionMenuConfig config = {
    .root_level = s_action_root,
    .colors = { .background = PBL_IF_COLOR_ELSE(GColorIslamicGreen, GColorBlack), .foreground = GColorWhite },
    .align = ActionMenuAlignCenter
  };
  s_action_menu = action_menu_open(&config);
}

static void screen_load(Window *w) {
  Screen *s = window_get_user_data(w);
  Layer *root = window_get_root_layer(w);
  s->menu = menu_layer_create(layer_get_bounds(root));
  menu_layer_set_callbacks(s->menu, s->menu, (MenuLayerCallbacks){
    .get_num_sections = num_sections, .get_num_rows = num_rows, .get_header_height = header_height,
    .draw_header = draw_header, .get_cell_height = cell_height, .draw_row = draw_cell,
    .select_click = select_click, .select_long_click = long_click
  });
  menu_layer_set_highlight_colors(s->menu, PBL_IF_COLOR_ELSE(GColorIslamicGreen, GColorBlack), GColorWhite);
  menu_layer_set_click_config_onto_window(s->menu, w);
  layer_add_child(root, menu_layer_get_layer(s->menu));
  build_rows(s);
}

static void screen_unload(Window *w) {
  Screen *s = window_get_user_data(w);
  menu_layer_destroy(s->menu);
  window_destroy(s->window);
  s_nscreens--;
}

static void push_screen(View view, int list) {
  if (s_nscreens >= MAX_SCREENS) return;
  Screen *s = &s_screens[s_nscreens++];
  memset(s, 0, sizeof(*s));
  s->view = view;
  s->list = list;
  s->window = window_create();
  window_set_user_data(s->window, s);
  window_set_window_handlers(s->window, (WindowHandlers){ .load = screen_load, .unload = screen_unload });
  window_stack_push(s->window, true);
}

// ---------------------------------------------------------------------------------------------------------------
// Alerts: a reminder's due time wakes the watch (up to 8 at a time, the most the watch allows)
// ---------------------------------------------------------------------------------------------------------------

static uint32_t key_hash(const char *k) {
  uint32_t h = 2166136261u;
  for (; *k; k++) h = (h ^ (uint8_t)*k) * 16777619u;
  return h & 0x7fffffff;
}

static void schedule_alerts(void) {
  wakeup_cancel_all();
  time_t now = time(NULL);
  int scheduled = 0;
  uint32_t after = now + 30;
  while (scheduled < 8) {
    int best = -1;
    for (int i = 0; i < s_nitems; i++) {
      Item *it = &s_items[i];
      if ((it->flags & F_DONE) || !it->due || it->due < after) continue;
      if (best < 0 || it->due < s_items[best].due) best = i;
    }
    if (best < 0) break;
    WakeupId id = wakeup_schedule(s_items[best].due, (int32_t)key_hash(s_items[best].key), true);
    if (id >= 0) scheduled++;
    after = s_items[best].due + 61;                          // the watch keeps wakeups at least a minute apart
  }
}

static Window *s_alert_window;
static int s_alert_item = -1;

static void alert_update(Layer *layer, GContext *ctx) {
  GRect b = layer_get_bounds(layer);
  graphics_context_set_fill_color(ctx, PBL_IF_COLOR_ELSE(GColorIslamicGreen, GColorBlack));
  graphics_fill_rect(ctx, b, 0, GCornerNone);
  if (s_alert_item < 0) return;
  Item *it = &s_items[s_alert_item];
  int pad = PBL_IF_ROUND_ELSE(b.size.w / 7, 8);
  draw_icon(ctx, IC_TASKS, GRect((b.size.w - 20) / 2 - 14, PBL_IF_ROUND_ELSE(18, 10), 28, 28), GColorWhite);
  graphics_context_set_text_color(ctx, GColorWhite);
  graphics_draw_text(ctx, it->title, fonts_get_system_font(FONT_KEY_GOTHIC_24_BOLD), GRect(pad, 44, b.size.w - 2 * pad - 20, 60),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);
  char sub[64], due[40];
  due_text(it->due, due, sizeof(due));
  snprintf(sub, sizeof(sub), "%s\n%s", it->list < s_nlists ? s_lists[it->list].name : "", due);
  graphics_draw_text(ctx, sub, fonts_get_system_font(FONT_KEY_GOTHIC_18), GRect(pad, 104, b.size.w - 2 * pad - 20, 44),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);
  // The buttons, drawn where they are: a tick beside SELECT, a clock beside DOWN (snooze 10 minutes).
  int bx = b.size.w - PBL_IF_ROUND_ELSE(30, 22);
  graphics_context_set_fill_color(ctx, PBL_IF_COLOR_ELSE(GColorDarkGreen, GColorWhite));
  graphics_fill_rect(ctx, GRect(bx - 4, b.size.h / 2 - 16, 30, 32), 8, GCornersLeft);
  graphics_fill_rect(ctx, GRect(bx - 4, b.size.h - PBL_IF_ROUND_ELSE(70, 40), 30, 32), 8, GCornersLeft);
  GColor ink = PBL_IF_COLOR_ELSE(GColorWhite, GColorBlack);
  draw_icon(ctx, IC_DONE, GRect(bx, b.size.h / 2 - 10, 20, 20), ink);
  draw_icon(ctx, IC_SNOOZE, GRect(bx, b.size.h - PBL_IF_ROUND_ELSE(64, 34), 20, 20), ink);
}

static void alert_done(ClickRecognizerRef r, void *ctx) {
  if (s_alert_item >= 0 && !(s_items[s_alert_item].flags & F_DONE)) toggle(s_alert_item);
  window_stack_remove(s_alert_window, true);
}
static void alert_snooze(ClickRecognizerRef r, void *ctx) {
  if (s_alert_item >= 0) {
    Item *it = &s_items[s_alert_item];
    it->due = time(NULL) + 10 * 60;
    act(CMD_SNOOZE, it->key, 10);
    save_all();
    schedule_alerts();
  }
  window_stack_remove(s_alert_window, true);
}
static void alert_clicks(void *ctx) {
  window_single_click_subscribe(BUTTON_ID_SELECT, alert_done);
  window_single_click_subscribe(BUTTON_ID_DOWN, alert_snooze);
}
static void alert_load(Window *w) {
  Layer *root = window_get_root_layer(w);
  Layer *l = layer_create(layer_get_bounds(root));
  layer_set_update_proc(l, alert_update);
  layer_add_child(root, l);
  window_set_user_data(w, l);
}
static void alert_unload(Window *w) {
  layer_destroy(window_get_user_data(w));
  window_destroy(w);
  s_alert_window = NULL;
}
static void show_alert(int item) {
  s_alert_item = item;
  if (!s_alert_window) {
    s_alert_window = window_create();
    window_set_click_config_provider(s_alert_window, alert_clicks);
    window_set_window_handlers(s_alert_window, (WindowHandlers){ .load = alert_load, .unload = alert_unload });
    window_stack_push(s_alert_window, true);
  }
  static const uint32_t pattern[] = { 300, 150, 300, 150, 500 };
  vibes_enqueue_custom_pattern((VibePattern){ .durations = pattern, .num_segments = ARRAY_LENGTH(pattern) });
}
static void wakeup_fired(WakeupId id, int32_t cookie) {
  for (int i = 0; i < s_nitems; i++) if ((int32_t)key_hash(s_items[i].key) == cookie) { show_alert(i); break; }
  schedule_alerts();
}

// ---------------------------------------------------------------------------------------------------------------
// From the phone: a snapshot of lists, reminders and notes, details, and how sign-in and sync are going
// ---------------------------------------------------------------------------------------------------------------

static void read_str(const uint8_t **p, const uint8_t *end, char *dst, int max) {
  int len = *p < end ? **p : 0;
  (*p)++;
  int n = len < max - 1 ? len : max - 1;
  if (*p + len > end) { dst[0] = '\0'; *p = end; return; }
  memcpy(dst, *p, n);
  dst[n] = '\0';
  *p += len;
}
static uint32_t read_u32(const uint8_t **p) {
  const uint8_t *b = *p;
  *p += 4;
  return b[0] | (b[1] << 8) | (b[2] << 16) | ((uint32_t)b[3] << 24);
}

static void parse_records(const uint8_t *p, int len) {
  const uint8_t *end = p + len;
  while (p + 12 <= end) {
    char type = *p++;
    char key[KEY_LEN];
    memcpy(key, p, 10); key[10] = '\0'; p += 10;
    if (type == 'L') {
      if (p + 3 > end) return;
      List tmp = { .fam = p[0], .open = p[1], .total = p[2] };
      p += 3;
      read_str(&p, end, tmp.name, sizeof(tmp.name));
      memcpy(tmp.key, key, KEY_LEN);
      if (s_in_lists < MAX_LISTS) s_lists[s_in_lists++] = tmp;
    } else if (type == 'I') {
      if (p + 6 > end) return;
      Item tmp = { .list = p[0], .flags = p[1] };
      p += 2;
      tmp.due = read_u32(&p);
      read_str(&p, end, tmp.title, sizeof(tmp.title));
      memcpy(tmp.key, key, KEY_LEN);
      if (s_in_items < MAX_ITEMS) s_items[s_in_items++] = tmp;
    } else if (type == 'N') {
      if (p + 5 > end) return;
      Note tmp = { .fam = p[0] };
      p += 1;
      tmp.date = read_u32(&p);
      read_str(&p, end, tmp.title, sizeof(tmp.title));
      memcpy(tmp.key, key, KEY_LEN);
      if (s_in_notes < MAX_NOTES) s_notes[s_in_notes++] = tmp;
    } else {
      return;
    }
  }
}

static void inbox(DictionaryIterator *iter, void *ctx) {
#ifdef TN_DEMO
  return;                                                    // screenshots: keep the sample lists and notes
#endif
  s_phone_up = true;
  Tuple *st = dict_find(iter, MESSAGE_KEY_STATUS);
  if (st) {
    s_status_code = st->value->int32;
    Tuple *t = dict_find(iter, MESSAGE_KEY_TEXT);
    snprintf(s_status, sizeof(s_status), "%s", t ? t->value->cstring : "");
    if (s_status_code == 0) flush_queue();
    reload_all();
    return;
  }
  Tuple *kind = dict_find(iter, MESSAGE_KEY_KIND);
  if (!kind) return;
  switch (kind->value->int32) {
    case 1: {                                                // a snapshot starts
      s_in_lists = s_in_items = s_in_notes = 0;
      Tuple *w = dict_find(iter, MESSAGE_KEY_WHO);
      if (w) snprintf(s_who, sizeof(s_who), "%s", w->value->cstring);
      // Arrays are refilled in place; the screens redraw once the snapshot is whole.
      s_nlists = s_nitems = s_nnotes = 0;
      break;
    }
    case 2: {
      Tuple *d = dict_find(iter, MESSAGE_KEY_DATA);
      if (d) parse_records(d->value->data, d->length);
      break;
    }
    case 3:                                                  // the snapshot is complete
      s_nlists = s_in_lists; s_nitems = s_in_items; s_nnotes = s_in_notes;
      for (int i = 0; i < s_nitems; i++) if (s_items[i].list >= s_nlists) s_items[i].list = 255;
      save_all();
      schedule_alerts();
      reload_all();
      flush_queue();
      break;
    case 4: {                                                // details of a note or reminder
      Tuple *k = dict_find(iter, MESSAGE_KEY_KEY);
      Tuple *t = dict_find(iter, MESSAGE_KEY_TEXT);
      if (!k) break;
      snprintf(s_detail_key, KEY_LEN, "%s", k->value->cstring);
      if (s_text_window && !s_text_is_note && strcmp(s_text_key, s_detail_key) == 0) {
        // A reminder: keep the due line shown at first, then the list, repeat and notes from the phone.
        char first[48];
        int fl = 0;
        while (s_detail[fl] && s_detail[fl] != '\n' && fl < (int)sizeof(first) - 1) { first[fl] = s_detail[fl]; fl++; }
        first[fl] = '\0';
        const char *more = t ? (const char *)t->value : "";
        snprintf(s_detail, sizeof(s_detail), "%s%s%s", first, (first[0] && more[0]) ? "\n" : "", more);
      } else {
        snprintf(s_detail, sizeof(s_detail), "%s", t ? t->value->cstring : "");
      }
      text_window_update();
      break;
    }
  }
}

static void outbox_sent(DictionaryIterator *iter, void *ctx) {
  s_phone_up = true;
  flush_queue();
}
static void outbox_failed(DictionaryIterator *iter, AppMessageResult reason, void *ctx) { s_phone_up = false; }

static void connection(bool connected) {
  s_phone_up = connected;
  if (connected) { send_cmd(CMD_SYNC, NULL, 0, NULL); }
}

// ---------------------------------------------------------------------------------------------------------------
// Demo (TN_DEMO=1 pebble build): a sample family's lists and notes, touring the screens for the store screenshots
// ---------------------------------------------------------------------------------------------------------------

#ifdef TN_DEMO
static void demo_list(int i, const char *k, const char *name, bool fam, int open, int total) {
  List *l = &s_lists[i]; snprintf(l->key, KEY_LEN, "%s", k); snprintf(l->name, sizeof(l->name), "%s", name);
  l->fam = fam; l->open = open; l->total = total;
}
static void demo_item(int i, const char *k, int list, const char *title, int flags, int due_in_min) {
  Item *it = &s_items[i]; snprintf(it->key, KEY_LEN, "%s", k); snprintf(it->title, sizeof(it->title), "%s", title);
  it->list = list; it->flags = flags; it->due = due_in_min ? time(NULL) + due_in_min * 60 : 0;
}
static void demo_note(int i, const char *k, const char *title, bool fam, int age_h) {
  Note *n = &s_notes[i]; snprintf(n->key, KEY_LEN, "%s", k); snprintf(n->title, sizeof(n->title), "%s", title);
  n->fam = fam; n->date = time(NULL) - age_h * 3600;
}
static void load_demo(void) {
  demo_list(0, "l000000001", "Reminders", false, 3, 4);
  demo_list(1, "l000000002", "Groceries", true, 4, 6);
  demo_list(2, "l000000003", "Weekend projects", false, 2, 3);
  s_nlists = 3;
  demo_item(0, "i000000001", 0, "Call the dentist", (2 << 4), 95);
  demo_item(1, "i000000002", 0, "Renew car registration", (1 << 4), 60 * 26);
  demo_item(2, "i000000003", 0, "Water the plants", (2 << 1), 60 * 5);
  demo_item(3, "i000000004", 0, "Pay the water bill", F_DONE, 0);
  demo_item(4, "i000000005", 1, "Milk", F_FAM, 0);
  demo_item(5, "i000000006", 1, "Eggs", F_FAM, 0);
  demo_item(6, "i000000007", 1, "Coffee beans", F_FAM, 0);
  demo_item(7, "i000000008", 1, "Apples", F_FAM, 0);
  demo_item(8, "i000000009", 1, "Bread", F_FAM | F_DONE, 0);
  demo_item(9, "i000000010", 1, "Spinach", F_FAM | F_DONE, 0);
  demo_item(10, "i000000011", 2, "Fix the garden gate", 0, 60 * 50);
  demo_item(11, "i000000012", 2, "Hang the shelves", 0, 0);
  demo_item(12, "i000000013", 2, "Clean the gutters", F_DONE, 0);
  s_nitems = 13;
  demo_note(0, "n000000001", "Gift ideas for Mom", false, 2);
  demo_note(1, "n000000002", "Wi-Fi password for guests", true, 26);
  demo_note(2, "n000000003", "Pancake recipe", true, 70);
  demo_note(3, "n000000004", "Book club picks", false, 200);
  s_nnotes = 4;
  s_status_code = 0; s_status[0] = '\0';
}
static int s_demo_step;
static void demo_tick(void *data) {
  s_demo_step++;
  switch (s_demo_step) {
    case 1: push_screen(V_LIST, 1); break;                                  // Groceries
    case 2: window_stack_pop(false); push_screen(V_SCHED, 0); break;        // Scheduled
    case 3: {                                                               // a reminder's details
      window_stack_pop(false);
      snprintf(s_detail_key, KEY_LEN, "i000000001");
      snprintf(s_detail, sizeof(s_detail), "Today, 11:35 AM\nList: Reminders\nPriority: !!\n\nAsk about the 3 PM opening on Friday.");
      open_text("i000000001", "Call the dentist", NULL, false);
      break;
    }
    case 4: window_stack_pop(false); push_screen(V_NOTES, 0); break;        // Notes
    case 5: {                                                               // a note
      window_stack_pop(false);
      snprintf(s_detail_key, KEY_LEN, "n000000003");
      snprintf(s_detail, sizeof(s_detail), "1 1/2 cups flour\n3 1/2 tsp baking powder\n1 tbsp sugar\n1 1/4 cups milk\n1 egg\n3 tbsp butter, melted");
      open_text("n000000003", "Pancake recipe", NULL, true);
      break;
    }
    case 6: window_stack_pop(false); show_alert(0); break;                  // an alert
  }
  if (s_demo_step < 6) app_timer_register(8000, demo_tick, NULL);
}
#endif

static void init(void) {
#ifdef TN_DEMO
  load_demo();
#else
  load_all();
#endif
  push_screen(V_HOME, 0);
  app_message_register_inbox_received(inbox);
  app_message_register_outbox_sent(outbox_sent);
  app_message_register_outbox_failed(outbox_failed);
  app_message_open(512, 512);
  connection_service_subscribe((ConnectionHandlers){ .pebble_app_connection_handler = connection });
  s_phone_up = connection_service_peek_pebble_app_connection();
  wakeup_service_subscribe(wakeup_fired);
#ifdef TN_DEMO
  app_timer_register(8000, demo_tick, NULL);
#else
  if (launch_reason() == APP_LAUNCH_WAKEUP) {
    WakeupId id; int32_t cookie;
    if (wakeup_get_launch_event(&id, &cookie)) wakeup_fired(id, cookie);
  }
#endif
}

static void deinit(void) {
  if (s_action_root) action_menu_hierarchy_destroy(s_action_root, NULL, NULL);
#if defined(PBL_MICROPHONE)
  if (s_dictation) dictation_session_destroy(s_dictation);
#endif
}

int main(void) {
  init();
  app_event_loop();
  deinit();
}
