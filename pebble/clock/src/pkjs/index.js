// Clock for Pebble, phone side.
//
// Signs in with Mailflare (the settings page at mail.williamsfyi.com/pebble/clock uses Mailflare's own sign-in and
// 2-factor, and hands back a Mailflare session token), then reads and changes the same clock as clock.williamsfyi.com:
// alarms, timer, stopwatch, bedtime and world clocks all live in the person's Clock store on the Worker, so the watch,
// the Clock page and every other device stay in sync. Edits are saved the way the Clock page saves them (only the part
// that changed, with the revision it was based on); if another device changed the clock first, the newest copy is
// taken and the edit applied to it again.

var BASE = 'https://mail.williamsfyi.com';
var SETTINGS_URL = BASE + '/pebble/clock';
var API = BASE + '/pebble/clock/api/';
var POLL_MS = 15000;
var CHUNK = 240;                                  // bytes per piece: the watch keeps each piece as one stored value (max 256)

// Cities for "Add city" on the watch, in the order the watch lists them.
var CITIES = [
  ['Honolulu', 'Pacific/Honolulu'], ['Anchorage', 'America/Anchorage'], ['Los Angeles', 'America/Los_Angeles'],
  ['Denver', 'America/Denver'], ['Phoenix', 'America/Phoenix'], ['Chicago', 'America/Chicago'],
  ['New York', 'America/New_York'], ['Toronto', 'America/Toronto'], ['Mexico City', 'America/Mexico_City'],
  ['Sao Paulo', 'America/Sao_Paulo'], ['London', 'Europe/London'], ['Dublin', 'Europe/Dublin'],
  ['Paris', 'Europe/Paris'], ['Berlin', 'Europe/Berlin'], ['Rome', 'Europe/Rome'], ['Madrid', 'Europe/Madrid'],
  ['Athens', 'Europe/Athens'], ['Istanbul', 'Europe/Istanbul'], ['Moscow', 'Europe/Moscow'], ['Dubai', 'Asia/Dubai'],
  ['Mumbai', 'Asia/Kolkata'], ['Bangkok', 'Asia/Bangkok'], ['Singapore', 'Asia/Singapore'],
  ['Hong Kong', 'Asia/Hong_Kong'], ['Shanghai', 'Asia/Shanghai'], ['Seoul', 'Asia/Seoul'], ['Tokyo', 'Asia/Tokyo'],
  ['Sydney', 'Australia/Sydney'], ['Auckland', 'Pacific/Auckland']
];

function token() { return localStorage.getItem('ck-token') || ''; }
function who() { return localStorage.getItem('ck-email') || ''; }

// ---------------------------------------------------------------------------------------------------------------
// Clock API (with the Mailflare session token in the Authorization header, never a cookie)
// ---------------------------------------------------------------------------------------------------------------

function api(method, path, body) {
  return new Promise(function (resolve, reject) {
    var xhr = new XMLHttpRequest();
    xhr.open(method, API + path, true);
    xhr.timeout = 20000;
    xhr.setRequestHeader('Authorization', 'Bearer ' + token());
    xhr.setRequestHeader('Accept', 'application/json');
    if (body) xhr.setRequestHeader('Content-Type', 'application/json');
    xhr.onload = function () {
      var data = {};
      try { data = xhr.responseText ? JSON.parse(xhr.responseText) : {}; } catch (e) {}
      if (xhr.status === 401) { var e1 = new Error('signed-out'); e1.status = 401; return reject(e1); }
      if (xhr.status === 409) return resolve({ conflict: true, data: data });
      if (xhr.status < 200 || xhr.status >= 300) { var e2 = new Error('HTTP ' + xhr.status); e2.status = xhr.status; return reject(e2); }
      resolve({ data: data });
    };
    xhr.onerror = function () { reject(new Error('offline')); };
    xhr.ontimeout = function () { reject(new Error('offline')); };
    xhr.send(body ? JSON.stringify(body) : null);
  });
}

// The latest copy from the Worker, and how far the Worker's clock is from the phone's.
var W = null, skew = 0;

function adopt(data) {
  if (!data || !data.state) return;
  W = data;
  if (data.now) skew = data.now - Date.now();
}

function fetchState() {
  return api('GET', 'state').then(function (r) { adopt(r.data); return W; });
}

// Change one part of the clock the way the Clock page does: send only that part, with the revision it was based on.
// If another device saved first (409), take its copy, apply the same change to it, and try once more.
function edit(section, mutate) {
  var ready = W ? Promise.resolve() : fetchState();
  return ready.then(function () {
    function attempt(left) {
      var part = JSON.parse(JSON.stringify(W.state[section]));
      var res = mutate(part);
      if (res === false) return Promise.resolve();
      var st = {}; st[section] = part;
      return api('PUT', 'state', { state: st, baseRev: W.state.rev }).then(function (r) {
        adopt(r.data);
        if (r.conflict && left > 0) return attempt(left - 1);
      });
    }
    return attempt(1);
  });
}

function action(body) {
  return api('POST', 'action', body).then(function (r) { adopt(r.data); });
}

// ---------------------------------------------------------------------------------------------------------------
// Packing the clock for the watch: one line per thing, tab-separated (see main.c, parse_blob)
// ---------------------------------------------------------------------------------------------------------------

function plain(s, max) {
  s = String(s == null ? '' : s).replace(/[\t\r\n]+/g, ' ').replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}
function mask(days) { var m = 0; (days || []).forEach(function (d) { m |= 1 << d; }); return m; }
function sec(ms) { return ms ? Math.round((ms - skew) / 1000) : 0; }  // Worker time → phone (and watch) time

function pack() {
  var s = W.state, o = W.offsets || {}, now = Date.now() + skew, lines = [];
  lines.push(['H', o[s.tz] || 0, s.rev || 0, plain(who(), 40)].join('\t'));
  var nextById = {};
  (W.upcoming || []).forEach(function (u) { if (u.kind === 'alarm' && !nextById[u.key]) nextById[u.key] = u.at; });
  (s.alarms || []).slice(0, 24).forEach(function (a) {
    lines.push(['A', a.id, a.h, a.m, mask(a.repeat), a.enabled ? 1 : 0, a.snooze ? 1 : 0, plain(a.label || 'Alarm', 24),
      sec(nextById['alarm:' + a.id]), sec(a.snoozeUntil)].join('\t'));
  });
  var t = s.timer || {};
  var tstate = t.state === 'running' ? 1 : t.state === 'paused' ? 2 : 0;
  lines.push(['T', tstate, t.duration || 0, sec(t.endsAt), Math.round(t.remaining || 0)].join('\t'));
  var w = s.stopwatch || {};
  var elapsed = (w.elapsed || 0) + (w.running && w.startedAt ? now - w.startedAt : 0);
  lines.push(['W', w.running ? 1 : 0, Math.max(0, Math.round(elapsed)), (w.laps || []).length].join('\t'));
  var laps = w.laps || [];
  for (var i = Math.max(0, laps.length - 20); i < laps.length; i++) lines.push(['L', i + 1, Math.round(laps[i])].join('\t'));
  var b = s.bedtime || {};
  var hist = (b.history || []).slice(-7);
  var mins = hist.map(function (n) { return Math.round((n.wake - n.bed) / 60000); }).filter(function (x) { return x > 0 && x < 1440; });
  var last = mins.length ? mins[mins.length - 1] : 0;
  var avg = mins.length ? Math.round(mins.reduce(function (x, y) { return x + y; }, 0) / mins.length) : 0;
  var wakeNext = 0;
  (W.upcoming || []).forEach(function (u) { if (u.kind === 'bedtime' && !wakeNext) wakeNext = u.at; });
  lines.push(['B', b.setup ? 1 : 0, b.enabled ? 1 : 0, (b.bed || {}).h || 0, (b.bed || {}).m || 0, (b.wake || {}).h || 0,
    (b.wake || {}).m || 0, mask(b.days), last, avg, sec(wakeNext), b.reminder || 0].join('\t'));
  (s.cities || []).slice(0, 12).forEach(function (c) {
    lines.push(['C', c.id, plain(c.name, 18), o[c.tz] != null ? o[c.tz] : 0].join('\t'));
  });
  (s.ringing || []).slice(0, 4).forEach(function (r) {
    lines.push(['R', r.key, r.kind, plain(r.kind === 'timer' ? 'Timer' : r.label || 'Alarm', 24), r.snooze ? 1 : 0].join('\t'));
  });
  (W.upcoming || []).slice(0, 8).forEach(function (u) {
    lines.push(['N', sec(u.at), u.kind, plain(u.label, 24), u.key].join('\t'));
  });
  return lines.join('\n');
}

// ---------------------------------------------------------------------------------------------------------------
// Messages to the watch, one at a time
// ---------------------------------------------------------------------------------------------------------------

var queue = [], sending = false, lastSent = '';
function send(dict) { queue.push(dict); pump(); }
function pump() {
  if (sending || !queue.length) return;
  sending = true;
  var msg = queue[0], tries = 0;
  (function go() {
    Pebble.sendAppMessage(msg, function () { queue.shift(); sending = false; pump(); }, function () {
      if (++tries < 4) return setTimeout(go, 400 * tries);
      queue.shift(); sending = false; pump();
    });
  })();
}

function status(code, text) { send({ STATUS: code, TEXT: plain(text, 120) }); }

function pushToWatch(force) {
  if (!W) return;
  var blob = pack();
  if (!force && blob === lastSent) return;
  lastSent = blob;
  // Split on whole characters (UTF-8), so a label is never cut in the middle of a letter.
  var parts = [], cur = '', curLen = 0;
  for (var i = 0; i < blob.length; i++) {
    var ch = blob.charAt(i), n = unescape(encodeURIComponent(ch)).length;
    if (curLen + n > CHUNK) { parts.push(cur); cur = ''; curLen = 0; }
    cur += ch; curLen += n;
  }
  if (cur) parts.push(cur);
  send({ KIND: 1, ARG: parts.length });
  parts.forEach(function (p) { send({ KIND: 2, DATA: p }); });
  send({ KIND: 3 });
}

function failed(err) {
  if (err && err.status === 401) {
    status(1, token() ? 'Mailflare signed this watch out. Sign in again in Settings.' : 'Sign in with Mailflare in Settings.');
    return;
  }
  status(2, err && err.message === 'offline' ? "Can't reach Clock. Check the phone's connection." : 'Clock had a problem. Trying again soon.');
}

function sync(force) {
  if (!token()) { status(1, 'Sign in with Mailflare in Settings.'); return Promise.resolve(); }
  return fetchState().then(function () { status(0, ''); pushToWatch(force); }).catch(failed);
}

var pollTimer = null;
function startPolling() {
  clearInterval(pollTimer);
  pollTimer = setInterval(function () { if (token()) sync(false); }, POLL_MS);
}

// ---------------------------------------------------------------------------------------------------------------
// Commands from the watch
// ---------------------------------------------------------------------------------------------------------------

var CMD = { SYNC: 1, TOGGLE: 2, DELETE: 3, SAVE_ALARM: 4, STOP: 5, SNOOZE: 6, TIMER_START: 7, TIMER_PAUSE: 8,
  TIMER_RESUME: 9, TIMER_CANCEL: 10, SW_START: 11, SW_STOP: 12, SW_LAP: 13, SW_RESET: 14, BEDTIME: 15,
  CITY_LIST: 16, CITY_ADD: 17, CITY_REMOVE: 18, TIMER_ADD: 19 };

function uid() {
  var s = '';
  for (var i = 0; i < 12; i++) s += ('0' + Math.floor(Math.random() * 256).toString(16)).slice(-2);
  return s;
}
function days(m) { var d = []; for (var i = 0; i < 7; i++) if (m & (1 << i)) d.push(i); return d; }
function nowW() { return Date.now() + skew; }      // "now" on the Worker's clock, which the Clock store uses

function handle(p) {
  var key = p.KEY ? String(p.KEY) : '';
  var f = p.TEXT ? String(p.TEXT).split('\t') : [];
  switch (p.CMD) {
    case CMD.SYNC: return sync(true);
    case CMD.TOGGLE: return action({ do: 'toggle', id: key });
    case CMD.DELETE: return action({ do: 'delete', id: key });
    case CMD.STOP: return action({ do: 'stop', id: key });
    case CMD.SNOOZE: return action({ do: 'snooze', id: key });
    case CMD.TIMER_START: return action({ do: 'timer', seconds: p.ARG });
    case CMD.TIMER_CANCEL: return action({ do: 'timer-cancel' });
    case CMD.SAVE_ALARM:
      // TEXT: hour, minute, days (bit 0 = Sunday), snooze (1/0), label ('' keeps it); KEY: the alarm, or '' for a new one
      return edit('alarms', function (alarms) {
        var a = alarms.filter(function (x) { return x.id === key; })[0];
        if (!a) { a = { id: uid(), label: 'Alarm', sound: 'Radar', snooze: true, enabled: true }; alarms.push(a); }
        a.h = +f[0] || 0; a.m = +f[1] || 0; a.repeat = days(+f[2] || 0); a.snooze = f[3] !== '0'; a.enabled = true;
        if (f[4]) a.label = f[4].slice(0, 80);
      });
    case CMD.TIMER_PAUSE:
      return edit('timer', function (t) {
        if (t.state !== 'running') return false;
        t.remaining = Math.max(0, t.endsAt - nowW()); t.state = 'paused'; t.endsAt = null;
      });
    case CMD.TIMER_RESUME:
      return edit('timer', function (t) {
        if (t.state !== 'paused') return false;
        t.endsAt = nowW() + (t.remaining || 0); t.state = 'running'; t.remaining = null;
      });
    case CMD.TIMER_ADD:                            // +1 minute on a running or paused timer
      return edit('timer', function (t) {
        var add = (p.ARG || 60) * 1000;
        if (t.state === 'running') t.endsAt += add;
        else if (t.state === 'paused') t.remaining = (t.remaining || 0) + add;
        else return false;
        t.duration = Math.min(24 * 3600 - 1, (t.duration || 0) + Math.round(add / 1000));
      });
    case CMD.SW_START:
      return edit('stopwatch', function (w) { if (w.running) return false; w.running = true; w.startedAt = nowW(); });
    case CMD.SW_STOP:
      return edit('stopwatch', function (w) {
        if (!w.running) return false;
        w.elapsed = (w.elapsed || 0) + (nowW() - w.startedAt); w.running = false; w.startedAt = null;
      });
    case CMD.SW_LAP:
      return edit('stopwatch', function (w) {
        if (!w.running) return false;
        var total = (w.elapsed || 0) + (nowW() - w.startedAt);
        var done = (w.laps || []).reduce(function (s, x) { return s + x; }, 0);
        w.laps = (w.laps || []).concat([Math.max(0, total - done)]);
      });
    case CMD.SW_RESET:
      return edit('stopwatch', function (w) { w.running = false; w.startedAt = null; w.elapsed = 0; w.laps = []; });
    case CMD.BEDTIME:
      // TEXT: set up (1/0), on (1/0), bed hour, bed minute, wake hour, wake minute, days
      return edit('bedtime', function (b) {
        b.setup = f[0] === '1'; b.enabled = f[1] === '1';
        b.bed = { h: +f[2] || 0, m: +f[3] || 0 }; b.wake = { h: +f[4] || 0, m: +f[5] || 0 };
        if (f[6] !== undefined && f[6] !== '') b.days = days(+f[6]);
      });
    case CMD.CITY_LIST:
      send({ KIND: 5, TEXT: CITIES.map(function (c) { return c[0]; }).join('\n') });
      return;
    case CMD.CITY_ADD:
      var c = CITIES[p.ARG];
      if (!c) return;
      return edit('cities', function (list) {
        if (list.some(function (x) { return x.tz === c[1]; })) return false;
        list.push({ id: uid(), tz: c[1], name: c[0] });
      });
    case CMD.CITY_REMOVE:
      return edit('cities', function (list) {
        for (var i = list.length - 1; i >= 0; i--) if (list[i].id === key) list.splice(i, 1);
      });
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Pebble events
// ---------------------------------------------------------------------------------------------------------------

Pebble.addEventListener('ready', function () {
  sync(true);
  startPolling();
});

Pebble.addEventListener('appmessage', function (e) {
  var p = e.payload || {};
  if (!p.CMD) return;
  if (!token()) { status(1, 'Sign in with Mailflare in Settings.'); return; }
  var run = handle(p);
  if (run && run.then) run.then(function () { if (p.CMD !== CMD.SYNC) pushToWatch(true); }).catch(function (err) { failed(err); pushToWatch(true); });
});

Pebble.addEventListener('showConfiguration', function () {
  var state = token() ? '#signedin=' + encodeURIComponent(who()) : '';
  Pebble.openURL(SETTINGS_URL + state);
});

Pebble.addEventListener('webviewclosed', function (e) {
  if (!e || !e.response) return;
  var r;
  try { r = JSON.parse(/^[{\[]/.test(e.response) ? e.response : decodeURIComponent(e.response)); } catch (err) { return; }
  if (r.signout) {
    var old = token();
    localStorage.removeItem('ck-token');
    localStorage.removeItem('ck-email');
    W = null; lastSent = '';
    if (old) {                                    // end the watch's Mailflare session too
      var xhr = new XMLHttpRequest();
      xhr.open('POST', BASE + '/api/auth/logout', true);
      xhr.setRequestHeader('Authorization', 'Bearer ' + old);
      xhr.send();
    }
    send({ KIND: 6 });                            // the watch forgets the clock it kept
    status(1, 'Signed out. Sign in with Mailflare in Settings.');
    return;
  }
  if (r.token) {
    localStorage.setItem('ck-token', String(r.token));
    localStorage.setItem('ck-email', String(r.email || ''));
    W = null; lastSent = '';
    status(3, 'Signed in. Syncing...');
    sync(true);
  }
});

// For the tests: the same code, without a Pebble.
if (typeof module !== 'undefined') module.exports = { pack: pack, handle: handle, adopt: adopt, _w: function () { return W; }, CMD: CMD };
