// Post for Pebble, phone side.
//
// Signs in like Post for Android: the settings page at mail.williamsfyi.com/pebble/post uses Mailflare's own sign-in
// and 2-step code and hands back a Mailflare device key. With it this script speaks JMAP to Mailflare (the same
// protocol Post for Android uses), so everything done on the watch (read, archive, delete, star, read/unread,
// replies and emoji reactions) is done on the server, and shows up in Post everywhere.

var BASE = 'https://mail.williamsfyi.com';
var SETTINGS_URL = BASE + '/pebble/post';
var PAGE = 20;                 // conversations per page, like Gmail on a watch
var POLL_MS = 60000;
var CHUNK = 400;               // bytes of rows or text per message to the watch (300 for the original Pebble and Steel)
var REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🎉'];
var DEFAULT_REPLIES = ['Thanks!', 'Sounds good.', 'Got it, thanks.', "I'll take a look.", 'On my way.', "Can't talk now.", 'Yes', 'No'];
var USING = ['urn:ietf:params:jmap:core', 'urn:ietf:params:jmap:mail', 'urn:ietf:params:jmap:submission'];

var CMD = { SYNC: 1, OPEN: 2, ARCHIVE: 3, DELETE: 4, STAR: 5, READ: 6, REPLY: 7, REACT: 8, MORE: 9, REPLIES: 10 };
var KIND = { HEAD: 1, ROWS: 2, END: 3, BODY: 4, MSG: 5, REPLIES: 6, DONE: 7 };
var ST = { OK: 0, SIGNED_OUT: 1, OFFLINE: 2, INFO: 3, ERROR: 4 };

function small() { try { return Pebble.getActiveWatchInfo().platform === 'aplite'; } catch (e) { return false; } }
function chunkSize() { return small() ? 300 : CHUNK; }
function token() { return localStorage.getItem('post-key') || ''; }
function who() { return localStorage.getItem('post-email') || ''; }
function replies() {
  try { var r = JSON.parse(localStorage.getItem('post-replies') || 'null'); if (Array.isArray(r) && r.length) return r; } catch (e) {}
  return DEFAULT_REPLIES;
}

// ---------------------------------------------------------------------------------------------------------------
// JMAP
// ---------------------------------------------------------------------------------------------------------------

function http(method, url, body) {
  return new Promise(function (resolve, reject) {
    var xhr = new XMLHttpRequest();
    xhr.open(method, url, true);
    xhr.timeout = 25000;
    xhr.setRequestHeader('Authorization', 'Bearer ' + token());
    xhr.setRequestHeader('Accept', 'application/json');
    if (body) xhr.setRequestHeader('Content-Type', 'application/json');
    xhr.onload = function () {
      if (xhr.status === 401 || xhr.status === 403) { var e = new Error('signed-out'); e.status = 401; return reject(e); }
      if (xhr.status < 200 || xhr.status >= 300) { var e2 = new Error('HTTP ' + xhr.status); e2.status = xhr.status; return reject(e2); }
      try { resolve(xhr.responseText ? JSON.parse(xhr.responseText) : {}); } catch (err) { reject(err); }
    };
    xhr.onerror = function () { reject(new Error('offline')); };
    xhr.ontimeout = function () { reject(new Error('offline')); };
    xhr.send(body ? JSON.stringify(body) : null);
  });
}

var J = null;   // { api, account, boxes: {role: id}, identity, me: [emails] }

function absolute(u) { return /^https?:/.test(u) ? u : BASE + (u.charAt(0) === '/' ? '' : '/') + u; }

function session() {
  if (J) return Promise.resolve(J);
  return http('GET', BASE + '/jmap/session').then(function (s) {
    var acct = (s.primaryAccounts || {})['urn:ietf:params:jmap:mail'];
    if (!acct) throw new Error('no mail account');
    var j = { api: absolute(s.apiUrl || '/jmap/api'), account: acct, boxes: {}, identity: null, me: [] };
    return call(j, [
      ['Mailbox/get', { accountId: acct, properties: ['id', 'name', 'role', 'unreadEmails', 'unreadThreads'] }, 'm'],
      ['Identity/get', { accountId: acct }, 'i']
    ]).then(function (r) {
      (r.m.list || []).forEach(function (b) { if (b.role && !j.boxes[b.role]) j.boxes[b.role] = b.id; });
      var ids = r.i && r.i.list || [];
      j.identity = ids[0] || null;
      j.me = ids.map(function (x) { return String(x.email || '').toLowerCase(); }).concat([who().toLowerCase()]);
      J = j;
      return j;
    });
  });
}

// Runs method calls; answers keyed by call id. A method error rejects, with JMAP's error type.
function call(j, calls) {
  return http('POST', j.api, { using: USING, methodCalls: calls }).then(function (res) {
    var out = {};
    (res.methodResponses || []).forEach(function (m) {
      if (m[0] === 'error') { var e = new Error(m[1].description || m[1].type || 'JMAP error'); e.jmap = m[1].type; throw e; }
      out[m[2]] = m[1];
    });
    return out;
  });
}

function jmap(calls) { return session().then(function (j) { return call(j, calls(j)); }); }

// ---------------------------------------------------------------------------------------------------------------
// Text for the watch
// ---------------------------------------------------------------------------------------------------------------

// Watch fonts lack most symbols: quotes, dashes and bullets simplified, emoji named.
function plain(s) {
  return String(s || '').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-')
    .replace(/•/g, '*').replace(/…/g, '...').replace(/ /g, ' ').replace(/[​-‍﻿͏­]/g, '')
    .replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, '').replace(/[☀-➿]️?/g, '');
}
function oneLine(s) { return plain(s).replace(/\s+/g, ' ').trim(); }
function bytes(s) { return unescape(encodeURIComponent(s)); }
function cut(s, max) {
  var b = bytes(s);
  if (b.length <= max) return s;
  b = b.slice(0, max);
  while (b.length) { try { return decodeURIComponent(escape(b)); } catch (e) { b = b.slice(0, -1); } }
  return '';
}
function strBytes(s, max) {
  var b = bytes(cut(oneLine(s), max)), out = [b.length];
  for (var i = 0; i < b.length; i++) out.push(b.charCodeAt(i));
  return out;
}
function u32(n) { n = Math.max(0, Math.floor(n || 0)); return [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255]; }

function htmlToText(h) {
  return String(h || '')
    .replace(/<(script|style|head|title)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|tr|li|h\d|blockquote|table)>/gi, '\n').replace(/<li[^>]*>/gi, '* ')
    .replace(/<a [^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, function (m, href, label) { return label.replace(/<[^>]+>/g, ''); })
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'").replace(/&#(\d+);/g, function (m, n) { return String.fromCharCode(+n); });
}
// What's worth reading on a wrist: no quoted history, no long links, no runs of blank lines.
function readable(t) {
  var lines = plain(t).replace(/\r/g, '').split('\n');
  var out = [];
  for (var i = 0; i < lines.length; i++) {
    var l = lines[i].replace(/[ \t]+/g, ' ').trim();
    if (/^On .{4,120}wrote:$/.test(l) || /^-{2,} ?Original Message/i.test(l) || /^From: .+/.test(l) && out.length > 3) break;
    if (/^>/.test(l)) continue;
    l = l.replace(/https?:\/\/\S{30,}/g, function (u) { return u.replace(/^https?:\/\/(www\.)?/, '').split(/[/?#]/)[0] + '/...'; });
    if (!l && (!out.length || !out[out.length - 1])) continue;
    out.push(l);
  }
  return out.join('\n').trim();
}

function nameOf(a) { return a ? (a.name || String(a.email || '').split('@')[0]) : ''; }
function shortName(a) { var n = nameOf(a); return n.length > 22 && a && a.name ? a.name.split(' ')[0] : n; }

// The watch holds a short key per email; the phone keeps the full JMAP ids.
var ids = {};
function keyOf(id) {
  var h = 5381; id = String(id);
  for (var i = 0; i < id.length; i++) h = ((h * 33) ^ id.charCodeAt(i)) >>> 0;
  var k = ('0000000' + h.toString(36)).slice(-7);
  ids[k] = id;
  return k;
}
function keyBytes(k) { var out = []; for (var i = 0; i < 7; i++) out.push(k.charCodeAt(i)); return out; }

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
function chunked(base, list) {
  var chunk = [];
  list.forEach(function (r) {
    if (chunk.length + r.length > chunkSize()) { var m = {}; for (var k in base) m[k] = base[k]; m.DATA = chunk; send(m); chunk = []; }
    chunk = chunk.concat(r);
  });
  if (chunk.length) { var m2 = {}; for (var k2 in base) m2[k2] = base[k2]; m2.DATA = chunk; send(m2); }
}

// ---------------------------------------------------------------------------------------------------------------
// Inbox
// ---------------------------------------------------------------------------------------------------------------

var shown = [];          // emails on the watch, newest first
var total = 0, unread = 0, lastSig = '';

function fetchPage(position) {
  return jmap(function (j) {
    return [
      ['Email/query', { accountId: j.account, filter: { inMailbox: j.boxes.inbox }, sort: [{ property: 'receivedAt', isAscending: false }],
        collapseThreads: true, position: position, limit: PAGE, calculateTotal: true }, 'q'],
      ['Email/get', { accountId: j.account, '#ids': { resultOf: 'q', name: 'Email/query', path: '/ids' },
        properties: ['id', 'threadId', 'from', 'subject', 'preview', 'receivedAt', 'keywords', 'hasAttachment'] }, 'g'],
      ['Mailbox/get', { accountId: j.account, ids: [j.boxes.inbox], properties: ['unreadEmails', 'unreadThreads'] }, 'm']
    ];
  }).then(function (r) {
    total = r.q.total || 0;
    var box = (r.m.list || [])[0] || {};
    unread = box.unreadThreads != null ? box.unreadThreads : box.unreadEmails || 0;
    var byId = {};
    (r.g.list || []).forEach(function (e) { byId[e.id] = e; });
    return (r.q.ids || []).map(function (id) { return byId[id]; }).filter(Boolean);
  });
}

function row(e) {
  var k = keyOf(e.id), kw = e.keywords || {};
  var flags = (kw.$seen ? 0 : 1) | (kw.$flagged ? 2 : 0) | (e.hasAttachment ? 4 : 0) | (kw.$answered ? 8 : 0);
  var from = (e.from || [])[0];
  return keyBytes(k).concat([flags], u32(Date.parse(e.receivedAt) / 1000),
    strBytes(shortName(from) || '(no sender)', 24), strBytes(e.subject || '(no subject)', 48), strBytes(e.preview || '', 64));
}

function pushInbox(force) {
  var recs = shown.map(row);
  var sig = JSON.stringify(recs) + '|' + unread + '|' + total;
  if (!force && sig === lastSig) return;
  lastSig = sig;
  send({ KIND: KIND.HEAD, COUNT: shown.length, IDX: Math.min(65535, unread), ARG: total > shown.length ? 1 : 0, WHO: who().slice(0, 40) });
  chunked({ KIND: KIND.ROWS }, recs);
  send({ KIND: KIND.END });
}

var syncing = null, pollTimer = null;
function failed(err) {
  if (err && err.status === 401) {
    localStorage.removeItem('post-key');
    J = null;
    status(ST.SIGNED_OUT, 'Signed out of Mailflare. Sign in again in Settings.');
  } else if (err && err.message === 'offline') {
    status(ST.OFFLINE, 'No connection. Showing what is on the watch.');
  } else {
    status(ST.ERROR, "Couldn't reach your mail." + (err && err.message ? ' (' + String(err.message).slice(0, 60) + ')' : ''));
  }
}
function sync(force) {
  if (!token()) { status(ST.SIGNED_OUT, 'Open Settings in the Pebble app and sign in with Mailflare.'); return Promise.resolve(); }
  if (syncing) return syncing;
  syncing = flushOutbox()
    .then(function () { return fetchPage(0); })
    .then(function (list) {
      // Keep any extra pages the watch already loaded, refreshed where they overlap.
      var more = shown.slice(PAGE).filter(function (e) { return !list.some(function (x) { return x.id === e.id; }); });
      shown = list.concat(more);
      status(ST.OK, '');
      pushInbox(force);
    })
    .catch(failed)
    .then(function () { syncing = null; });
  return syncing;
}
function more() {
  return fetchPage(shown.length).then(function (list) {
    list.forEach(function (e) { if (!shown.some(function (x) { return x.id === e.id; })) shown.push(e); });
    pushInbox(true);
  }).catch(failed);
}

// ---------------------------------------------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------------------------------------------

function bodyLimit() {
  if (small()) return 1100;
  return 6000;
}

var full = {};   // id -> the email with what a reply needs
function open(k) {
  var id = ids[k]; if (!id) return Promise.resolve();
  return jmap(function (j) {
    return [['Email/get', { accountId: j.account, ids: [id], fetchTextBodyValues: true, fetchHTMLBodyValues: true, maxBodyValueBytes: 16000,
      properties: ['id', 'threadId', 'from', 'to', 'cc', 'replyTo', 'subject', 'receivedAt', 'messageId', 'references', 'keywords',
        'textBody', 'htmlBody', 'bodyValues', 'hasAttachment', 'attachments', 'mailboxIds'] }, 'g']];
  }).then(function (r) {
    var e = (r.g.list || [])[0];
    if (!e) { send({ KIND: KIND.MSG, KEY: k, TEXT: 'This email is gone.' }); return; }
    full[id] = e;
    var text = '';
    var parts = (e.textBody || []).filter(function (p) { return /^text\/plain/i.test(p.type || ''); });
    if (parts.length) text = parts.map(function (p) { return (e.bodyValues[p.partId] || {}).value || ''; }).join('\n');
    if (!text.trim()) text = (e.htmlBody || []).map(function (p) { var v = (e.bodyValues[p.partId] || {}).value || ''; return /html/i.test(p.type || '') ? htmlToText(v) : v; }).join('\n');
    text = readable(text) || '(No text in this email)';
    var att = (e.attachments || []).filter(function (a) { return a.disposition !== 'inline'; });
    if (att.length) text += '\n\n' + att.length + (att.length === 1 ? ' attachment: ' : ' attachments: ') + att.map(function (a) { return oneLine(a.name || 'file'); }).join(', ');
    var from = (e.from || [])[0] || {};
    var to = (e.to || []).concat(e.cc || []).map(function (a) { return J.me.indexOf(String(a.email || '').toLowerCase()) >= 0 ? 'me' : nameOf(a); });
    var head = [nameOf(from), from.email || '', e.subject || '(no subject)', to.length ? 'to ' + to.slice(0, 4).join(', ') + (to.length > 4 ? ' +' + (to.length - 4) : '') : '']
      .map(function (s) { return cut(oneLine(s), 90); }).join('\x1f');
    var kw = e.keywords || {};
    var flags = (kw.$seen ? 0 : 1) | (kw.$flagged ? 2 : 0) | ((e.to || []).length + (e.cc || []).length > 1 ? 16 : 0);
    var body = bytes(cut(text, bodyLimit()));
    // Pieces of at most CHUNK bytes, never splitting a UTF-8 character.
    var chunks = [], pos = 0;
    while (pos < body.length) {
      var end = Math.min(body.length, pos + chunkSize());
      while (end < body.length && end > pos + 1 && (body.charCodeAt(end) & 0xC0) === 0x80) end--;
      chunks.push(body.slice(pos, end));
      pos = end;
    }
    send({ KIND: KIND.MSG, KEY: k, TEXT: head, ARG: flags, COUNT: chunks.length, DUE: Math.floor(Date.parse(e.receivedAt) / 1000) });
    chunks.forEach(function (c, n) { send({ KIND: KIND.BODY, KEY: k, IDX: n, TEXT: decodeURIComponent(escape(c)) }); });
    // Opening an email reads it, as in Gmail.
    if (!kw.$seen) return act(k, 'READ', 1);
  }).catch(function (err) { failed(err); send({ KIND: KIND.MSG, KEY: k, TEXT: '', ARG: 255 }); });
}

// ---------------------------------------------------------------------------------------------------------------
// Changes: done on the server at once; kept and retried if the phone is offline
// ---------------------------------------------------------------------------------------------------------------

function outbox() { try { return JSON.parse(localStorage.getItem('post-outbox') || '[]'); } catch (e) { return []; } }
function saveOutbox(list) { localStorage.setItem('post-outbox', JSON.stringify(list.slice(-30))); }

function update(id, patch) {
  return jmap(function (j) { var u = {}; u[id] = patch(j); return [['Email/set', { accountId: j.account, update: u }, 's']]; })
    .then(function (r) {
      if (r.s.notUpdated && r.s.notUpdated[id]) { var e = new Error(r.s.notUpdated[id].description || r.s.notUpdated[id].type); e.jmap = r.s.notUpdated[id].type; throw e; }
    });
}

function move(id, role) {
  return session().then(function (j) {
    var target = j.boxes[role];
    if (!target) throw new Error('No ' + role + ' folder');
    var e = shown.filter(function (x) { return x.id === id; })[0] || full[id];
    // Already in the bin: deleting again removes it for good, as in Gmail.
    if (role === 'trash' && e && e.mailboxIds && e.mailboxIds[target]) {
      return jmap(function () { return [['Email/set', { accountId: j.account, destroy: [id] }, 's']]; });
    }
    var boxes = {}; boxes[target] = true;
    return update(id, function () { return { mailboxIds: boxes }; });
  });
}

// Runs one change; the whole conversation for archive and delete (collapsed rows stand for their thread).
function run(job) {
  var id = job.id;
  switch (job.op) {
    case 'ARCHIVE': case 'DELETE':
      return threadIds(id).then(function (list) {
        return list.reduce(function (p, x) { return p.then(function () { return move(x, job.op === 'ARCHIVE' ? 'archive' : 'trash'); }); }, Promise.resolve());
      });
    case 'STAR': return update(id, function () { return { 'keywords/$flagged': job.arg ? true : null }; });
    case 'READ':
      return threadIds(id).then(function (list) {
        return list.reduce(function (p, x) { return p.then(function () { return update(x, function () { return { 'keywords/$seen': job.arg ? true : null }; }); }); }, Promise.resolve());
      });
    case 'REPLY': return reply(id, job.text, !!job.arg, null);
    case 'REACT': return reply(id, REACTIONS[job.arg] || REACTIONS[0], false, REACTIONS[job.arg] || REACTIONS[0]);
  }
  return Promise.resolve();
}

function threadIds(id) {
  var e = shown.filter(function (x) { return x.id === id; })[0] || full[id];
  if (!e || !e.threadId) return Promise.resolve([id]);
  return jmap(function (j) { return [['Thread/get', { accountId: j.account, ids: [e.threadId] }, 't']]; })
    .then(function (r) { var t = (r.t.list || [])[0]; return t && t.emailIds && t.emailIds.length ? t.emailIds : [id]; }, function () { return [id]; });
}

var DONE_TEXT = { ARCHIVE: 'Archived', DELETE: 'Deleted', STAR: 'Starred', UNSTAR: 'Unstarred', READ: 'Marked read', UNREAD: 'Marked unread', REPLY: 'Sent', REACT: 'Reaction sent' };

function act(k, op, arg, text) {
  var id = ids[k];
  if (!id) return Promise.resolve();
  var job = { id: id, op: op, arg: arg, text: text, at: Date.now() };
  // The phone's copy changes at once, so the next refresh agrees with the watch.
  var e = shown.filter(function (x) { return x.id === id; })[0];
  if (e) {
    e.keywords = e.keywords || {};
    if (op === 'ARCHIVE' || op === 'DELETE') shown = shown.filter(function (x) { return x.id !== id; });
    if (op === 'STAR') { if (arg) e.keywords.$flagged = true; else delete e.keywords.$flagged; }
    if (op === 'READ') { if (arg) e.keywords.$seen = true; else delete e.keywords.$seen; }
    if (op === 'REPLY' || op === 'REACT') e.keywords.$answered = true;
  }
  var label = op === 'STAR' && !arg ? 'UNSTAR' : op === 'READ' && !arg ? 'UNREAD' : op;
  return run(job).then(function () {
    send({ KIND: KIND.DONE, KEY: k, TEXT: DONE_TEXT[label], ARG: 0 });
    if (op === 'READ' || op === 'STAR') return refreshCounts();
  }, function (err) {
    if (err && err.message === 'offline') {
      saveOutbox(outbox().concat([job]));
      send({ KIND: KIND.DONE, KEY: k, TEXT: 'Will send when online', ARG: 1 });
      return;
    }
    send({ KIND: KIND.DONE, KEY: k, TEXT: (op === 'REPLY' || op === 'REACT' ? "Couldn't send" : "Couldn't save") + (err && err.message ? ': ' + oneLine(err.message).slice(0, 50) : ''), ARG: 2 });
    if (err && err.status === 401) failed(err);
  });
}

function refreshCounts() {
  return jmap(function (j) { return [['Mailbox/get', { accountId: j.account, ids: [j.boxes.inbox], properties: ['unreadEmails', 'unreadThreads'] }, 'm']]; })
    .then(function (r) { var b = (r.m.list || [])[0] || {}; unread = b.unreadThreads != null ? b.unreadThreads : b.unreadEmails || 0; pushInbox(false); }, function () {});
}

function flushOutbox() {
  var list = outbox();
  if (!list.length) return Promise.resolve();
  saveOutbox([]);
  return list.reduce(function (p, job) {
    return p.then(function () {
      return run(job).catch(function (err) {
        if (err && err.message === 'offline') { saveOutbox(outbox().concat([job])); throw err; }
      });
    });
  }, Promise.resolve()).catch(function () {});
}

// ---------------------------------------------------------------------------------------------------------------
// Replies and reactions
// ---------------------------------------------------------------------------------------------------------------

function quote(e) {
  var parts = (e.textBody || []).map(function (p) { return (e.bodyValues && e.bodyValues[p.partId] || {}).value || ''; }).join('\n');
  var from = (e.from || [])[0] || {};
  var when = new Date(Date.parse(e.receivedAt)).toString().replace(/ GMT.*$/, '');
  return '\n\nOn ' + when + ', ' + (from.name ? from.name + ' <' + from.email + '>' : from.email) + ' wrote:\n' +
    parts.slice(0, 4000).split('\n').map(function (l) { return '> ' + l; }).join('\n');
}

function getFull(id) {
  if (full[id] && full[id].bodyValues) return Promise.resolve(full[id]);
  return jmap(function (j) {
    return [['Email/get', { accountId: j.account, ids: [id], fetchTextBodyValues: true, maxBodyValueBytes: 8000,
      properties: ['id', 'threadId', 'from', 'to', 'cc', 'replyTo', 'subject', 'receivedAt', 'messageId', 'references', 'textBody', 'bodyValues', 'mailboxIds'] }, 'g']];
  }).then(function (r) { var e = (r.g.list || [])[0]; if (!e) throw new Error('This email is gone'); full[id] = e; return e; });
}

function recipients(j, e, all) {
  var mine = function (a) { return j.me.indexOf(String(a && a.email || '').toLowerCase()) >= 0; };
  var fromMe = (e.from || []).some(mine);
  // Replying to your own message goes to the people it was sent to, as in Gmail.
  var to = fromMe ? (e.to || []) : (e.replyTo && e.replyTo.length ? e.replyTo : e.from || []);
  var cc = [];
  if (all) {
    var seen = {};
    to.forEach(function (a) { seen[String(a.email).toLowerCase()] = 1; });
    (fromMe ? e.cc || [] : (e.to || []).concat(e.cc || [])).forEach(function (a) {
      var m = String(a.email || '').toLowerCase();
      if (!m || seen[m] || mine(a)) return;
      seen[m] = 1; cc.push({ name: a.name || null, email: a.email });
    });
  }
  return { to: to.map(function (a) { return { name: a.name || null, email: a.email }; }), cc: cc };
}

function reply(id, text, all, emoji) {
  return Promise.all([session(), getFull(id)]).then(function (x) {
    var j = x[0], e = x[1];
    if (!j.identity) throw new Error('No sending address');
    var rcpt = recipients(j, e, all);
    if (!rcpt.to.length) throw new Error('No one to reply to');
    var subject = /^re:/i.test(e.subject || '') ? e.subject : 'Re: ' + (e.subject || '');
    var refs = (e.references || []).concat(e.messageId || []).slice(-20);
    var draftBox = j.boxes.drafts || j.boxes.sent;
    var sentBox = j.boxes.sent || draftBox;
    var boxes = {}; boxes[draftBox] = true;
    var email = {
      mailboxIds: boxes, keywords: { $draft: true, $seen: true },
      from: [{ name: j.identity.name || null, email: j.identity.email }], to: rcpt.to, subject: subject,
      inReplyTo: e.messageId || null, references: refs.length ? refs : null
    };
    if (rcpt.cc.length) email.cc = rcpt.cc;
    var quoted = text + quote(e);
    if (emoji) {
      // Gmail's emoji reactions: an alternative part Gmail shows as a reaction; other mail apps show the emoji.
      email.bodyStructure = { type: 'multipart/alternative', subParts: [
        { partId: 't', type: 'text/plain' }, { partId: 'h', type: 'text/html' }, { partId: 'r', type: 'text/vnd.google.email-reaction+json' }] };
      email.bodyValues = { t: { value: emoji }, h: { value: '<p>' + emoji + '</p>' }, r: { value: JSON.stringify({ emoji: emoji, version: 1 }) } };
    } else {
      email.bodyValues = { b: { value: quoted } };
      email.textBody = [{ partId: 'b', type: 'text/plain' }];
    }
    var onSent = {}; onSent['#d'] = {}; onSent['#d']['mailboxIds/' + draftBox] = null; onSent['#d']['mailboxIds/' + sentBox] = true; onSent['#d']['keywords/$draft'] = null;
    if (sentBox === draftBox) { onSent['#d'] = { 'keywords/$draft': null }; }
    var orig = {}; orig[e.id] = { 'keywords/$answered': true };
    var submit = function (msg) {
      return call(j, [
        ['Email/set', { accountId: j.account, create: { d: msg } }, 'c'],
        ['EmailSubmission/set', { accountId: j.account, create: { s: { identityId: j.identity.id, emailId: '#d' } }, onSuccessUpdateEmail: { '#s': onSent['#d'] } }, 's'],
        ['Email/set', { accountId: j.account, update: orig }, 'a']
      ]).then(function (r) {
        if (r.c.notCreated && r.c.notCreated.d) { var err = new Error(r.c.notCreated.d.description || r.c.notCreated.d.type); err.create = true; throw err; }
        if (r.s.notCreated && r.s.notCreated.s) throw new Error(r.s.notCreated.s.description || r.s.notCreated.s.type);
      });
    };
    return submit(email).catch(function (err) {
      if (!emoji || !err.create) throw err;
      // A server that won't take the reaction part gets a plain emoji reply instead.
      delete email.bodyStructure;
      email.bodyValues = { b: { value: emoji } };
      email.textBody = [{ partId: 'b', type: 'text/plain' }];
      return submit(email);
    });
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Pebble events
// ---------------------------------------------------------------------------------------------------------------

function pushReplies() { send({ KIND: KIND.REPLIES, TEXT: replies().slice(0, small() ? 8 : 10).map(function (r) { return cut(oneLine(r), small() ? 40 : 60); }).join('\x1f') }); }

function handle(p) {
  var k = p.KEY ? String(p.KEY) : '';
  switch (p.CMD) {
    case CMD.SYNC: return sync(true);
    case CMD.MORE: return more();
    case CMD.OPEN: return open(k);
    case CMD.ARCHIVE: return act(k, 'ARCHIVE', 0);
    case CMD.DELETE: return act(k, 'DELETE', 0);
    case CMD.STAR: return act(k, 'STAR', p.ARG ? 1 : 0);
    case CMD.READ: return act(k, 'READ', p.ARG ? 1 : 0);
    case CMD.REPLY: if (p.TEXT) return act(k, 'REPLY', p.ARG ? 1 : 0, String(p.TEXT)); return;
    case CMD.REACT: return act(k, 'REACT', Math.max(0, Math.min(REACTIONS.length - 1, p.ARG || 0)));
    case CMD.REPLIES: return pushReplies();
  }
}

Pebble.addEventListener('ready', function () {
  pushReplies();
  sync(true);
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = setInterval(function () { sync(false); }, POLL_MS);
});

Pebble.addEventListener('appmessage', function (e) {
  var p = e.payload || {};
  if (p.CMD) {
    var r = handle(p);
    if (r && r.catch) r.catch(failed);
  }
});

Pebble.addEventListener('showConfiguration', function () {
  var hash = '#replies=' + encodeURIComponent(JSON.stringify(replies()));
  if (token()) hash += '&signedin=' + encodeURIComponent(who());
  Pebble.openURL(SETTINGS_URL + hash);
});

Pebble.addEventListener('webviewclosed', function (e) {
  if (!e || !e.response) return;
  var r;
  try { r = JSON.parse(/^[{\[]/.test(e.response) ? e.response : decodeURIComponent(e.response)); } catch (err) { return; }
  if (r.replies) {
    localStorage.setItem('post-replies', JSON.stringify(r.replies.filter(function (x) { return typeof x === 'string' && x.trim(); }).slice(0, 10)));
    pushReplies();
    status(ST.INFO, 'Quick replies saved.');
    return;
  }
  if (r.signout) {
    var old = token();
    localStorage.removeItem('post-key'); localStorage.removeItem('post-email'); localStorage.removeItem('post-outbox');
    J = null; shown = []; full = {}; lastSig = '';
    if (old) {                                    // revoke the watch's device key, like signing out of Post for Android
      var xhr = new XMLHttpRequest();
      xhr.open('DELETE', BASE + '/api/auth/device', true);
      xhr.setRequestHeader('Authorization', 'Bearer ' + old);
      xhr.send();
    }
    status(ST.SIGNED_OUT, 'Signed out. Sign in with Mailflare in Settings.');
    send({ KIND: KIND.HEAD, COUNT: 0, IDX: 0, ARG: 0, WHO: '' });
    send({ KIND: KIND.END });
    return;
  }
  if (r.token) {
    localStorage.setItem('post-key', String(r.token));
    localStorage.setItem('post-email', String(r.email || ''));
    J = null; shown = []; full = {}; lastSig = '';
    status(ST.INFO, 'Signed in. Loading your inbox...');
    sync(true);
  }
});
