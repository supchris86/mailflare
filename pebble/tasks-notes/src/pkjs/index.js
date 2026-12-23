// Tasks & Notes for Pebble, phone side.
//
// Signs in with Mailflare (the settings page at mail.williamsfyi.com/pebble/tasks uses Mailflare's own sign-in and
// 2-factor, and hands back a Mailflare session token), then reads and writes the same files in Mailflare Drive as
// the Tasks & Notes web app: "Tasks & Notes/Notes.json" and "Reminders.json", plus the family's shared
// "Tasks & Notes (Family)" folder. Saving follows the web app exactly: merge with the latest copy item by item
// (newest edit wins), upload a new copy, remove the old ones. So the watch and every Tasks & Notes window stay in
// sync: the web app checks Drive every 30 seconds, and so does this script while the watch app is open.

var BASE = 'https://mail.williamsfyi.com';
var SETTINGS_URL = BASE + '/pebble/tasks';
var MY_FOLDER = 'Tasks & Notes';
var FAM_FOLDER = 'Tasks & Notes (Family)';
var FILES = { notes: 'Notes.json', reminders: 'Reminders.json' };
var POLL_MS = 30000;
var TOMBSTONE_DAYS = 30;
var REPEATS = ['never', 'daily', 'weekly', 'biweekly', 'monthly', 'yearly'];
var MAX = { lists: 16, items: 80, notes: 30 };
var CHUNK = 360;                                  // bytes of records per message (the watch inbox is 512)

// ---------------------------------------------------------------------------------------------------------------
// Sign-in state
// ---------------------------------------------------------------------------------------------------------------

function token() { return localStorage.getItem('tn-token') || ''; }
function who() { return localStorage.getItem('tn-email') || ''; }

// ---------------------------------------------------------------------------------------------------------------
// Mailflare API (with the session token, as Mailflare's own app sends it)
// ---------------------------------------------------------------------------------------------------------------

function utf8Length(s) { return unescape(encodeURIComponent(s)).length; }

function api(method, path, body, raw) {
  return new Promise(function (resolve, reject) {
    var xhr = new XMLHttpRequest();
    xhr.open(method, BASE + path, true);
    xhr.timeout = 25000;
    xhr.setRequestHeader('Authorization', 'Bearer ' + token());
    xhr.setRequestHeader('Accept', 'application/json');
    try { xhr.setRequestHeader('X-Time-Zone', Intl.DateTimeFormat().resolvedOptions().timeZone); } catch (e) {}
    var payload = null;
    if (body !== undefined && body !== null) {
      if (typeof body === 'string') { xhr.setRequestHeader('Content-Type', 'application/octet-stream'); payload = body; }
      else { xhr.setRequestHeader('Content-Type', 'application/json'); payload = JSON.stringify(body); }
    }
    xhr.onload = function () {
      if (xhr.status === 401) { var e = new Error('signed-out'); e.status = 401; return reject(e); }
      if (xhr.status < 200 || xhr.status >= 300) { var e2 = new Error('HTTP ' + xhr.status); e2.status = xhr.status; return reject(e2); }
      if (raw) return resolve(xhr.responseText);
      try { resolve(xhr.responseText ? JSON.parse(xhr.responseText) : {}); } catch (err) { reject(err); }
    };
    xhr.onerror = function () { reject(new Error('offline')); };
    xhr.ontimeout = function () { reject(new Error('offline')); };
    xhr.send(payload);
  });
}

function driveList(query) { return api('GET', '/api/drive/items' + (query || '')).then(function (r) { return r.items || []; }); }
function driveCreateFolder(name) { return api('POST', '/api/drive/items', { name: name, parentId: null }).then(function (r) { return r.item; }); }
function driveRead(id) { return api('GET', '/api/drive/items/' + encodeURIComponent(id) + '/content', null, true); }
function driveUpload(name, text, parentId) {
  return api('POST', '/api/drive/upload', { name: name, size: utf8Length(text), contentType: 'application/json', parentId: parentId })
    .then(function (start) {
      if (start.complete) return start.item;
      return api('PUT', '/api/drive/upload/' + encodeURIComponent(start.id) + '?part=1', text)
        .then(function () { return api('POST', '/api/drive/upload/' + encodeURIComponent(start.id)); })
        .then(function (r) { return r.item; });
    });
}
function driveRemove(id) {
  return api('PATCH', '/api/drive/items/' + encodeURIComponent(id), { trashed: true })
    .then(function () { return api('DELETE', '/api/drive/items/' + encodeURIComponent(id)).catch(function () {}); })
    .catch(function () {});
}

// ---------------------------------------------------------------------------------------------------------------
// The same documents and merge as the web app
// ---------------------------------------------------------------------------------------------------------------

function now() { return Date.now(); }
function uid() {
  var s = '';
  for (var i = 0; i < 12; i++) s += ('0' + Math.floor(Math.random() * 256).toString(16)).slice(-2);
  return s;
}
function emptyDoc(kind) { return kind === 'notes' ? { v: 1, notes: [] } : { v: 1, lists: [], items: [] }; }
function mergeInto(local, remote) {
  ['notes', 'labels', 'lists', 'items'].forEach(function (coll) {
    if (!remote || !Array.isArray(remote[coll])) return;
    if (!Array.isArray(local[coll])) local[coll] = [];
    var byId = {};
    local[coll].forEach(function (x) { byId[x.id] = x; });
    remote[coll].forEach(function (r) {
      if (!r || !r.id) return;
      var l = byId[r.id];
      if (!l) { local[coll].push(r); byId[r.id] = r; }
      else if ((r.updated || 0) > (l.updated || 0)) {
        for (var k in l) if (!(k in r)) delete l[k];
        for (var k2 in r) l[k2] = r[k2];
      }
    });
    var cutoff = now() - TOMBSTONE_DAYS * 864e5;
    local[coll] = local[coll].filter(function (x) { return !(x.deleted && (x.updated || 0) < cutoff); });
  });
  return local;
}

var S = { spaces: {}, docs: {}, ready: false };

function pickFolder(list, name) {
  var c = list.filter(function (i) { return i.kind === 'folder' && i.name === name && !i.trashedAt; });
  c.sort(function (a, b) { return a.id < b.id ? -1 : a.id > b.id ? 1 : 0; });   // the same one the web app picks
  return c[0] || null;
}

function setupSpaces() {
  return driveList('').then(function (root) {
    var mine = pickFolder(root, MY_FOLDER);
    return (mine ? Promise.resolve(mine) : driveCreateFolder(MY_FOLDER)).then(function (my) {
      S.spaces.my = my.id;
      // The family folder is made and shared by the web app; the watch uses it once it exists.
      return driveList('?view=shared').then(function (shared) {
        var fam = pickFolder(shared.concat(root), FAM_FOLDER);
        if (fam) S.spaces.fam = fam.id;
      }).catch(function () {});
    });
  });
}

function readRemote(space, kind) {
  return driveList('?parent=' + encodeURIComponent(S.spaces[space])).then(function (items) {
    var files = items.filter(function (i) { return i.kind === 'file' && i.name === FILES[kind]; });
    return Promise.all(files.map(function (f) {
      return driveRead(f.id).then(function (t) { try { return JSON.parse(t); } catch (e) { return null; } }).catch(function () { return null; });
    })).then(function (docs) {
      var merged = emptyDoc(kind);
      docs.forEach(function (d) { if (d) mergeInto(merged, d); });
      return { doc: merged, ids: files.map(function (f) { return f.id; }) };
    });
  });
}

function spaces() { return S.spaces.fam ? ['my', 'fam'] : ['my']; }
function docOf(space, kind) {
  var k = space + ':' + kind;
  if (!S.docs[k]) S.docs[k] = emptyDoc(kind);
  return S.docs[k];
}

function pullAll() {
  var jobs = [];
  spaces().forEach(function (sp) {
    ['notes', 'reminders'].forEach(function (kind) {
      if (saving[sp + ':' + kind]) return;
      jobs.push(readRemote(sp, kind).then(function (r) { mergeInto(docOf(sp, kind), r.doc); }));
    });
  });
  return Promise.all(jobs);
}

// Save one document: merge with Drive's latest, upload, remove the older copies. One save at a time per document.
var saving = {}, again = {};
function save(space, kind) {
  var k = space + ':' + kind;
  if (saving[k]) { again[k] = true; return saving[k]; }
  saving[k] = readRemote(space, kind).then(function (remote) {
    var local = mergeInto(docOf(space, kind), remote.doc);
    return driveUpload(FILES[kind], JSON.stringify(local), S.spaces[space]).then(function (item) {
      return Promise.all(remote.ids.filter(function (id) { return id !== item.id; }).map(driveRemove));
    });
  }).then(function () {
    saving[k] = null;
    if (again[k]) { again[k] = false; return save(space, kind); }
  }, function (err) {
    saving[k] = null;
    throw err;
  });
  return saving[k];
}

// ---------------------------------------------------------------------------------------------------------------
// What the watch shows
// ---------------------------------------------------------------------------------------------------------------

function allLists() {
  var out = [];
  spaces().forEach(function (sp) { (docOf(sp, 'reminders').lists || []).forEach(function (l) { if (!l.deleted) out.push({ l: l, sp: sp }); }); });
  out.sort(function (a, b) { return (a.sp === b.sp ? 0 : a.sp === 'my' ? -1 : 1) || (a.l.pos || 0) - (b.l.pos || 0); });
  return out;
}
function allItems() {
  var out = [];
  spaces().forEach(function (sp) { (docOf(sp, 'reminders').items || []).forEach(function (i) { if (!i.deleted) out.push({ i: i, sp: sp }); }); });
  return out;
}
function allNotes() {
  var out = [];
  spaces().forEach(function (sp) { (docOf(sp, 'notes').notes || []).forEach(function (n) { if (!n.deleted) out.push({ n: n, sp: sp }); }); });
  out.sort(function (a, b) { return (b.n.updated || 0) - (a.n.updated || 0); });
  return out;
}
function noteTitle(n) {
  var line = (n.text || '').split('\n').map(function (s) { return s.trim(); }).filter(Boolean)[0];
  return line ? line.slice(0, 80) : 'New Note';
}
function key(id) { return String(id).slice(0, 10); }
function byKey(list, k, field) {
  for (var i = 0; i < list.length; i++) if (key(list[i][field].id) === k) return list[i];
  return null;
}

// ASCII-safe text for the watch fonts (they lack most symbols): curly quotes, dashes and bullets simplified.
function plain(s, max) {
  s = String(s || '').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-')
    .replace(/•/g, '*').replace(/…/g, '...').replace(/\s+/g, ' ').trim();
  var bytes = unescape(encodeURIComponent(s));
  if (bytes.length > max) {
    bytes = bytes.slice(0, max);
    while (bytes.length) { try { return decodeURIComponent(escape(bytes)); } catch (e) { bytes = bytes.slice(0, -1); } }
  }
  return s;
}

// Records, packed as bytes: type, 10-character key, fields, then a length-prefixed UTF-8 string.
function strBytes(s, max) {
  var b = unescape(encodeURIComponent(plain(s, max))), out = [b.length];
  for (var i = 0; i < b.length; i++) out.push(b.charCodeAt(i));
  return out;
}
function keyBytes(id) {
  var k = key(id), out = [];
  for (var i = 0; i < 10; i++) out.push(i < k.length ? k.charCodeAt(i) : 48);
  return out;
}
function u32(n) { n = Math.max(0, Math.floor(n || 0)); return [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255]; }

function snapshot() {
  var lists = allLists().slice(0, MAX.lists);
  var items = allItems();
  var listIndex = {};
  lists.forEach(function (x, i) { listIndex[x.l.id] = i; });
  // Open reminders first (by list, then position), then the most recently completed ones.
  var open = items.filter(function (x) { return !x.i.done && x.i.listId in listIndex; })
    .sort(function (a, b) { return listIndex[a.i.listId] - listIndex[b.i.listId] || (a.i.pos || 0) - (b.i.pos || 0) || (a.i.created || 0) - (b.i.created || 0); });
  var done = items.filter(function (x) { return x.i.done && x.i.listId in listIndex; })
    .sort(function (a, b) { return (b.i.doneAt || b.i.updated || 0) - (a.i.doneAt || a.i.updated || 0); });
  var shown = open.slice(0, MAX.items).concat(done.slice(0, Math.max(0, Math.min(12, MAX.items - open.length))));
  var notes = allNotes().slice(0, MAX.notes);
  var recs = [];
  lists.forEach(function (x) {
    var mine = items.filter(function (y) { return y.i.listId === x.l.id; });
    var openCount = mine.filter(function (y) { return !y.i.done; }).length;
    recs.push([76].concat(keyBytes(x.l.id), [x.sp === 'fam' ? 1 : 0, Math.min(255, openCount), Math.min(255, mine.length)], strBytes(x.l.name, 23)));
  });
  shown.forEach(function (x) {
    var rep = Math.max(0, REPEATS.indexOf(x.i.repeat || 'never'));
    var flags = (x.i.done ? 1 : 0) | (rep << 1) | ((Math.min(3, x.i.priority || 0)) << 4) | (x.sp === 'fam' ? 64 : 0) | (x.i.notes ? 128 : 0);
    recs.push([73].concat(keyBytes(x.i.id), [listIndex[x.i.listId], flags], u32(x.i.due ? x.i.due / 1000 : 0), strBytes(x.i.title || 'New Reminder', 39)));
  });
  notes.forEach(function (x) {
    recs.push([78].concat(keyBytes(x.n.id), [x.sp === 'fam' ? 1 : 0], u32((x.n.updated || 0) / 1000), strBytes(noteTitle(x.n), 31)));
  });
  return { recs: recs, counts: [lists.length, shown.length, notes.length] };
}

// ---------------------------------------------------------------------------------------------------------------
// Messages to the watch, one at a time
// ---------------------------------------------------------------------------------------------------------------

var queue = [], sending = false;
function send(msg) { queue.push(msg); pump(); }
function pump() {
  if (sending || !queue.length) return;
  sending = true;
  var msg = queue[0], tries = 0;
  (function attempt() {
    Pebble.sendAppMessage(msg, function () { queue.shift(); sending = false; pump(); }, function () {
      if (++tries >= 4) { queue.shift(); sending = false; return pump(); }
      setTimeout(attempt, 400 * tries);
    });
  })();
}
function status(code, text) { send({ STATUS: code, TEXT: text || '' }); }

var lastSent = '';
function pushSnapshot(force) {
  var snap = snapshot();
  var sig = JSON.stringify(snap.recs);
  if (!force && sig === lastSent) return;
  lastSent = sig;
  send({ KIND: 1, LIST: snap.counts[0], IDX: snap.counts[1], COUNT: snap.counts[2], WHO: who().slice(0, 40) });
  var chunk = [];
  snap.recs.forEach(function (r) {
    if (chunk.length + r.length > CHUNK) { send({ KIND: 2, DATA: chunk }); chunk = []; }
    chunk = chunk.concat(r);
  });
  if (chunk.length) send({ KIND: 2, DATA: chunk });
  send({ KIND: 3 });
}

// ---------------------------------------------------------------------------------------------------------------
// Sync
// ---------------------------------------------------------------------------------------------------------------

var pollTimer = null, syncing = null;
function failed(err) {
  if (err && err.status === 401) {
    localStorage.removeItem('tn-token');
    status(1, 'Signed out of Mailflare. Sign in again in Settings.');
  } else {
    status(2, err && err.message === 'offline' ? 'No connection. Showing what is on the watch.' : "Couldn't reach Mailflare Drive.");
  }
}
function sync(force) {
  if (!token()) { status(1, 'Open Settings in the Pebble app and sign in with Mailflare.'); return Promise.resolve(); }
  if (syncing) return syncing;
  syncing = (S.ready ? Promise.resolve() : setupSpaces().then(function () { S.ready = true; }))
    .then(pullAll)
    .then(function () { status(0, ''); pushSnapshot(force); })
    .catch(failed)
    .then(function () { syncing = null; });
  return syncing;
}
function startPolling() {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = setInterval(function () { sync(false); }, POLL_MS);
}

// A change from the watch: apply it to the documents, show it at once, then save it to Drive.
function change(space, kind, fn) {
  return (S.ready ? Promise.resolve() : sync(false)).then(function () {
    if (fn() === false) return;
    pushSnapshot(false);
    return save(space, kind).then(function () { status(0, ''); }, failed);
  });
}

function nextDue(ts, rep) {
  var d = new Date(ts);
  if (rep === 'daily') d.setDate(d.getDate() + 1);
  else if (rep === 'weekly') d.setDate(d.getDate() + 7);
  else if (rep === 'biweekly') d.setDate(d.getDate() + 14);
  else if (rep === 'monthly') d.setMonth(d.getMonth() + 1);
  else if (rep === 'yearly') d.setFullYear(d.getFullYear() + 1);
  return d.getTime();
}

var CMD = { SYNC: 1, TOGGLE: 2, DELETE_ITEM: 3, ADD_ITEM: 4, NEW_NOTE: 5, DELETE_NOTE: 6, DETAIL: 7, NEW_LIST: 8, CLEAR_DONE: 9, SNOOZE: 10 };

function handle(p) {
  var k = p.KEY ? String(p.KEY) : '';
  var x, L;
  switch (p.CMD) {
    case CMD.SYNC:
      return sync(true);
    case CMD.TOGGLE:
      x = byKey(allItems(), k, 'i'); if (!x) return;
      return change(x.sp, 'reminders', function () {
        var done = !!p.ARG;
        if (!!x.i.done === done) return false;
        x.i.done = done; x.i.doneAt = done ? now() : null; x.i.updated = now();
        if (done && x.i.due && x.i.repeat && x.i.repeat !== 'never') {
          // Completing a repeating reminder schedules the next one, as the web app does.
          var copy = {}; for (var f in x.i) copy[f] = x.i[f];
          copy.id = uid(); copy.done = false; copy.doneAt = null; copy.due = nextDue(x.i.due, x.i.repeat);
          copy.created = now(); copy.updated = now();
          docOf(x.sp, 'reminders').items.push(copy);
          x.i.repeat = 'never';
        }
      });
    case CMD.DELETE_ITEM:
      x = byKey(allItems(), k, 'i'); if (!x) return;
      return change(x.sp, 'reminders', function () { x.i.deleted = true; x.i.updated = now(); });
    case CMD.SNOOZE:
      x = byKey(allItems(), k, 'i'); if (!x) return;
      return change(x.sp, 'reminders', function () { x.i.due = now() + (p.ARG || 10) * 60000; x.i.updated = now(); });
    case CMD.ADD_ITEM:
      L = byKey(allLists(), k, 'l'); if (!L || !p.TEXT) return;
      return change(L.sp, 'reminders', function () {
        var items = docOf(L.sp, 'reminders').items;
        var pos = items.reduce(function (m, i) { return Math.max(m, i.pos || 0); }, 0) + 1;
        items.push({ id: uid(), listId: L.l.id, title: String(p.TEXT).slice(0, 500), notes: '', due: null, repeat: 'never',
          priority: 0, done: false, pos: pos, created: now(), updated: now() });
      });
    case CMD.CLEAR_DONE:
      L = byKey(allLists(), k, 'l'); if (!L) return;
      return change(L.sp, 'reminders', function () {
        docOf(L.sp, 'reminders').items.forEach(function (i) { if (i.listId === L.l.id && i.done && !i.deleted) { i.deleted = true; i.updated = now(); } });
      });
    case CMD.NEW_LIST:
      if (!p.TEXT) return;
      var sp = p.ARG && S.spaces.fam ? 'fam' : 'my';
      return change(sp, 'reminders', function () {
        var doc = docOf(sp, 'reminders');
        var pos = doc.lists.reduce(function (m, l) { return Math.max(m, l.pos || 0); }, 0) + 1;
        doc.lists.push({ id: uid(), name: String(p.TEXT).slice(0, 80), pos: pos, created: now(), updated: now() });
      });
    case CMD.NEW_NOTE:
      if (!p.TEXT) return;
      var nsp = p.ARG && S.spaces.fam ? 'fam' : 'my';
      return change(nsp, 'notes', function () {
        docOf(nsp, 'notes').notes.push({ id: uid(), text: String(p.TEXT), created: now(), updated: now() });
      });
    case CMD.DELETE_NOTE:
      x = byKey(allNotes(), k, 'n'); if (!x) return;
      return change(x.sp, 'notes', function () { x.n.deleted = true; x.n.updated = now(); });
    case CMD.DETAIL:
      var text = '';
      if (p.ARG) {
        x = byKey(allNotes(), k, 'n');
        text = x ? (x.n.text || '') : 'This note was deleted.';
      } else {
        x = byKey(allItems(), k, 'i');
        if (x) {
          var l = allLists().filter(function (y) { return y.l.id === x.i.listId; })[0];
          var parts = [];
          if (l) parts.push('List: ' + l.l.name + (l.sp === 'fam' ? ' (Family)' : ''));
          if (x.i.repeat && x.i.repeat !== 'never') parts.push('Repeats: ' + { daily: 'Every Day', weekly: 'Every Week', biweekly: 'Every 2 Weeks', monthly: 'Every Month', yearly: 'Every Year' }[x.i.repeat]);
          if (x.i.notes) parts.push('', x.i.notes);
          text = parts.join('\n');
        }
      }
      send({ KIND: 4, KEY: k, TEXT: plainKeepLines(text, 1400) });
      return;
  }
}

function plainKeepLines(s, max) {
  return String(s || '').split('\n').map(function (line) { return plain(line, max); }).join('\n').slice(0, max);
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
  if (p.CMD) {
    var run = handle(p);
    if (run && run.catch) run.catch(failed);
  }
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
    localStorage.removeItem('tn-token');
    localStorage.removeItem('tn-email');
    S = { spaces: {}, docs: {}, ready: false };
    lastSent = '';
    if (old) {                                    // end the watch's Mailflare session too
      var xhr = new XMLHttpRequest();
      xhr.open('POST', BASE + '/api/auth/logout', true);
      xhr.setRequestHeader('Authorization', 'Bearer ' + old);
      xhr.send();
    }
    status(1, 'Signed out. Sign in with Mailflare in Settings.');
    send({ KIND: 1, LIST: 0, IDX: 0, COUNT: 0, WHO: '' });
    send({ KIND: 3 });
    return;
  }
  if (r.token) {
    localStorage.setItem('tn-token', String(r.token));
    localStorage.setItem('tn-email', String(r.email || ''));
    S = { spaces: {}, docs: {}, ready: false };
    lastSent = '';
    status(3, 'Signed in. Syncing...');
    sync(true);
  }
});
