// Clock for Pebble — the watch side.
//
// Everything from Mailflare's Clock (clock.williamsfyi.com) on the wrist: the next alarm, alarms (on/off, time,
// repeat, snooze, label, new, delete), the timer, the stopwatch with laps, Bedtime, and world clocks. The phone script
// (src/pkjs/index.js) keeps it in sync with the person's Clock on the Worker, so a change here shows on every device
// and the other way round. The watch also wakes itself for the next alarms, the timer and the wake-up alarm, so it
// rings and vibrates even with the phone out of reach; Snooze and Stop then go to Clock as soon as the phone is back.
//
// All the pictures (bell, hourglass, stopwatch, moon, globe, timer ring, Bedtime dial, the little day and night
// faces of the world clock) are drawn here by hand with the graphics calls, in Clock's and Mailflare's colours.

#include <pebble.h>

// ---------------------------------------------------------------------------------------------------------------
// The clock as the phone last sent it
// ---------------------------------------------------------------------------------------------------------------

// The original Pebble and Pebble Steel (aplite) have a quarter of the memory of the later watches: there the app
// keeps fewer of each thing and draws some screens more simply (LITE). Everything still works the same.
#if defined(PBL_PLATFORM_APLITE)
#define LITE 1
#define LITE_CH 8                         // longest choice list without the city picker
#define MAX_ALARMS 10
#define MAX_CITIES 5
#define MAX_LAPS 6
#define MAX_RINGS 2
#define MAX_NEXT 4
#else
#define MAX_ALARMS 24
#define MAX_CITIES 12
#define MAX_LAPS 20
#define MAX_RINGS 4
#define MAX_NEXT 8
#define LITE_CH 30
#endif
#define MAX_CHUNKS 14                     // pieces of up to PCHUNK bytes kept in persistent storage

#define LABEL PBL_IF_BW_ELSE(22, 26)
typedef struct { char id[25]; uint8_t h, m, mask, en, sn; char label[LABEL]; int32_t next, snoozed; } Alarm;
typedef struct { char id[25]; char name[20]; int16_t off; } City;
typedef struct { char key[32]; char kind[10]; char label[26]; uint8_t snooze; } Ring;
typedef struct { int32_t at; char kind[10]; char label[26]; char key[32]; } Next;

typedef struct {
  bool have;
  int16_t home_off;
  Alarm alarms[MAX_ALARMS]; int n_alarms;
  uint8_t tstate; int32_t tdur, tends, trem_ms;                 // timer: 0 idle, 1 running, 2 paused
  uint8_t swrun; int32_t sw_ms; int laps_total; int32_t laps[MAX_LAPS]; int n_laps;
  uint8_t bsetup, ben, bbh, bbm, bwh, bwm, bmask, brem; int16_t blast, bavg; int32_t bnext;
  City cities[MAX_CITIES]; int n_cities;
  Ring rings[MAX_RINGS]; int n_rings;
  Next next[MAX_NEXT]; int n_next;
} Data;
static Data D;

static int32_t s_sw_base;                 // when sw_ms was true (ms since the app started)
static time_t s_t0;
static char s_line[160];                 // the line being read (the clock arrives in pieces, see feed())
static int s_line_len, s_chunks;
static int s_status = -1;                 // -1 nothing yet, 0 fine, 1 signed out, 2 problem, 3 syncing
static char s_status_text[124];

enum { CMD_SYNC = 1, CMD_TOGGLE, CMD_DELETE, CMD_SAVE_ALARM, CMD_STOP, CMD_SNOOZE, CMD_TIMER_START, CMD_TIMER_PAUSE,
  CMD_TIMER_RESUME, CMD_TIMER_CANCEL, CMD_SW_START, CMD_SW_STOP, CMD_SW_LAP, CMD_SW_RESET, CMD_BEDTIME,
  CMD_CITY_LIST, CMD_CITY_ADD, CMD_CITY_REMOVE, CMD_TIMER_ADD };

#define PKEY_LEN 1
#define PKEY_BLOB 10
#define PCHUNK 240

// Milliseconds since the app started (32-bit maths only: the original Pebble has no room for 64-bit division).
static int32_t now_ms(void) { time_t s; uint16_t ms; time_ms(&s, &ms); return (int32_t)(s - s_t0) * 1000 + ms; }

// ---------------------------------------------------------------------------------------------------------------
// Colours and fonts
// ---------------------------------------------------------------------------------------------------------------

#define COL_ALARM   PBL_IF_COLOR_ELSE(GColorCobaltBlue, GColorBlack)
#define COL_TIMER   PBL_IF_COLOR_ELSE(GColorWindsorTan, GColorBlack)
#define COL_SW      PBL_IF_COLOR_ELSE(GColorIslamicGreen, GColorBlack)
#define COL_BED     PBL_IF_COLOR_ELSE(GColorIndigo, GColorBlack)
#define COL_WORLD   PBL_IF_COLOR_ELSE(GColorMidnightGreen, GColorBlack)
#define COL_RING    PBL_IF_COLOR_ELSE(GColorDarkCandyAppleRed, GColorBlack)
#define COL_SUB     PBL_IF_COLOR_ELSE(GColorDarkGray, GColorBlack)
#define COL_TRACK   PBL_IF_COLOR_ELSE(GColorLightGray, GColorBlack)
#define COL_BEST    PBL_IF_COLOR_ELSE(GColorIslamicGreen, GColorBlack)
#define COL_WORST   PBL_IF_COLOR_ELSE(GColorRed, GColorBlack)

static GFont F14, F14B, F18B, F24B, F28B, FL20, FL28, FL32, FL42;
static bool s_big;                        // Pebble Time 2 and Round 2: more room

static void fonts_init(void) {
  F14 = fonts_get_system_font(FONT_KEY_GOTHIC_14);
  F14B = fonts_get_system_font(FONT_KEY_GOTHIC_14_BOLD);
  F18B = fonts_get_system_font(FONT_KEY_GOTHIC_18_BOLD);
  F24B = fonts_get_system_font(FONT_KEY_GOTHIC_24_BOLD);
  F28B = fonts_get_system_font(FONT_KEY_GOTHIC_28_BOLD);
  FL20 = fonts_get_system_font(FONT_KEY_LECO_20_BOLD_NUMBERS);
  FL28 = fonts_get_system_font(FONT_KEY_LECO_28_LIGHT_NUMBERS);
  FL32 = fonts_get_system_font(FONT_KEY_LECO_32_BOLD_NUMBERS);
  FL42 = fonts_get_system_font(FONT_KEY_LECO_42_NUMBERS);
}

static void text(GContext *ctx, const char *s, GFont f, GRect r, GTextAlignment a, GColor c) {
  graphics_context_set_text_color(ctx, c);
  graphics_draw_text(ctx, s, f, r, GTextOverflowModeTrailingEllipsis, a, NULL);
}
static int text_w(const char *s, GFont f) {
  return graphics_text_layout_get_content_size(s, f, GRect(0, 0, 400, 60), GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft).w;
}

// ---------------------------------------------------------------------------------------------------------------
// Hand-drawn pictures
// ---------------------------------------------------------------------------------------------------------------

static void fill_tri(GContext *ctx, GPoint a, GPoint b, GPoint c) {
  GPoint pts[3] = { a, b, c };
  GPathInfo info = { .num_points = 3, .points = pts };
  GPath *p = gpath_create(&info);
  if (!p) return;
  gpath_draw_filled(ctx, p);
  gpath_draw_outline(ctx, p);
  gpath_destroy(p);
}

static void stroke(GContext *ctx, GColor c, int w) {
  graphics_context_set_stroke_color(ctx, c);
  graphics_context_set_fill_color(ctx, c);
  graphics_context_set_stroke_width(ctx, w);
}

// A bell: round shoulders, flared lip, clapper and the little knob on top.
static void icon_bell(GContext *ctx, GPoint c, int s, GColor col) {
  stroke(ctx, col, 1);
  int r = s * 2 / 5;
  graphics_fill_circle(ctx, GPoint(c.x, c.y - s / 6), r);
  graphics_fill_rect(ctx, GRect(c.x - r, c.y - s / 6, 2 * r + 1, s / 3), 0, GCornerNone);
  fill_tri(ctx, GPoint(c.x - r, c.y + s / 6), GPoint(c.x - s / 2, c.y + s / 4), GPoint(c.x - r, c.y));
  fill_tri(ctx, GPoint(c.x + r, c.y + s / 6), GPoint(c.x + s / 2, c.y + s / 4), GPoint(c.x + r, c.y));
  graphics_fill_rect(ctx, GRect(c.x - s / 2, c.y + s / 6, s + 1, s / 8 + 1), 1, GCornersAll);
  graphics_fill_circle(ctx, GPoint(c.x, c.y + s / 3 + 1), s / 10 + 1);
  graphics_fill_circle(ctx, GPoint(c.x, c.y - s / 2 - 1), s / 12 + 1);
}

// An alarm clock: a round face with two bells on top, legs and hands at ten past ten.
static void icon_alarm(GContext *ctx, GPoint c, int s, GColor col) {
  int r = s * 3 / 8;
  stroke(ctx, col, 2);
  graphics_draw_circle(ctx, c, r);
  graphics_fill_circle(ctx, GPoint(c.x - r + 1, c.y - r + 1), s / 7 + 1);
  graphics_fill_circle(ctx, GPoint(c.x + r - 1, c.y - r + 1), s / 7 + 1);
  graphics_draw_line(ctx, GPoint(c.x - r / 2, c.y + r), GPoint(c.x - r + 1, c.y + r + s / 8));
  graphics_draw_line(ctx, GPoint(c.x + r / 2, c.y + r), GPoint(c.x + r - 1, c.y + r + s / 8));
  graphics_draw_line(ctx, c, GPoint(c.x, c.y - r * 2 / 3));
  graphics_draw_line(ctx, c, GPoint(c.x + r / 2, c.y + 1));
}

// An hourglass: two glass halves, sand at the bottom, a cap and a base.
static void icon_hourglass(GContext *ctx, GPoint c, int s, GColor col) {
  int w = s * 2 / 5, h = s / 2;
  stroke(ctx, col, 2);
  graphics_draw_line(ctx, GPoint(c.x - w, c.y - h), GPoint(c.x + w, c.y - h));
  graphics_draw_line(ctx, GPoint(c.x - w, c.y + h), GPoint(c.x + w, c.y + h));
  graphics_context_set_stroke_width(ctx, 1);
  graphics_draw_line(ctx, GPoint(c.x - w + 2, c.y - h), GPoint(c.x + 1, c.y));
  graphics_draw_line(ctx, GPoint(c.x + w - 2, c.y - h), GPoint(c.x - 1, c.y));
  graphics_draw_line(ctx, GPoint(c.x - w + 2, c.y + h), GPoint(c.x + 1, c.y));
  graphics_draw_line(ctx, GPoint(c.x + w - 2, c.y + h), GPoint(c.x - 1, c.y));
  fill_tri(ctx, GPoint(c.x - w + 3, c.y + h - 1), GPoint(c.x + w - 3, c.y + h - 1), GPoint(c.x, c.y + h / 3));
  fill_tri(ctx, GPoint(c.x - w / 2, c.y - h / 2 + 1), GPoint(c.x + w / 2, c.y - h / 2 + 1), GPoint(c.x, c.y - 2));
}

// A stopwatch: the case, the crown and its button, and one hand.
static void icon_stopwatch(GContext *ctx, GPoint c, int s, GColor col) {
  int r = s * 3 / 8;
  GPoint m = GPoint(c.x, c.y + s / 10);
  stroke(ctx, col, 2);
  graphics_draw_circle(ctx, m, r);
  graphics_fill_rect(ctx, GRect(c.x - s / 8, m.y - r - s / 6, s / 4 + 1, s / 8), 1, GCornersAll);
  graphics_draw_line(ctx, GPoint(m.x + r * 2 / 3, m.y - r * 2 / 3), GPoint(m.x + r, m.y - r));
  graphics_draw_line(ctx, m, GPoint(m.x + r / 3, m.y - r * 2 / 3));
  graphics_fill_circle(ctx, m, 1);
}

// A crescent moon: a full disc with a second disc in the background colour taken out of it.
static void icon_moon(GContext *ctx, GPoint c, int s, GColor col, GColor bg) {
  graphics_context_set_fill_color(ctx, col);
  graphics_fill_circle(ctx, c, s * 2 / 5);
  graphics_context_set_fill_color(ctx, bg);
  graphics_fill_circle(ctx, GPoint(c.x + s / 4, c.y - s / 6), s * 2 / 5 - 1);
}

// A sun: a disc and eight rays.
static void icon_sun(GContext *ctx, GPoint c, int s, GColor col) {
  stroke(ctx, col, 1);
  graphics_fill_circle(ctx, c, s / 5 + 1);
  GRect box = GRect(c.x - s / 2, c.y - s / 2, s, s);
  GRect inner = grect_inset(box, GEdgeInsets(s / 6));
  for (int i = 0; i < 8; i++) {
    int32_t a = DEG_TO_TRIGANGLE(i * 45);
    graphics_draw_line(ctx, gpoint_from_polar(inner, GOvalScaleModeFitCircle, a), gpoint_from_polar(box, GOvalScaleModeFitCircle, a));
  }
}

// A globe: the outline, the equator, two latitudes and a meridian drawn as a narrow ellipse.
static void icon_globe(GContext *ctx, GPoint c, int s, GColor col) {
  int r = s * 2 / 5;
  stroke(ctx, col, 1);
  graphics_context_set_stroke_width(ctx, 2);
  graphics_draw_circle(ctx, c, r);
  graphics_context_set_stroke_width(ctx, 1);
  graphics_draw_line(ctx, GPoint(c.x - r, c.y), GPoint(c.x + r, c.y));
  graphics_draw_line(ctx, GPoint(c.x - r * 4 / 5, c.y - r / 2), GPoint(c.x + r * 4 / 5, c.y - r / 2));
  graphics_draw_line(ctx, GPoint(c.x - r * 4 / 5, c.y + r / 2), GPoint(c.x + r * 4 / 5, c.y + r / 2));
  graphics_draw_line(ctx, GPoint(c.x, c.y - r), GPoint(c.x, c.y + r));
  graphics_draw_arc(ctx, GRect(c.x - r / 2, c.y - r, r + 1, 2 * r + 1), GOvalScaleModeFitCircle, 0, TRIG_MAX_ANGLE);
}

static void icon_plus(GContext *ctx, GPoint c, int s, GColor col) {
  stroke(ctx, col, 3);
  graphics_draw_line(ctx, GPoint(c.x - s / 2, c.y), GPoint(c.x + s / 2, c.y));
  graphics_draw_line(ctx, GPoint(c.x, c.y - s / 2), GPoint(c.x, c.y + s / 2));
}
static void icon_play(GContext *ctx, GPoint c, int s, GColor col) {
  stroke(ctx, col, 1);
  fill_tri(ctx, GPoint(c.x - s / 3, c.y - s / 2), GPoint(c.x - s / 3, c.y + s / 2), GPoint(c.x + s / 2, c.y));
}
static void icon_pause(GContext *ctx, GPoint c, int s, GColor col) {
  stroke(ctx, col, 1);
  graphics_fill_rect(ctx, GRect(c.x - s / 2, c.y - s / 2, s / 3 + 1, s + 1), 1, GCornersAll);
  graphics_fill_rect(ctx, GRect(c.x + s / 6, c.y - s / 2, s / 3 + 1, s + 1), 1, GCornersAll);
}
static void icon_stop(GContext *ctx, GPoint c, int s, GColor col) {
  stroke(ctx, col, 1);
  graphics_fill_rect(ctx, GRect(c.x - s / 2, c.y - s / 2, s + 1, s + 1), 2, GCornersAll);
}
static void icon_x(GContext *ctx, GPoint c, int s, GColor col) {
  stroke(ctx, col, 3);
  graphics_draw_line(ctx, GPoint(c.x - s / 2, c.y - s / 2), GPoint(c.x + s / 2, c.y + s / 2));
  graphics_draw_line(ctx, GPoint(c.x + s / 2, c.y - s / 2), GPoint(c.x - s / 2, c.y + s / 2));
}
// A lap flag: a pole and a pennant.
static void icon_flag(GContext *ctx, GPoint c, int s, GColor col) {
  stroke(ctx, col, 2);
  graphics_draw_line(ctx, GPoint(c.x - s / 3, c.y - s / 2), GPoint(c.x - s / 3, c.y + s / 2));
  graphics_context_set_stroke_width(ctx, 1);
  fill_tri(ctx, GPoint(c.x - s / 3, c.y - s / 2), GPoint(c.x - s / 3, c.y + 1), GPoint(c.x + s / 2, c.y - s / 4));
}
// Reset: three quarters of a circle with an arrow head.
static void icon_reset(GContext *ctx, GPoint c, int s, GColor col) {
  stroke(ctx, col, 2);
  int r = s / 2;
  graphics_draw_arc(ctx, GRect(c.x - r, c.y - r, 2 * r + 1, 2 * r + 1), GOvalScaleModeFitCircle, DEG_TO_TRIGANGLE(60), DEG_TO_TRIGANGLE(350));
  graphics_context_set_stroke_width(ctx, 1);
  fill_tri(ctx, GPoint(c.x + 1, c.y - r - 4), GPoint(c.x + 1, c.y - r + 4), GPoint(c.x + 6, c.y - r));
}
// Up and down arrows for the time picker.
#ifdef LITE
static void arrow(GContext *ctx, GPoint c, int s, bool up, GColor col) {
  stroke(ctx, col, 1);
  for (int k = 0; k < s; k++) { int y = up ? c.y + s / 2 - s + 1 + k : c.y - s / 2 + s - 1 - k; graphics_draw_line(ctx, GPoint(c.x - k, y), GPoint(c.x + k, y)); }
}
#else
static void arrow(GContext *ctx, GPoint c, int s, bool up, GColor col) {
  stroke(ctx, col, 1);
  if (up) fill_tri(ctx, GPoint(c.x - s, c.y + s / 2), GPoint(c.x + s, c.y + s / 2), GPoint(c.x, c.y - s / 2));
  else fill_tri(ctx, GPoint(c.x - s, c.y - s / 2), GPoint(c.x + s, c.y - s / 2), GPoint(c.x, c.y + s / 2));
}
#endif
// An on/off switch.
static void draw_switch(GContext *ctx, GPoint c, bool on, GColor col, GColor bg) {
  GRect r = GRect(c.x - 13, c.y - 7, 26, 15);
  graphics_context_set_fill_color(ctx, on ? col : COL_TRACK);
#ifdef PBL_COLOR
  graphics_fill_rect(ctx, r, 7, GCornersAll);
#else
  if (on) graphics_fill_rect(ctx, r, 7, GCornersAll);
  else { graphics_context_set_stroke_color(ctx, col); graphics_context_set_stroke_width(ctx, 1); graphics_draw_round_rect(ctx, r, 7); }
#endif
  graphics_context_set_fill_color(ctx, on ? bg : PBL_IF_COLOR_ELSE(GColorWhite, col));
  graphics_fill_circle(ctx, GPoint(on ? r.origin.x + 18 : r.origin.x + 7, c.y), 5);
}
// The round icon badge used on the main list: a disc in the section's colour with the picture in white.
typedef enum { PIC_ALARM, PIC_TIMER, PIC_SW, PIC_BED, PIC_WORLD, PIC_BELL, PIC_PLUS } Pic;
static void badge(GContext *ctx, GPoint c, int r, Pic p, GColor col, bool sel) {
  GColor disc = sel ? GColorWhite : col, ink = sel ? col : GColorWhite;
#ifndef PBL_COLOR
  disc = sel ? GColorWhite : GColorBlack; ink = sel ? GColorBlack : GColorWhite;
#endif
  graphics_context_set_fill_color(ctx, disc);
  graphics_fill_circle(ctx, c, r);
  int s = r * 3 / 2;
  switch (p) {
    case PIC_ALARM: icon_alarm(ctx, c, s, ink); break;
    case PIC_TIMER: icon_hourglass(ctx, c, s, ink); break;
    case PIC_SW: icon_stopwatch(ctx, c, s, ink); break;
    case PIC_BED: icon_moon(ctx, GPoint(c.x - 1, c.y + 1), s, ink, disc); break;
    case PIC_WORLD: icon_globe(ctx, c, s, ink); break;
    case PIC_BELL: icon_bell(ctx, c, s, ink); break;
    case PIC_PLUS: icon_plus(ctx, c, s / 2, ink); break;
  }
}

#ifdef LITE
// The original Pebble: words in place of most pictures, so everything fits in its memory.
#define icon_alarm(...) do {} while (0)
#define icon_hourglass(...) do {} while (0)
#define icon_stopwatch(...) do {} while (0)
#define icon_moon(...) do {} while (0)
#define icon_sun(...) do {} while (0)
#define icon_globe(...) do {} while (0)
#define badge(...) do {} while (0)
#define BADGE(r) 0
#else
#define BADGE(r) (r)
#endif

// A band across the top in the section's colour, with the title. Returns where the content starts.
static int header(GContext *ctx, GRect b, GColor col, const char *title) {
  int h = PBL_IF_ROUND_ELSE(b.size.h / 5 + 2, s_big ? 30 : 24);
  graphics_context_set_fill_color(ctx, col);
  graphics_fill_rect(ctx, GRect(0, 0, b.size.w, h), 0, GCornerNone);
  text(ctx, title, F18B, GRect(0, h - 22, b.size.w, 22), GTextAlignmentCenter, GColorWhite);
  return h;
}

#ifdef LITE
// The original Pebble's screens: the header, then a few centred lines, each in its own font.
static void card(GContext *ctx, Layer *l, const char *title, const char **ln, const GFont *f, int n) {
  GRect b = layer_get_bounds(l);
  graphics_context_set_fill_color(ctx, GColorWhite);
  graphics_fill_rect(ctx, b, 0, GCornerNone);
  int y = header(ctx, b, GColorBlack, title) + 4;
  graphics_context_set_text_color(ctx, GColorBlack);
  for (int i = 0; i < n; i++) {
    GRect r = GRect(4, y, b.size.w - 8, 80);
    r.size.h = graphics_text_layout_get_content_size(ln[i], f[i], r, GTextOverflowModeWordWrap, GTextAlignmentCenter).h + 5;
    graphics_draw_text(ctx, ln[i], f[i], r, GTextOverflowModeWordWrap, GTextAlignmentCenter, NULL);
    y += r.size.h;
  }
}
#endif

// ---------------------------------------------------------------------------------------------------------------
// Time words
// ---------------------------------------------------------------------------------------------------------------

static const char *DAY3[] = { "Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat" };
static const char *DAYS[] = { "Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday" };

static int disp_h(int h) { if (clock_is_24h_style()) return h; int x = h % 12; return x ? x : 12; }
static const char *ampm(int h) { return clock_is_24h_style() ? "" : (h < 12 ? "AM" : "PM"); }
// "6:40" (or "06:40" with 24-hour time) into buf.
static void hm_text(char *buf, size_t n, int h, int m) {
  if (clock_is_24h_style()) snprintf(buf, n, "%02d:%02d", h, m);
  else snprintf(buf, n, "%d:%02d", disp_h(h), m);
}
// "6:40 AM" into buf.
static void time_words(char *buf, size_t n, int h, int m) {
  char t[8]; hm_text(t, sizeof t, h, m);
  if (clock_is_24h_style()) snprintf(buf, n, "%s", t); else snprintf(buf, n, "%s %s", t, ampm(h));
}
static void repeat_words(char *buf, size_t n, uint8_t mask, bool lng) {
  if (!mask) { snprintf(buf, n, "%s", lng ? "Never" : ""); return; }
  if (mask == 0x7f) { snprintf(buf, n, "%s", lng ? "Every day" : "every day"); return; }
  if (mask == 0x3e) { snprintf(buf, n, "%s", lng ? "Weekdays" : "weekdays"); return; }
  if (mask == 0x41) { snprintf(buf, n, "%s", lng ? "Weekends" : "weekends"); return; }
  int c = 0, only = 0;
  for (int i = 0; i < 7; i++) if (mask & (1 << i)) { c++; only = i; }
  if (c == 1) { snprintf(buf, n, "%s%s", lng ? "Every " : "every ", DAYS[only]); return; }
  buf[0] = 0;
  for (int i = 0; i < 7; i++) if (mask & (1 << i)) { strncat(buf, DAY3[i], n - strlen(buf) - 1); strncat(buf, " ", n - strlen(buf) - 1); }
  if (strlen(buf)) buf[strlen(buf) - 1] = 0;
}
// "10 hr 58 min", "5 min", "under a minute".
static void span_words(char *buf, size_t n, int32_t secs) {
  if (secs < 60) { snprintf(buf, n, "under a minute"); return; }
  int mins = (secs + 59) / 60, h = mins / 60, m = mins % 60;
  if (h >= 24) snprintf(buf, n, "%d d %d hr", h / 24, h % 24);
  else if (h) snprintf(buf, n, "%d hr %d min", h, m);
  else snprintf(buf, n, "%d min", m);
}
// 4:59 or 1:04:59
static void hms_text(char *buf, size_t n, int32_t secs) {
  if (secs < 0) secs = 0;
  int h = secs / 3600, m = (secs / 60) % 60, s = secs % 60;
  if (h) snprintf(buf, n, "%d:%02d:%02d", h, m, s); else snprintf(buf, n, "%d:%02d", m, s);
}
static void sleep_words(char *buf, size_t n, int mins) { snprintf(buf, n, "%d hr %d min", mins / 60, mins % 60); }

// The next time h:m comes round on one of the days in mask (any day when mask is 0), from the watch's own clock.
static time_t next_local(int h, int m, uint8_t mask) {
  time_t now = time(NULL);
  for (int k = 0; k < 9; k++) {
    struct tm t = *localtime(&now);
    t.tm_hour = h; t.tm_min = m; t.tm_sec = 0; t.tm_mday += k;
    time_t c = mktime(&t);
    if (c <= now) continue;
    if (mask && !(mask & (1 << localtime(&c)->tm_wday))) continue;
    return c;
  }
  return 0;
}

// What rings next: the Worker's own answer when the phone gave one, else worked out from the alarms on the watch.
typedef struct { time_t at; const char *label; const char *kind; int alarm; } NextUp;
static NextUp next_up(void) {
  NextUp best = { 0, NULL, NULL, -1 };
  time_t now = time(NULL);
  for (int i = 0; i < D.n_next; i++) {
    if (D.next[i].at <= now || !strcmp(D.next[i].kind, "timer")) continue;
    if (!best.at || D.next[i].at < best.at) {
      best.at = D.next[i].at; best.label = D.next[i].label; best.kind = D.next[i].kind; best.alarm = -1;
      for (int k = 0; k < D.n_alarms; k++) if (D.alarms[k].id[0] && !strcmp(D.next[i].key + 6, D.alarms[k].id)) best.alarm = k;
    }
  }
  if (best.at) return best;
  for (int i = 0; i < D.n_alarms; i++) {
    Alarm *a = &D.alarms[i];
    if (!a->en) continue;
    time_t t = a->snoozed > now ? a->snoozed : next_local(a->h, a->m, a->mask);
    if (t && (!best.at || t < best.at)) { best.at = t; best.label = a->label; best.kind = "alarm"; best.alarm = i; }
  }
  if (D.bsetup && D.ben) {
    time_t t = next_local(D.bwh, D.bwm, D.bmask);
    if (t && (!best.at || t < best.at)) { best.at = t; best.label = "Wake Up"; best.kind = "bedtime"; best.alarm = -1; }
  }
  return best;
}

// ---------------------------------------------------------------------------------------------------------------
// Reading the clock the phone sent (one line per thing, tab-separated; see pack() in index.js)
// ---------------------------------------------------------------------------------------------------------------

static char *field(char **p) {
  char *s = *p;
  if (!s) return "";
  char *t = s;
  while (*t && *t != '\t') t++;
  if (!*t) t = NULL;
  if (t) { *t = 0; *p = t + 1; } else *p = NULL;
  return s;
}
static void copy(char *dst, const char *src, size_t n) { strncpy(dst, src, n - 1); dst[n - 1] = 0; }

static void sort_alarms(void) {
  for (int i = 1; i < D.n_alarms; i++) {
    Alarm a = D.alarms[i]; int j = i - 1;
    while (j >= 0 && D.alarms[j].h * 60 + D.alarms[j].m > a.h * 60 + a.m) { D.alarms[j + 1] = D.alarms[j]; j--; }
    D.alarms[j + 1] = a;
  }
}

// How each kind of line maps onto the clock: the fields in order, and where each one goes.
enum { F_S, F_B, F_H, F_I, F_X };          // text, byte, short, int, skip
typedef struct { uint8_t t, n; uint16_t off; } Fd;
#define FS(st, f) { F_S, sizeof(((st *)0)->f), offsetof(st, f) }
#define FB(st, f) { F_B, 0, offsetof(st, f) }
#define FH(st, f) { F_H, 0, offsetof(st, f) }
#define FI(st, f) { F_I, 0, offsetof(st, f) }
static const Fd F_A[] = { FS(Alarm, id), FB(Alarm, h), FB(Alarm, m), FB(Alarm, mask), FB(Alarm, en), FB(Alarm, sn), FS(Alarm, label), FI(Alarm, next), FI(Alarm, snoozed) };
static const Fd F_C[] = { FS(City, id), FS(City, name), FH(City, off) };
static const Fd F_R[] = { FS(Ring, key), FS(Ring, kind), FS(Ring, label), FB(Ring, snooze) };
static const Fd F_N[] = { FI(Next, at), FS(Next, kind), FS(Next, label), FS(Next, key) };
static const Fd F_T[] = { FB(Data, tstate), FI(Data, tdur), FI(Data, tends), FI(Data, trem_ms) };
static const Fd F_W[] = { FB(Data, swrun), FI(Data, sw_ms), FI(Data, laps_total) };
static const Fd F_B_[] = { FB(Data, bsetup), FB(Data, ben), FB(Data, bbh), FB(Data, bbm), FB(Data, bwh), FB(Data, bwm), FB(Data, bmask), FH(Data, blast), FH(Data, bavg), FI(Data, bnext), FB(Data, brem) };
static const Fd F_H_[] = { FH(Data, home_off) };
static const Fd F_L[] = { { F_X, 0, 0 } };

static void read_fields(char **p, uint8_t *base, const Fd *f, int n) {
  for (int i = 0; i < n; i++) {
    char *v = field(p);
    uint8_t *dst = base + f[i].off;
    switch (f[i].t) {
      case F_S: copy((char *)dst, v, f[i].n); break;
      case F_B: *dst = atoi(v); break;
      case F_H: *(int16_t *)dst = atoi(v); break;
      case F_I: *(int32_t *)dst = atoi(v); break;
    }
  }
}

// One line of the clock (cut up in place).
static void parse_line(char *line) {
  char *p = line;
  char k = field(&p)[0];
  uint8_t *base = (uint8_t *)&D;
  int *count = NULL, max = 0, stride = 0;
  const Fd *f = NULL; int n = 0;
  #define USE(tab) (f = tab, n = ARRAY_LENGTH(tab))
  switch (k) {
    case 'H': USE(F_H_); D.have = true; break;
    case 'T': USE(F_T); break;
    case 'W': USE(F_W); s_sw_base = now_ms(); break;
    case 'B': USE(F_B_); break;
    case 'A': USE(F_A); base = (uint8_t *)D.alarms; count = &D.n_alarms; max = MAX_ALARMS; stride = sizeof(Alarm); break;
    case 'C': USE(F_C); base = (uint8_t *)D.cities; count = &D.n_cities; max = MAX_CITIES; stride = sizeof(City); break;
    case 'R': USE(F_R); base = (uint8_t *)D.rings; count = &D.n_rings; max = MAX_RINGS; stride = sizeof(Ring); break;
    case 'N': USE(F_N); base = (uint8_t *)D.next; count = &D.n_next; max = MAX_NEXT; stride = sizeof(Next); break;
    case 'L': USE(F_L); break;
    default: return;
  }
  if (count) { if (*count >= max) return; base += stride * (*count)++; }
  read_fields(&p, base, f, n);
  if (k == 'L' && D.n_laps < MAX_LAPS) D.laps[D.n_laps++] = atoi(field(&p));
}

// The clock is read as it arrives, a line at a time, so the watch never holds a second copy of it.
static void feed_begin(void) { memset(&D, 0, sizeof D); s_line_len = 0; }
static void feed(const char *s, int n) {
  for (int i = 0; i < n; i++) {
    if (s[i] == '\n') { s_line[s_line_len] = 0; parse_line(s_line); s_line_len = 0; }
    else if (s_line_len < (int)sizeof s_line - 1) s_line[s_line_len++] = s[i];
  }
}
static void feed_end(void) {
  if (s_line_len) { s_line[s_line_len] = 0; parse_line(s_line); s_line_len = 0; }
  sort_alarms();
}
// The pieces the phone last sent are kept, so the clock (and its wake-ups) are there with the phone away.
static bool load_saved(void) {
  int n = persist_exists(PKEY_LEN) ? persist_read_int(PKEY_LEN) : 0;
  if (n <= 0 || n > MAX_CHUNKS) return false;
  char buf[PCHUNK];
  feed_begin();
  for (int i = 0; i < n; i++) {
    int len = persist_get_size(PKEY_BLOB + i);
    if (len <= 0 || len > PCHUNK) return false;
    persist_read_data(PKEY_BLOB + i, buf, len);
    feed(buf, len);
  }
  feed_end();
  return true;
}
static void forget_all(void) {
  persist_delete(PKEY_LEN);
  memset(&D, 0, sizeof D);
  wakeup_cancel_all();
}

// ---------------------------------------------------------------------------------------------------------------
// Commands to the phone, queued so none are lost while the phone is away
// ---------------------------------------------------------------------------------------------------------------

typedef struct { uint8_t cmd; char key[32]; int32_t arg; char txt[48]; } Cmd;
#ifdef LITE
#define OUTQ 3
#else
#define OUTQ 6
#endif
static Cmd s_out[OUTQ];
static int s_outn;
static bool s_out_busy;
static AppTimer *s_out_retry;

static void out_flush(void);
static void out_retry_cb(void *d) { s_out_retry = NULL; out_flush(); }
static void out_flush(void) {
#ifdef CK_DEMO
  s_outn = 0; return;
#endif
  if (s_out_busy || !s_outn) return;
  DictionaryIterator *it;
  if (app_message_outbox_begin(&it) != APP_MSG_OK) return;
  Cmd *c = &s_out[0];
  dict_write_uint8(it, MESSAGE_KEY_CMD, c->cmd);
  if (c->key[0]) dict_write_cstring(it, MESSAGE_KEY_KEY, c->key);
  dict_write_int32(it, MESSAGE_KEY_ARG, c->arg);
  if (c->txt[0]) dict_write_cstring(it, MESSAGE_KEY_TEXT, c->txt);
  if (app_message_outbox_send() == APP_MSG_OK) s_out_busy = true;
}
static void send_cmd(uint8_t cmd, const char *key, int32_t arg, const char *txt) {
  if (s_outn == OUTQ) { memmove(&s_out[0], &s_out[1], sizeof(Cmd) * (OUTQ - 1)); s_outn--; }
  Cmd *c = &s_out[s_outn++];
  c->cmd = cmd; c->arg = arg;
  copy(c->key, key ? key : "", sizeof c->key);
  copy(c->txt, txt ? txt : "", sizeof c->txt);
  out_flush();
}
static void outbox_sent(DictionaryIterator *it, void *ctx) {
  s_out_busy = false;
  if (s_outn) { memmove(&s_out[0], &s_out[1], sizeof(Cmd) * (OUTQ - 1)); s_outn--; }
  out_flush();
}
static void outbox_failed(DictionaryIterator *it, AppMessageResult reason, void *ctx) {
  s_out_busy = false;
  if (!s_out_retry) s_out_retry = app_timer_register(3000, out_retry_cb, NULL);
}

// ---------------------------------------------------------------------------------------------------------------
// Windows (declared here, made in init)
// ---------------------------------------------------------------------------------------------------------------

// Each screen but the main list is made when it opens and freed once it has closed, so only the screens on show
// take memory (the original Pebble has little to spare).
enum { SC_ALARMS, SC_WORLD, SC_CH, SC_REP, SC_TIMER, SC_SW, SC_BED, SC_RING, SC_TP, SC_N };
typedef struct { Window *w; MenuLayer *m; Layer *l; } Scr;
static Scr SC[SC_N];
static Window *s_main_w;
static MenuLayer *s_main_m;
#define s_alarms_w SC[SC_ALARMS].w
#define s_alarms_m SC[SC_ALARMS].m
#define s_world_w SC[SC_WORLD].w
#define s_world_m SC[SC_WORLD].m
#define s_ch_w SC[SC_CH].w
#define s_ch_m SC[SC_CH].m
#define s_rep_w SC[SC_REP].w
#define s_rep_m SC[SC_REP].m
#define s_timer_w SC[SC_TIMER].w
#define s_timer_l SC[SC_TIMER].l
#define s_sw_w SC[SC_SW].w
#define s_sw_l SC[SC_SW].l
#define s_bed_w SC[SC_BED].w
#define s_bed_l SC[SC_BED].l
#define s_ring_w SC[SC_RING].w
#define s_ring_l SC[SC_RING].l
#define s_tp_w SC[SC_TP].w
#define s_tp_l SC[SC_TP].l
static void ensure(int id);
static void scr_gone(void *d);

static bool on_stack(Window *w) { return w && window_stack_contains_window(w); }
static void push(Window *w) {
  if (on_stack(w)) window_stack_remove(w, false);
  window_stack_push(w, true);
}
static void open_scr(int id) { ensure(id); push(SC[id].w); }

static void refresh_all(void) {
  if (s_main_m) menu_layer_reload_data(s_main_m);
  if (on_stack(s_alarms_w)) menu_layer_reload_data(s_alarms_m);
  if (on_stack(s_world_w)) menu_layer_reload_data(s_world_m);
  if (on_stack(s_timer_w)) layer_mark_dirty(s_timer_l);
  if (on_stack(s_sw_w)) layer_mark_dirty(s_sw_l);
  if (on_stack(s_bed_w)) layer_mark_dirty(s_bed_l);
}

// ---------------------------------------------------------------------------------------------------------------
// Ringing: the watch's own wake-ups and what Clock says is going off
// ---------------------------------------------------------------------------------------------------------------

static char s_ring_key[32], s_ring_kind[10], s_ring_label[26];
static bool s_ring_snooze;
static time_t s_ring_since;
static AppTimer *s_vibe_timer;
static char s_done_key[32];               // the ring just stopped here, so a late copy from the phone doesn't reopen it
static time_t s_done_at;

static const uint32_t VIBE[] = { 500, 250, 500, 250, 800 };
static void vibe_cb(void *d) {
  s_vibe_timer = NULL;
  if (!on_stack(s_ring_w)) return;
  time_t on = time(NULL) - s_ring_since;
  if (on > 10 * 60) return;                 // the phone and Clock carry on; the watch goes quiet after 10 minutes
  vibes_enqueue_custom_pattern((VibePattern){ .durations = VIBE, .num_segments = ARRAY_LENGTH(VIBE) });
  light_enable_interaction();
  s_vibe_timer = app_timer_register(on < 3 * 60 ? 3500 : 10000, vibe_cb, NULL);
}

static void ring_show(const char *key, const char *kind, const char *label, bool snooze) {
  if (on_stack(s_ring_w) && !strcmp(s_ring_key, key)) return;
  copy(s_ring_key, key, sizeof s_ring_key);
  copy(s_ring_kind, kind, sizeof s_ring_kind);
  copy(s_ring_label, label, sizeof s_ring_label);
  s_ring_snooze = snooze;
  s_ring_since = time(NULL);
#ifdef LITE
  // An alarm must always show: on the original Pebble, close the screens on top of the main list if it needs the room.
  if (heap_bytes_free() < 520)
    for (int k = 0; k < SC_N; k++) if (k != SC_RING && SC[k].w) { if (on_stack(SC[k].w)) window_stack_remove(SC[k].w, false); scr_gone((void *)k); }
#endif
  open_scr(SC_RING);
  if (s_vibe_timer) app_timer_cancel(s_vibe_timer);
  s_vibe_timer = NULL;
  vibe_cb(NULL);
}

static void ring_end(bool snooze) {
  copy(s_done_key, s_ring_key, sizeof s_done_key);
  s_done_at = time(NULL);
  vibes_cancel();
  if (s_vibe_timer) { app_timer_cancel(s_vibe_timer); s_vibe_timer = NULL; }
  send_cmd(snooze ? CMD_SNOOZE : CMD_STOP, s_ring_key, 0, NULL);
  // Show the change straight away; the phone confirms it.
  for (int i = 0; i < D.n_rings; i++) if (!strcmp(D.rings[i].key, s_ring_key)) { D.rings[i] = D.rings[--D.n_rings]; break; }
  if (!strcmp(s_ring_kind, "timer")) D.tstate = 0;
  window_stack_remove(s_ring_w, true);
  refresh_all();
}

// After new data: open a ring Clock reports, or close one that was stopped on another device.
static void check_rings(void) {
  time_t now = time(NULL);
  if (on_stack(s_ring_w) && now - s_ring_since > 30) {
    bool still = false;
    for (int i = 0; i < D.n_rings; i++) if (!strcmp(D.rings[i].key, s_ring_key)) still = true;
    if (!still) {
      vibes_cancel();
      window_stack_remove(s_ring_w, true);
    }
  }
  for (int i = 0; i < D.n_rings; i++) {
    Ring *r = &D.rings[i];
    if (!strcmp(r->key, s_done_key) && now - s_done_at < 90) continue;
    if (!on_stack(s_ring_w)) { ring_show(r->key, r->kind, r->label, r->snooze); break; }
  }
}

// The watch wakes itself for what Clock will ring next (up to 8), so it rings even away from the phone.
static void schedule_wakeups(void) {
#ifndef CK_DEMO
  wakeup_cancel_all();
  time_t now = time(NULL);
  int made = 0;
  for (int i = 0; i < D.n_next && made < 8; i++) {
    if (D.next[i].at <= now + 20) continue;
    bool dup = false;
    for (int j = 0; j < i; j++) if (D.next[j].at == D.next[i].at) dup = true;
    if (dup) continue;
    if (wakeup_schedule(D.next[i].at, i, false) >= 0) made++;
  }
#endif
}

// A wake-up came round: find what it was for (the one due closest to now) and ring.
static void wakeup_ring(void) {
  time_t now = time(NULL);
  int best = -1; int32_t gap = 0;
  for (int i = 0; i < D.n_next; i++) {
    int32_t g = D.next[i].at > now ? D.next[i].at - now : now - D.next[i].at;
    if (best < 0 || g < gap) { best = i; gap = g; }
  }
  if (best >= 0 && gap < 180) {
    Next *x = &D.next[best];
    bool sn = true;
    if (!strcmp(x->kind, "timer")) sn = false;
    for (int i = 0; i < D.n_alarms; i++) if (!strcmp(x->key + (strncmp(x->key, "alarm:", 6) ? 0 : 6), D.alarms[i].id)) sn = D.alarms[i].sn;
    ring_show(x->key, x->kind, x->label, sn);
  } else ring_show("alarm", "alarm", "Alarm", true);
}
static void wakeup_handler(WakeupId id, int32_t cookie) { wakeup_ring(); }

// ---------------------------------------------------------------------------------------------------------------
// The ring screen: a red band with the bell and the time, the alarm's name, Snooze (UP) and Stop (SELECT / DOWN)
// ---------------------------------------------------------------------------------------------------------------

static void pill(GContext *ctx, GRect r, const char *s, GColor bg, GColor fg) {
  graphics_context_set_fill_color(ctx, bg);
  graphics_fill_rect(ctx, r, r.size.h / 2, GCornersAll);
  text(ctx, s, F18B, GRect(r.origin.x, r.origin.y + (r.size.h - 24) / 2, r.size.w, 24), GTextAlignmentCenter, fg);
}

#ifdef LITE
static void ring_draw(Layer *l, GContext *ctx) {
  char t[12];
  time_t now = time(NULL); struct tm *lt = localtime(&now);
  time_words(t, sizeof t, lt->tm_hour, lt->tm_min);
  const char *ln[] = { t, s_ring_label, s_ring_snooze ? "UP snooze\nSELECT or DOWN stop" : "SELECT or DOWN stop" };
  const GFont f[] = { F28B, F24B, F18B };
  card(ctx, l, !strcmp(s_ring_kind, "timer") ? "Timer done" : !strcmp(s_ring_kind, "bedtime") ? "Good morning" : "Alarm", ln, f, 3);
}
#else
static void ring_draw(Layer *l, GContext *ctx) {
  GRect b = layer_get_bounds(l);
  int band = b.size.h * 9 / 20;
  graphics_context_set_fill_color(ctx, GColorWhite);
  graphics_fill_rect(ctx, b, 0, GCornerNone);
  graphics_context_set_fill_color(ctx, COL_RING);
  graphics_fill_rect(ctx, GRect(0, 0, b.size.w, band), 0, GCornerNone);
  // a few hand-drawn "ringing" strokes beside the bell
  int bs = s_big ? 40 : 30;
  GPoint bc = GPoint(b.size.w / 2, band / 2 + PBL_IF_ROUND_ELSE(8, 2));
  if (!strcmp(s_ring_kind, "bedtime")) icon_sun(ctx, bc, bs, GColorWhite);   // Bedtime's wake-up: the sun comes up
  else icon_bell(ctx, bc, bs, GColorWhite);
  stroke(ctx, GColorWhite, 2);
  for (int s = -1; s <= 1; s += 2) {
    graphics_draw_line(ctx, GPoint(bc.x + s * (bs / 2 + 5), bc.y - bs / 4), GPoint(bc.x + s * (bs / 2 + 10), bc.y - bs / 3));
    graphics_draw_line(ctx, GPoint(bc.x + s * (bs / 2 + 6), bc.y), GPoint(bc.x + s * (bs / 2 + 12), bc.y));
  }
  char t[12];
  time_t now = time(NULL); struct tm *lt = localtime(&now);
  time_words(t, sizeof t, lt->tm_hour, lt->tm_min);
  text(ctx, t, F18B, GRect(0, PBL_IF_ROUND_ELSE(band - 26, 2), b.size.w, 22), GTextAlignmentCenter, GColorWhite);
  int y = band + 4;
  text(ctx, s_ring_label, F24B, GRect(8, y, b.size.w - 16, 30), GTextAlignmentCenter, GColorBlack);
  const char *sub = !strcmp(s_ring_kind, "timer") ? "Timer done" : !strcmp(s_ring_kind, "bedtime") ? "Good morning" : "Alarm";
  text(ctx, sub, F18B, GRect(8, y + 28, b.size.w - 16, 22), GTextAlignmentCenter, COL_SUB);
  int pw = s_big ? 96 : 76, ph = s_big ? 30 : 26;
  int py = b.size.h - ph - PBL_IF_ROUND_ELSE(22, 8);
  if (s_ring_snooze) {
    // the arrows say which button: UP snoozes, DOWN (or SELECT) stops
    GRect sz = GRect(b.size.w / 2 - pw - 4, py, pw, ph), st = GRect(b.size.w / 2 + 4, py, pw, ph);
    pill(ctx, GRect(sz.origin.x, py, pw + 8, ph), "   Snooze", PBL_IF_COLOR_ELSE(COL_TRACK, GColorWhite), GColorBlack);
#ifndef PBL_COLOR
    graphics_context_set_stroke_color(ctx, GColorBlack); graphics_context_set_stroke_width(ctx, 2);
    graphics_draw_round_rect(ctx, GRect(sz.origin.x, py, pw + 8, ph), ph / 2);
#endif
    pill(ctx, st, "   Stop", COL_RING, GColorWhite);
    arrow(ctx, GPoint(sz.origin.x + 12, py + ph / 2), 5, true, GColorBlack);
    arrow(ctx, GPoint(st.origin.x + 14, py + ph / 2), 5, false, GColorWhite);
  } else {
    pill(ctx, GRect(b.size.w / 2 - pw / 2, py, pw, ph), "Stop", COL_RING, GColorWhite);
  }
}
#endif

static void ring_up(ClickRecognizerRef r, void *c) { ring_end(s_ring_snooze); }
static void ring_stop(ClickRecognizerRef r, void *c) { ring_end(false); }
static void ring_back(ClickRecognizerRef r, void *c) { vibes_cancel(); if (s_vibe_timer) { app_timer_cancel(s_vibe_timer); s_vibe_timer = NULL; } window_stack_remove(s_ring_w, true); }
static void ring_clicks(void *c) {
  window_single_click_subscribe(BUTTON_ID_UP, ring_up);
  window_single_click_subscribe(BUTTON_ID_SELECT, ring_stop);
  window_single_click_subscribe(BUTTON_ID_DOWN, ring_stop);
  window_single_click_subscribe(BUTTON_ID_BACK, ring_back);
}

// ---------------------------------------------------------------------------------------------------------------
// A list to pick from (alarm actions, Bedtime actions, cities)
// ---------------------------------------------------------------------------------------------------------------

typedef void (*ChoiceCb)(int idx);
typedef void (*TimeCb)(int a, int b, int c);

// What a picker chose is acted on a moment after it closes, once its screen has been freed, so two pickers never
// take memory at the same time (the original Pebble has very little).
static struct { uint8_t kind; void *cb; int a, b, c; } NX;
static void nx_run(void *d) {
  if (NX.kind == 1) ((ChoiceCb)NX.cb)(NX.a);
  else if (NX.kind == 2) ((TimeCb)NX.cb)(NX.a, NX.b, NX.c);
}
static void then(uint8_t kind, void *cb, int a, int b, int c) {
  if (!cb) return;
  NX.kind = kind; NX.cb = cb; NX.a = a; NX.b = b; NX.c = c;
  app_timer_register(120, nx_run, NULL);
}
#define CH_MAX PBL_IF_BW_ELSE(LITE_CH, 30)
static int s_ll_sel;                      // the original Pebble's pick lists: the row picked
static struct { char title[24]; char items[CH_MAX][22]; int n; ChoiceCb cb; GColor col; bool loading; } CH;

static uint16_t ch_rows(MenuLayer *m, uint16_t s, void *c) { return CH.loading ? 1 : CH.n; }
static int16_t ch_header_h(MenuLayer *m, uint16_t s, void *c) { return PBL_IF_ROUND_ELSE(32, 26); }
static uint16_t ch_sections(MenuLayer *m, void *c) { return 1; }
static void ch_header(GContext *ctx, const Layer *l, uint16_t s, void *c) {
  GRect b = layer_get_bounds(l);
  graphics_context_set_fill_color(ctx, CH.col);
  graphics_fill_rect(ctx, b, 0, GCornerNone);
  text(ctx, CH.title, F18B, GRect(0, b.size.h - 23, b.size.w, 22), GTextAlignmentCenter, GColorWhite);
}
static void ch_row(GContext *ctx, const Layer *l, MenuIndex *i, void *c) {
  GRect b = layer_get_bounds(l);
  bool sel = menu_cell_layer_is_highlighted(l);
  const char *s = CH.loading ? "Loading..." : CH.items[i->row];
  text(ctx, s, F18B, GRect(PBL_IF_ROUND_ELSE(0, 8), (b.size.h - 24) / 2, b.size.w - PBL_IF_ROUND_ELSE(0, 16), 24),
       PBL_IF_ROUND_ELSE(GTextAlignmentCenter, GTextAlignmentLeft), sel ? GColorWhite : GColorBlack);
}
static void ch_select(MenuLayer *m, MenuIndex *i, void *c) {
  if (CH.loading) return;
  window_stack_remove(s_ch_w, false);
  then(1, CH.cb, i->row, 0, 0);
}
static void choice_open(const char *title, GColor col, ChoiceCb cb) {
  ensure(SC_CH);
  copy(CH.title, title, sizeof CH.title);
  CH.col = col; CH.cb = cb;
#ifdef LITE
  s_ll_sel = 0;
  layer_mark_dirty(SC[SC_CH].l);
#else
#ifdef PBL_COLOR
  menu_layer_set_highlight_colors(s_ch_m, col, GColorWhite);
#endif
  menu_layer_reload_data(s_ch_m);
  menu_layer_set_selected_index(s_ch_m, MenuIndex(0, 0), MenuRowAlignCenter, false);
#endif
  open_scr(SC_CH);
}

// ---------------------------------------------------------------------------------------------------------------
// The time picker: big fields like Alarmist's, the one being set in colour with arrows above and below
// ---------------------------------------------------------------------------------------------------------------

static struct { char title[20]; int v[3]; int max[3]; int n; int f; bool ampm; bool timer; GColor col; TimeCb cb; char hint[32]; } TP;

static void tp_open(const char *title, GColor col, bool timer, int a, int b, int c, const char *hint, TimeCb cb) {
  copy(TP.title, title, sizeof TP.title);
  copy(TP.hint, hint ? hint : "", sizeof TP.hint);
  TP.col = col; TP.cb = cb; TP.timer = timer; TP.f = 0;
  if (timer) { TP.n = 3; TP.v[0] = a; TP.v[1] = b; TP.v[2] = c; TP.max[0] = 24; TP.max[1] = 60; TP.max[2] = 60; TP.ampm = false; }
  else if (clock_is_24h_style()) { TP.n = 2; TP.v[0] = a; TP.v[1] = b; TP.max[0] = 24; TP.max[1] = 60; TP.ampm = false; }
  else { TP.n = 3; TP.ampm = true; TP.v[0] = disp_h(a); TP.v[1] = b; TP.v[2] = a >= 12; TP.max[0] = 12; TP.max[1] = 60; TP.max[2] = 2; }
  open_scr(SC_TP);
  layer_mark_dirty(s_tp_l);
}

#ifdef LITE
static void tp_draw(Layer *l, GContext *ctx) {
  GRect b = layer_get_bounds(l);
  graphics_context_set_fill_color(ctx, GColorWhite);
  graphics_fill_rect(ctx, b, 0, GCornerNone);
  int top = header(ctx, b, GColorBlack, TP.title);
  int w = TP.n == 3 ? 42 : 54, x = (b.size.w - w * TP.n) / 2, y = top + 34;
  for (int i = 0; i < TP.n; i++, x += w) {
    char v[4];
    if (TP.ampm && i == 2) copy(v, TP.v[2] ? "PM" : "AM", sizeof v); else snprintf(v, sizeof v, "%02d", TP.v[i]);
    bool sel = i == TP.f;
    if (sel) { graphics_context_set_fill_color(ctx, GColorBlack); graphics_fill_rect(ctx, GRect(x + 2, y + 2, w - 4, 34), 5, GCornersAll); }
    text(ctx, v, F28B, GRect(x, y, w, 34), GTextAlignmentCenter, sel ? GColorWhite : GColorBlack);
  }
  text(ctx, TP.timer ? "hours    min     sec" : TP.hint, F14, GRect(4, y + 40, b.size.w - 8, 18), GTextAlignmentCenter, GColorBlack);
  graphics_draw_text(ctx, "UP/DOWN to change\nSELECT for next", F14, GRect(4, b.size.h - 36, b.size.w - 8, 36), GTextOverflowModeWordWrap, GTextAlignmentCenter, NULL);
}
#else
static void tp_draw(Layer *l, GContext *ctx) {
  GRect b = layer_get_bounds(l);
  graphics_context_set_fill_color(ctx, GColorWhite);
  graphics_fill_rect(ctx, b, 0, GCornerNone);
  int top = header(ctx, b, TP.col, TP.title);
  GFont f = (TP.timer && !s_big) ? FL28 : FL32;
  int fh = (TP.timer && !s_big) ? 28 : 32;
  char s[3][4];
  int w[3], total = 0, gap = 10;
  for (int i = 0; i < TP.n; i++) {
    if (TP.ampm && i == 2) { snprintf(s[i], 4, "%s", TP.v[2] ? "PM" : "AM"); w[i] = text_w(s[i], F24B) + 8; }
    else { snprintf(s[i], 4, (i == 0 && !TP.timer && TP.ampm) ? "%d" : "%02d", TP.v[i]); w[i] = text_w(s[i], f) + 8; if (w[i] < 34) w[i] = 34; }
    total += w[i] + (i ? gap : 0);
  }
  int cy = top + (b.size.h - top) / 2 - 6, x = (b.size.w - total) / 2;
  for (int i = 0; i < TP.n; i++) {
    bool sel = i == TP.f;
    bool word = TP.ampm && i == 2;
    GRect box = GRect(x, cy - fh / 2 - 6, w[i], fh + 12);
    if (sel) {
      graphics_context_set_fill_color(ctx, TP.col);
      graphics_fill_rect(ctx, box, 6, GCornersAll);
      arrow(ctx, GPoint(x + w[i] / 2, box.origin.y - 9), 6, true, TP.col);
      arrow(ctx, GPoint(x + w[i] / 2, box.origin.y + box.size.h + 8), 6, false, TP.col);
    }
    GColor ink = sel ? GColorWhite : GColorBlack;
    if (word) text(ctx, s[i], F24B, GRect(x, cy - 16, w[i], 30), GTextAlignmentCenter, ink);
    else text(ctx, s[i], f, GRect(x, cy - fh / 2 - 4, w[i], fh + 6), GTextAlignmentCenter, ink);
    if (i < TP.n - 1 && !(TP.ampm && i == 1)) {
      graphics_context_set_fill_color(ctx, GColorBlack);
      graphics_fill_circle(ctx, GPoint(x + w[i] + gap / 2, cy - 5), 2);
      graphics_fill_circle(ctx, GPoint(x + w[i] + gap / 2, cy + 5), 2);
    }
    x += w[i] + gap;
  }
  if (TP.timer) {
    const char *u[] = { "hours", "min", "sec" };
    int ux = (b.size.w - total) / 2;
    for (int i = 0; i < 3; i++) { text(ctx, u[i], F14, GRect(ux, cy + fh / 2 + 14, w[i], 16), GTextAlignmentCenter, COL_SUB); ux += w[i] + gap; }
  } else if (TP.hint[0]) {
    text(ctx, TP.hint, F14B, GRect(4, b.size.h - PBL_IF_ROUND_ELSE(40, 22), b.size.w - 8, 18), GTextAlignmentCenter, COL_SUB);
  }
}
#endif

static void tp_step(int d) {
  int i = TP.f, lo = (TP.ampm && i == 0) ? 1 : 0, hi = (TP.ampm && i == 0) ? 12 : TP.max[i] - 1;
  TP.v[i] += d;
  if (TP.v[i] > hi) TP.v[i] = lo;
  if (TP.v[i] < lo) TP.v[i] = hi;
  layer_mark_dirty(s_tp_l);
}
static void tp_up(ClickRecognizerRef r, void *c) { tp_step(1); }
static void tp_down(ClickRecognizerRef r, void *c) { tp_step(-1); }
static void tp_select(ClickRecognizerRef r, void *c) {
  if (TP.f < TP.n - 1) { TP.f++; layer_mark_dirty(s_tp_l); return; }
  int a = TP.v[0], bb = TP.v[1], cc = TP.n > 2 ? TP.v[2] : 0;
  if (TP.ampm) { a = (a % 12) + (TP.v[2] ? 12 : 0); cc = 0; }
  window_stack_remove(s_tp_w, false);
  then(2, TP.cb, a, bb, cc);
}
static void tp_back(ClickRecognizerRef r, void *c) {
  if (TP.f > 0) { TP.f--; layer_mark_dirty(s_tp_l); return; }
  window_stack_remove(s_tp_w, true);
}
static void tp_clicks(void *c) {
  window_single_repeating_click_subscribe(BUTTON_ID_UP, 90, tp_up);
  window_single_repeating_click_subscribe(BUTTON_ID_DOWN, 90, tp_down);
  window_single_click_subscribe(BUTTON_ID_SELECT, tp_select);
  window_single_click_subscribe(BUTTON_ID_BACK, tp_back);
}

// ---------------------------------------------------------------------------------------------------------------
// Repeat days: Done, the seven days with ticks, then the usual sets
// ---------------------------------------------------------------------------------------------------------------

typedef void (*MaskCb)(int mask);
static struct { uint8_t mask; MaskCb cb; GColor col; } RP;

static uint16_t rp_rows(MenuLayer *m, uint16_t s, void *c) { return 12; }
#ifdef LITE
static void rp_row(GContext *ctx, const Layer *l, MenuIndex *i, void *c) {
  GRect b = layer_get_bounds(l);
  GColor ink = menu_cell_layer_is_highlighted(l) ? GColorWhite : GColorBlack;
  static const char *sets[] = { "Every day", "Weekdays", "Weekends", "Never" };
  char sub[32];
  int r = i->row;
  const char *name = r == 0 ? "Done" : r <= 7 ? DAYS[r - 1] : sets[r - 8];
  text(ctx, name, F18B, GRect(8, 4, b.size.w - 16, 24), GTextAlignmentLeft, ink);
  if (r == 0) { repeat_words(sub, sizeof sub, RP.mask, true); text(ctx, sub, F14, GRect(8, 22, b.size.w - 16, 18), GTextAlignmentLeft, ink); }
  else if (r <= 7 && (RP.mask & (1 << (r - 1)))) text(ctx, "On", F18B, GRect(8, 4, b.size.w - 16, 24), GTextAlignmentRight, ink);
}
#else
static void rp_row(GContext *ctx, const Layer *l, MenuIndex *i, void *c) {
  GRect b = layer_get_bounds(l);
  bool sel = menu_cell_layer_is_highlighted(l);
  GColor ink = sel ? GColorWhite : GColorBlack;
  int x = PBL_IF_ROUND_ELSE(28, 10);
  char sub[32];
  int r = i->row;
  if (r == 0) {
    repeat_words(sub, sizeof sub, RP.mask, true);
    text(ctx, "Done", F18B, GRect(x, 0, b.size.w - 2 * x, 22), GTextAlignmentLeft, ink);
    text(ctx, sub, F14, GRect(x, 20, b.size.w - 2 * x, 18), GTextAlignmentLeft, sel ? GColorWhite : COL_SUB);
    return;
  }
  if (r <= 7) {
    int d = r - 1;
    bool on = RP.mask & (1 << d);
    text(ctx, DAYS[d], F18B, GRect(x, (b.size.h - 24) / 2, b.size.w - 2 * x - 24, 24), GTextAlignmentLeft, ink);
    GRect box = GRect(b.size.w - x - 16, b.size.h / 2 - 8, 16, 16);
    graphics_context_set_stroke_color(ctx, ink);
    graphics_context_set_stroke_width(ctx, 1);
    graphics_draw_round_rect(ctx, box, 3);
    if (on) {
      stroke(ctx, ink, 2);
      graphics_draw_line(ctx, GPoint(box.origin.x + 3, box.origin.y + 8), GPoint(box.origin.x + 7, box.origin.y + 12));
      graphics_draw_line(ctx, GPoint(box.origin.x + 7, box.origin.y + 12), GPoint(box.origin.x + 13, box.origin.y + 3));
    }
    return;
  }
  const char *names[] = { "Every day", "Weekdays", "Weekends", "Never" };
  text(ctx, names[r - 8], F18B, GRect(x, (b.size.h - 24) / 2, b.size.w - 2 * x, 24), GTextAlignmentLeft, sel ? GColorWhite : COL_SUB);
}
#endif
static int16_t rp_h(MenuLayer *m, MenuIndex *i, void *c) { return i->row == 0 ? 42 : 34; }
// Row 0 is Done; 1-7 tick a day; 8-11 pick a set. Returns true once Done is chosen.
static bool rp_pick(int r) {
  if (r == 0) { window_stack_remove(s_rep_w, false); then(1, RP.cb, RP.mask, 0, 0); return true; }
  if (r <= 7) RP.mask ^= 1 << (r - 1);
  else RP.mask = (uint8_t[]){ 0x7f, 0x3e, 0x41, 0 }[r - 8];
  return false;
}
static void rp_select(MenuLayer *m, MenuIndex *i, void *c) { if (!rp_pick(i->row)) menu_layer_reload_data(m); }
static void repeat_open(uint8_t mask, GColor col, MaskCb cb) {
  ensure(SC_REP);
  RP.mask = mask; RP.cb = cb; RP.col = col;
#ifdef LITE
  s_ll_sel = 0;
  layer_mark_dirty(SC[SC_REP].l);
#else
#ifdef PBL_COLOR
  menu_layer_set_highlight_colors(s_rep_m, col, GColorWhite);
#endif
  menu_layer_set_selected_index(s_rep_m, MenuIndex(0, 0), MenuRowAlignCenter, false);
  menu_layer_reload_data(s_rep_m);
#endif
  open_scr(SC_REP);
}

#ifdef LITE
// The original Pebble's pick lists (an alarm's options, the repeat days) are drawn here on a plain layer: a
// MenuLayer needs about 750 bytes, more than is left once the main list and the alarms are open.
static void ll_text(int id, int r, char *buf, size_t n) {
  static const char *sets[] = { "Every day", "Weekdays", "Weekends", "Never" };
  if (id == SC_CH) copy(buf, CH.loading ? "Loading..." : CH.items[r], n);
  else if (r == 0) { char w[28]; repeat_words(w, sizeof w, RP.mask, true); snprintf(buf, n, "Done: %s", w); }
  else if (r <= 7) snprintf(buf, n, "%s %s", (RP.mask & (1 << (r - 1))) ? "[x]" : "[  ]", DAYS[r - 1]);
  else copy(buf, sets[r - 8], n);
}
static int ll_rows(int id) { return id == SC_CH ? (CH.loading ? 1 : CH.n) : 12; }
static int ll_id(void) { return window_stack_get_top_window() == s_rep_w ? SC_REP : SC_CH; }
static void ll_draw(Layer *l, GContext *ctx) {
  int id = l == SC[SC_REP].l ? SC_REP : SC_CH;
  GRect b = layer_get_bounds(l);
  graphics_context_set_fill_color(ctx, GColorWhite);
  graphics_fill_rect(ctx, b, 0, GCornerNone);
  int top = header(ctx, b, GColorBlack, id == SC_CH ? CH.title : "Repeat"), rh = 28;
  int n = ll_rows(id), vis = (b.size.h - top) / rh, first = s_ll_sel - vis / 2;
  if (first > n - vis) first = n - vis;
  if (first < 0) first = 0;
  char buf[32];
  for (int k = 0; k < vis && first + k < n; k++) {
    int r = first + k, y = top + k * rh;
    bool sel = r == s_ll_sel;
    if (sel) { graphics_context_set_fill_color(ctx, GColorBlack); graphics_fill_rect(ctx, GRect(0, y, b.size.w, rh), 0, GCornerNone); }
    ll_text(id, r, buf, sizeof buf);
    text(ctx, buf, F18B, GRect(6, y + 1, b.size.w - 12, 24), GTextAlignmentLeft, sel ? GColorWhite : GColorBlack);
  }
}
static void ll_move(int d) {
  int id = ll_id(), n = ll_rows(id);
  s_ll_sel = (s_ll_sel + d + n) % n;
  layer_mark_dirty(SC[id].l);
}
static void ll_up(ClickRecognizerRef r, void *c) { ll_move(-1); }
static void ll_down(ClickRecognizerRef r, void *c) { ll_move(1); }
static void ll_select(ClickRecognizerRef r, void *c) {
  if (ll_id() == SC_REP) { if (!rp_pick(s_ll_sel)) layer_mark_dirty(SC[SC_REP].l); return; }
  if (CH.loading || !CH.n) return;
  window_stack_remove(s_ch_w, false);
  then(1, CH.cb, s_ll_sel, 0, 0);
}
static void ll_clicks(void *c) {
  window_single_repeating_click_subscribe(BUTTON_ID_UP, 150, ll_up);
  window_single_repeating_click_subscribe(BUTTON_ID_DOWN, 150, ll_down);
  window_single_click_subscribe(BUTTON_ID_SELECT, ll_select);
}
#endif

// ---------------------------------------------------------------------------------------------------------------
// Alarms
// ---------------------------------------------------------------------------------------------------------------

static char s_cur_id[25];                 // the alarm being changed
static int s_new_h, s_new_m;

static int find_alarm(const char *id) {
  for (int i = 0; i < D.n_alarms; i++) if (id[0] && !strcmp(D.alarms[i].id, id)) return i;
  return -1;
}

static void save_alarm(const char *id, int h, int m, uint8_t mask, bool snooze, const char *label) {
  char t[64];
  snprintf(t, sizeof t, "%d\t%d\t%d\t%d\t%s", h, m, mask, snooze ? 1 : 0, label ? label : "");
  send_cmd(CMD_SAVE_ALARM, id, 0, t);
  int i = find_alarm(id);
  if (i < 0 && D.n_alarms < MAX_ALARMS) {      // shown at once; the phone sends the saved copy back
    i = D.n_alarms++;
    memset(&D.alarms[i], 0, sizeof(Alarm));
    copy(D.alarms[i].label, "Alarm", sizeof D.alarms[i].label);
  }
  if (i >= 0) {
    Alarm *a = &D.alarms[i];
    a->h = h; a->m = m; a->mask = mask; a->sn = snooze; a->en = 1; a->snoozed = 0;
    if (label && label[0]) copy(a->label, label, sizeof a->label);
  }
  sort_alarms();
  refresh_all();
}

static void new_mask_done(int mask) { save_alarm("", s_new_h, s_new_m, mask, true, NULL); }
static void new_time_done(int h, int m, int x) { s_new_h = h; s_new_m = m; repeat_open(0, COL_ALARM, new_mask_done); }
static void new_alarm(void) {
  time_t now = time(NULL); struct tm *t = localtime(&now);
  tp_open("New alarm", COL_ALARM, false, (t->tm_hour + 1) % 24, 0, 0, "Then choose the days", new_time_done);
}

static void edit_time_done(int h, int m, int x) {
  int i = find_alarm(s_cur_id); if (i < 0) return;
  Alarm *a = &D.alarms[i];
  save_alarm(a->id, h, m, a->mask, a->sn, NULL);
}
static void edit_mask_done(int mask) {
  int i = find_alarm(s_cur_id); if (i < 0) return;
  Alarm *a = &D.alarms[i];
  save_alarm(a->id, a->h, a->m, mask, a->sn, NULL);
}

#if defined(PBL_MICROPHONE)
static DictationSession *s_dict;
static void dict_done(DictationSession *s, DictationSessionStatus st, char *txt, void *c) {
  if (st != DictationSessionStatusSuccess || !txt || !txt[0]) return;
  int i = find_alarm(s_cur_id); if (i < 0) return;
  Alarm *a = &D.alarms[i];
  char label[26]; copy(label, txt, sizeof label);
  save_alarm(a->id, a->h, a->m, a->mask, a->sn, label);
}
#endif

static void toggle_alarm(int i) {
  Alarm *a = &D.alarms[i];
  if (!a->id[0]) return;
  a->en = !a->en; a->snoozed = 0;
  send_cmd(CMD_TOGGLE, a->id, 0, NULL);
  refresh_all();
}

// Alarm actions: On/Off, Change time, Repeat, Snooze, Label (on watches with a microphone), Delete.
static int s_act_map[6];
static void alarm_act(int idx) {
  int i = find_alarm(s_cur_id); if (i < 0) return;
  Alarm *a = &D.alarms[i];
  switch (s_act_map[idx]) {
    case 0: toggle_alarm(i); break;
    case 1: tp_open("Alarm", COL_ALARM, false, a->h, a->m, 0, a->label, edit_time_done); break;
    case 2: repeat_open(a->mask, COL_ALARM, edit_mask_done); break;
    case 3: save_alarm(a->id, a->h, a->m, a->mask, !a->sn, NULL); break;
#if defined(PBL_MICROPHONE)
    case 4:
      if (!s_dict) s_dict = dictation_session_create(64, dict_done, NULL);
      if (s_dict) dictation_session_start(s_dict);
      break;
#endif
    case 5:
      send_cmd(CMD_DELETE, a->id, 0, NULL);
      D.alarms[i] = D.alarms[--D.n_alarms];
      sort_alarms();
      refresh_all();
      break;
  }
}
static void alarm_menu(int i) {
  Alarm *a = &D.alarms[i];
  if (!a->id[0]) return;                  // a new alarm still on its way to Clock
  copy(s_cur_id, a->id, sizeof s_cur_id);
  char tw[12], rw[28];
  time_words(tw, sizeof tw, a->h, a->m);
  repeat_words(rw, sizeof rw, a->mask, true);
  int n = 0;
  snprintf(CH.items[n], 22, "%s", a->en ? "Turn off" : "Turn on"); s_act_map[n++] = 0;
  snprintf(CH.items[n], 22, "Time: %s", tw); s_act_map[n++] = 1;
  snprintf(CH.items[n], 22, "Repeat: %s", rw); s_act_map[n++] = 2;
  snprintf(CH.items[n], 22, "Snooze: %s", a->sn ? "On" : "Off"); s_act_map[n++] = 3;
#if defined(PBL_MICROPHONE)
  snprintf(CH.items[n], 22, "Label: %s", a->label); s_act_map[n++] = 4;
#endif
  snprintf(CH.items[n], 22, "Delete"); s_act_map[n++] = 5;
  CH.n = n; CH.loading = false;
  choice_open(a->label, COL_ALARM, alarm_act);
}

static uint16_t al_rows(MenuLayer *m, uint16_t s, void *c) { return D.n_alarms + 1; }
static int16_t al_h(MenuLayer *m, MenuIndex *i, void *c) { return i->row == D.n_alarms ? 40 : (s_big ? 60 : 52); }
static int16_t al_header_h(MenuLayer *m, uint16_t s, void *c) { return PBL_IF_ROUND_ELSE(32, s_big ? 30 : 24); }
static uint16_t one_section(MenuLayer *m, void *c) { return 1; }
static void al_header(GContext *ctx, const Layer *l, uint16_t s, void *c) {
  GRect b = layer_get_bounds(l);
  graphics_context_set_fill_color(ctx, COL_ALARM);
  graphics_fill_rect(ctx, b, 0, GCornerNone);
  text(ctx, "Alarms", F18B, GRect(0, b.size.h - 23, b.size.w, 22), GTextAlignmentCenter, GColorWhite);
}
#ifdef LITE
static void al_row(GContext *ctx, const Layer *l, MenuIndex *i, void *c) {
  GRect b = layer_get_bounds(l);
  bool sel = menu_cell_layer_is_highlighted(l);
  GColor ink = sel ? GColorWhite : GColorBlack;
  if (i->row == D.n_alarms) { text(ctx, "+ New alarm", F18B, GRect(8, 8, b.size.w - 16, 24), GTextAlignmentLeft, ink); return; }
  Alarm *a = &D.alarms[i->row];
  char t[12], rw[28], sub[48];
  time_words(t, sizeof t, a->h, a->m);
  repeat_words(rw, sizeof rw, a->mask, false);
  snprintf(sub, sizeof sub, rw[0] ? "%s, %s" : "%s", a->label, rw);
  text(ctx, t, F28B, GRect(6, -4, b.size.w - 44, 32), GTextAlignmentLeft, ink);
  text(ctx, sub, F14, GRect(6, 30, b.size.w - 44, 18), GTextAlignmentLeft, ink);
  draw_switch(ctx, GPoint(b.size.w - 22, b.size.h / 2), a->en, ink, sel ? GColorBlack : GColorWhite);
}
#else
static void al_row(GContext *ctx, const Layer *l, MenuIndex *i, void *c) {
  GRect b = layer_get_bounds(l);
  bool sel = menu_cell_layer_is_highlighted(l);
  int x = PBL_IF_ROUND_ELSE(26, 8);
  if (i->row == D.n_alarms) {
    badge(ctx, GPoint(x + 10, b.size.h / 2), 10, PIC_PLUS, COL_ALARM, sel);
    text(ctx, "New alarm", F18B, GRect(x + BADGE(26), (b.size.h - 24) / 2, b.size.w - x - 30, 24), GTextAlignmentLeft, sel ? GColorWhite : GColorBlack);
    return;
  }
  Alarm *a = &D.alarms[i->row];
  GColor ink = sel ? GColorWhite : (a->en ? GColorBlack : COL_SUB);
  char t[8]; hm_text(t, sizeof t, a->h, a->m);
  GFont tf = s_big ? FL32 : FL28;
  int th = s_big ? 32 : 28;
  text(ctx, t, tf, GRect(x, -2, b.size.w, th + 4), GTextAlignmentLeft, ink);
  int tw = text_w(t, tf);
  text(ctx, ampm(a->h), F14B, GRect(x + tw + 3, th - 16, 30, 16), GTextAlignmentLeft, ink);
  char sub[48], rw[28];
  repeat_words(rw, sizeof rw, a->mask, false);
  time_t now = time(NULL);
  if (a->en && a->snoozed > now) {
    time_t s = a->snoozed; struct tm *st = localtime(&s); char w[12];
    time_words(w, sizeof w, st->tm_hour, st->tm_min);
    snprintf(sub, sizeof sub, "%s, snoozed to %s", a->label, w);
  } else snprintf(sub, sizeof sub, rw[0] ? "%s, %s" : "%s", a->label, rw);
  text(ctx, sub, F14, GRect(x, th + 2, b.size.w - x - PBL_IF_ROUND_ELSE(26, 40), 18), GTextAlignmentLeft, ink);
  draw_switch(ctx, GPoint(b.size.w - PBL_IF_ROUND_ELSE(40, 22), b.size.h / 2), a->en,
              sel ? GColorWhite : COL_ALARM, sel ? COL_ALARM : GColorWhite);
}
#endif
static void al_select(MenuLayer *m, MenuIndex *i, void *c) {
  if (i->row == D.n_alarms) new_alarm(); else alarm_menu(i->row);
}
static void al_long(MenuLayer *m, MenuIndex *i, void *c) { if (i->row < D.n_alarms) toggle_alarm(i->row); }

// ---------------------------------------------------------------------------------------------------------------
// Timer
// ---------------------------------------------------------------------------------------------------------------

static const int16_t PRESETS[] = { 60, 120, 180, 300, 600, 900, 1200, 1800, 2700, 3600 };
static int s_preset = -1;                  // which preset is showing while idle (-1: Clock's own duration)

static int32_t timer_left_ms(void) {
  if (D.tstate == 1) { time_t s; uint16_t ms; time_ms(&s, &ms); int32_t l = (int32_t)(D.tends - s) * 1000 - ms; return l > 0 ? l : 0; }
  if (D.tstate == 2) return D.trem_ms;
  return (s_preset >= 0 ? PRESETS[s_preset] : D.tdur) * 1000;
}
static int32_t idle_secs(void) { return s_preset >= 0 ? PRESETS[s_preset] : (D.tdur ? D.tdur : 900); }

#ifdef LITE
#define action_hint(...) do {} while (0)
#else
static void action_hint(GContext *ctx, GRect b, int which, void (*pic)(GContext *, GPoint, int, GColor), GColor col) {
  // small pictures by the buttons, like an action bar
  int y = which == 0 ? b.size.h / 5 : which == 1 ? b.size.h / 2 : b.size.h * 4 / 5;
  int x = b.size.w - 9;
#ifdef PBL_ROUND
  int r = b.size.w / 2, dy = y - b.size.h / 2, half = 0;
  while ((half + 1) * (half + 1) <= r * r - dy * dy) half++;
  x = r + half - 12;
#endif
  pic(ctx, GPoint(x, y), 9, col);
}
#endif

#ifdef LITE
static void timer_draw(Layer *l, GContext *ctx) {
  int32_t left = timer_left_ms();
  char t[12], e[20] = "";
  hms_text(t, sizeof t, (left + 999) / 1000);
  if (D.tstate == 1) { time_t end = time(NULL) + left / 1000; struct tm *x = localtime(&end); char w[12]; time_words(w, sizeof w, x->tm_hour, x->tm_min); snprintf(e, sizeof e, "Ends %s", w); }
  const char *ln[] = { D.tstate == 2 ? "Paused" : D.tstate ? e : "Ready", t,
    D.tstate == 1 ? "SELECT pause\nUP +1 min, DOWN cancel" : D.tstate ? "SELECT resume\nDOWN cancel" : "UP/DOWN change\nSELECT start\nhold SELECT: any time" };
  const GFont f[] = { F18B, F28B, F14 };
  card(ctx, l, "Timer", ln, f, 3);
}
#else
static void timer_draw(Layer *l, GContext *ctx) {
  GRect b = layer_get_bounds(l);
  graphics_context_set_fill_color(ctx, GColorWhite);
  graphics_fill_rect(ctx, b, 0, GCornerNone);
  int top = header(ctx, b, COL_TIMER, "Timer");
  int avail = b.size.h - top;
  int d = (avail < b.size.w - 20 ? avail : b.size.w - 20) - 14;
  GRect ring = GRect((b.size.w - d) / 2 - PBL_IF_ROUND_ELSE(0, 6), top + (avail - d) / 2, d, d);
  int32_t left = timer_left_ms(), total = (D.tstate ? D.tdur : idle_secs()) * 1000;
#ifndef LITE
  int th = s_big ? 10 : 8;
  graphics_context_set_fill_color(ctx, COL_TRACK);
#ifdef PBL_COLOR
  graphics_fill_radial(ctx, ring, GOvalScaleModeFitCircle, th, 0, TRIG_MAX_ANGLE);
#else
  graphics_context_set_stroke_color(ctx, GColorBlack); graphics_context_set_stroke_width(ctx, 1);
  graphics_draw_circle(ctx, grect_center_point(&ring), d / 2); graphics_draw_circle(ctx, grect_center_point(&ring), d / 2 - th);
#endif
  if (D.tstate && total > 0) {
    int32_t ang = total >= 100 ? (left / 100) * 1024 / (total / 100) * (TRIG_MAX_ANGLE / 1024) : 0;
    graphics_context_set_fill_color(ctx, D.tstate == 2 ? COL_SUB : COL_TIMER);
    graphics_fill_radial(ctx, ring, GOvalScaleModeFitCircle, th, TRIG_MAX_ANGLE - ang, TRIG_MAX_ANGLE);
    // a bead at the leading end
    GPoint p = gpoint_from_polar(grect_inset(ring, GEdgeInsets(th / 2)), GOvalScaleModeFitCircle, TRIG_MAX_ANGLE - ang);
    graphics_context_set_fill_color(ctx, GColorWhite); graphics_fill_circle(ctx, p, th / 2 + 1);
    graphics_context_set_fill_color(ctx, D.tstate == 2 ? COL_SUB : COL_TIMER); graphics_fill_circle(ctx, p, th / 2 - 1);
  }
#endif
  GPoint c = grect_center_point(&ring);
  char t[12]; hms_text(t, sizeof t, (left + 999) / 1000);
  GFont f = (strlen(t) > 5 || !s_big) ? FL28 : FL32;
  text(ctx, t, f, GRect(c.x - d / 2, c.y - 22, d, 34), GTextAlignmentCenter, GColorBlack);
  char sub[24];
  if (D.tstate == 1) {
    time_t end = time(NULL) + left / 1000; struct tm *e = localtime(&end); char w[12];
    time_words(w, sizeof w, e->tm_hour, e->tm_min);
    icon_bell(ctx, GPoint(c.x - text_w(w, F14B) / 2 - 8, c.y + 21), 11, COL_TIMER);
    text(ctx, w, F14B, GRect(c.x - d / 2 + 8, c.y + 12, d - 8, 18), GTextAlignmentCenter, COL_SUB);
  } else {
    snprintf(sub, sizeof sub, "%s", D.tstate == 2 ? "Paused" : "UP/DOWN to change");
    text(ctx, sub, F14B, GRect(c.x - d / 2 + 6, c.y + 12, d - 12, 18), GTextAlignmentCenter, COL_SUB);
    if (!D.tstate) icon_hourglass(ctx, GPoint(c.x, c.y - 34), 16, COL_TIMER);
  }
  if (D.tstate == 1) { action_hint(ctx, b, 1, icon_pause, COL_TIMER); action_hint(ctx, b, 2, icon_x, COL_SUB); action_hint(ctx, b, 0, icon_plus, COL_SUB); }
  else if (D.tstate == 2) { action_hint(ctx, b, 1, icon_play, COL_TIMER); action_hint(ctx, b, 2, icon_x, COL_SUB); }
  else { action_hint(ctx, b, 1, icon_play, COL_TIMER); }
}
#endif

static void timer_up(ClickRecognizerRef r, void *c) {
  if (D.tstate) {                          // +1 minute
    send_cmd(CMD_TIMER_ADD, NULL, 60, NULL);
    if (D.tstate == 1) D.tends += 60; else D.trem_ms += 60000;
    D.tdur += 60;
  } else s_preset = s_preset < 0 ? 0 : (s_preset + 1) % (int)ARRAY_LENGTH(PRESETS);
  layer_mark_dirty(s_timer_l);
}
static void timer_down(ClickRecognizerRef r, void *c) {
  if (D.tstate) { send_cmd(CMD_TIMER_CANCEL, NULL, 0, NULL); D.tstate = 0; s_preset = -1; }
  else s_preset = s_preset <= 0 ? (int)ARRAY_LENGTH(PRESETS) - 1 : s_preset - 1;
  layer_mark_dirty(s_timer_l);
  if (s_main_m) menu_layer_reload_data(s_main_m);
}
static void timer_start(int32_t secs) {
  if (secs <= 0) return;
  send_cmd(CMD_TIMER_START, NULL, secs, NULL);
  D.tstate = 1; D.tdur = secs; D.tends = time(NULL) + secs;
  s_preset = -1;
  layer_mark_dirty(s_timer_l);
}
static void timer_select(ClickRecognizerRef r, void *c) {
  if (D.tstate == 1) { send_cmd(CMD_TIMER_PAUSE, NULL, 0, NULL); D.trem_ms = timer_left_ms(); D.tstate = 2; }
  else if (D.tstate == 2) { send_cmd(CMD_TIMER_RESUME, NULL, 0, NULL); D.tends = time(NULL) + D.trem_ms / 1000; D.tstate = 1; }
  else timer_start(idle_secs());
  layer_mark_dirty(s_timer_l);
}
static void custom_done(int h, int m, int s) { timer_start(h * 3600 + m * 60 + s); }
static void timer_long(ClickRecognizerRef r, void *c) {
  if (D.tstate) return;
  int32_t s = idle_secs();
  tp_open("Timer", COL_TIMER, true, s / 3600, (s / 60) % 60, s % 60, NULL, custom_done);
}
static void timer_clicks(void *c) {
  window_single_click_subscribe(BUTTON_ID_UP, timer_up);
  window_single_click_subscribe(BUTTON_ID_DOWN, timer_down);
  window_single_click_subscribe(BUTTON_ID_SELECT, timer_select);
  window_long_click_subscribe(BUTTON_ID_SELECT, 600, timer_long, NULL);
}

// ---------------------------------------------------------------------------------------------------------------
// Stopwatch
// ---------------------------------------------------------------------------------------------------------------

static int32_t sw_now(void) { return D.sw_ms + (D.swrun ? (int32_t)(now_ms() - s_sw_base) : 0); }
static int32_t laps_sum(void) { int32_t s = 0; for (int i = 0; i < D.n_laps; i++) s += D.laps[i]; return s; }
static AppTimer *s_sw_timer;
static void sw_tick(void *d) {
  s_sw_timer = NULL;
  if (!on_stack(s_sw_w)) return;
  layer_mark_dirty(s_sw_l);
  if (D.swrun) s_sw_timer = app_timer_register(100, sw_tick, NULL);
}

// mm:ss in big digits, then a drawn dot and the hundredths.
#ifdef LITE
static void sw_digits(GContext *ctx, GRect r, int32_t ms, GFont big, GFont small, GColor col) {
  char a[16]; int32_t s = ms / 1000;
  snprintf(a, sizeof a, "%02d:%02d.%02d", (int)(s / 60), (int)(s % 60), (int)((ms / 10) % 100));
  text(ctx, a, F28B, r, GTextAlignmentCenter, col);
}
#else
static void sw_digits(GContext *ctx, GRect r, int32_t ms, GFont big, GFont small, GColor col) {
  char a[12], cs[4];
  int32_t s = ms / 1000;
  if (s >= 3600) snprintf(a, sizeof a, "%d:%02d:%02d", (int)(s / 3600), (int)((s / 60) % 60), (int)(s % 60));
  else snprintf(a, sizeof a, "%02d:%02d", (int)(s / 60), (int)(s % 60));
  snprintf(cs, sizeof cs, "%02d", (int)((ms / 10) % 100));
  int wa = text_w(a, big), wc = text_w(cs, small), total = wa + 6 + wc;
  int x = r.origin.x + (r.size.w - total) / 2;
  text(ctx, a, big, GRect(x, r.origin.y, wa + 4, r.size.h), GTextAlignmentLeft, col);
  graphics_context_set_fill_color(ctx, col);
  int bh = graphics_text_layout_get_content_size("0", big, GRect(0, 0, 100, 60), GTextOverflowModeFill, GTextAlignmentLeft).h;
  graphics_fill_circle(ctx, GPoint(x + wa + 3, r.origin.y + bh - 2), 2);
  int sh = graphics_text_layout_get_content_size("0", small, GRect(0, 0, 100, 60), GTextOverflowModeFill, GTextAlignmentLeft).h;
  text(ctx, cs, small, GRect(x + wa + 6, r.origin.y + bh - sh, wc + 4, sh + 6), GTextAlignmentLeft, col);
}
#endif

#ifdef LITE
static void sw_draw(Layer *l, GContext *ctx) {
  int32_t e = sw_now(), s = e / 1000;
  char t[16], laps[72] = "";
  snprintf(t, sizeof t, "%02d:%02d.%02d", (int)(s / 60), (int)(s % 60), (int)((e / 10) % 100));
  for (int k = 0; k < 3 && k <= D.n_laps && (e || D.n_laps); k++) {
    int32_t ms = k == 0 ? e - laps_sum() : D.laps[D.n_laps - k];
    int32_t q = ms / 1000;
    char row[24];
    snprintf(row, sizeof row, "Lap %d   %02d:%02d.%02d\n", k == 0 ? D.laps_total + 1 : D.laps_total - k + 1, (int)(q / 60), (int)(q % 60), (int)((ms / 10) % 100));
    strncat(laps, row, sizeof laps - strlen(laps) - 1);
  }
  const char *ln[] = { t, laps, D.swrun ? "SELECT stop, DOWN lap" : e ? "SELECT go, DOWN reset" : "SELECT to start" };
  const GFont f[] = { F28B, F18B, F14 };
  card(ctx, l, "Stopwatch", ln, f, 3);
}
#else
static void sw_draw(Layer *l, GContext *ctx) {
  GRect b = layer_get_bounds(l);
  graphics_context_set_fill_color(ctx, GColorWhite);
  graphics_fill_rect(ctx, b, 0, GCornerNone);
  int top = header(ctx, b, COL_SW, "Stopwatch");
  int32_t e = sw_now();
  int y = top + PBL_IF_ROUND_ELSE(6, s_big ? 18 : 10);
  sw_digits(ctx, GRect(0, y, b.size.w - PBL_IF_ROUND_ELSE(0, 12), 46), e, s_big ? FL42 : FL32, s_big ? FL28 : FL20, GColorBlack);
  y += s_big ? 52 : 42;
  // laps: the one running now, then the finished ones newest first; best in green, slowest in red
  int x = PBL_IF_ROUND_ELSE(34, 8), w = b.size.w - 2 * x - PBL_IF_ROUND_ELSE(0, 10);
  int32_t best = 0, worst = 0;
  if (D.n_laps >= 2) { best = worst = D.laps[0]; for (int i = 1; i < D.n_laps; i++) { if (D.laps[i] < best) best = D.laps[i]; if (D.laps[i] > worst) worst = D.laps[i]; } }
  int rows = (b.size.h - y - PBL_IF_ROUND_ELSE(24, 2)) / 20;
  char name[10], v[16];
  graphics_context_set_stroke_color(ctx, COL_TRACK);
  graphics_context_set_stroke_width(ctx, 1);
  if (e || D.n_laps) {
    for (int k = 0; k < rows && k <= D.n_laps; k++) {
      int idx = D.n_laps - k;               // k == 0: the lap now running
      int32_t ms = k == 0 ? e - laps_sum() : D.laps[idx];
      int num = k == 0 ? D.laps_total + 1 : D.laps_total - D.n_laps + idx + 1;
      snprintf(name, sizeof name, "Lap %d", num);
      int32_t s = ms / 1000;
      snprintf(v, sizeof v, "%02d:%02d.%02d", (int)(s / 60), (int)(s % 60), (int)((ms / 10) % 100));
      GColor col = (k && D.n_laps >= 2 && ms == best) ? COL_BEST : (k && D.n_laps >= 2 && ms == worst) ? COL_WORST : GColorBlack;
      graphics_draw_line(ctx, GPoint(x, y), GPoint(x + w, y));
      text(ctx, name, F14B, GRect(x, y, w, 18), GTextAlignmentLeft, col);
      text(ctx, v, F14B, GRect(x, y, w, 18), GTextAlignmentRight, col);
      y += 20;
    }
  } else {
    icon_stopwatch(ctx, GPoint(b.size.w / 2 - PBL_IF_ROUND_ELSE(0, 6), y + 18), 26, COL_SW);
    text(ctx, "SELECT to start", F14B, GRect(0, y + 36, b.size.w - PBL_IF_ROUND_ELSE(0, 12), 18), GTextAlignmentCenter, COL_SUB);
  }
  if (D.swrun) { action_hint(ctx, b, 1, icon_stop, COL_RING); action_hint(ctx, b, 2, icon_flag, COL_SW); }
  else { action_hint(ctx, b, 1, icon_play, COL_SW); if (e) action_hint(ctx, b, 2, icon_reset, COL_SUB); }
}
#endif

static void sw_select(ClickRecognizerRef r, void *c) {
  if (D.swrun) { send_cmd(CMD_SW_STOP, NULL, 0, NULL); D.sw_ms = sw_now(); D.swrun = 0; }
  else { send_cmd(CMD_SW_START, NULL, 0, NULL); s_sw_base = now_ms(); D.swrun = 1; if (!s_sw_timer) s_sw_timer = app_timer_register(100, sw_tick, NULL); }
  layer_mark_dirty(s_sw_l);
}
static void sw_down(ClickRecognizerRef r, void *c) {
  if (D.swrun) {
    send_cmd(CMD_SW_LAP, NULL, 0, NULL);
    if (D.n_laps == MAX_LAPS) { memmove(&D.laps[0], &D.laps[1], sizeof(int32_t) * (MAX_LAPS - 1)); D.n_laps--; }
    D.laps[D.n_laps++] = sw_now() - laps_sum();
    D.laps_total++;
  } else if (sw_now()) {
    send_cmd(CMD_SW_RESET, NULL, 0, NULL);
    D.sw_ms = 0; D.n_laps = 0; D.laps_total = 0;
  }
  layer_mark_dirty(s_sw_l);
}
static void sw_clicks(void *c) {
  window_single_click_subscribe(BUTTON_ID_SELECT, sw_select);
  window_single_click_subscribe(BUTTON_ID_DOWN, sw_down);
}
static void sw_appear(Window *w) { if (!s_sw_timer) s_sw_timer = app_timer_register(100, sw_tick, NULL); }

// ---------------------------------------------------------------------------------------------------------------
// Bedtime: a 24-hour dial with the night drawn on it, from the moon (bedtime) to the bell (wake up)
// ---------------------------------------------------------------------------------------------------------------

static int32_t day_angle(int h, int m) { return TRIG_MAX_ANGLE * (h * 60 + m) / 1440; }
static int sleep_min(void) { int s = ((D.bwh * 60 + D.bwm) - (D.bbh * 60 + D.bbm) + 1440) % 1440; return s ? s : 1440; }

#ifdef LITE
static void bed_draw(Layer *l, GContext *ctx) {
  char bt[12], wt[12], times[28], hrs[20], days[28], last[32] = "";
  if (!D.bsetup) {
    const char *ln[] = { "Set up Bedtime", "A regular bedtime and a gentle wake-up.\nPress SELECT." };
    const GFont f[] = { F24B, F18B };
    card(ctx, l, "Bedtime", ln, f, 2);
    return;
  }
  time_words(bt, sizeof bt, D.bbh, D.bbm); time_words(wt, sizeof wt, D.bwh, D.bwm);
  snprintf(times, sizeof times, "%s to %s", bt, wt);
  sleep_words(hrs, sizeof hrs, sleep_min());
  repeat_words(days, sizeof days, D.bmask, true);
  if (!D.ben) snprintf(days, sizeof days, "Off");
  if (D.blast) { char z[20]; sleep_words(z, sizeof z, D.blast); snprintf(last, sizeof last, "Last night %s", z); }
  const char *ln[] = { times, hrs, days, last };
  const GFont f[] = { F18B, F28B, F18B, F14 };
  card(ctx, l, "Bedtime", ln, f, 4);
}
#else
static void bed_draw(Layer *l, GContext *ctx) {
  GRect b = layer_get_bounds(l);
  graphics_context_set_fill_color(ctx, GColorWhite);
  graphics_fill_rect(ctx, b, 0, GCornerNone);
  int top = header(ctx, b, COL_BED, "Bedtime");
  if (!D.bsetup) {
    GPoint c = GPoint(b.size.w / 2, top + (b.size.h - top) / 2 - 22);
    icon_moon(ctx, c, 44, COL_BED, GColorWhite);
    graphics_context_set_fill_color(ctx, COL_BED);
    graphics_fill_circle(ctx, GPoint(c.x + 20, c.y - 18), 2);
    graphics_fill_circle(ctx, GPoint(c.x + 26, c.y - 4), 1);
    text(ctx, "Set up Bedtime", F18B, GRect(0, c.y + 26, b.size.w, 22), GTextAlignmentCenter, GColorBlack);
    text(ctx, "A regular bedtime and a gentle wake-up. Press SELECT.", F14, GRect(14, c.y + 48, b.size.w - 28, 36), GTextAlignmentCenter, COL_SUB);
    return;
  }
#ifdef LITE
  {
    char bt[12], wt[12], line[32], s[20];
    time_words(bt, sizeof bt, D.bbh, D.bbm); time_words(wt, sizeof wt, D.bwh, D.bwm);
    int y = top + 8;
    text(ctx, "Bedtime", F14B, GRect(10, y, 124, 16), GTextAlignmentLeft, COL_SUB);
    text(ctx, bt, F24B, GRect(10, y + 12, 124, 28), GTextAlignmentLeft, GColorBlack);
    text(ctx, "Wake up", F14B, GRect(10, y + 42, 124, 16), GTextAlignmentLeft, COL_SUB);
    text(ctx, wt, F24B, GRect(10, y + 54, 124, 28), GTextAlignmentLeft, GColorBlack);
    sleep_words(s, sizeof s, sleep_min());
    snprintf(line, sizeof line, "%s%s", s, D.ben ? "" : ", off");
    text(ctx, line, F18B, GRect(10, y + 86, 124, 22), GTextAlignmentLeft, GColorBlack);
    if (D.blast) { sleep_words(s, sizeof s, D.blast); snprintf(line, sizeof line, "Last night %s", s); }
    else repeat_words(line, sizeof line, D.bmask, true);
    text(ctx, line, F14, GRect(10, y + 108, 124, 18), GTextAlignmentLeft, COL_SUB);
    return;
  }
#endif
  int below = PBL_IF_ROUND_ELSE(0, s_big ? 44 : 36);
  int avail = b.size.h - top - below - 8;
  int d = avail < b.size.w - 16 ? avail : b.size.w - 16;
  GRect dial = GRect((b.size.w - d) / 2, top + 4 + (avail - d) / 2, d, d);
#ifdef PBL_ROUND
  dial = grect_inset(dial, GEdgeInsets(6));
  d = dial.size.w;
#endif
  GPoint c = grect_center_point(&dial);
  // hour ticks: long ones every 6 hours
  for (int h = 0; h < 24; h++) {
    int32_t a = day_angle(h, 0);
    GRect outer = grect_inset(dial, GEdgeInsets(2)), inner = grect_inset(dial, GEdgeInsets(h % 6 ? 6 : 9));
    stroke(ctx, h % 6 ? COL_TRACK : GColorBlack, h % 6 ? 1 : 2);
    graphics_draw_line(ctx, gpoint_from_polar(inner, GOvalScaleModeFitCircle, a), gpoint_from_polar(outer, GOvalScaleModeFitCircle, a));
  }
  if (d >= 110) {
    GRect lab = grect_inset(dial, GEdgeInsets(20));
    const char *names[] = { "12AM", "12PM" };
    for (int q = 0; q < 2; q++) {
      GPoint p = gpoint_from_polar(lab, GOvalScaleModeFitCircle, DEG_TO_TRIGANGLE(q * 180));
      text(ctx, names[q], F14, GRect(p.x - 18, p.y - 10, 36, 16), GTextAlignmentCenter, COL_SUB);
    }
  }
  // the night
  GRect track = grect_inset(dial, GEdgeInsets(11));
  int th = s_big ? 14 : 12;
  int32_t a0 = day_angle(D.bbh, D.bbm), a1 = day_angle(D.bwh, D.bwm);
  if (a1 <= a0) a1 += TRIG_MAX_ANGLE;
  GColor night = D.ben ? COL_BED : COL_TRACK;
  graphics_context_set_fill_color(ctx, night);
  if (a1 > TRIG_MAX_ANGLE) {
    graphics_fill_radial(ctx, track, GOvalScaleModeFitCircle, th, a0, TRIG_MAX_ANGLE);
    graphics_fill_radial(ctx, track, GOvalScaleModeFitCircle, th, 0, a1 - TRIG_MAX_ANGLE);
  } else graphics_fill_radial(ctx, track, GOvalScaleModeFitCircle, th, a0, a1);
  GRect mid = grect_inset(track, GEdgeInsets(th / 2));
  GPoint pb = gpoint_from_polar(mid, GOvalScaleModeFitCircle, a0), pw = gpoint_from_polar(mid, GOvalScaleModeFitCircle, a1 % TRIG_MAX_ANGLE);
  int kr = th / 2 + 3;
  graphics_context_set_fill_color(ctx, GColorWhite);
  graphics_fill_circle(ctx, pb, kr); graphics_fill_circle(ctx, pw, kr);
  graphics_context_set_stroke_color(ctx, night); graphics_context_set_stroke_width(ctx, 2);
  graphics_draw_circle(ctx, pb, kr); graphics_draw_circle(ctx, pw, kr);
  icon_moon(ctx, GPoint(pb.x - 1, pb.y + 1), kr + 2, night, GColorWhite);
  icon_bell(ctx, pw, kr + 3, night);
  // the hours of sleep in the middle
  char s[20]; sleep_words(s, sizeof s, sleep_min());
  text(ctx, s, d >= 140 ? F18B : F14B, GRect(c.x - d / 2 + 20, c.y - (d >= 140 ? 12 : 9), d - 40, 22), GTextAlignmentCenter, GColorBlack);
  if (!D.ben) text(ctx, "Off", F14B, GRect(c.x - 30, c.y + 8, 60, 18), GTextAlignmentCenter, COL_SUB);
  char bt[12], wt[12], line[32];
  time_words(bt, sizeof bt, D.bbh, D.bbm); time_words(wt, sizeof wt, D.bwh, D.bwm);
#ifndef PBL_ROUND
  snprintf(line, sizeof line, "%s - %s", bt, wt);
  text(ctx, line, F18B, GRect(0, b.size.h - below - 2, b.size.w, 22), GTextAlignmentCenter, GColorBlack);
  if (D.blast) { sleep_words(s, sizeof s, D.blast); snprintf(line, sizeof line, "Last night %s", s); }
  else repeat_words(line, sizeof line, D.bmask, true);
  text(ctx, line, F14, GRect(0, b.size.h - below + 18, b.size.w, 18), GTextAlignmentCenter, COL_SUB);
#else
  snprintf(line, sizeof line, "%s - %s", bt, wt);
  if (d >= 110) text(ctx, line, F14, GRect(c.x - d / 2 + 12, c.y + (D.ben ? 10 : 24), d - 24, 18), GTextAlignmentCenter, COL_SUB);
#endif
}
#endif

static void bed_send(void) {
  char t[40];
  snprintf(t, sizeof t, "%d\t%d\t%d\t%d\t%d\t%d\t%d", D.bsetup, D.ben, D.bbh, D.bbm, D.bwh, D.bwm, D.bmask);
  send_cmd(CMD_BEDTIME, NULL, 0, t);
  refresh_all();
}
static void bed_set_wake(int h, int m, int x) { D.bwh = h; D.bwm = m; bed_send(); }
static void bed_set_bed(int h, int m, int x) { D.bbh = h; D.bbm = m; bed_send(); }
static void setup_wake(int h, int m, int x) { D.bwh = h; D.bwm = m; D.bsetup = 1; D.ben = 1; if (!D.bmask) D.bmask = 0x7f; bed_send(); }
static void setup_bed(int h, int m, int x) { D.bbh = h; D.bbm = m; tp_open("Wake up", COL_BED, false, D.bwh ? D.bwh : 7, D.bwm, 0, "Step 2 of 2", setup_wake); }
static void bed_days(int mask) { D.bmask = mask; bed_send(); }
static void bed_act(int idx) {
  switch (idx) {
    case 0: D.ben = !D.ben; bed_send(); break;
    case 1: tp_open("Bedtime", COL_BED, false, D.bbh, D.bbm, 0, NULL, bed_set_bed); break;
    case 2: tp_open("Wake up", COL_BED, false, D.bwh, D.bwm, 0, NULL, bed_set_wake); break;
    case 3: repeat_open(D.bmask, COL_BED, bed_days); break;
  }
}
static void bed_select(ClickRecognizerRef r, void *c) {
#ifdef LITE
  if (!D.bsetup) return;                   // the original Pebble: Bedtime is first set up on the Clock page
#endif
  if (!D.bsetup) { tp_open("Bedtime", COL_BED, false, D.bbh || D.bbm ? D.bbh : 23, D.bbm, 0, "Step 1 of 2", setup_bed); return; }
  char bt[12], wt[12], rw[28];
  time_words(bt, sizeof bt, D.bbh, D.bbm); time_words(wt, sizeof wt, D.bwh, D.bwm);
  repeat_words(rw, sizeof rw, D.bmask, true);
  CH.n = 0;
  snprintf(CH.items[CH.n++], 22, "%s", D.ben ? "Turn off" : "Turn on");
  snprintf(CH.items[CH.n++], 22, "Bedtime: %s", bt);
  snprintf(CH.items[CH.n++], 22, "Wake up: %s", wt);
  snprintf(CH.items[CH.n++], 22, "Days: %s", rw);
#ifndef LITE
  char s[20];
  if (D.blast) { sleep_words(s, sizeof s, D.blast); snprintf(CH.items[CH.n++], 22, "Last: %s", s); }
  if (D.bavg) { sleep_words(s, sizeof s, D.bavg); snprintf(CH.items[CH.n++], 22, "Avg: %s", s); }
#endif
  CH.loading = false;
  choice_open("Bedtime", COL_BED, bed_act);
}
static void bed_clicks(void *c) { window_single_click_subscribe(BUTTON_ID_SELECT, bed_select); }

// ---------------------------------------------------------------------------------------------------------------
// World Clock: a little face for each city, white in the day and dark at night
// ---------------------------------------------------------------------------------------------------------------

// A city's wall-clock time, worked out from UTC and its offset with plain arithmetic, in a small struct so the
// world clock's rows stay light on the stack (drawing a row is already deep). day is only used to compare cities.
typedef struct { int8_t h, m; int16_t day; } CityTime;
static CityTime city_tm(int16_t off) {
  int32_t t = (int32_t)time(NULL) + off * 60;
  return (CityTime){ .h = (t % 86400) / 3600, .m = (t % 3600) / 60, .day = t / 86400 };
}

#ifndef LITE
static void mini_face(GContext *ctx, GPoint c, int r, int h, int m) {
  bool day = h >= 6 && h < 18;
  GColor face = day ? GColorWhite : GColorBlack, ink = day ? GColorBlack : GColorWhite;
  graphics_context_set_fill_color(ctx, face);
  graphics_fill_circle(ctx, c, r);
  graphics_context_set_stroke_color(ctx, GColorBlack); graphics_context_set_stroke_width(ctx, 1);
  graphics_draw_circle(ctx, c, r);
  GRect box = GRect(c.x - r, c.y - r, 2 * r + 1, 2 * r + 1);
  graphics_context_set_fill_color(ctx, ink);
  // (tiny dots are drawn as squares: a radius-1 filled circle crashes some Pebble firmware)
  for (int i = 0; i < 12; i += 3) { GPoint d = gpoint_from_polar(grect_inset(box, GEdgeInsets(3)), GOvalScaleModeFitCircle, DEG_TO_TRIGANGLE(i * 30)); graphics_fill_rect(ctx, GRect(d.x - 1, d.y - 1, 2, 2), 0, GCornerNone); }
  stroke(ctx, ink, 2);
  graphics_draw_line(ctx, c, gpoint_from_polar(grect_inset(box, GEdgeInsets(r / 2)), GOvalScaleModeFitCircle, DEG_TO_TRIGANGLE((h % 12) * 30 + m / 2)));
  graphics_context_set_stroke_width(ctx, 1);
  graphics_draw_line(ctx, c, gpoint_from_polar(grect_inset(box, GEdgeInsets(3)), GOvalScaleModeFitCircle, DEG_TO_TRIGANGLE(m * 6)));
  graphics_context_set_fill_color(ctx, PBL_IF_COLOR_ELSE(GColorOrange, ink));
  graphics_fill_rect(ctx, GRect(c.x - 1, c.y - 1, 3, 3), 0, GCornerNone);
}
#endif

// "Today, +6HRS" — the city's day and its difference from Clock's home time zone.
static void offset_words(char *buf, size_t n, int16_t off) {
  CityTime here = city_tm(D.home_off), there = city_tm(off);
  int dd = there.day - here.day;

  const char *day = dd == 0 ? "Today" : dd > 0 ? "Tomorrow" : "Yesterday";
  int diff = off - D.home_off, a = diff < 0 ? -diff : diff;
  if (a % 60) snprintf(buf, n, "%s, %c%d.%dHRS", day, diff < 0 ? '-' : '+', a / 60, (a % 60) * 10 / 60);
  else snprintf(buf, n, "%s, %c%dHR%s", day, diff < 0 ? '-' : '+', a / 60, a / 60 == 1 ? "" : "S");
}

static uint16_t wc_rows(MenuLayer *m, uint16_t s, void *c) { return D.n_cities + 1; }
static int16_t wc_h(MenuLayer *m, MenuIndex *i, void *c) { return i->row == D.n_cities ? 40 : (s_big ? 56 : 48); }
static void wc_header(GContext *ctx, const Layer *l, uint16_t s, void *c) {
  GRect b = layer_get_bounds(l);
  graphics_context_set_fill_color(ctx, COL_WORLD);
  graphics_fill_rect(ctx, b, 0, GCornerNone);
  text(ctx, "World Clock", F18B, GRect(0, b.size.h - 23, b.size.w, 22), GTextAlignmentCenter, GColorWhite);
}
#ifdef LITE
static void wc_row(GContext *ctx, const Layer *l, MenuIndex *i, void *c) {
  GRect b = layer_get_bounds(l);
  GColor ink = menu_cell_layer_is_highlighted(l) ? GColorWhite : GColorBlack;
  if (i->row == D.n_cities) { text(ctx, "+ Add city", F18B, GRect(8, 8, b.size.w - 16, 24), GTextAlignmentLeft, ink); return; }
  City *ci = &D.cities[i->row];
  CityTime t = city_tm(ci->off);
  char tw[12], ow[24];
  time_words(tw, sizeof tw, t.h, t.m);
  offset_words(ow, sizeof ow, ci->off);
  text(ctx, ci->name, F18B, GRect(6, 2, b.size.w - 12, 22), GTextAlignmentLeft, ink);
  text(ctx, ow, F14, GRect(6, 24, b.size.w - 12, 18), GTextAlignmentLeft, ink);
  text(ctx, tw, F18B, GRect(6, 2, b.size.w - 12, 22), GTextAlignmentRight, ink);
}
#else
static void wc_row(GContext *ctx, const Layer *l, MenuIndex *i, void *c) {
  GRect b = layer_get_bounds(l);
  bool sel = menu_cell_layer_is_highlighted(l);
  int x = PBL_IF_ROUND_ELSE(24, 6);
  GColor ink = sel ? GColorWhite : GColorBlack;
  if (i->row == D.n_cities) {
    badge(ctx, GPoint(x + 14, b.size.h / 2), 11, PIC_PLUS, COL_WORLD, sel);
    text(ctx, "Add city", F18B, GRect(x + BADGE(32), (b.size.h - 24) / 2, b.size.w - x - 34, 24), GTextAlignmentLeft, ink);
    return;
  }
  City *ci = &D.cities[i->row];
  CityTime t = city_tm(ci->off);
  int r = s_big ? 17 : 14;
#ifdef LITE
  r = -3;
#else
  mini_face(ctx, GPoint(x + r + 1, b.size.h / 2), r, t.h, t.m);
#endif
  char tw[8]; hm_text(tw, sizeof tw, t.h, t.m);
  if (!s_big) {
    // name across the row; then the time and how far ahead or behind
    int nx = x + 2 * r + 7, nw = b.size.w - nx - PBL_IF_ROUND_ELSE(26, 4);
    char line[28], ow[24];
    text(ctx, ci->name, F18B, GRect(nx, b.size.h / 2 - 22, nw, 22), GTextAlignmentLeft, ink);
    int diff = ci->off - D.home_off, a = diff < 0 ? -diff : diff;
    snprintf(ow, sizeof ow, "%c%d%sh", diff < 0 ? '-' : '+', a / 60, a % 60 ? ".5" : "");
    snprintf(line, sizeof line, "%s%s%s", tw, clock_is_24h_style() ? "" : " ", ampm(t.h));
    text(ctx, line, F18B, GRect(nx, b.size.h / 2 - 3, nw, 22), GTextAlignmentLeft, ink);
    text(ctx, ow, F14, GRect(nx, b.size.h / 2 + 1, nw, 18), GTextAlignmentRight, sel ? GColorWhite : COL_SUB);
    return;
  }
  int tx = b.size.w - PBL_IF_ROUND_ELSE(30, 6);
  int aw = clock_is_24h_style() ? 0 : 20;
  int tww = text_w(tw, F24B);
  text(ctx, tw, F24B, GRect(tx - aw - tww - 2, (b.size.h - 30) / 2, tww + 2, 30), GTextAlignmentRight, ink);
  if (aw) text(ctx, ampm(t.h), F14B, GRect(tx - aw, b.size.h / 2 - 2, aw, 16), GTextAlignmentRight, ink);
  int nx = x + 2 * r + 7, nw = tx - aw - tww - 4 - nx;
  text(ctx, ci->name, F18B, GRect(nx, b.size.h / 2 - 21, nw, 22), GTextAlignmentLeft, ink);
  char ow[24]; offset_words(ow, sizeof ow, ci->off);
  text(ctx, ow, F14, GRect(nx, b.size.h / 2 - 1, nw, 18), GTextAlignmentLeft, sel ? GColorWhite : COL_SUB);
}
#endif
static char s_city_id[25];
static void city_added(int idx) { send_cmd(CMD_CITY_ADD, NULL, idx, NULL); }
static void city_act(int idx) {
  if (idx != 0) return;
  send_cmd(CMD_CITY_REMOVE, s_city_id, 0, NULL);
  for (int i = 0; i < D.n_cities; i++) if (!strcmp(D.cities[i].id, s_city_id)) {
    memmove(&D.cities[i], &D.cities[i + 1], sizeof(City) * (D.n_cities - i - 1)); D.n_cities--; break;
  }
  refresh_all();
}
static void wc_select(MenuLayer *m, MenuIndex *i, void *c) {
#ifdef LITE
  return;                                  // the original Pebble: cities are added and removed on the Clock page
#endif
  if (i->row == D.n_cities) {
    CH.n = 0; CH.loading = true;
    send_cmd(CMD_CITY_LIST, NULL, 0, NULL);
#ifdef CK_DEMO
    CH.loading = false; snprintf(CH.items[0], 22, "London"); CH.n = 1;
#endif
    choice_open("Add city", COL_WORLD, city_added);
    return;
  }
  copy(s_city_id, D.cities[i->row].id, sizeof s_city_id);
  CH.n = 2; CH.loading = false;
  snprintf(CH.items[0], 22, "Remove %s", D.cities[i->row].name);
  snprintf(CH.items[1], 22, "Keep it");
  choice_open(D.cities[i->row].name, COL_WORLD, city_act);
}

// ---------------------------------------------------------------------------------------------------------------
// The main list: the next alarm, big, then Alarms, Timer, Stopwatch, Bedtime and World Clock
// ---------------------------------------------------------------------------------------------------------------

static uint16_t mn_rows(MenuLayer *m, uint16_t s, void *c) { return 6; }
static int16_t mn_h(MenuLayer *m, MenuIndex *i, void *c) {
  if (i->row == 0) return PBL_IF_ROUND_ELSE(s_big ? 120 : 96, s_big ? 110 : 92);
  return s_big ? 50 : 42;
}

#ifdef LITE
static void hero(GContext *ctx, GRect b, bool sel) {
  char big[28] = "", sub[64];
  const char *cap = "Next alarm";
  if (!D.have) {
    cap = s_status == 1 ? "Sign in" : "Clock";
    snprintf(sub, sizeof sub, "%s", s_status == 1 ? "Open this app's Settings on your phone and sign in with Mailflare." : s_status_text[0] ? s_status_text : "Getting your clock...");
  } else if (D.n_rings) {
    cap = "Ringing now"; copy(big, D.rings[0].label, sizeof big); snprintf(sub, sizeof sub, "SELECT to stop or snooze");
  } else {
    NextUp n = next_up();
    if (!n.at) { snprintf(big, sizeof big, "None set"); snprintf(sub, sizeof sub, "Add one in Alarms"); }
    else {
      time_t at = n.at; struct tm *t = localtime(&at); char sp[20];
      time_words(big, sizeof big, t->tm_hour, t->tm_min);
      span_words(sp, sizeof sp, n.at - time(NULL));
      snprintf(sub, sizeof sub, "%s\nin %s", n.label ? n.label : "Alarm", sp);
    }
  }
  GColor ink = sel ? GColorWhite : GColorBlack;
  text(ctx, cap, F14B, GRect(4, 0, b.size.w - 8, 18), GTextAlignmentCenter, ink);
  if (big[0]) text(ctx, big, F28B, GRect(4, 12, b.size.w - 8, 34), GTextAlignmentCenter, ink);
  graphics_draw_text(ctx, sub, F14B, GRect(4, big[0] ? 46 : 18, b.size.w - 8, 48), GTextOverflowModeWordWrap, GTextAlignmentCenter, NULL);
}
#else
static void hero(GContext *ctx, GRect b, bool sel) {
  GColor ink = sel ? GColorWhite : GColorBlack, sub = sel ? GColorWhite : COL_SUB, acc = sel ? GColorWhite : COL_ALARM;
  int x = 4, w = b.size.w - 8;
  if (s_status == 1 && !D.have) {
    badge(ctx, GPoint(b.size.w / 2, 24), 16, PIC_BELL, COL_ALARM, sel);
    text(ctx, "Sign in with Mailflare in this app's Settings on your phone.", F14B, GRect(x + 6, 42, w - 12, 48), GTextAlignmentCenter, ink);
    return;
  }
  if (!D.have) {
    badge(ctx, GPoint(b.size.w / 2, 26), 16, PIC_ALARM, COL_ALARM, sel);
    text(ctx, s_status_text[0] ? s_status_text : "Getting your clock...", F14B, GRect(x + 6, 46, w - 12, 44), GTextAlignmentCenter, ink);
    return;
  }
  int y = PBL_IF_ROUND_ELSE(10, 2);
  if (D.n_rings) {
    text(ctx, "Ringing now", F14B, GRect(x, y, w, 18), GTextAlignmentCenter, sel ? GColorWhite : COL_RING);
    text(ctx, D.rings[0].label, F24B, GRect(x, y + 20, w, 30), GTextAlignmentCenter, ink);
    text(ctx, "SELECT to stop or snooze", F14, GRect(x, y + 52, w, 18), GTextAlignmentCenter, sub);
    return;
  }
  NextUp n = next_up();
  text(ctx, "Next alarm", F14B, GRect(x, y, w, 18), GTextAlignmentCenter, sub);
  if (!n.at) {
    text(ctx, "None set", F24B, GRect(x, y + 22, w, 30), GTextAlignmentCenter, ink);
    text(ctx, "Add one in Alarms", F14, GRect(x, y + 52, w, 18), GTextAlignmentCenter, sub);
    return;
  }
  time_t at = n.at; struct tm *t = localtime(&at);
  char tw[8]; hm_text(tw, sizeof tw, t->tm_hour, t->tm_min);
  GFont big = s_big ? FL42 : FL32;
  int bh = s_big ? 42 : 32;
  int tww = text_w(tw, big), aw = clock_is_24h_style() ? 0 : 22;
  int tx = (b.size.w - tww - aw) / 2;
  text(ctx, tw, big, GRect(tx, y + 16, tww + 2, bh + 6), GTextAlignmentLeft, acc);
  if (aw) text(ctx, ampm(t->tm_hour), F14B, GRect(tx + tww + 3, y + 16 + bh - 16, aw, 16), GTextAlignmentLeft, acc);
  y += 18 + bh + 2;
  text(ctx, n.label ? n.label : "Alarm", F18B, GRect(x, y, w, 22), GTextAlignmentCenter, ink);
  char in[28], span[20]; span_words(span, sizeof span, n.at - time(NULL));
  snprintf(in, sizeof in, "in %s", span);
  text(ctx, in, F14, GRect(x, y + 19, w, 18), GTextAlignmentCenter, sub);
}
#endif

static void mn_row(GContext *ctx, const Layer *l, MenuIndex *i, void *c) {
  GRect b = layer_get_bounds(l);
  bool sel = menu_cell_layer_is_highlighted(l);
  if (i->row == 0) { hero(ctx, b, sel); return; }
  static const char *names[] = { "", "Alarms", "Timer", "Stopwatch", "Bedtime", "World Clock" };
#ifndef LITE
  static const Pic pics[] = { PIC_ALARM, PIC_ALARM, PIC_TIMER, PIC_SW, PIC_BED, PIC_WORLD };
  GColor cols[] = { COL_ALARM, COL_ALARM, COL_TIMER, COL_SW, COL_BED, COL_WORLD };
#endif
  int x = PBL_IF_ROUND_ELSE(30, 6), r = BADGE(s_big ? 15 : 13);
  badge(ctx, GPoint(x + r, b.size.h / 2), r, pics[i->row], cols[i->row], sel);
  char sub[40] = "";
#ifdef LITE
  char t[12];
  switch (i->row) {
    case 1: { int on = 0; for (int k = 0; k < D.n_alarms; k++) on += D.alarms[k].en; snprintf(sub, sizeof sub, "%d on, %d in all", on, D.n_alarms); break; }
    case 2: hms_text(t, sizeof t, (timer_left_ms() + 999) / 1000); snprintf(sub, sizeof sub, "%s%s", t, D.tstate == 1 ? " left" : D.tstate ? ", paused" : ""); break;
    case 3: copy(sub, D.swrun ? "Running" : sw_now() ? "Stopped" : "Ready", sizeof sub); break;
    case 4: copy(sub, !D.bsetup ? "Not set up" : D.ben ? "On" : "Off", sizeof sub); break;
    case 5: snprintf(sub, sizeof sub, "%d %s", D.n_cities, D.n_cities == 1 ? "city" : "cities"); break;
  }
#else
  int on = 0;
  switch (i->row) {
    case 1:
      for (int k = 0; k < D.n_alarms; k++) on += D.alarms[k].en;
      if (D.n_alarms) snprintf(sub, sizeof sub, "%d on, %d in all", on, D.n_alarms); else snprintf(sub, sizeof sub, "None yet");
      break;
    case 2: {
      char t[12]; hms_text(t, sizeof t, (timer_left_ms() + 999) / 1000);
      if (D.tstate == 1) snprintf(sub, sizeof sub, "%s left", t);
      else if (D.tstate == 2) snprintf(sub, sizeof sub, "Paused at %s", t);
      else { char s[20]; span_words(s, sizeof s, idle_secs()); snprintf(sub, sizeof sub, "%s", s); }
      break;
    }
    case 3: {
      int32_t e = sw_now(), s = e / 1000;
      if (e || D.swrun) snprintf(sub, sizeof sub, "%02d:%02d%s", (int)(s / 60), (int)(s % 60), D.swrun ? ", running" : "");
      else snprintf(sub, sizeof sub, "Ready");
      break;
    }
    case 4:
      if (!D.bsetup) snprintf(sub, sizeof sub, "Not set up");
      else if (!D.ben) snprintf(sub, sizeof sub, "Off");
      else { char a[12], z[12]; time_words(a, sizeof a, D.bbh, D.bbm); time_words(z, sizeof z, D.bwh, D.bwm); snprintf(sub, sizeof sub, "%s - %s", a, z); }
      break;
    case 5:
      if (D.n_cities) {
        CityTime t = city_tm(D.cities[0].off); char w[12]; time_words(w, sizeof w, t.h, t.m);
        snprintf(sub, sizeof sub, "%s %s", D.cities[0].name, w);
      } else snprintf(sub, sizeof sub, "Add a city");
      break;
  }
#endif
  int tx = x + 2 * r + 8, tw = b.size.w - tx - PBL_IF_ROUND_ELSE(24, 4);
  text(ctx, names[i->row], F18B, GRect(tx, b.size.h / 2 - 21, tw, 22), GTextAlignmentLeft, sel ? GColorWhite : GColorBlack);
  text(ctx, sub, F14, GRect(tx, b.size.h / 2 - 1, tw, 18), GTextAlignmentLeft, sel ? GColorWhite : COL_SUB);
}

static void mn_select(MenuLayer *m, MenuIndex *i, void *c) {
  switch (i->row) {
    case 0:
      if (D.n_rings) { ring_show(D.rings[0].key, D.rings[0].kind, D.rings[0].label, D.rings[0].snooze); break; }
      { NextUp n = next_up(); if (n.alarm >= 0) { alarm_menu(n.alarm); break; } }
      if (D.have) open_scr(SC_ALARMS);
      break;
    case 1: open_scr(SC_ALARMS); break;
    case 2: s_preset = -1; open_scr(SC_TIMER); break;
    case 3: open_scr(SC_SW); break;
    case 4: open_scr(SC_BED); break;
    case 5: open_scr(SC_WORLD); break;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Messages from the phone
// ---------------------------------------------------------------------------------------------------------------

static void got_clock(void) {
  feed_end();
  persist_write_int(PKEY_LEN, s_chunks);
  schedule_wakeups();
  refresh_all();
  check_rings();
}

static void inbox(DictionaryIterator *it, void *ctx) {
  Tuple *t;
  if ((t = dict_find(it, MESSAGE_KEY_STATUS))) {
    s_status = t->value->int32;
    Tuple *tx = dict_find(it, MESSAGE_KEY_TEXT);
    copy(s_status_text, tx ? tx->value->cstring : "", sizeof s_status_text);
    if (s_main_m) menu_layer_reload_data(s_main_m);
  }
  if ((t = dict_find(it, MESSAGE_KEY_KIND))) {
    int kind = t->value->int32;
    if (kind == 1) { feed_begin(); s_chunks = 0; persist_write_int(PKEY_LEN, 0); }
    else if (kind == 2) {
      Tuple *d = dict_find(it, MESSAGE_KEY_DATA);
      if (d) {
        int n = strlen(d->value->cstring);
        if (n > PCHUNK) n = PCHUNK;
        if (s_chunks < MAX_CHUNKS) persist_write_data(PKEY_BLOB + s_chunks++, d->value->cstring, n);
        feed(d->value->cstring, n);
      }
    } else if (kind == 3) got_clock();
#ifndef LITE
    else if (kind == 5) {                     // the cities to choose from
      Tuple *d = dict_find(it, MESSAGE_KEY_TEXT);
      CH.n = 0; CH.loading = false;
      char *p = d ? d->value->cstring : "";
      while (*p && CH.n < CH_MAX) {
        char *nl = strchr(p, '\n');
        int len = nl ? nl - p : (int)strlen(p);
        if (len > 21) len = 21;
        memcpy(CH.items[CH.n], p, len); CH.items[CH.n][len] = 0; CH.n++;
        if (!nl) break;
        p = nl + 1;
      }
#ifndef LITE
      if (on_stack(s_ch_w)) menu_layer_reload_data(s_ch_m);
#endif
    }
#endif
    else if (kind == 6) { forget_all(); refresh_all(); }
  }
  out_flush();
}

// ---------------------------------------------------------------------------------------------------------------
// Demo copy (CK_DEMO=1 pebble build): a made-up clock, touring every screen for the store screenshots
// ---------------------------------------------------------------------------------------------------------------

#ifdef CK_DEMO
static int s_demo_step;
static void demo_line(const char *l) { feed(l, strlen(l)); }
static void demo_load(void) {
  time_t now = time(NULL);
  char buf[96];
  long flight = next_local(6, 40, 0x3e);
  feed_begin();
  demo_line("H\t-360\t1\tdemo\n");
  snprintf(buf, sizeof buf, "A\taaaaaaaaaaaaaaaaaaaaaa01\t6\t40\t62\t1\t1\tCatch flight\t%ld\t0\n", flight); demo_line(buf);
  demo_line("A\taaaaaaaaaaaaaaaaaaaaaa02\t7\t15\t65\t0\t1\tGym\t0\t0\n");
  demo_line("A\taaaaaaaaaaaaaaaaaaaaaa03\t8\t0\t127\t1\t1\tVitamins\t0\t0\n");
  demo_line("A\taaaaaaaaaaaaaaaaaaaaaa04\t17\t30\t0\t1\t1\tSoccer practice\t0\t0\n");
  snprintf(buf, sizeof buf, "T\t1\t600\t%ld\t0\nW\t1\t%d\t3\n", (long)(now + 287), 140000 + (int)(now % 60) * 10); demo_line(buf);
  demo_line("L\t1\t41250\nL\t2\t38910\nL\t3\t44020\n");
  demo_line("B\t1\t1\t23\t0\t7\t0\t127\t452\t461\t0\t15\n");
  demo_line("C\tc1\tChicago\t-360\nC\tc2\tLondon\t0\nC\tc3\tTokyo\t540\nC\tc4\tSydney\t660\n");
  snprintf(buf, sizeof buf, "N\t%ld\talarm\tCatch flight\talarm:aaaaaaaaaaaaaaaaaaaaaa01\n", flight); demo_line(buf);
  feed_end();
  s_status = 0;
}
static void demo_show(void *d);
static void demo_next(void *d) {
  s_demo_step++;
  // back to the main list before each screen, then a moment for the closed one to be freed
  while (window_stack_get_top_window() != s_main_w && window_stack_get_top_window()) window_stack_pop(false);
  app_timer_register(300, demo_show, NULL);
}
static void demo_show(void *d) {
  APP_LOG(APP_LOG_LEVEL_INFO, "demo main only: %d bytes free", (int)heap_bytes_free());
  switch (s_demo_step) {
    case 1: open_scr(SC_ALARMS); break;
    case 2: new_alarm(); break;
    case 3: open_scr(SC_TIMER); break;
    case 4: open_scr(SC_SW); break;
    case 5: open_scr(SC_BED); break;
    case 6: open_scr(SC_WORLD); break;
    case 7: ring_show("alarm:aaaaaaaaaaaaaaaaaaaaaa01", "alarm", "Catch flight", true); vibes_cancel(); break;
  }
  APP_LOG(APP_LOG_LEVEL_INFO, "demo screen %d: %d bytes free", s_demo_step, (int)heap_bytes_free());
  if (s_demo_step < 7) app_timer_register(9700, demo_next, NULL);
}
#endif

// ---------------------------------------------------------------------------------------------------------------
// Setting up
// ---------------------------------------------------------------------------------------------------------------

static MenuLayer *make_menu(Window *w, const MenuLayerCallbacks *cb, GColor hl) {
  Layer *root = window_get_root_layer(w);
  MenuLayer *m = menu_layer_create(layer_get_bounds(root));
  menu_layer_set_callbacks(m, NULL, *cb);
#ifdef PBL_COLOR
  menu_layer_set_highlight_colors(m, hl, GColorWhite);
#endif
  menu_layer_set_click_config_onto_window(m, w);
  layer_add_child(root, menu_layer_get_layer(m));
  return m;
}
static Layer *make_layer(Window *w, LayerUpdateProc draw) {
  Layer *root = window_get_root_layer(w);
  Layer *l = layer_create(layer_get_bounds(root));
  layer_set_update_proc(l, draw);
  layer_add_child(root, l);
  return l;
}

static void tick(struct tm *t, TimeUnits u) {
  if (s_main_m && window_stack_get_top_window() == s_main_w) menu_layer_reload_data(s_main_m);
  if (on_stack(s_timer_w)) layer_mark_dirty(s_timer_l);
  if (on_stack(s_world_w) && (u & MINUTE_UNIT)) menu_layer_reload_data(s_world_m);
  if (on_stack(s_ring_w)) layer_mark_dirty(s_ring_l);
  // a timer that ends while the app is open rings here at once (the phone confirms with Clock)
  if (D.tstate == 1 && D.tends && time(NULL) >= D.tends && !on_stack(s_ring_w) && strcmp(s_done_key, "timer")) {
    D.tstate = 0;
    ring_show("timer", "timer", "Timer", false);
  }
}

// What each list does (kept as tables: smaller than filling them in at run time).
static const MenuLayerCallbacks LIST_ALARMS = {.get_num_sections = one_section, .get_num_rows = al_rows, .get_cell_height = al_h, .get_header_height = al_header_h, .draw_header = al_header, .draw_row = al_row, .select_click = al_select, .select_long_click = al_long};
static const MenuLayerCallbacks LIST_WORLD = {.get_num_sections = one_section, .get_num_rows = wc_rows, .get_cell_height = wc_h, .get_header_height = al_header_h, .draw_header = wc_header, .draw_row = wc_row, .select_click = wc_select};
#ifndef LITE
static const MenuLayerCallbacks LIST_CHOICE = {.get_num_sections = ch_sections, .get_num_rows = ch_rows, .get_header_height = ch_header_h, .draw_header = ch_header, .draw_row = ch_row, .select_click = ch_select};
#endif
#ifndef LITE
static const MenuLayerCallbacks LIST_REPEAT = {.get_num_rows = rp_rows, .get_cell_height = rp_h, .draw_row = rp_row, .select_click = rp_select};
#endif
static const MenuLayerCallbacks LIST_MAIN = {.get_num_rows = mn_rows, .get_cell_height = mn_h, .draw_row = mn_row, .select_click = mn_select};

// A closed screen is freed a moment later, once its own button handler has finished.
static void scr_gone(void *d) {
  Scr *sc = &SC[(int)d];
  if (!sc->w || window_stack_contains_window(sc->w)) return;
  if (sc->m) menu_layer_destroy(sc->m);
  if (sc->l) layer_destroy(sc->l);
  window_destroy(sc->w);
  sc->w = NULL; sc->m = NULL; sc->l = NULL;
}
static void scr_unload(Window *w) { app_timer_register(60, scr_gone, window_get_user_data(w)); }

static void ensure(int id) {
  Scr *sc = &SC[id];
  if (sc->w) return;
  Window *w = sc->w = window_create();
  window_set_user_data(w, (void *)id);
  window_set_window_handlers(w, (WindowHandlers){ .unload = scr_unload, .appear = id == SC_SW ? sw_appear : NULL });
  switch (id) {
    case SC_ALARMS:
      sc->m = make_menu(w, &LIST_ALARMS, COL_ALARM);
      break;
    case SC_WORLD:
      sc->m = make_menu(w, &LIST_WORLD, COL_WORLD);
      break;
#ifdef LITE
    case SC_CH:
    case SC_REP: sc->l = make_layer(w, ll_draw); window_set_click_config_provider(w, ll_clicks); break;
#else
    case SC_CH:
      sc->m = make_menu(w, &LIST_CHOICE, COL_ALARM);
      break;
    case SC_REP:
      sc->m = make_menu(w, &LIST_REPEAT, COL_ALARM);
      break;
#endif
    case SC_TIMER: sc->l = make_layer(w, timer_draw); window_set_click_config_provider(w, timer_clicks); break;
    case SC_SW: sc->l = make_layer(w, sw_draw); window_set_click_config_provider(w, sw_clicks); break;
    case SC_BED: sc->l = make_layer(w, bed_draw); window_set_click_config_provider(w, bed_clicks); break;
    case SC_RING: sc->l = make_layer(w, ring_draw); window_set_click_config_provider(w, ring_clicks); break;
    case SC_TP: sc->l = make_layer(w, tp_draw); window_set_click_config_provider(w, tp_clicks); break;
  }
}

static void init(void) {
  s_t0 = time(NULL);
  fonts_init();
  s_main_w = window_create();
  s_big = layer_get_bounds(window_get_root_layer(s_main_w)).size.w >= 200;

  s_main_m = make_menu(s_main_w, &LIST_MAIN, COL_ALARM);

  app_message_register_inbox_received(inbox);
  app_message_register_outbox_sent(outbox_sent);
  app_message_register_outbox_failed(outbox_failed);
  app_message_open(PBL_IF_BW_ELSE(268, 512), PBL_IF_BW_ELSE(124, 256));   // a piece of the clock is at most 240 bytes

  tick_timer_service_subscribe(SECOND_UNIT, tick);
  wakeup_service_subscribe(wakeup_handler);

#ifdef CK_DEMO
  APP_LOG(APP_LOG_LEVEL_INFO, "demo start: %d bytes free", (int)heap_bytes_free());
  demo_load();
  window_stack_push(s_main_w, false);
#ifndef CK_TEST
  app_timer_register(10000, demo_next, NULL);
#endif
#else
  load_saved();
  window_stack_push(s_main_w, false);
  if (launch_reason() == APP_LAUNCH_WAKEUP) wakeup_ring();
#endif
}

int main(void) {
  init();
  app_event_loop();
}
