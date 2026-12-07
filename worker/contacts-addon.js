/*
 * Contacts additions, on top of Mailflare's own Contacts page (contacts.williamsfyi.com):
 *  - Favorites and groups (a built-in Family group of the family mailboxes, plus your own), as chips above the list.
 *  - A full contact card: several emails, phones, addresses, company, job title, birthday and notes.
 *  - Clean up: hide automated senders, merge duplicates (one person, several addresses).
 *  - Import a .vcf through Mailflare's own importer; export the address book as a .vcf.
 *
 * Mailflare keeps name, address, photo and blocked. Everything this adds is saved in the person's own Mailflare Drive
 * ("Contacts" folder, Contacts.json), merged per contact so two devices never overwrite each other. Mailflare's page
 * stays as it is: this only adds to it, and reapplies itself when Mailflare redraws.
 */
(function () {
  "use strict";
  if (window.__mfcLoaded) return;
  window.__mfcLoaded = true;
  var BOOT = window.__MFC_BOOT || {};
  var ME = String(BOOT.user || "").toLowerCase();
  var FAMILY = (BOOT.family || []).map(function (x) { return String(x).toLowerCase(); });
  var FOLDER = "Contacts", FILE = "Contacts.json";
  var SAVE_AFTER_MS = 800;

  var S = {
    mailbox: null, list: [], byEmail: {}, doc: { v: 1, people: {}, groups: {} }, fileIds: [], folder: null,
    loaded: false, filter: "all", showHidden: false, query: "", extra: {}, detailCache: {}, all: null, allVersion: 0, meName: "", avatarVer: {}
  };

  // ---------------------------------------------------------------------------------------------
  // small helpers
  // ---------------------------------------------------------------------------------------------
  function h(tag, attrs) {
    var el = document.createElement(tag);
    attrs = attrs || {};
    for (var k in attrs) {
      var v = attrs[k];
      if (v == null || v === false) continue;
      if (k === "text") el.textContent = v;
      else if (k === "html") el.innerHTML = v;
      else if (k.slice(0, 2) === "on") el.addEventListener(k.slice(2), v);
      else if (k === "class") el.className = v;
      else el.setAttribute(k, v === true ? "" : v);
    }
    for (var i = 2; i < arguments.length; i++) {
      var c = arguments[i];
      if (c == null || c === false) continue;
      (Array.isArray(c) ? c : [c]).forEach(function (x) { if (x != null && x !== false) el.appendChild(typeof x === "string" ? document.createTextNode(x) : x); });
    }
    return el;
  }
  function now() { return Date.now(); }
  function lc(s) { return String(s || "").trim().toLowerCase(); }
  function uid() { return "g" + now().toString(36) + Math.random().toString(36).slice(2, 8); }
  var EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  /**
   * A contact with no email can't live in Mailflare (its address book is keyed by email), so it's kept only in the
   * Contacts.json in Drive, under a key starting with "~" instead of an address. Add an email later and it moves
   * into Mailflare.
   */
  function isLocal(key) { return String(key || "").charAt(0) === "~"; }
  function newLocalKey() { return "~" + uid(); }
  var ICON = {
    gear: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>',
    star:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="m12 3.4 2.6 5.4 5.9.8-4.3 4.1 1 5.9L12 16.8l-5.2 2.8 1-5.9-4.3-4.1 5.9-.8z"/></svg>',
    card: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="3" y="5" width="18" height="14" rx="3"/><circle cx="9" cy="11" r="2.2"/><path d="M5.8 16.2c.6-1.6 1.8-2.4 3.2-2.4s2.6.8 3.2 2.4M14.5 10h3.5M14.5 13.5h3.5"/></svg>',
    more: '<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="5" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="12" cy="19" r="1.8"/></svg>',
    broom: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M15 3 9.5 13.5M7 13h6l1.5 8h-9z"/><path d="M8.5 17.5v3.5M11 17v4"/></svg>',
    up: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 16V4m-5 5 5-5 5 5M5 20h14"/></svg>',
    down: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v12m-5-5 5 5 5-5M5 20h14"/></svg>',
    eye: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/></svg>',
    tag: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M3.5 12.5V4.5a1 1 0 0 1 1-1h8l8 8-9 9z"/><circle cx="8" cy="8" r="1.4"/></svg>',
    close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg>',
    minus: '<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="12" r="9"/><path d="M7.5 12h9" stroke="#fff" stroke-width="2" stroke-linecap="round"/></svg>',
    plus: '<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="12" r="9"/><path d="M12 7.5v9M7.5 12h9" stroke="#fff" stroke-width="2" stroke-linecap="round"/></svg>',
    mail: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="m4 7 8 6 8-6"/></svg>',
    phone: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M5 4h3.5l1.8 4.5-2.3 1.4a11 11 0 0 0 6.1 6.1l1.4-2.3L20 15.5V19a1.5 1.5 0 0 1-1.6 1.5A16.5 16.5 0 0 1 3.5 5.6 1.5 1.5 0 0 1 5 4z"/></svg>',
    text: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M4 5.5h16v10H9l-5 4z"/></svg>',
    map: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M12 21s-6.5-6-6.5-11a6.5 6.5 0 0 1 13 0c0 5-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.3"/></svg>',
    merge: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 4v4a4 4 0 0 0 4 4h4a4 4 0 0 1 4 4v4M18 4v4a4 4 0 0 1-4 4"/></svg>',
    camera: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"><path d="M4 8.5A1.5 1.5 0 0 1 5.5 7h2.3l1.4-2h5.6l1.4 2h2.3A1.5 1.5 0 0 1 20 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 17.5z"/><circle cx="12" cy="13" r="3.4"/></svg>',
    image: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><circle cx="9" cy="10" r="1.8"/><path d="m4 17 5-4.5 3.5 3 3-2.5 4.5 4"/></svg>',
    drive: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M3 7.5A1.5 1.5 0 0 1 4.5 6h4.2l2 2.2h8.8A1.5 1.5 0 0 1 21 9.7v8.8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5z"/></svg>',
    folder: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"><path d="M3 7.5A1.5 1.5 0 0 1 4.5 6h4.2l2 2.2h8.8A1.5 1.5 0 0 1 21 9.7v8.8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5z"/><path d="M12 11.5v5M9.5 14h5"/></svg>',
    eyeoff: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M2.5 12S6 5.5 12 5.5c1.8 0 3.3.6 4.6 1.4M21.5 12s-3.5 6.5-9.5 6.5c-1.8 0-3.3-.6-4.6-1.4"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2M4 20 20 4"/></svg>',
    trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M9.5 7V4.5h5V7M6.5 7l.9 12.2a1.5 1.5 0 0 0 1.5 1.3h6.2a1.5 1.5 0 0 0 1.5-1.3L17.5 7M10 11v6M14 11v6"/></svg>',
    check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>',
    blank: '<svg viewBox="0 0 24 24"></svg>',
    cake: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M4 20h16v-7a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2zM4 15.5c2 1.3 4 1.3 5.3 0 1.4 1.3 4 1.3 5.4 0 1.3 1.3 3.3 1.3 5.3 0M12 11V7"/><path d="M12 3.5c.9 1 .9 2 0 2.8-.9-.8-.9-1.8 0-2.8z"/></svg>'
  };
  function icon(name) { return h("span", { style: "display:inline-flex", html: ICON[name] }); }
  var AVATAR_COLORS = ["#FFCDD2", "#F8BBD0", "#E1BEE7", "#C5CAE9", "#BBDEFB", "#B2DFDB", "#C8E6C9", "#FFE0B2", "#D7CCC8", "#CFD8DC"];
  function avatarColor(identity) {
    var hash = 0, id = lc(identity);
    for (var i = 0; i < id.length; i++) hash = (Math.imul(hash, 31) + id.charCodeAt(i)) | 0;
    return AVATAR_COLORS[(hash >>> 0) % AVATAR_COLORS.length];
  }
  function avatar(c) {
    var name = displayName(c), el = h("span", { class: "mfc-av", style: "background:" + avatarColor(c.email) + ";color:#202124", "aria-hidden": "true", text: (name || "?").trim().charAt(0).toUpperCase() });
    if (c.hasAvatar && S.mailbox) {
      var qs = { mailboxId: S.mailbox, address: c.email };
      if (S.avatarVer[lc(c.email)]) qs.v = S.avatarVer[lc(c.email)]; // a new photo, past the browser's saved copy
      var img = h("img", { alt: "", src: "/api/contacts/avatar?" + new URLSearchParams(qs).toString() });
      img.onload = function () { el.textContent = ""; el.appendChild(img); };
    }
    return el;
  }
  var toastTimer = null;
  function toast(msg) {
    var old = document.querySelector(".mfc-toast"); if (old) old.remove();
    var t = h("div", { class: "mfc-toast", role: "status", text: msg });
    document.body.appendChild(t);
    clearTimeout(toastTimer); toastTimer = setTimeout(function () { t.remove(); }, 2600);
  }

  // ---------------------------------------------------------------------------------------------
  // Mailflare API (this host's own session cookie) and Drive storage
  // ---------------------------------------------------------------------------------------------
  function api(path, opts) {
    opts = opts || {};
    var init = { method: opts.method || "GET", credentials: "same-origin", headers: {} };
    if (opts.json !== undefined) { init.body = JSON.stringify(opts.json); init.headers["Content-Type"] = "application/json"; }
    if (opts.body !== undefined) { init.body = opts.body; init.headers["Content-Type"] = "application/octet-stream"; }
    return fetch(path, init).then(function (res) {
      if (!res.ok) return res.json().catch(function () { return {}; }).then(function (b) { var e = new Error(b.error || ("HTTP " + res.status)); e.status = res.status; throw e; });
      return opts.raw ? res.text() : res.json();
    });
  }
  function driveList(q) { return api("/api/drive/items" + (q || "")).then(function (r) { return r.items || []; }); }
  function driveRead(id) { return api("/api/drive/items/" + encodeURIComponent(id) + "/content", { raw: true }); }
  function driveUpload(name, text, parentId) {
    var bytes = new TextEncoder().encode(text);
    return api("/api/drive/upload", { method: "POST", json: { name: name, size: bytes.length, contentType: "application/json", parentId: parentId } }).then(function (start) {
      if (start.complete) return start.item;
      return api("/api/drive/upload/" + encodeURIComponent(start.id) + "?part=1", { method: "PUT", body: bytes })
        .then(function () { return api("/api/drive/upload/" + encodeURIComponent(start.id), { method: "POST" }); })
        .then(function (r) { return r.item; });
    });
  }
  function driveRemove(id) {
    return api("/api/drive/items/" + encodeURIComponent(id), { method: "PATCH", json: { trashed: true } })
      .then(function () { return api("/api/drive/items/" + encodeURIComponent(id), { method: "DELETE" }).catch(function () {}); })
      .catch(function () {});
  }

  /** Two copies of the doc merged: each person and group keeps its newest edit. */
  function mergeDoc(into, from) {
    if (!from || typeof from !== "object") return into;
    // "Delete all contacts" starts the address book over: anything about a person from before then is dropped,
    // on every device, so a fresh import isn't hidden or merged by old choices.
    into.resetAt = Math.max(into.resetAt || 0, from.resetAt || 0);
    ["people", "groups"].forEach(function (k) {
      var src = from[k] || {};
      into[k] = into[k] || {};
      for (var id in src) {
        if (!Object.prototype.hasOwnProperty.call(src, id) || !src[id]) continue;
        if (!into[k][id] || (src[id].updated || 0) > (into[k][id].updated || 0)) into[k][id] = src[id];
      }
    });
    if (into.resetAt) for (var e in into.people) if ((into.people[e].updated || 0) < into.resetAt) delete into.people[e];
    return into;
  }
  function loadDoc() {
    return driveList("").then(function (root) {
      var folders = root.filter(function (i) { return i.kind === "folder" && i.name === FOLDER && !i.trashedAt; })
        .sort(function (a, b) { return a.id < b.id ? -1 : 1; });
      if (folders.length) return folders[0];
      return api("/api/drive/items", { method: "POST", json: { name: FOLDER, parentId: null } }).then(function (r) { return r.item; });
    }).then(function (folder) {
      S.folder = folder.id;
      return driveList("?parent=" + encodeURIComponent(folder.id));
    }).then(function (items) {
      var files = items.filter(function (i) { return i.kind === "file" && i.name === FILE; });
      S.fileIds = files.map(function (f) { return f.id; });
      return Promise.all(files.map(function (f) { return driveRead(f.id).then(function (t) { try { return JSON.parse(t); } catch (e) { return null; } }).catch(function () { return null; }); }));
    }).then(function (docs) {
      var d = { v: 1, people: {}, groups: {} };
      docs.forEach(function (x) { mergeDoc(d, x); });
      mergeDoc(d, S.doc); // anything changed while loading
      S.doc = d;
    });
  }
  var saveTimer = null, saving = false, again = false;
  function setStatus(t) { document.querySelectorAll(".mfc-status").forEach(function (el) { el.textContent = t; }); }
  function saveSoon() {
    clearTimeout(saveTimer);
    setStatus("Saving…");
    saveTimer = setTimeout(saveNow, SAVE_AFTER_MS);
  }
  function saveNow() {
    saveTimer = null;
    if (!S.folder) { saveTimer = setTimeout(saveNow, 1000); return; }
    if (saving) { again = true; return; }
    saving = true;
    var old = S.fileIds.slice();
    // Merge with whatever another device saved first, then write one new copy and remove the old ones.
    driveList("?parent=" + encodeURIComponent(S.folder)).then(function (items) {
      var files = items.filter(function (i) { return i.kind === "file" && i.name === FILE; });
      var others = files.filter(function (f) { return old.indexOf(f.id) < 0; });
      return Promise.all(others.map(function (f) { return driveRead(f.id).then(function (t) { try { mergeDoc(S.doc, JSON.parse(t)); } catch (e) {} }).catch(function () {}); }))
        .then(function () { return files.map(function (f) { return f.id; }); });
    }).then(function (ids) {
      S.doc.saved = now();
      return driveUpload(FILE, JSON.stringify(S.doc), S.folder).then(function (item) {
        S.fileIds = [item.id];
        return Promise.all(ids.filter(function (id) { return id !== item.id; }).map(driveRemove));
      });
    }).then(function () {
      setStatus("Saved to Mailflare Drive");
    }).catch(function () {
      setStatus("Couldn't save. Trying again…");
      setTimeout(saveSoon, 5000);
    }).then(function () {
      saving = false;
      if (again) { again = false; saveSoon(); }
      decorate();
    });
  }
  window.addEventListener("pagehide", function () { if (saveTimer) { clearTimeout(saveTimer); saveNow(); } });

  // ---------------------------------------------------------------------------------------------
  // the address book: Mailflare's contacts plus what's saved here
  // ---------------------------------------------------------------------------------------------
  function person(email) { return S.doc.people[lc(email)] || null; }
  function editPerson(email, fn) {
    var k = lc(email), p = S.doc.people[k] ? JSON.parse(JSON.stringify(S.doc.people[k])) : {};
    fn(p);
    p.updated = now();
    S.doc.people[k] = p;
    saveSoon();
    decorate();
    return p;
  }
  function contactOf(email) {
    var k = lc(email);
    return S.byEmail[k] || S.extra[k] || { email: k, displayName: null, hasAvatar: false, lastSeenAt: null, missing: true };
  }
  function displayName(c) {
    var p = person(c.email), card = (p && p.card) || {};
    if (card.name) return card.name;
    if (isLocal(c.email)) return card.organization || (card.phones && card.phones[0] && card.phones[0].value) || "No name";
    return c.displayName || c.email;
  }
  function isFavorite(email) { var p = person(email); return !!(p && p.favorite); }
  function inGroup(email, gid) {
    if (gid === "family") return FAMILY.indexOf(lc(email)) >= 0;
    var p = person(email);
    return !!(p && p.groups && p.groups.indexOf(gid) >= 0);
  }
  function groups() {
    var out = [];
    for (var id in S.doc.groups) { var g = S.doc.groups[id]; if (g && !g.deleted && g.name) out.push({ id: id, name: g.name }); }
    return out.sort(function (a, b) { return a.name.localeCompare(b.name); });
  }
  function mergedInto(email) { var p = person(email); return p && p.mergedInto && lc(p.mergedInto) !== lc(email) ? lc(p.mergedInto) : null; }
  function mergedFrom(email) {
    var k = lc(email), out = [];
    if (!k) return out; // a card without an address yet: nothing is merged into it
    for (var e in S.doc.people) if (S.doc.people[e] && lc(S.doc.people[e].mergedInto) === k && e !== k) out.push(e);
    return out;
  }
  function isHidden(email) { var p = person(email); return !!(p && p.hidden); }
  /** Everyone this view shows: Mailflare's list, plus anyone favorited, grouped or in the family. */
  function everyone() {
    var seen = {}, out = [];
    function add(e) { e = lc(e); if (!e || seen[e]) return; seen[e] = 1; out.push(contactOf(e)); }
    (S.all || S.list).forEach(function (c) { add(c.email); });
    for (var e in S.doc.people) { var p = S.doc.people[e]; if (p && (p.favorite || (p.groups && p.groups.length) || p.card)) add(e); }
    FAMILY.forEach(add);
    return out;
  }
  function matches(c, q) {
    if (!q) return true;
    q = q.toLowerCase();
    var p = person(c.email), card = (p && p.card) || {};
    return [displayName(c), isLocal(c.email) ? "" : c.email].concat(card.emails || [], (card.phones || []).map(function (x) { return x.value; }), card.organization || "")
      .some(function (s) { return String(s || "").toLowerCase().indexOf(q) >= 0; });
  }
  function inFilter(c, f) {
    if (mergedInto(c.email)) return false;
    if (f === "favorites") return isFavorite(c.email);
    if (f === "hidden") return isHidden(c.email);
    return inGroup(c.email, f);
  }
  function fetchExtra(emails) {
    var need = emails.filter(function (e) { e = lc(e); return e && !isLocal(e) && !S.byEmail[e] && !S.extra[e]; });
    return Promise.all(need.map(function (e) {
      return api("/api/contacts?" + new URLSearchParams({ mailboxId: S.mailbox, address: e }).toString()).then(function (r) {
        var c = r.contact || {}; S.extra[lc(e)] = { email: lc(e), displayName: c.displayName || null, hasAvatar: !!c.hasAvatar, lastSeenAt: c.lastSeenAt || null, blocked: !!c.blocked, missing: !c.source };
      }).catch(function () { S.extra[lc(e)] = { email: lc(e), displayName: null, hasAvatar: false, missing: true }; });
    }));
  }
  function loadList() {
    return api("/api/contacts?" + new URLSearchParams({ mailboxId: S.mailbox, limit: "500" }).toString()).then(function (r) {
      S.list = (r.contacts || []).map(function (c) { return { email: lc(c.email), displayName: c.displayName || null, hasAvatar: !!c.hasAvatar, lastSeenAt: c.lastSeenAt || null, blocked: !!c.blocked, source: c.source, createdAt: c.createdAt || null, remoteContentAllowed: !!c.remoteContentAllowed }; });
      S.byEmail = {};
      S.list.forEach(function (c) { S.byEmail[c.email] = c; });
    });
  }
  function pickMailbox() {
    var stored = null;
    try { stored = localStorage.getItem("selected-mailbox-id"); } catch (e) {}
    return api("/api/mailboxes?view=selection").then(function (r) {
      var list = r.mailboxes || [];
      var m = list.filter(function (x) { return x.id === stored; })[0] || list.filter(function (x) { return x.isPrimary; })[0] || list[0];
      S.mailbox = m ? m.id : stored;
    }).catch(function () { S.mailbox = stored; });
  }

  // ---------------------------------------------------------------------------------------------
  // On Mailflare's page: toolbar, stars on rows, filters
  // ---------------------------------------------------------------------------------------------
  function page() {
    if (!/^\/contacts\/?$/.test(location.pathname)) return null;
    var input = document.querySelector('main input[type="search"]:not([data-mail-search-input]), input[type="search"]:not([data-mail-search-input])');
    if (!input) return null;
    var box = input.closest(".relative");
    var wrap = box && box.parentElement;
    var section = wrap && wrap.querySelector(":scope > section");
    if (!box || !section) return null;
    return { input: input, box: box, wrap: wrap, section: section, list: section.querySelector(":scope > div.grid") };
  }
  function rowEmail(row) {
    var sub = row.querySelector("p.no-font-mono");
    var main = row.querySelector("p span.truncate");
    return lc(sub ? sub.textContent : main ? main.textContent : "");
  }
  function chip(id, label, count) {
    return h("button", { type: "button", class: "mfc-chip" + (S.filter === id ? " on" : ""), "data-filter": id, onclick: function () { setFilter(id); } },
      label, count != null ? h("span", { class: "n", text: String(count) }) : null);
  }
  function buildBar() {
    var all = everyone();
    var favs = all.filter(function (c) { return inFilter(c, "favorites"); }).length;
    var chips = h("div", { class: "mfc-chips", role: "tablist", "aria-label": "Show" },
      chip("all", "All"),
      chip("favorites", h("span", { style: "display:inline-flex;gap:6px;align-items:center" }, icon("star"), "Favorites"), favs),
      FAMILY.length ? chip("family", "Family", FAMILY.length) : null,
      groups().map(function (g) { return chip(g.id, g.name, all.filter(function (c) { return inFilter(c, g.id); }).length); }),
      S.showHidden ? chip("hidden", "Hidden", all.filter(function (c) { return isHidden(c.email) && !mergedInto(c.email); }).length) : null,
      h("button", { type: "button", class: "mfc-chip add", onclick: newGroup, text: "+ Group" }));
    var tools = h("div", { class: "mfc-tools" },
      h("button", { type: "button", class: "mfc-ibtn", "data-mfc": "cleanup", onclick: openCleanup, title: "Clean up" }, icon("broom"), h("span", { class: "t", text: "Clean up" })),
      h("button", { type: "button", class: "mfc-ibtn", "data-mfc": "more", "aria-label": "More", onclick: openMore, html: ICON.more }));
    return h("div", { class: "mfc-bar", "data-mfc-bar": "" }, chips, tools, h("div", { class: "mfc-status" }));
  }
  function setFilter(f) { S.filter = f; decorate(true); }
  var lastBarKey = "";
  /**
   * Mailflare's search bar at the top searches mail, which means nothing here. On Contacts it becomes the contact
   * search (like Tasks & Notes): what's typed there drives the list, and the search box on the page goes away.
   */
  var HEADER_HINT = "Search contacts (press / to focus)";
  function adoptHeaderSearch(P) {
    var top = document.querySelector("input[data-mail-search-input]");
    if (!top) { P.box.classList.remove("mfc-hide"); return; }
    P.box.classList.add("mfc-hide");
    var ph = /press|\//i.test(top.getAttribute("placeholder") || "") ? HEADER_HINT : "Search contacts";
    if (top.getAttribute("placeholder") !== ph) top.setAttribute("placeholder", ph);
    if (top.getAttribute("aria-label") !== "Search contacts") top.setAttribute("aria-label", "Search contacts");
    var btn = document.querySelector('header button[aria-label="Search mail"]');
    if (btn) { btn.setAttribute("aria-label", "Search contacts"); btn.setAttribute("title", "Search contacts"); }
    if (!top.__mfc) {
      top.__mfc = true;
      top.addEventListener("input", function () { mirrorSearch(); });
      top.addEventListener("keydown", function (e) { if (e.key === "Escape" && top.value) { e.stopPropagation(); setNativeValue(top, ""); mirrorSearch(); } });
    }
    // Mailflare's own clear button empties the bar without an input event: keep the list in step.
    if ((top.value || "") !== (P.input.value || "")) mirrorSearch();
  }
  function mirrorSearch() {
    var P = page(), top = document.querySelector("input[data-mail-search-input]");
    if (!P || !top) return;
    if ((top.value || "") === (P.input.value || "")) return;
    setNativeValue(P.input, top.value || "");
  }
  /** The title lives at the top now (next to the icon), so the page's own big "Contacts" heading goes. */
  function liftTitle(P) {
    var head = P.wrap.querySelector(":scope > div > h1");
    if (head && !head.classList.contains("mfc-hide")) {
      head.classList.add("mfc-hide");
      var row = head.parentElement;
      row.classList.add("mfc-headrow");
      var pad = P.wrap.parentElement;
      if (pad) pad.classList.add("mfc-lifted");
    }
  }
  function decorate(force) {
    var P = page();
    if (!P) { var ix = document.querySelector(".mfc-index"); if (ix) ix.remove(); return; }
    liftTitle(P);
    adoptHeaderSearch(P);
    if (!S.loaded) return;
    // toolbar
    var barKey = [S.filter, S.showHidden, JSON.stringify(groups()), everyone().length, Object.keys(S.doc.people).length, S.doc.saved || 0, favCount()].join("|");
    var bar = P.wrap.querySelector("[data-mfc-bar]");
    if (!bar || force || barKey !== lastBarKey || bar.previousElementSibling !== P.box) {
      var status = bar ? bar.querySelector(".mfc-status").textContent : "";
      if (bar) bar.remove();
      bar = buildBar();
      bar.querySelector(".mfc-status").textContent = status;
      P.box.insertAdjacentElement("afterend", bar);
      lastBarKey = barKey;
    }
    // The home screen is ours, for every view: Mailflare's list stays underneath (hidden), so its own Email button
    // and dialogs keep working.
    P.section.classList.add("mfc-hide");
    decorateRows(P);
    var ours = P.wrap.querySelector("[data-mfc-list]");
    var q = P.input.value.trim();
    var key = S.filter + "|" + q + "|" + barKey + "|" + S.allVersion + "|" + (S.meName || "");
    if (!ours || ours.getAttribute("data-key") !== key || force) {
      var keepScroll = ours ? scrollerOf(ours).scrollTop : null;
      if (ours) ours.remove();
      ours = renderHome(q);
      ours.setAttribute("data-key", key);
      P.section.insertAdjacentElement("afterend", ours);
      if (keepScroll != null) scrollerOf(ours).scrollTop = keepScroll;
    }
    showIndex(ours);
    matchSurface(ours);
  }
  /** Rows sit on Mailflare's content panel: use its colour, so they don't look like a darker box. */
  var lastSurface = "";
  function matchSurface(el) {
    var bg = "";
    for (var n = el.parentElement; n && n !== document.documentElement; n = n.parentElement) {
      var c = getComputedStyle(n).backgroundColor;
      if (c && c !== "rgba(0, 0, 0, 0)" && c !== "transparent") { bg = c; break; }
    }
    if (bg && bg !== lastSurface) { lastSurface = bg; document.documentElement.style.setProperty("--mfc-row", bg); }
  }
  function scrollerOf(el) {
    for (var n = el.parentElement; n && n !== document.body; n = n.parentElement) {
      var o = getComputedStyle(n).overflowY;
      if ((o === "auto" || o === "scroll") && n.scrollHeight > n.clientHeight) return n;
    }
    return document.scrollingElement || document.documentElement;
  }
  function favCount() { var n = 0; for (var e in S.doc.people) if (S.doc.people[e] && S.doc.people[e].favorite) n++; return n; }
  function starButton(email, cls) {
    var on = isFavorite(email);
    return h("button", { type: "button", class: (cls || "mfc-rowbtn") + " mfc-star" + (on ? " on" : ""), "data-mfc": "star", "aria-pressed": on ? "true" : "false",
      "aria-label": on ? "Remove from favorites" : "Add to favorites", title: on ? "Remove from favorites" : "Add to favorites", html: ICON.star,
      onclick: function (e) { e.stopPropagation(); e.preventDefault(); toggleFavorite(email); } });
  }
  function toggleFavorite(email) {
    var on = !isFavorite(email);
    editPerson(email, function (p) { p.favorite = on; });
    toast(on ? "Added to Favorites" : "Removed from Favorites");
  }
  function cardButton(email) {
    return h("button", { type: "button", class: "mfc-rowbtn", "data-mfc": "card", "aria-label": "Contact card", title: "Contact card", html: ICON.card,
      onclick: function (e) { e.stopPropagation(); e.preventDefault(); openCard(email); } });
  }
  function badges(email) {
    var bits = [];
    var from = mergedFrom(email);
    if (from.length) bits.push(h("span", { class: "mfc-tag", title: from.join(", "), text: "+" + from.length }));
    groups().forEach(function (g) { if (inGroup(email, g.id)) bits.push(h("span", { class: "mfc-tag", text: g.name })); });
    if (isHidden(email)) bits.push(h("span", { class: "mfc-tag hidden-tag", text: "Hidden" }));
    return bits;
  }
  function decorateRows(P) {
    if (!P.list) return;
    var rows = Array.prototype.slice.call(P.list.children, 1);
    rows.forEach(function (row) {
      var email = rowEmail(row);
      if (!email || email.indexOf("@") < 0) return;
      if (row.getAttribute("data-mfc-email") !== email) {
        row.setAttribute("data-mfc-email", email);
        var old = row.querySelectorAll("[data-mfc-added]");
        for (var i = 0; i < old.length; i++) old[i].remove();
      }
      if (!row.__mfcClick) {
        row.__mfcClick = true;
        row.addEventListener("click", function (e) {
          if (e.target.closest("button, a, input")) return;
          openCard(row.getAttribute("data-mfc-email"));
        });
      }
      var acts = row.lastElementChild;
      var stateKey = [isFavorite(email), isHidden(email), mergedFrom(email).join(","), JSON.stringify(groups().filter(function (g) { return inGroup(email, g.id); }))].join("|");
      if (row.getAttribute("data-mfc-state") !== stateKey || !acts.querySelector("[data-mfc-added]")) {
        row.setAttribute("data-mfc-state", stateKey);
        var gone = row.querySelectorAll("[data-mfc-added]");
        for (var j = 0; j < gone.length; j++) gone[j].remove();
        var star = starButton(email); star.setAttribute("data-mfc-added", "");
        var card = cardButton(email); card.setAttribute("data-mfc-added", "");
        acts.insertBefore(card, acts.firstChild);
        acts.insertBefore(star, acts.firstChild);
        var nameLine = row.querySelector("p");
        if (nameLine) {
          var holder = h("span", { "data-mfc-added": "", style: "display:inline-flex;gap:6px;align-items:center;flex:none" },
            isFavorite(email) ? h("span", { class: "mfc-rowstar", html: ICON.star.replace('fill="none"', 'fill="currentColor"') }) : null, badges(email));
          if (holder.childNodes.length) nameLine.appendChild(holder);
        }
      }
      var hide = !S.showHidden && (isHidden(email) || !!mergedInto(email));
      row.classList.toggle("mfc-hide", hide);
      row.classList.toggle("mfc-dim", S.showHidden && (isHidden(email) || !!mergedInto(email)));
    });
  }
  // ---------------------------------------------------------------------------------------------
  // The home screen: Your Card, then everyone A–Z with swipe actions and an index down the side
  // ---------------------------------------------------------------------------------------------
  var ACT_W = 78; // width of one swipe action
  function letterOf(name) {
    var ch = String(name || "").trim().charAt(0).toUpperCase();
    try { ch = ch.normalize("NFD").charAt(0); } catch (e) {}
    return /[A-Z]/.test(ch) ? ch : "#";
  }
  /** "Jodi Alexandra" → "Jodi " + bold "Alexandra"; a one-word or company name is bold all through. */
  function nameNode(name) {
    var words = String(name).trim().split(/\s+/);
    var person = words.length > 1 && words.length <= 4 && name.indexOf("@") < 0 && words.every(function (w) { return /^[\p{L}'’.-]+$/u.test(w); });
    if (!person) return h("span", { class: "nm" }, h("b", { text: name }));
    return h("span", { class: "nm" }, words.slice(0, -1).join(" ") + " ", h("b", { text: words[words.length - 1] }));
  }
  function subtitle(c) {
    var p = person(c.email), card = (p && p.card) || {};
    if (card.organization && card.organization !== displayName(c)) return card.organization;
    var g = groups().filter(function (gr) { return inGroup(c.email, gr.id); })[0];
    if (g) return g.name;
    if (FAMILY.indexOf(c.email) >= 0) return "Family";
    var name = displayName(c);
    if (isLocal(c.email)) {
      var phone = card.phones && card.phones[0] && card.phones[0].value;
      return phone && phone !== name ? phone : "";
    }
    return name !== c.email ? c.email : "";
  }
  function inView(c, f) {
    if (f === "all") return !mergedInto(c.email) && (S.showHidden || !isHidden(c.email));
    return inFilter(c, f);
  }
  function renderHome(q) {
    var f = S.filter;
    var people = everyone().filter(function (c) { return inView(c, f) && matches(c, q); })
      .sort(function (a, b) {
        var la = letterOf(displayName(a)), lb = letterOf(displayName(b));
        if (la !== lb) return la === "#" ? 1 : lb === "#" ? -1 : la < lb ? -1 : 1;
        return displayName(a).localeCompare(displayName(b), undefined, { sensitivity: "base" });
      });
    var label = f === "all" ? "Contacts" : f === "favorites" ? "Favorites" : f === "family" ? "Family" : f === "hidden" ? "Hidden" : ((S.doc.groups[f] || {}).name || "Group");
    var root = h("div", { class: "mfc-home", "data-mfc-list": "" });
    if (f === "all" && !q && ME) {
      var me = contactOf(ME);
      root.appendChild(h("button", { type: "button", class: "mfc-me", "data-mfc": "my-card", onclick: function () { openCard(ME); } },
        avatar({ email: ME, displayName: S.meName || me.displayName, hasAvatar: me.hasAvatar }),
        h("span", { class: "who", text: S.meName || me.displayName || ME }),
        h("span", { class: "sub", text: "My Card" })));
    }
    if (!people.length) {
      root.appendChild(h("div", { class: "mfc-empty" },
        h("b", { text: q ? "No matches" + (f === "all" ? "" : " in " + label) : f === "all" ? "No contacts yet" : f === "favorites" ? "No favorites yet" : "No one in " + label + " yet" }),
        q ? null : f === "all" ? "Use Add contact, or ⋯ → Import contacts." : f === "favorites" ? "Swipe right on a contact to make them a favorite." : f === "hidden" ? "Contacts you hide show here." : "Swipe left on a contact and tap the folder to add them to " + label + "."));
      return root;
    }
    var list = h("div", { class: "mfc-rows", role: "list", "aria-label": label });
    var last = null;
    people.forEach(function (c) {
      var L = letterOf(displayName(c));
      if (L !== last) { list.appendChild(h("div", { class: "mfc-sec", "data-letter": L, role: "presentation", text: L })); last = L; }
      list.appendChild(rowFor(c));
    });
    root.appendChild(list);
    root.appendChild(h("div", { class: "mfc-count", text: people.length + (people.length === 1 ? " contact" : " contacts") }));
    return root;
  }
  function rowFor(c) {
    var email = c.email, name = displayName(c), fav = isFavorite(email), hid = isHidden(email);
    function act(cls, label, iconName, fn) {
      return h("button", { type: "button", class: "mfc-act " + cls, "aria-label": label, title: label, "data-act": cls, onclick: function (e) { e.stopPropagation(); closeSwipe(); fn(e); } }, icon(iconName), h("span", { text: label }));
    }
    var sub = subtitle(c);
    var front = h("div", { class: "mfc-front" },
      avatar(c),
      h("div", { class: "txt" }, nameNode(name), sub ? h("span", { class: "sub", text: sub }) : null),
      h("span", { class: "marks" }, fav ? h("span", { class: "mfc-rowstar", html: ICON.star.replace('fill="none"', 'fill="currentColor"') }) : null,
        mergedFrom(email).length ? h("span", { class: "mfc-tag", text: "+" + mergedFrom(email).length }) : null,
        hid ? h("span", { class: "mfc-tag hidden-tag", text: "Hidden" }) : null),
      h("span", { class: "mfc-hov" },
        h("button", { type: "button", class: "mfc-rowbtn mfc-star" + (fav ? " on" : ""), "data-mfc": "star", "aria-label": fav ? "Remove from favorites" : "Add to favorites", title: fav ? "Remove from favorites" : "Add to favorites", html: ICON.star, onclick: function (e) { e.stopPropagation(); toggleFavorite(email); } }),
        h("button", { type: "button", class: "mfc-rowbtn", "data-mfc": "group", "aria-label": "Groups", title: "Groups", html: ICON.folder, onclick: function (e) { e.stopPropagation(); groupMenu(e.currentTarget, email); } }),
        h("button", { type: "button", class: "mfc-rowbtn", "data-mfc": "hide", "aria-label": hid ? "Show in the list" : "Hide", title: hid ? "Show in the list" : "Hide", html: hid ? ICON.eye : ICON.eyeoff, onclick: function (e) { e.stopPropagation(); toggleHidden(email); } }),
        h("button", { type: "button", class: "mfc-rowbtn mfc-del", "data-mfc": "delete", "aria-label": "Delete", title: "Delete", html: ICON.trash, onclick: function (e) { e.stopPropagation(); deleteOne(email); } })));
    return h("div", { class: "mfc-item", role: "listitem", "data-mfc-email": email },
      h("div", { class: "mfc-under left" }, act("fav", fav ? "Unfavorite" : "Favorite", "star", function () { toggleFavorite(email); })),
      h("div", { class: "mfc-under right" },
        act("group", "Group", "folder", function (e) { groupMenu(e.currentTarget, email); }),
        act("hide", hid ? "Show" : "Hide", hid ? "eye" : "eyeoff", function () { toggleHidden(email); }),
        act("del", "Delete", "trash", function () { deleteOne(email); })),
      front);
  }
  /** A no-email contact deleted (or moved into Mailflare): keep a marker so another device's copy doesn't bring it back. */
  function forgetLocal(key) {
    S.doc.people[key] = { hidden: true, deletedAt: now(), updated: now() };
    S.allVersion++;
    saveSoon();
  }
  function toggleHidden(email) {
    var on = !isHidden(email);
    editPerson(email, function (p) { p.hidden = on; });
    toast(on ? "Hidden. ⋯ → Show hidden contacts brings them back." : "Back in the list");
  }
  function groupMenu(anchor, email) {
    var items = groups().map(function (g) {
      var on = inGroup(email, g.id);
      return { icon: on ? "check" : "blank", label: g.name, run: function () {
        editPerson(email, function (p) { p.groups = (p.groups || []).filter(function (x) { return x !== g.id; }); if (!on) p.groups.push(g.id); });
        toast(on ? "Removed from " + g.name : "Added to " + g.name);
      } };
    });
    if (items.length) items.push("-");
    items.push({ icon: "plus", label: "New group…", run: function () {
      var n = (window.prompt("New group name") || "").trim().slice(0, 40); if (!n) return;
      var id = uid(); S.doc.groups[id] = { name: n, updated: now() };
      editPerson(email, function (p) { p.groups = (p.groups || []).concat([id]); });
      toast("Added to " + n);
    } });
    menu(anchor, items);
  }
  function deleteOne(email) {
    var c = contactOf(email), name = displayName(c);
    if (FAMILY.indexOf(email) >= 0) { toast("Family mailboxes can't be deleted from here"); return; }
    if (isLocal(email)) {
      confirmBox("Delete " + name + "?", ["Their card is removed from your contacts for good."], "Delete").then(function (yes) {
        if (!yes) return;
        forgetLocal(email);
        decorate(true);
        toast("Deleted " + name);
      });
      return;
    }
    confirmBox("Delete " + name + "?", [
      name !== email ? name + " (" + email + ") is removed from Mailflare for good, with their card and photo." : email + " is removed from Mailflare for good, with their card and photo.",
      "Your email with them isn't touched."
    ], "Delete").then(function (yes) {
      if (!yes) return;
      if (c.blocked) { toast("This sender is blocked; deleting would unblock them, so it's kept (hidden)."); editPerson(email, function (p) { p.hidden = true; }); return; }
      api("/api/contacts?" + new URLSearchParams({ mailboxId: S.mailbox, address: email }).toString(), { method: "DELETE" }).then(function () {
        if (S.all) S.all = S.all.filter(function (x) { return x.email !== email; });
        S.list = S.list.filter(function (x) { return x.email !== email; });
        delete S.byEmail[email]; delete S.extra[email];
        var p = S.doc.people[email];
        if (p) { p.hidden = true; p.favorite = false; p.groups = []; delete p.card; p.deletedAt = now(); p.updated = now(); saveSoon(); }
        S.allVersion++;
        decorate(true);
        refreshMailflareList(true);
        toast("Deleted " + name);
      }).catch(function (err) { toast(err && err.status === 403 ? "Only the mailbox owner can delete this contact" : "Couldn't delete. Try again."); });
    });
  }

  // swiping a row: left for Group / Hide / Delete, right for Favorite
  var swipe = null, openRow = null, eatClick = 0;
  document.addEventListener("click", function (e) {
    if (eatClick && Date.now() - eatClick < 600) { eatClick = 0; e.preventDefault(); e.stopPropagation(); }
  }, true);
  function closeSwipe(except) {
    if (openRow && openRow !== except) { var f = openRow.querySelector(".mfc-front"); f.style.transition = "transform .2s ease"; f.style.transform = ""; openRow.classList.remove("open-left", "open-right"); openRow = null; }
  }
  document.addEventListener("pointerdown", function (e) {
    var front = e.target.closest && e.target.closest(".mfc-front");
    if (!front) {
      if (openRow && !(e.target.closest && e.target.closest(".mfc-under"))) { closeSwipe(); eatClick = Date.now(); }
      return;
    }
    if (openRow && openRow !== front.parentElement) { closeSwipe(); eatClick = Date.now(); swipe = null; return; }
    if (e.pointerType === "mouse" && e.button !== 0) return;
    var row = front.parentElement;
    closeSwipe(row);
    swipe = { row: row, front: front, x: e.clientX, y: e.clientY, dx: 0, lock: null, base: row === openRow ? (row.classList.contains("open-left") ? -3 * ACT_W : ACT_W) : 0, id: e.pointerId };
  }, true);
  document.addEventListener("pointermove", function (e) {
    if (!swipe || e.pointerId !== swipe.id) return;
    var dx = e.clientX - swipe.x, dy = e.clientY - swipe.y;
    if (!swipe.lock) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      swipe.lock = Math.abs(dx) > Math.abs(dy) * 1.2 ? "x" : "y";
      if (swipe.lock === "x") { swipe.front.style.transition = "none"; try { swipe.front.setPointerCapture(e.pointerId); } catch (err) {} }
    }
    if (swipe.lock !== "x") return;
    e.preventDefault();
    var w = swipe.row.offsetWidth;
    var x = Math.max(-w, Math.min(ACT_W * 2, swipe.base + dx));
    swipe.dx = x;
    swipe.front.style.transform = "translateX(" + x + "px)";
    swipe.row.classList.toggle("going-left", x < 0);
    swipe.row.classList.toggle("going-right", x > 0);
    swipe.row.classList.toggle("full", x < -Math.max(3 * ACT_W + 70, w * 0.62));
  }, { passive: false });
  function endSwipe(e) {
    if (!swipe || (e && e.pointerId !== swipe.id)) return;
    var s = swipe; swipe = null;
    if (s.lock !== "x") return;
    s.row.__swiped = Date.now();
    var w = s.row.offsetWidth, x = s.dx, f = s.front;
    f.style.transition = "transform .22s cubic-bezier(.2,.8,.2,1)";
    var email = s.row.getAttribute("data-mfc-email");
    s.row.classList.remove("full", "going-left", "going-right");
    if (x < -Math.max(3 * ACT_W + 70, w * 0.62)) { f.style.transform = ""; openRow = null; deleteOne(email); return; }
    if (x > ACT_W * 1.4) { f.style.transform = ""; openRow = null; toggleFavorite(email); return; }
    if (x < -ACT_W * 0.8) { f.style.transform = "translateX(" + (-3 * ACT_W) + "px)"; s.row.classList.add("open-left"); openRow = s.row; return; }
    if (x > ACT_W * 0.6) { f.style.transform = "translateX(" + ACT_W + "px)"; s.row.classList.add("open-right"); openRow = s.row; return; }
    f.style.transform = ""; s.row.classList.remove("open-left", "open-right"); if (openRow === s.row) openRow = null;
  }
  document.addEventListener("pointerup", endSwipe, true);
  window.addEventListener("resize", function () { var home = document.querySelector("[data-mfc-list]"); if (home) showIndex(home); });
  document.addEventListener("pointercancel", endSwipe, true);
  document.addEventListener("click", function (e) {
    var front = e.target.closest && e.target.closest(".mfc-front");
    if (!front || e.target.closest("button")) return;
    var row = front.parentElement;
    if (row.__swiped && Date.now() - row.__swiped < 400) return;
    if (openRow) { closeSwipe(); return; }
    openCard(row.getAttribute("data-mfc-email"));
  });

  // the A–Z index down the right side
  var LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ#".split("");
  function showIndex(home) {
    var idx = document.querySelector(".mfc-index");
    var secs = home ? home.querySelectorAll(".mfc-sec") : [];
    if (!home || secs.length < 3) { if (idx) idx.remove(); return; }
    if (!idx) {
      idx = h("nav", { class: "mfc-index", "aria-label": "Jump to letter" }, LETTERS.map(function (L) { return h("button", { type: "button", "data-letter": L, text: L, tabindex: "-1" }); }));
      var jump = function (e) {
        var t = document.elementFromPoint(e.clientX, e.clientY);
        var L = t && t.getAttribute && t.getAttribute("data-letter");
        if (!L) return;
        var list = document.querySelector("[data-mfc-list]");
        var have = Array.prototype.map.call(list.querySelectorAll(".mfc-sec"), function (s) { return s.getAttribute("data-letter"); });
        var i = LETTERS.indexOf(L), target = null;
        for (var k = i; k < LETTERS.length && !target; k++) if (have.indexOf(LETTERS[k]) >= 0) target = LETTERS[k];
        for (var k2 = i; k2 >= 0 && !target; k2--) if (have.indexOf(LETTERS[k2]) >= 0) target = LETTERS[k2];
        var sec = target && list.querySelector('.mfc-sec[data-letter="' + target + '"]');
        if (sec) { var sc = scrollerOf(list); sc.scrollTop += sec.getBoundingClientRect().top - (sc.getBoundingClientRect ? Math.max(0, sc === document.scrollingElement ? 0 : sc.getBoundingClientRect().top) : 0); }
        if (navigator.vibrate && idx.__last !== L) try { navigator.vibrate(4); } catch (err) {}
        idx.__last = L;
      };
      idx.addEventListener("pointerdown", function (e) { e.preventDefault(); idx.setPointerCapture(e.pointerId); idx.__drag = true; jump(e); });
      idx.addEventListener("pointermove", function (e) { if (idx.__drag) jump(e); });
      idx.addEventListener("pointerup", function () { idx.__drag = false; });
      document.body.appendChild(idx);
    }
    var r = home.getBoundingClientRect();
    idx.style.right = Math.max(2, window.innerWidth - r.right) + "px";
    var have = {};
    Array.prototype.forEach.call(secs, function (s) { have[s.getAttribute("data-letter")] = 1; });
    Array.prototype.forEach.call(idx.children, function (b) { b.classList.toggle("dim", !have[b.getAttribute("data-letter")]); });
  }

  // ---------------------------------------------------------------------------------------------
  // menus and sheets
  // ---------------------------------------------------------------------------------------------
  function closeMenus() { document.querySelectorAll(".mfc-menu").forEach(function (m) { m.remove(); }); }
  function menu(anchor, items) {
    closeMenus();
    var r = anchor.getBoundingClientRect();
    var m = h("div", { class: "mfc-menu", role: "menu" }, items.map(function (it) {
      if (it === "-") return h("hr");
      return h("button", { type: "button", role: "menuitem", class: it.danger ? "mfc-danger" : null, "data-mfc-menu": it.label, onclick: function () { closeMenus(); it.run(); } }, icon(it.icon), it.label);
    }));
    document.body.appendChild(m);
    var w = m.offsetWidth;
    m.style.top = Math.min(r.bottom + 6, window.innerHeight - m.offsetHeight - 8) + "px";
    m.style.left = Math.max(8, Math.min(r.right - w, window.innerWidth - w - 8)) + "px";
    setTimeout(function () { document.addEventListener("click", function off(e) { if (!m.contains(e.target)) { closeMenus(); document.removeEventListener("click", off, true); } }, true); }, 0);
    var first = m.querySelector("button"); if (first) first.focus();
  }
  function openMore(e) {
    menu(e.currentTarget, [
      { icon: "up", label: "Import contacts (.vcf)…", run: importVcf },
      { icon: "down", label: "Export contacts (.vcf)", run: exportVcf },
      { icon: "minus", label: "Delete all contacts…", danger: true, run: deleteEverything },
      "-",
      { icon: "eye", label: S.showHidden ? "Don't show hidden contacts" : "Show hidden contacts", run: function () { S.showHidden = !S.showHidden; if (!S.showHidden && S.filter === "hidden") S.filter = "all"; decorate(true); } },
      { icon: "tag", label: "Manage groups…", run: manageGroups },
      "-",
      { icon: "gear", label: "Contacts settings…", run: openSettings }
    ]);
  }
  function sheet(title, opts) {
    opts = opts || {};
    var scrim = h("div", { class: "mfc-scrim", role: "presentation" });
    var body = h("div", { class: "mfc-sb" });
    var action = opts.action ? h("button", { type: "button", class: "mfc-primary", text: opts.action, onclick: function () { opts.onAction && opts.onAction(); } }) : null;
    var sh = h("div", { class: "mfc-sheet" + (opts.wide ? " wide" : ""), role: "dialog", "aria-modal": "true", "aria-label": title },
      h("div", { class: "mfc-sh" },
        h("button", { type: "button", class: "mfc-ibtn", "aria-label": "Close", html: ICON.close, onclick: function () { close(); } }),
        h("h2", { text: title }), action),
      body);
    scrim.appendChild(sh);
    function close() { scrim.remove(); document.removeEventListener("keydown", onKey, true); if (opts.onClose) opts.onClose(); }
    function onKey(e) { if (e.key === "Escape") { e.stopPropagation(); close(); } }
    scrim.addEventListener("mousedown", function (e) { if (e.target === scrim) close(); });
    document.addEventListener("keydown", onKey, true);
    document.body.appendChild(scrim);
    return { body: body, close: close, action: action, title: sh.querySelector("h2") };
  }
  function newGroup() {
    var name = (window.prompt("New group name") || "").trim().slice(0, 40);
    if (!name) return;
    var exists = groups().filter(function (g) { return g.name.toLowerCase() === name.toLowerCase(); })[0];
    if (exists) { setFilter(exists.id); return; }
    var id = uid();
    S.doc.groups[id] = { name: name, updated: now() };
    saveSoon();
    setFilter(id);
    toast("Group “" + name + "” created. Add people from their contact card.");
  }
  function manageGroups() {
    var s = sheet("Groups");
    function draw() {
      s.body.innerHTML = "";
      var list = groups();
      var g = h("div", { class: "mfc-group" }, h("div", { class: "cap", text: "Your groups" }),
        list.length ? list.map(function (gr) {
          var inp = h("input", { value: gr.name, maxlength: "40", "aria-label": "Group name" });
          inp.addEventListener("change", function () { var v = inp.value.trim(); if (!v) { inp.value = gr.name; return; } S.doc.groups[gr.id] = { name: v, updated: now() }; saveSoon(); decorate(true); });
          return h("div", { class: "mfc-field" }, inp, h("button", { type: "button", class: "mfc-x", "aria-label": "Delete group " + gr.name, html: ICON.minus, onclick: function () {
            if (!window.confirm("Delete the group “" + gr.name + "”? The people in it stay in your contacts.")) return;
            S.doc.groups[gr.id] = { name: gr.name, deleted: true, updated: now() };
            if (S.filter === gr.id) S.filter = "all";
            saveSoon(); decorate(true); draw();
          } }));
        }) : h("div", { class: "mfc-field" }, h("span", { class: "mfc-row-text", style: "color:var(--mfc-sub)", text: "No groups yet." })),
        h("button", { type: "button", class: "mfc-add", onclick: function () { s.close(); newGroup(); } }, icon("plus"), "New group"));
      s.body.appendChild(g);
      s.body.appendChild(h("p", { class: "mfc-note", text: "Family is built in: it's everyone with a family mailbox. Groups are saved in your Mailflare Drive." }));
    }
    draw();
  }

  // ---------------------------------------------------------------------------------------------
  // the contact card
  // ---------------------------------------------------------------------------------------------
  var PHONE_TYPES = ["mobile", "home", "work", "main", "other"];
  var ADDR_TYPES = ["home", "work", "other"];
  var EMAIL_TYPES = ["home", "work", "other"];
  function cleanCard(card) {
    var out = {};
    if (card.name && card.name.trim()) out.name = card.name.trim().slice(0, 100);
    ["organization", "title", "note", "birthday"].forEach(function (k) { if (card[k] && String(card[k]).trim()) out[k] = String(card[k]).trim().slice(0, k === "note" ? 4000 : 200); });
    out.emails = (card.emails || []).map(lc).filter(function (e, i, a) { return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) && a.indexOf(e) === i; }).slice(0, 20);
    out.phones = (card.phones || []).filter(function (p) { return p.value && p.value.trim(); }).map(function (p) { return { type: p.type || "mobile", value: p.value.trim().slice(0, 40) }; }).slice(0, 20);
    out.addresses = (card.addresses || []).filter(function (a) { return a.formatted && a.formatted.trim(); }).map(function (a) { return { type: a.type || "home", formatted: a.formatted.trim().slice(0, 300) }; }).slice(0, 10);
    return out;
  }
  function fetchDetails(email) {
    var k = lc(email);
    if (S.detailCache[k]) return Promise.resolve(S.detailCache[k]);
    return api("/api/contacts?" + new URLSearchParams({ mailboxId: S.mailbox, address: k }).toString()).then(function (r) {
      var c = r.contact || {};
      S.detailCache[k] = { contact: c, details: c.details || {} };
      return S.detailCache[k];
    }).catch(function () { return { contact: {}, details: {} }; });
  }
  function openCard(email, isNew) {
    email = lc(email);
    var target = mergedInto(email);
    if (target) email = target;
    var local = !isNew && isLocal(email); // a contact without an email, kept only in Drive
    var c = contactOf(email);
    var s = sheet(isNew ? "New contact" : displayName(c), { action: "Save", wide: false, onAction: function () { save(); } });
    s.body.appendChild(h("div", { class: "mfc-status", style: "text-align:center", text: "Loading…" }));
    var base = isNew || local ? Promise.resolve({ contact: {}, details: {} }) : fetchDetails(email);
    base.then(function (info) {
      var p = person(email) || {};
      var imported = info.details || {};
      var stored = p.card || {};
      // What's saved here wins; otherwise start from what Mailflare imported.
      var card = {
        name: stored.name || c.displayName || (info.contact && info.contact.displayName) || "",
        emails: (stored.emails || (imported.emails || []).filter(function (e) { return lc(e) !== email; })).slice(),
        phones: JSON.parse(JSON.stringify(stored.phones || imported.phones || [])),
        addresses: JSON.parse(JSON.stringify(stored.addresses || imported.addresses || [])),
        organization: stored.organization != null ? stored.organization : imported.organization || "",
        title: stored.title != null ? stored.title : imported.title || "",
        birthday: stored.birthday != null ? stored.birthday : imported.birthday || "",
        note: stored.note != null ? stored.note : imported.note || ""
      };
      var state = { primary: isNew || local ? "" : email, favorite: !!p.favorite, hidden: !!p.hidden, groups: (p.groups || []).slice() };
      draw(card, state);
    });

    function field(labelText, input, extra) { return h("div", { class: "mfc-field" }, h("label", { text: labelText }), input, extra || null); }
    function draw(card, state) {
      s.body.innerHTML = "";
      s.card = card; s.state = state;
      var name = card.name || state.primary || "New contact";
      var heroContact = { email: state.primary || "new", displayName: card.name, hasAvatar: !isNew && !!contactOf(state.primary).hasAvatar };
      var quick = h("div", { class: "mfc-quick" },
        state.primary ? h("button", { type: "button", onclick: function () { composeTo(state.primary, card.name); } }, icon("mail"), "Email") : null,
        card.phones[0] ? h("a", { href: "tel:" + card.phones[0].value.replace(/[^\d+]/g, "") }, icon("phone"), "Call") : null,
        card.phones[0] ? h("a", { href: "sms:" + card.phones[0].value.replace(/[^\d+]/g, "") }, icon("text"), "Message") : null,
        state.primary ? h("button", { type: "button", class: state.favorite ? "on" : "", "aria-pressed": state.favorite ? "true" : "false", onclick: function () { state.favorite = !state.favorite; draw(card, state); } }, icon("star"), state.favorite ? "Favorite" : "Favorite") : null);
      // The photo: tap it (or Add Photo / Edit) to pick one from Drive or this device, or remove it.
      var face = avatar(heroContact);
      if (state.pendingPhoto) { face.textContent = ""; face.appendChild(h("img", { alt: "", src: state.pendingPhoto.url })); }
      var hasPhoto = heroContact.hasAvatar || !!state.pendingPhoto;
      var photoBtn = h("button", { type: "button", class: "mfc-photo", "data-mfc": "photo", "aria-label": hasPhoto ? "Change photo" : "Add photo", onclick: function (e) { photoMenu(e.currentTarget); } },
        face, h("span", { class: "cam", html: ICON.camera }));
      var photoLink = h("button", { type: "button", class: "mfc-photo-link", "data-mfc": "photo-link", text: hasPhoto ? "Edit" : "Add Photo", onclick: function (e) { photoMenu(e.currentTarget); } });
      s.body.appendChild(h("div", { class: "mfc-hero" }, photoBtn, photoLink, quick));

      var nameIn = h("input", { value: card.name, placeholder: "Name", maxlength: "100", autocomplete: "off", "aria-label": "Name" });
      nameIn.addEventListener("input", function () { card.name = nameIn.value; s.title.textContent = nameIn.value || "New contact"; });
      var askEmail = isNew || local;
      var primaryIn = askEmail ? h("input", { type: "email", value: state.primary, placeholder: local ? "Add an email (optional)" : "name@example.com", "aria-label": "Email" }) : null;
      if (primaryIn) primaryIn.addEventListener("input", function () { state.primary = lc(primaryIn.value); });
      s.body.appendChild(h("div", { class: "mfc-group" },
        field("Name", nameIn),
        askEmail ? field("Email", primaryIn) : null,
        field("Company", input(card, "organization", "Company")),
        field("Job title", input(card, "title", "Job title"))));

      // emails
      var eg = h("div", { class: "mfc-group" }, h("div", { class: "cap", text: "Email" }));
      if (!askEmail) eg.appendChild(h("div", { class: "mfc-field" }, h("span", { class: "lbl", text: "main" }), h("span", { class: "ro", text: state.primary })));
      mergedFrom(state.primary).forEach(function (m) {
        eg.appendChild(h("div", { class: "mfc-field" }, h("span", { class: "lbl", text: "merged" }), h("span", { class: "ro", text: m }),
          h("button", { type: "button", class: "mfc-ibtn", title: "Unmerge", "aria-label": "Unmerge " + m, onclick: function () {
            editPerson(m, function (p) { delete p.mergedInto; });
            toast(m + " is its own contact again");
            draw(card, state);
          } }, icon("merge"), "Unmerge")));
      });
      card.emails.forEach(function (e, i) {
        var inp = h("input", { type: "email", value: e, placeholder: "Email", "aria-label": "Email " + (i + 2) });
        inp.addEventListener("input", function () { card.emails[i] = inp.value; });
        eg.appendChild(h("div", { class: "mfc-field" }, h("span", { class: "lbl", text: "other" }), inp, removeBtn(function () { card.emails.splice(i, 1); draw(card, state); })));
      });
      eg.appendChild(h("button", { type: "button", class: "mfc-add", onclick: function () { card.emails.push(""); draw(card, state); focusLast(eg); } }, icon("plus"), "add email"));
      s.body.appendChild(eg);

      // phones
      var pg = h("div", { class: "mfc-group" }, h("div", { class: "cap", text: "Phone" }));
      card.phones.forEach(function (ph, i) {
        var inp = h("input", { type: "tel", value: ph.value, placeholder: "Phone", "aria-label": "Phone " + (i + 1) });
        inp.addEventListener("input", function () { ph.value = inp.value; });
        pg.appendChild(h("div", { class: "mfc-field" }, typeSelect(PHONE_TYPES, ph, "Phone type"), inp,
          ph.value ? h("a", { class: "mfc-go", href: "tel:" + ph.value.replace(/[^\d+]/g, ""), "aria-label": "Call " + ph.value, html: ICON.phone }) : null,
          removeBtn(function () { card.phones.splice(i, 1); draw(card, state); })));
      });
      pg.appendChild(h("button", { type: "button", class: "mfc-add", onclick: function () { card.phones.push({ type: card.phones.length ? "home" : "mobile", value: "" }); draw(card, state); focusLast(pg); } }, icon("plus"), "add phone"));
      s.body.appendChild(pg);

      // addresses
      var ag = h("div", { class: "mfc-group" }, h("div", { class: "cap", text: "Address" }));
      card.addresses.forEach(function (ad, i) {
        var ta = h("textarea", { rows: "3", placeholder: "Street, city, state, ZIP", "aria-label": "Address " + (i + 1) });
        ta.value = ad.formatted || "";
        ta.addEventListener("input", function () { ad.formatted = ta.value; });
        ag.appendChild(h("div", { class: "mfc-field", style: "align-items:flex-start" }, typeSelect(ADDR_TYPES, ad, "Address type"), ta,
          ad.formatted ? h("a", { class: "mfc-go", target: "_blank", rel: "noopener", href: "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(ad.formatted), "aria-label": "Open in Maps", html: ICON.map }) : null,
          removeBtn(function () { card.addresses.splice(i, 1); draw(card, state); })));
      });
      ag.appendChild(h("button", { type: "button", class: "mfc-add", onclick: function () { card.addresses.push({ type: "home", formatted: "" }); draw(card, state); focusLast(ag); } }, icon("plus"), "add address"));
      s.body.appendChild(ag);

      // birthday, notes
      var bd = h("input", { type: "date", value: /^\d{4}-\d{2}-\d{2}$/.test(card.birthday) ? card.birthday : "", "aria-label": "Birthday" });
      bd.addEventListener("input", function () { card.birthday = bd.value; });
      var nt = h("textarea", { rows: "4", placeholder: "Notes", "aria-label": "Notes" });
      nt.value = card.note || "";
      nt.addEventListener("input", function () { card.note = nt.value; });
      s.body.appendChild(h("div", { class: "mfc-group" }, field("Birthday", bd), h("div", { class: "mfc-field", style: "align-items:flex-start" }, h("label", { text: "Notes", style: "padding-top:7px" }), nt)));
      if (/^--\d{2}-\d{2}$/.test(card.birthday)) s.body.appendChild(h("p", { class: "mfc-note", text: "Birthday on file without a year: " + card.birthday.slice(2) + ". Pick a date to replace it." }));

      // groups
      var gg = h("div", { class: "mfc-group" }, h("div", { class: "cap", text: "Groups" }));
      if (FAMILY.length) gg.appendChild(h("div", { class: "mfc-field" }, h("span", { class: "mfc-row-text", text: "Family" }), h("span", { class: "mfc-note", text: FAMILY.indexOf(state.primary) >= 0 ? "family mailbox" : "family mailboxes only" })));
      groups().forEach(function (gr) {
        var on = state.groups.indexOf(gr.id) >= 0;
        gg.appendChild(h("div", { class: "mfc-field" }, h("span", { class: "mfc-row-text", text: gr.name }),
          h("button", { type: "button", class: "mfc-toggle" + (on ? " on" : ""), role: "switch", "aria-checked": on ? "true" : "false", "aria-label": gr.name,
            onclick: function () { state.groups = on ? state.groups.filter(function (x) { return x !== gr.id; }) : state.groups.concat([gr.id]); draw(card, state); } })));
      });
      gg.appendChild(h("button", { type: "button", class: "mfc-add", onclick: function () {
        var n = (window.prompt("New group name") || "").trim().slice(0, 40); if (!n) return;
        var id = uid(); S.doc.groups[id] = { name: n, updated: now() }; state.groups.push(id); saveSoon(); draw(card, state);
      } }, icon("plus"), "new group"));
      s.body.appendChild(gg);

      // visibility
      if (!isNew) {
        s.body.appendChild(h("div", { class: "mfc-group" }, h("div", { class: "mfc-field" }, h("span", { class: "mfc-row-text", text: "Hide from the list" }),
          h("button", { type: "button", class: "mfc-toggle" + (state.hidden ? " on" : ""), role: "switch", "aria-checked": state.hidden ? "true" : "false", "aria-label": "Hide from the list",
            onclick: function () { state.hidden = !state.hidden; draw(card, state); } }))));
        s.body.appendChild(h("p", { class: "mfc-note", text: local
          ? "This contact has no email, so it's saved only in your Mailflare Drive (Contacts folder). Add an email above and it's saved in Mailflare too, so Mail can suggest it."
          : (imported(info0()) ? "Details imported into Mailflare are shown above; your edits are saved in your Mailflare Drive (Contacts folder). " : "Extra details are saved in your Mailflare Drive (Contacts folder). ") + "The name is also saved in Mailflare, so Mail shows it." }));
      }
      s.body.appendChild(h("div", { class: "mfc-status", style: "text-align:center" }));
    }
    function photoMenu(anchor) {
      var st = s.state, cd = s.card;
      var has = !!st.pendingPhoto || (!isNew && !!contactOf(st.primary).hasAvatar);
      function use(blob) {
        return prepareAvatar(blob).then(function (files) {
          if (isNew || !st.primary) {
            // A new contact: show it now, upload once the contact is saved.
            if (st.pendingPhoto) URL.revokeObjectURL(st.pendingPhoto.url);
            st.pendingPhoto = { files: files, url: URL.createObjectURL(files.full) };
            draw(cd, st);
            return;
          }
          toast("Saving photo…");
          return uploadAvatar(st.primary, files).then(function () { draw(cd, st); toast("Photo saved"); });
        }).catch(function (err) { toast((err && err.message) || "Couldn't use that photo"); });
      }
      var items = [
        { icon: "drive", label: "Choose from Drive…", run: function () { pickFromDrive(use); } },
        { icon: "image", label: "Choose from this device…", run: function () { pickFromDevice(use); } }
      ];
      if (has) items.push("-", { icon: "trash", label: "Remove Photo", danger: true, run: function () {
        if (st.pendingPhoto) { URL.revokeObjectURL(st.pendingPhoto.url); st.pendingPhoto = null; draw(cd, st); return; }
        removeAvatar(st.primary).then(function () { draw(cd, st); toast("Photo removed"); }).catch(function () { toast("Couldn't remove the photo"); });
      } });
      menu(anchor, items);
    }
    function info0() { return S.detailCache[email] || {}; }
    function imported(i) { var d = i && i.details; return d && Object.keys(d).some(function (k) { return k !== "emails" && d[k] && (!Array.isArray(d[k]) || d[k].length); }); }
    function input(card, key, ph) {
      var el = h("input", { value: card[key] || "", placeholder: ph, maxlength: "200", "aria-label": ph });
      el.addEventListener("input", function () { card[key] = el.value; });
      return el;
    }
    function typeSelect(types, obj, label) {
      var sel = h("select", { "aria-label": label }, types.map(function (t) { return h("option", { value: t, text: t }); }));
      if (types.indexOf(obj.type) < 0 && obj.type) sel.appendChild(h("option", { value: obj.type, text: obj.type }));
      sel.value = obj.type || types[0];
      sel.addEventListener("change", function () { obj.type = sel.value; });
      return sel;
    }
    function removeBtn(fn) { return h("button", { type: "button", class: "mfc-x", "aria-label": "Remove", html: ICON.minus, onclick: fn }); }
    function focusLast(group) { setTimeout(function () { var all = group.querySelectorAll("input, textarea"); if (all.length) all[all.length - 1].focus(); }, 0); }
    function save() {
      var card = s.card, state = s.state;
      if (!card) return;
      var primary = lc(state.primary);
      if (!EMAIL_RE.test(primary)) {
        if (primary) { toast("Check the email address"); return; }
        if (!isNew && !local) { toast("Add an email address first"); return; }
        // No email: keep the contact in Drive only.
        var kept = cleanCard(card);
        if (!kept.name && !kept.phones.length && !kept.organization && !kept.emails.length) { toast("Add a name or phone number first"); return; }
        if (kept.emails.length) { state.primary = kept.emails[0]; return save(); } // an email was added lower down: use it
        var key = local ? email : newLocalKey();
        editPerson(key, function (p) {
          p.card = kept;
          p.favorite = state.favorite;
          p.hidden = state.hidden;
          p.groups = state.groups.filter(function (g) { return S.doc.groups[g] && !S.doc.groups[g].deleted; });
        });
        S.allVersion++;
        s.close();
        toast((isNew ? "Contact added" : "Contact saved") + (state.pendingPhoto ? ". Add an email to give it a photo." : ""));
        decorate(true);
        return;
      }
      var clean = cleanCard(card);
      clean.emails = clean.emails.filter(function (e) { return e !== primary; });
      s.action.disabled = true;
      var c0 = contactOf(primary);
      var nameNow = clean.name || "";
      var mfName = c0.displayName || "";
      var mf = Promise.resolve();
      if (isNew || c0.missing) {
        mf = api("/api/contacts", { method: "POST", json: { mailboxId: S.mailbox, address: primary, displayName: nameNow || null } });
      } else if (nameNow && nameNow !== mfName) {
        mf = api("/api/contacts", { method: "PATCH", json: { mailboxId: S.mailbox, address: primary, displayName: nameNow } });
      }
      mf.then(function () {
        if (S.byEmail[primary]) S.byEmail[primary].displayName = nameNow || S.byEmail[primary].displayName;
        else S.extra[primary] = { email: primary, displayName: nameNow || null, hasAvatar: false };
        editPerson(primary, function (p) {
          p.card = clean;
          p.favorite = state.favorite;
          p.hidden = state.hidden;
          p.groups = state.groups.filter(function (g) { return S.doc.groups[g] && !S.doc.groups[g].deleted; });
        });
        delete S.detailCache[primary];
        if (local) forgetLocal(email); // it has an email now, so it lives in Mailflare under that address
        var pending = state.pendingPhoto;
        if (pending) uploadAvatar(primary, pending.files).catch(function () { toast("The contact was saved, but its photo wasn't. Try again from the card."); });
        refreshMailflareList();
        s.close();
        toast(isNew ? "Contact added" : "Contact saved");
      }).catch(function (err) {
        s.action.disabled = false;
        toast(err && err.status === 403 ? "Only the mailbox owner can change this contact" : "Couldn't save to Mailflare. Try again.");
      });
    }
  }
  // ---------------------------------------------------------------------------------------------
  // Contact photos: from Drive or this device, saved in Mailflare (so Mail shows them too)
  // ---------------------------------------------------------------------------------------------
  var PHOTO_TYPES = /^image\/(jpeg|png|webp|gif|avif|bmp)$/i;
  var PHOTO_EXT = /\.(jpe?g|png|webp|gif|avif|bmp)$/i;
  /** Mailflare stores a 512 px WebP and a tiny 16 px preview. Crop to a centred square first, like a contact photo. */
  function prepareAvatar(blob) {
    if (blob.size > 25 * 1024 * 1024) return Promise.reject(new Error("That image is too large (25 MB max)"));
    return createImageBitmap(blob).catch(function () { throw new Error("That file isn't a photo this browser can open"); }).then(function (img) {
      var side = Math.min(img.width, img.height), sx = (img.width - side) / 2, sy = (img.height - side) / 2;
      function draw(edge, quality) {
        var cv = document.createElement("canvas");
        cv.width = cv.height = Math.max(1, Math.min(edge, side));
        var cx = cv.getContext("2d");
        cx.imageSmoothingEnabled = true; cx.imageSmoothingQuality = "high";
        cx.drawImage(img, sx, sy, side, side, 0, 0, cv.width, cv.height);
        return new Promise(function (resolve, reject) {
          cv.toBlob(function (b) { if (!b || b.type !== "image/webp") reject(new Error("This browser can't prepare photos. Try Chrome.")); else resolve(b); }, "image/webp", quality);
        });
      }
      return Promise.all([draw(512, 0.85), draw(16, 0.7)]).then(function (r) {
        if (r[0].size <= 1024 * 1024) return r;
        return draw(512, 0.6).then(function (f) { return [f, r[1]]; });
      }).then(function (r) { img.close && img.close(); return { full: r[0], preview: r[1] }; });
    });
  }
  function markPhoto(email, has) {
    var k = lc(email);
    [S.byEmail[k], S.extra[k]].concat((S.all || []).filter(function (c) { return c.email === k; }), S.list.filter(function (c) { return c.email === k; }))
      .forEach(function (c) { if (c) c.hasAvatar = has; });
    if (!S.byEmail[k] && !S.extra[k]) S.extra[k] = { email: k, displayName: null, hasAvatar: has };
    S.avatarVer[k] = now();
    S.allVersion++;
    decorate(true);
  }
  function uploadAvatar(email, files) {
    var form = new FormData();
    form.set("mailboxId", S.mailbox);
    form.set("address", lc(email));
    form.set("file", files.full, "avatar.webp");
    form.set("preview", files.preview, "avatar-preview.webp");
    return fetch("/api/contacts/avatar", { method: "POST", body: form, credentials: "same-origin" }).then(function (res) {
      if (!res.ok) return res.json().catch(function () { return {}; }).then(function (b) { throw new Error(b.error || "Couldn't save the photo"); });
      markPhoto(email, true);
    });
  }
  function removeAvatar(email) {
    return api("/api/contacts/avatar?" + new URLSearchParams({ mailboxId: S.mailbox, address: lc(email) }).toString(), { method: "DELETE" })
      .then(function () { markPhoto(email, false); });
  }
  function pickFromDevice(use) {
    var inp = h("input", { type: "file", accept: "image/*", style: "display:none" });
    inp.addEventListener("change", function () { var f = inp.files && inp.files[0]; inp.remove(); if (f) use(f); });
    document.body.appendChild(inp);
    inp.click();
  }
  /** Every photo in your Drive (all folders, newest first) and the ones shared with you, as a grid to tap. */
  function pickFromDrive(use) {
    var s = sheet("Choose from Drive", { wide: true });
    var search = h("input", { type: "search", class: "mfc-typed", placeholder: "Search photos by name", "aria-label": "Search photos", style: "margin:0" });
    var grid = h("div", { class: "mfc-pgrid", role: "list" });
    s.body.appendChild(search);
    s.body.appendChild(grid);
    grid.appendChild(h("div", { class: "mfc-status", style: "grid-column:1/-1;text-align:center", text: "Loading your photos…" }));
    var photos = [];
    Promise.all([
      api("/api/drive/items?types=photos").then(function (r) { return r.items || []; }).catch(function () { return []; }),
      api("/api/drive/items?view=shared&types=photos").then(function (r) { return r.items || []; }).catch(function () { return []; })
    ]).then(function (lists) {
      var seen = {};
      photos = lists[0].concat(lists[1]).filter(function (it) {
        if (it.kind !== "file" || seen[it.id]) return false;
        seen[it.id] = 1;
        return PHOTO_TYPES.test(it.contentType || "") || PHOTO_EXT.test(it.name || "");
      });
      fill();
    });
    function fill() {
      grid.innerHTML = "";
      var q = search.value.trim().toLowerCase();
      var shown = photos.filter(function (p) { return !q || String(p.name).toLowerCase().indexOf(q) >= 0; });
      if (!shown.length) {
        grid.appendChild(h("div", { class: "mfc-empty", style: "grid-column:1/-1" }, h("b", { text: q ? "No photos match" : "No photos in your Drive yet" }), q ? null : "Upload photos to Drive, or choose one from this device."));
        return;
      }
      shown.slice(0, 300).forEach(function (p) {
        grid.appendChild(h("button", { type: "button", class: "mfc-ptile", role: "listitem", title: p.name, "aria-label": p.name, onclick: function () {
          s.close();
          toast("Getting the photo…");
          fetch("/api/drive/items/" + encodeURIComponent(p.id) + "/content", { credentials: "same-origin" })
            .then(function (r) { if (!r.ok) throw new Error("Couldn't open that photo"); return r.blob(); })
            .then(use)
            .catch(function (err) { toast((err && err.message) || "Couldn't open that photo"); });
        } }, h("img", { alt: "", loading: "lazy", decoding: "async", src: "/api/drive/items/" + encodeURIComponent(p.id) + "/content" })));
      });
    }
    search.addEventListener("input", fill);
  }

  /** Mailflare's own composer: press the row's Email button (searching for the contact if it isn't shown). */
  function composeTo(email, name) {
    var P = page();
    function findBtn() {
      var row = P && P.list && P.list.querySelector('[data-mfc-email="' + CSS.escape(email) + '"]');
      return row && row.querySelector('button[aria-label^="Send email"]');
    }
    document.querySelectorAll(".mfc-scrim").forEach(function (x) { x.remove(); });
    if (S.filter !== "all") setFilter("all");
    var b = findBtn();
    if (b) { b.click(); return; }
    if (P) {
      setNativeValue(P.input, email);
      var tries = 0;
      (function wait() {
        decorate();
        var bb = findBtn();
        if (bb) { bb.click(); return; }
        if (++tries < 30) setTimeout(wait, 150); else window.location.href = "mailto:" + email;
      })();
    } else window.location.href = "mailto:" + email;
  }
  function setNativeValue(input, value) {
    var setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }
  /** Mailflare's list only updates on its own; nudge it by re-running its search. */
  function refreshMailflareList() {
    var P = page();
    if (!P) return;
    var v = P.input.value;
    setNativeValue(P.input, v + " ");
    setTimeout(function () { setNativeValue(P.input, v); }, 300);
    Promise.all([loadList(), loadAll()]).then(function () { decorate(true); });
  }
  /** The whole address book (Mailflare's list stops at 500), for the home screen. */
  function loadAll() {
    return allContacts().then(function (r) {
      S.all = r.list;
      r.list.forEach(function (c) { S.byEmail[c.email] = c; });
      S.allVersion++;
    }).catch(function () {});
  }

  // ---------------------------------------------------------------------------------------------
  // Clean up: automated senders and duplicates
  // ---------------------------------------------------------------------------------------------
  var AUTO_LOCAL = /^(no[-_.]?reply|do[-_.]?not[-_.]?reply|donotreply|notifications?|notify|alerts?|mailer[-_]?daemon|mailer|bounces?|newsletters?|news|info|support|help|hello|team|updates?|marketing|promos?|promotions?|receipts?|billing|invoices?|orders?|shipping|shipment|accounts?|account[-_.]?security|security|system|automated|service|customer[-_.]?service|customercare|care|feedback|digest|reply|admin|postmaster|webmaster|communications?|contact|members?|rewards|deals|offers|store|shop|sales|jobs|careers|calendar|events?|invitations?|verify|verification|confirm|confirmation)([-_.+0-9].*)?$/i;
  var AUTO_DOMAIN = /(^|\.)((e?mail|em|e|news|notice|notices|notifications?|bounce|bounces|marketing|mkt|send|sendgrid|mailchimp|mcsv|sg|reply|messages?|info|alerts?|updates?)\d*)\./i;
  function looksAutomated(c) {
    var at = c.email.indexOf("@");
    if (at < 0) return false;
    var local = c.email.slice(0, at), domain = c.email.slice(at + 1);
    if (FAMILY.indexOf(c.email) >= 0) return false;
    if (AUTO_LOCAL.test(local)) return true;
    if (AUTO_DOMAIN.test(domain)) return true;
    if (/\+[a-z0-9]{12,}$/i.test(local) || /^[a-z0-9]{24,}$/i.test(local)) return true;
    if (/^\[.*\]$/.test((c.displayName || "").trim())) return true;
    return false;
  }
  function normName(n) { return String(n || "").toLowerCase().replace(/["'.,()\[\]]/g, " ").replace(/\s+/g, " ").trim(); }
  function duplicates() {
    var byName = {};
    everyone().forEach(function (c) {
      // Merging needs an address to keep, so contacts without an email stay out of it.
      if (isLocal(c.email) || mergedInto(c.email) || isHidden(c.email)) return;
      var n = normName(displayName(c));
      if (n.length < 3 || n.indexOf("@") >= 0) return;
      (byName[n] = byName[n] || []).push(c);
    });
    var out = [];
    for (var n in byName) if (byName[n].length > 1) out.push(byName[n].sort(function (a, b) { return (b.lastSeenAt || 0) - (a.lastSeenAt || 0); }));
    return out.sort(function (a, b) { return displayName(a[0]).localeCompare(displayName(b[0])); });
  }
  function hiddenEmails() {
    var out = [];
    for (var e in S.doc.people) {
      var p = S.doc.people[e];
      if (!p || !p.hidden || p.mergedInto || p.favorite) continue;
      if (p.deletedAt && !S.byEmail[e]) continue; // already deleted, and Mailflare hasn't added them back
      out.push(e);
    }
    return out;
  }
  // ---------------------------------------------------------------------------------------------
  // Settings: whether people who email you are added to Contacts
  // ---------------------------------------------------------------------------------------------
  // Mailflare adds everyone who emails you (source "inbound"). The choice is kept by the Worker (/mf-settings), which
  // removes each new one as the email arrives; this page also tidies up whatever it missed.
  S.prefs = { autoAddContacts: true, offAt: null };
  function loadPrefs() {
    return fetch("/mf-settings", { credentials: "same-origin" })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) { if (j && j.prefs) S.prefs = j.prefs; })
      .catch(function () {});
  }
  function savePrefs(autoAdd) {
    return fetch("/mf-settings", { method: "PUT", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ autoAddContacts: autoAdd }) })
      .then(function (r) { if (!r.ok) throw new Error("status " + r.status); return r.json(); })
      .then(function (j) { S.prefs = j.prefs; return S.prefs; });
  }
  /** Added by Mailflare because they emailed you, and left as they were: nothing you chose is ever removed. */
  function autoAdded(list, since) {
    return (list || []).filter(function (c) {
      if (c.source !== "inbound" || isLocal(c.email)) return false;
      if (since && Date.parse(c.createdAt || 0) < since) return false;
      if (FAMILY.indexOf(c.email) >= 0 || c.blocked || c.hasAvatar || c.remoteContentAllowed) return false;
      var p = person(c.email);
      if (p && (p.card || p.favorite || p.hidden || p.mergedInto || (p.groups || []).length)) return false;
      if (mergedFrom(c.email).length) return false;
      return true;
    });
  }
  function removeContacts(list) {
    var i = 0, done = 0;
    function worker() {
      if (i >= list.length) return Promise.resolve();
      var e = list[i++].email;
      return api("/api/contacts?" + new URLSearchParams({ mailboxId: S.mailbox, address: e }).toString(), { method: "DELETE" })
        .then(function () { done++; delete S.byEmail[e]; }).catch(function () {}).then(worker);
    }
    return Promise.all([worker(), worker(), worker(), worker()]).then(function () { return done; });
  }
  /** With the setting off, anyone Mailflare added since it was turned off goes. */
  function pruneAutoAdded() {
    if (S.prefs.autoAddContacts !== false || !S.prefs.offAt) return Promise.resolve();
    var gone = autoAdded(S.all && S.all.length ? S.all : S.list, S.prefs.offAt);
    if (!gone.length) return Promise.resolve();
    return removeContacts(gone).then(function (n) {
      if (!n) return;
      toast("Removed " + n + " " + (n === 1 ? "sender" : "senders") + " Mailflare added automatically");
      refreshMailflareList();
    });
  }
  function openSettings() {
    var s = sheet("Contacts settings");
    function draw() {
      s.body.innerHTML = "";
      var on = S.prefs.autoAddContacts !== false;
      s.body.appendChild(h("div", { class: "mfc-group" }, h("div", { class: "mfc-field" },
        h("span", { class: "mfc-row-text", text: "Add people who email you" }),
        h("button", { type: "button", class: "mfc-toggle" + (on ? " on" : ""), role: "switch", "aria-checked": on ? "true" : "false", "aria-label": "Add people who email you",
          "data-mfc": "auto-add", onclick: function () { flip(!on); } }))));
      s.body.appendChild(h("p", { class: "mfc-note", text: on
        ? "Everyone who emails you is added to your contacts, so Mail can suggest them."
        : "People who email you aren't added to your contacts any more. Anyone you email, edit, favorite, group, block or give a photo stays, and so does family." }));
      if (!on) {
        var old = autoAdded(S.all && S.all.length ? S.all : S.list, null);
        if (old.length) {
          s.body.appendChild(h("button", { type: "button", class: "mfc-btn2", "data-mfc": "remove-auto", text: "Remove the " + old.length + " already added that way…",
            onclick: function () {
              confirmBox("Remove " + old.length + " " + (old.length === 1 ? "contact" : "contacts") + "?", [
                "These were added only because they emailed you, and you haven't edited, favorited, grouped or blocked them. Their emails aren't touched."
              ], "Remove").then(function (yes) {
                if (!yes) return;
                toast("Removing…");
                removeContacts(old).then(function (n) { toast("Removed " + n); refreshMailflareList(); draw(); });
              });
            } }));
        }
      }
    }
    function flip(next) {
      savePrefs(next).then(function () {
        toast(next ? "People who email you will be added" : "People who email you won't be added");
        draw();
      }).catch(function () { toast("Couldn't save the setting. Try again."); });
    }
    draw();
  }
  /** A centred "are you sure" popup. Resolves true only on the red button. */
  function confirmBox(title, body, okText, opts) {
    opts = opts || {};
    return new Promise(function (resolve) {
      var scrim = h("div", { class: "mfc-scrim mfc-center", role: "presentation" });
      function done(v) { scrim.remove(); document.removeEventListener("keydown", onKey, true); resolve(v); }
      function onKey(e) { if (e.key === "Escape") { e.stopPropagation(); done(false); } }
      var cancel = h("button", { type: "button", class: "mfc-btn2", "data-mfc": "confirm-cancel", text: opts.cancelText || "Cancel", onclick: function () { done(false); } });
      var ok = h("button", { type: "button", class: "mfc-btn2 " + (opts.blue ? "blue" : "red"), "data-mfc": "confirm-ok", text: okText, onclick: function () { done(true); } });
      // For the biggest deletes: the red button only works once the word is typed.
      var typed = null;
      if (opts.typeToConfirm) {
        ok.disabled = true;
        typed = h("input", { class: "mfc-typed", "data-mfc": "confirm-type", autocomplete: "off", autocapitalize: "characters", spellcheck: "false", placeholder: opts.typeToConfirm, "aria-label": "Type " + opts.typeToConfirm + " to confirm" });
        typed.addEventListener("input", function () { ok.disabled = typed.value.trim().toUpperCase() !== opts.typeToConfirm; });
        typed.addEventListener("keydown", function (e) { if (e.key === "Enter" && !ok.disabled) done(true); });
      }
      scrim.appendChild(h("div", { class: "mfc-confirm", role: "alertdialog", "aria-modal": "true", "aria-label": title },
        h("h3", { text: title }), (Array.isArray(body) ? body : [body]).map(function (t) { return h("p", { text: t }); }),
        opts.extra || null,
        typed ? h("label", { class: "mfc-typed-label" }, "Type ", h("b", { text: opts.typeToConfirm }), " to confirm", typed) : null,
        h("div", { class: "btns" }, cancel, ok)));
      scrim.addEventListener("mousedown", function (e) { if (e.target === scrim) done(false); });
      document.addEventListener("keydown", onKey, true);
      document.body.appendChild(scrim);
      (typed || cancel).focus();
    });
  }
  /**
   * Every contact in Mailflare. Its list stops at 500 with no paging, so search by the start of the domain ("@a",
   * "@b"…), narrowing any search that hits the cap ("@ga", "@gm"…), and put the results together.
   */
  var DOMAIN_CHARS = "abcdefghijklmnopqrstuvwxyz0123456789-".split("");
  function allContacts() {
    var found = {}, capped = false;
    function search(q) {
      return api("/api/contacts?" + new URLSearchParams({ mailboxId: S.mailbox, limit: "500", q: q }).toString()).then(function (r) {
        var rows = r.contacts || [];
        rows.forEach(function (c) { found[lc(c.email)] = { email: lc(c.email), displayName: c.displayName || null, hasAvatar: !!c.hasAvatar, lastSeenAt: c.lastSeenAt || null, blocked: !!c.blocked, source: c.source || null, createdAt: c.createdAt || null, remoteContentAllowed: !!c.remoteContentAllowed }; });
        if (rows.length < 500) return;
        if (q.length >= 12) { capped = true; return; }
        return DOMAIN_CHARS.concat(q.length > 2 ? ["."] : []).reduce(function (p, ch) { return p.then(function () { return search(q + ch); }); }, Promise.resolve());
      });
    }
    return api("/api/contacts?" + new URLSearchParams({ mailboxId: S.mailbox, limit: "500" }).toString()).then(function (r) {
      (r.contacts || []).forEach(function (c) { found[lc(c.email)] = { email: lc(c.email), displayName: c.displayName || null, hasAvatar: !!c.hasAvatar, lastSeenAt: c.lastSeenAt || null, blocked: !!c.blocked, source: c.source || null, createdAt: c.createdAt || null, remoteContentAllowed: !!c.remoteContentAllowed }; });
      if ((r.contacts || []).length < 500) return;
      return DOMAIN_CHARS.reduce(function (p, ch) { return p.then(function () { return search("@" + ch); }); }, Promise.resolve());
    }).then(function () {
      return { list: Object.keys(found).map(function (k) { return found[k]; }), capped: capped };
    });
  }
  /** Every contact in Mailflare, a page at a time (Mailflare lists at most 500 per request). */
  function deleteEverything() {
    var n = S.list.length;
    var backup = h("button", { type: "button", class: "mfc-btn2", "data-mfc": "confirm-backup", style: "margin:2px 0 14px", onclick: function () { exportVcf(true); } }, "Download a backup (.vcf) first");
    confirmBox("Delete all your contacts?", [
      "Every contact in your Mailflare address book" + (ME ? " (" + ME + ")" : "") + " is removed for good" + (n >= 500 ? ", 500+ of them" : n ? ", " + n + " of them" : "") + ": names, photos and imported details. Your favorites, groups and contact cards here are cleared too. This can't be undone.",
      "Only your own address book is affected; each family member's is their own. Your email isn't touched, and blocked senders are kept so they stay blocked. Afterwards you can import a fresh set."
    ], "Delete all", { typeToConfirm: "DELETE", extra: backup }).then(function (yes) {
      if (!yes) return;
      var deleted = 0, skipped = 0, failed = 0, tried = {};
      toast("Deleting all contacts…");
      function round() {
        return api("/api/contacts?" + new URLSearchParams({ mailboxId: S.mailbox, limit: "500" }).toString()).then(function (r) {
          var batch = (r.contacts || []).filter(function (c) { var e = lc(c.email); if (tried[e]) return false; tried[e] = 1; if (c.blocked) { skipped++; return false; } return true; }).map(function (c) { return lc(c.email); });
          if (!batch.length) return;
          var i = 0;
          function worker() {
            if (i >= batch.length) return Promise.resolve();
            var e = batch[i++];
            return api("/api/contacts?" + new URLSearchParams({ mailboxId: S.mailbox, address: e }).toString(), { method: "DELETE" })
              .then(function () { deleted++; if (deleted % 25 === 0) toast("Deleted " + deleted + "…"); })
              .catch(function () { failed++; })
              .then(worker);
          }
          return Promise.all([worker(), worker(), worker(), worker(), worker(), worker()]).then(round);
        });
      }
      return round().then(function () {
        // Start the extras over too, on every device.
        S.doc.resetAt = now();
        S.doc.people = {};
        S.detailCache = {}; S.extra = {};
        saveSoon();
        return loadList();
      }).then(function () {
        refreshMailflareList();
        decorate(true);
        return confirmBox("Deleted " + deleted + " contact" + (deleted === 1 ? "" : "s"), [
          (skipped ? "Kept " + skipped + " blocked sender" + (skipped === 1 ? "" : "s") + " so they stay blocked. " : "") + (failed ? failed + " couldn't be deleted (they may belong to a family member's account). " : "") + "Import a fresh set of contacts now?"
        ], "Import contacts (.vcf)…", { blue: true, cancelText: "Later" });
      }).then(function (imp) { if (imp) importVcf(); }).catch(function (err) {
        toast("Stopped after " + deleted + ": " + ((err && err.message) || "try again"));
        loadList().then(function () { decorate(true); });
      });
    });
  }
  /**
   * Remove contacts from Mailflare for good, after a confirm. Blocked senders are kept (deleting would unblock them).
   * Each one stays marked hidden here, so if they write again and Mailflare adds them back, they stay out of the list.
   */
  function deleteForGood(emails, noun, after) {
    emails = emails.map(lc).filter(function (e, i, a) { return e && a.indexOf(e) === i && FAMILY.indexOf(e) < 0; });
    if (!emails.length) return;
    var n = emails.length, word = noun + (n === 1 ? "" : "s");
    confirmBox("Delete " + n + " " + word + "?", [
      "They'll be removed from Mailflare for good: their names, photos and imported details go, and Mail stops suggesting them. This can't be undone.",
      "Your email isn't touched. Blocked senders are skipped so they stay blocked, and anyone who writes to you again comes back as a new contact, still hidden."
    ], "Delete " + n).then(function (yes) {
      if (!yes) return;
      if (after) after();
      var i = 0, deleted = 0, skipped = 0, failed = 0;
      toast("Deleting " + n + "…");
      function worker() {
        if (i >= emails.length) return Promise.resolve();
        var e = emails[i++];
        if (isLocal(e)) { S.doc.people[e] = { hidden: true, deletedAt: now(), updated: now() }; deleted++; return worker(); }
        var known = S.byEmail[e];
        var check = known ? Promise.resolve(known) : api("/api/contacts?" + new URLSearchParams({ mailboxId: S.mailbox, address: e }).toString()).then(function (r) { return r.contact || {}; }).catch(function () { return {}; });
        return check.then(function (c) {
          if (c.blocked) { skipped++; return; }
          return api("/api/contacts?" + new URLSearchParams({ mailboxId: S.mailbox, address: e }).toString(), { method: "DELETE" }).then(function () {
            deleted++;
            var p = S.doc.people[e] || {};
            p.hidden = true; p.favorite = false; p.groups = []; delete p.card; p.deletedAt = now(); p.updated = now();
            S.doc.people[e] = p;
            if (deleted % 25 === 0) toast("Deleted " + deleted + " of " + n + "…");
          }).catch(function () { failed++; });
        }).then(worker);
      }
      return Promise.all([worker(), worker(), worker(), worker()]).then(function () {
        saveSoon();
        refreshMailflareList();
        toast("Deleted " + deleted + " " + noun + (deleted === 1 ? "" : "s") + (skipped ? ", kept " + skipped + " blocked" : "") + (failed ? ", " + failed + " couldn't be deleted" : ""));
      });
    });
  }
  function openCleanup() {
    var auto = everyone().filter(function (c) { return !isHidden(c.email) && !mergedInto(c.email) && !isFavorite(c.email) && looksAutomated(c); });
    var dupes = duplicates();
    var pickAuto = {}; auto.forEach(function (c) { pickAuto[c.email] = true; });
    var dupePick = dupes.map(function (g) { return { on: true, primary: g[0].email, group: g }; });
    var s = sheet("Clean up", { action: "Apply", wide: true, onAction: apply });
    function draw() {
      s.body.innerHTML = "";
      s.body.appendChild(h("p", { class: "mfc-note", text: "Apply only hides and merges: hidden contacts stay available (⋯ → Show hidden contacts), Mail still suggests them, and merges can be undone from the contact card. Delete removes contacts from Mailflare for good, after you confirm." }));
      var a = h("div", { class: "mfc-group" }, h("div", { class: "cap", text: "Automated senders (" + auto.length + ")" }));
      if (!auto.length) a.appendChild(h("div", { class: "mfc-field" }, h("span", { class: "mfc-row-text", style: "color:var(--mfc-sub)", text: "None found." })));
      else {
        var allOn = auto.every(function (c) { return pickAuto[c.email]; });
        a.appendChild(h("label", { class: "mfc-auto" }, h("input", { type: "checkbox", class: "mfc-check", checked: allOn, onchange: function (e) { auto.forEach(function (c) { pickAuto[c.email] = e.target.checked; }); draw(); } }), h("span", { text: "Hide all " + auto.length }), h("small", { text: "select or clear all" })));
        auto.forEach(function (c) {
          a.appendChild(h("label", { class: "mfc-auto" },
            h("input", { type: "checkbox", class: "mfc-check", checked: !!pickAuto[c.email], onchange: function (e) { pickAuto[c.email] = e.target.checked; } }),
            h("span", null, displayName(c) !== c.email ? displayName(c) + " · " : "", h("small", { text: c.email }))));
        });
        a.appendChild(h("button", { type: "button", class: "mfc-add mfc-danger", "data-mfc": "delete-auto", onclick: function () {
          var picked = auto.filter(function (c) { return pickAuto[c.email]; }).map(function (c) { return c.email; });
          if (!picked.length) { toast("Select some senders first"); return; }
          deleteForGood(picked, "selected automated sender", function () { s.close(); });
        } }, icon("minus"), "Delete selected from Mailflare…"));
      }
      s.body.appendChild(a);
      // Contacts already hidden: delete them from Mailflare altogether.
      var hiddenNow = hiddenEmails();
      var hg = h("div", { class: "mfc-group" }, h("div", { class: "cap", text: "Hidden contacts (" + hiddenNow.length + ")" }));
      if (!hiddenNow.length) hg.appendChild(h("div", { class: "mfc-field" }, h("span", { class: "mfc-row-text", style: "color:var(--mfc-sub)", text: "None hidden." })));
      else hg.appendChild(h("button", { type: "button", class: "mfc-add mfc-danger", "data-mfc": "delete-hidden", onclick: function () {
        deleteForGood(hiddenEmails(), "hidden contact", function () { s.close(); });
      } }, icon("minus"), "Delete all " + hiddenNow.length + " hidden contacts from Mailflare…"));
      s.body.appendChild(hg);
      var d = h("div", { class: "mfc-group" }, h("div", { class: "cap", text: "Duplicates (" + dupes.length + ")" }));
      if (!dupes.length) d.appendChild(h("div", { class: "mfc-field" }, h("span", { class: "mfc-row-text", style: "color:var(--mfc-sub)", text: "None found." })));
      dupePick.forEach(function (dp, gi) {
        var block = h("div", { class: "mfc-dupe" },
          h("div", { class: "who" }, h("input", { type: "checkbox", class: "mfc-check", checked: dp.on, "aria-label": "Merge " + displayName(dp.group[0]), onchange: function (e) { dp.on = e.target.checked; } }),
            "Merge " + displayName(dp.group[0]) + " (" + dp.group.length + ")"),
          h("div", { class: "mfc-note", style: "padding:0", text: "Keep as the main address:" }),
          dp.group.map(function (c) {
            return h("label", null, h("input", { type: "radio", name: "mfc-dupe-" + gi, checked: dp.primary === c.email, onchange: function () { dp.primary = c.email; } }), h("span", { text: c.email }));
          }));
        d.appendChild(block);
      });
      s.body.appendChild(d);
    }
    function apply() {
      var hidden = 0, merged = 0;
      auto.forEach(function (c) { if (pickAuto[c.email]) { editPerson(c.email, function (p) { p.hidden = true; }); hidden++; } });
      dupePick.forEach(function (dp) {
        if (!dp.on) return;
        dp.group.forEach(function (c) { if (c.email !== dp.primary) { editPerson(c.email, function (p) { p.mergedInto = dp.primary; }); merged++; } });
      });
      s.close();
      decorate(true);
      toast(hidden || merged ? [hidden ? "Hid " + hidden + " automated sender" + (hidden === 1 ? "" : "s") : "", merged ? "merged " + merged + " duplicate" + (merged === 1 ? "" : "s") : ""].filter(Boolean).join(", ") : "Nothing changed");
    }
    draw();
  }

  // ---------------------------------------------------------------------------------------------
  // vCard: import through Mailflare's own importer, export from here
  // ---------------------------------------------------------------------------------------------
  function unfold(text) { return String(text).replace(/\r\n/g, "\n").replace(/\r/g, "\n").replace(/\n[ \t]/g, ""); }
  function splitCards(text) {
    var cards = [], m, re = /BEGIN:VCARD[\s\S]*?END:VCARD/gi;
    var t = unfold(text);
    while ((m = re.exec(t))) {
      var lines = m[0].split("\n").filter(function (l) { return !/^(PHOTO|LOGO|SOUND|KEY)[;:]/i.test(l) && !/^item\d+\.(PHOTO|LOGO)[;:]/i.test(l); });
      var card = lines.join("\r\n");
      if (card.length <= 120 * 1024) cards.push(card);
    }
    return cards;
  }
  /**
   * Reads one vCard (2.1, 3.0 or 4.0) into the card shape this file saves: name, emails, phones, addresses, company,
   * job title, birthday, note. Used for cards with no email, which Mailflare's importer can't take.
   */
  function vUnesc(s) { return String(s).replace(/\\n/gi, "\n").replace(/\\([,;:\\])/g, "$1"); }
  function vSplit(s, sep) {
    var out = [], cur = "";
    for (var i = 0; i < s.length; i++) {
      if (s[i] === "\\" && i + 1 < s.length) { cur += s[i] + s[i + 1]; i++; continue; }
      if (s[i] === sep) { out.push(cur); cur = ""; continue; }
      cur += s[i];
    }
    out.push(cur);
    return out;
  }
  function decodeQP(s) {
    s = s.replace(/=\r?\n/g, "");
    var bytes = [];
    for (var i = 0; i < s.length; i++) {
      if (s[i] === "=" && /^[0-9A-F]{2}$/i.test(s.substr(i + 1, 2))) { bytes.push(parseInt(s.substr(i + 1, 2), 16)); i += 2; }
      else bytes.push(s.charCodeAt(i) & 0xFF);
    }
    try { return new TextDecoder("utf-8").decode(new Uint8Array(bytes)); } catch (e) { return s; }
  }
  function parseVcard(text) {
    // vCard 2.1 quoted-printable values continue onto the next line after a trailing "=": join those first.
    var raw = [];
    String(text).split(/\r?\n/).forEach(function (line) {
      var prev = raw.length ? raw[raw.length - 1] : null;
      if (prev != null && /QUOTED-PRINTABLE/i.test(prev.slice(0, prev.indexOf(":") + 1)) && /=$/.test(prev)) raw[raw.length - 1] = prev.slice(0, -1) + line;
      else raw.push(line);
    });
    var card = { name: "", emails: [], phones: [], addresses: [], organization: "", title: "", birthday: "", note: "" };
    var n = null;
    raw.forEach(function (line) {
      var colon = -1, inQuote = false;
      for (var i = 0; i < line.length; i++) { if (line[i] === '"') inQuote = !inQuote; else if (line[i] === ":" && !inQuote) { colon = i; break; } }
      if (colon < 0) return;
      var head = line.slice(0, colon).replace(/^item\d+\./i, ""), value = line.slice(colon + 1);
      var params = head.split(";"), prop = params.shift().toUpperCase();
      var paramText = params.join(";").toUpperCase();
      if (/QUOTED-PRINTABLE/.test(paramText)) value = decodeQP(value);
      var types = [];
      params.forEach(function (p) {
        var kv = p.split("=");
        if (kv.length === 1) types.push(kv[0].toLowerCase());
        else if (kv[0].toUpperCase() === "TYPE") kv[1].replace(/"/g, "").split(",").forEach(function (t) { types.push(t.toLowerCase()); });
      });
      function typeOf(allowed, fallback) {
        for (var k = 0; k < types.length; k++) {
          if (types[k] === "cell") return allowed.indexOf("mobile") >= 0 ? "mobile" : fallback;
          if (allowed.indexOf(types[k]) >= 0) return types[k];
        }
        return fallback;
      }
      if (prop === "FN") card.name = vUnesc(value).trim();
      else if (prop === "N") n = vSplit(value, ";").map(function (x) { return vUnesc(x).trim(); });
      else if (prop === "EMAIL") { var em = lc(vUnesc(value)); if (em) card.emails.push(em); }
      else if (prop === "TEL") { var tel = vUnesc(value).replace(/^tel:/i, "").trim(); if (tel) card.phones.push({ type: typeOf(PHONE_TYPES, "mobile"), value: tel }); }
      else if (prop === "ADR") {
        var a = vSplit(value, ";").map(function (x) { return vUnesc(x).replace(/\n/g, ", ").trim(); });
        // PO box; extended; street; city; region; postal code; country
        var cityLine = [a[3], [a[4], a[5]].filter(Boolean).join(" ")].filter(Boolean).join(", ");
        var formatted = [a[0], a[1], a[2], cityLine, a[6]].filter(Boolean).join("\n");
        if (formatted) card.addresses.push({ type: typeOf(ADDR_TYPES, "home"), formatted: formatted });
      }
      else if (prop === "ORG") card.organization = vSplit(value, ";").map(vUnesc).filter(Boolean).join(", ").trim();
      else if (prop === "TITLE") card.title = vUnesc(value).trim();
      else if (prop === "NOTE") card.note = vUnesc(value).trim();
      else if (prop === "BDAY") {
        var b = value.trim(), m;
        if ((m = /^(\d{4})-?(\d{2})-?(\d{2})/.exec(b))) card.birthday = m[1] + "-" + m[2] + "-" + m[3];
        else if ((m = /^--(\d{2})-?(\d{2})/.exec(b))) card.birthday = "--" + m[1] + "-" + m[2];
      }
    });
    if (!card.name && n) card.name = [n[3], n[1], n[2], n[0], n[4]].filter(Boolean).join(" ").trim();
    return card;
  }
  /** Same person, same phones: used so importing the same file twice doesn't add no-email contacts twice. */
  function localKeyOf(card) {
    var phones = (card.phones || []).map(function (p) { return String(p.value).replace(/\D/g, "").slice(-10); }).filter(Boolean).sort();
    return normName(card.name) + "|" + lc(card.organization) + "|" + phones.join(",");
  }
  function importVcf() {
    var inp = h("input", { type: "file", accept: ".vcf,text/vcard,text/x-vcard", style: "display:none" });
    inp.addEventListener("change", function () {
      var f = inp.files && inp.files[0];
      inp.remove();
      if (!f) return;
      if (f.size > 25 * 1024 * 1024) { toast("That file is too large (25 MB max)"); return; }
      f.text().then(function (text) {
        var cards = splitCards(text);
        if (!cards.length) { toast("No contacts found in that file"); return; }
        // Mailflare's importer only takes contacts with an email. The rest are kept here, in Drive.
        var withEmail = [], noEmail = [];
        cards.forEach(function (c) {
          var parsed = parseVcard(c);
          if (parsed.emails.some(function (e) { return EMAIL_RE.test(e); })) withEmail.push(c);
          else noEmail.push(parsed);
        });
        var totals = { created: 0, updated: 0, unchanged: 0, noEmail: 0, local: 0, localSame: 0 }, done = 0;
        toast("Importing " + cards.length + " contacts…");

        var known = {};
        for (var k in S.doc.people) {
          var pp = S.doc.people[k];
          if (isLocal(k) && pp && pp.card && !pp.deletedAt) known[localKeyOf(pp.card)] = k;
        }
        noEmail.forEach(function (parsed) {
          var clean = cleanCard(parsed);
          clean.emails = [];
          if (!clean.name && !clean.phones.length && !clean.organization && !clean.addresses.length) return; // an empty card
          var sig = localKeyOf(clean);
          if (known[sig]) { totals.localSame++; return; }
          var key = newLocalKey();
          known[sig] = key;
          S.doc.people[key] = { card: clean, updated: now() };
          totals.local++;
        });
        if (totals.local) { S.allVersion++; saveSoon(); decorate(true); }
        done = noEmail.length;

        var batches = [], cur = [], size = 0;
        withEmail.forEach(function (c) {
          if (cur.length >= 100 || size + c.length > 800 * 1024) { batches.push(cur); cur = []; size = 0; }
          cur.push({ vcard: c, hasPhoto: false }); size += c.length + 40;
        });
        if (cur.length) batches.push(cur);
        return batches.reduce(function (p, items) {
          return p.then(function () {
            return api("/api/import/contacts", { method: "POST", json: { mailboxId: S.mailbox, format: "vcard", items: items } }).then(function (r) {
              ["created", "updated", "unchanged", "noEmail"].forEach(function (k) { totals[k] += r[k] || 0; });
              done += items.length;
              toast("Imported " + done + " of " + cards.length + "…");
            });
          });
        }, Promise.resolve()).then(function () {
          S.detailCache = {};
          refreshMailflareList();
          var added = totals.created + totals.local, same = totals.unchanged + totals.localSame;
          toast("Imported: " + added + " new, " + totals.updated + " updated" + (same ? ", " + same + " already here" : "") +
            (totals.local ? " (" + totals.local + " without an email, saved in Drive)" : "") +
            (totals.noEmail ? ". " + totals.noEmail + " couldn't be read" : ""));
        });
      }).catch(function (err) {
        toast(err && err.status === 404 ? "Only the mailbox owner can import contacts" : "Import stopped: " + ((err && err.message) || "try again"));
      });
    });
    document.body.appendChild(inp);
    inp.click();
  }
  function vEsc(s) { return String(s || "").replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/([,;])/g, "\\$1"); }
  function vLine(line) {
    // fold at 75 octets-ish (characters is close enough for the readers that matter)
    var out = [], s = line;
    while (s.length > 75) { out.push(s.slice(0, 75)); s = " " + s.slice(75); }
    out.push(s);
    return out.join("\r\n");
  }
  function toVcard(c, card) {
    var local = isLocal(c.email);
    var name = card.name || c.displayName || "";
    var lines = ["BEGIN:VCARD", "VERSION:3.0", "FN:" + vEsc(name || (local ? displayName(c) : c.email))];
    var parts = name.split(" ");
    lines.push("N:" + vEsc(parts.length > 1 ? parts.slice(-1)[0] : name) + ";" + vEsc(parts.length > 1 ? parts.slice(0, -1).join(" ") : "") + ";;;");
    if (!local) lines.push("EMAIL;TYPE=INTERNET,PREF:" + c.email);
    (card.emails || []).forEach(function (e) { if (lc(e) !== c.email) lines.push("EMAIL;TYPE=INTERNET:" + e); });
    mergedFrom(c.email).forEach(function (e) { if ((card.emails || []).indexOf(e) < 0) lines.push("EMAIL;TYPE=INTERNET:" + e); });
    (card.phones || []).forEach(function (p) { lines.push("TEL;TYPE=" + String(p.type || "voice").toUpperCase().replace(/[^A-Z]/g, "") + ":" + vEsc(p.value)); });
    (card.addresses || []).forEach(function (a) { lines.push("ADR;TYPE=" + String(a.type || "home").toUpperCase().replace(/[^A-Z]/g, "") + ":;;" + vEsc(a.formatted).replace(/\\n/g, ", ") + ";;;;"); });
    if (card.organization) lines.push("ORG:" + vEsc(card.organization));
    if (card.title) lines.push("TITLE:" + vEsc(card.title));
    if (card.birthday) lines.push("BDAY:" + card.birthday);
    if (card.note) lines.push("NOTE:" + vEsc(card.note));
    var cats = groups().filter(function (g) { return inGroup(c.email, g.id); }).map(function (g) { return vEsc(g.name); });
    if (isFavorite(c.email)) cats.push("Favorites");
    if (cats.length) lines.push("CATEGORIES:" + cats.join(","));
    lines.push("END:VCARD");
    return lines.map(vLine).join("\r\n");
  }
  /** Export the whole address book (not just the 500 on screen). A backup also takes hidden contacts. */
  function exportVcf(backup) {
    toast(backup ? "Collecting all contacts for the backup…" : "Collecting contacts…");
    return allContacts().then(function (all) {
      var seen = {};
      var people = all.list.concat(everyone()).filter(function (c) {
        if (seen[c.email] || (c.missing && !isLocal(c.email))) return false;
        seen[c.email] = 1;
        return !mergedInto(c.email) && (backup === true || S.showHidden || !isHidden(c.email));
      });
      return exportPeople(people, backup === true, all.capped);
    }).catch(function (err) { toast("Export stopped: " + ((err && err.message) || "try again")); });
  }
  function exportPeople(people, backup, capped) {
    toast("Preparing " + people.length + " contacts…");
    var i = 0, out = [];
    function worker() {
      if (i >= people.length) return Promise.resolve();
      var c = people[i++];
      var p = person(c.email);
      var ready = p && p.card ? Promise.resolve({ details: {} }) : fetchDetails(c.email);
      return ready.then(function (info) {
        var stored = (p && p.card) || {};
        var d = info.details || {};
        out.push({ name: displayName(c), text: toVcard(c, {
          name: stored.name || c.displayName, emails: stored.emails || (d.emails || []), phones: stored.phones || d.phones || [], addresses: stored.addresses || d.addresses || [],
          organization: stored.organization != null ? stored.organization : d.organization, title: stored.title != null ? stored.title : d.title,
          birthday: stored.birthday != null ? stored.birthday : d.birthday, note: stored.note != null ? stored.note : d.note }) });
      }).then(worker);
    }
    return Promise.all([worker(), worker(), worker(), worker(), worker(), worker()]).then(function () {
      out.sort(function (a, b) { return a.name.localeCompare(b.name); });
      var blob = new Blob([out.map(function (x) { return x.text; }).join("\r\n") + "\r\n"], { type: "text/vcard;charset=utf-8" });
      var a = h("a", { href: URL.createObjectURL(blob), download: (backup ? "Contacts backup " : "Contacts ") + new Date().toISOString().slice(0, 10) + ".vcf", style: "display:none" });
      document.body.appendChild(a); a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
      toast((backup ? "Backed up " : "Exported ") + out.length + " contacts" + (capped ? " (a few very large groups may be incomplete)" : ""));
    });
  }

  // ---------------------------------------------------------------------------------------------
  // start, and keep up with Mailflare redrawing its page
  // ---------------------------------------------------------------------------------------------
  var queued = false;
  function schedule() { if (queued) return; queued = true; requestAnimationFrame(function () { queued = false; decorate(); }); }
  new MutationObserver(function (muts) {
    for (var i = 0; i < muts.length; i++) {
      var t = muts[i].target;
      if (t && t.closest && t.closest("[data-mfc-bar], [data-mfc-list], .mfc-scrim, .mfc-menu, .mfc-toast, [data-mfc-added]")) continue;
      schedule(); return;
    }
  }).observe(document.body, { childList: true, subtree: true });
  document.addEventListener("input", function (e) { var P = page(); if (P && e.target === P.input && S.filter !== "all") decorate(true); }, true);
  // Mailflare's own "Add contact" opens its dialog; offer the full card right after a new contact appears instead? Keep Mailflare's.
  document.addEventListener("keydown", function (e) {
    if (e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
    if (document.querySelector(".mfc-scrim")) return;
    if (e.key === "f" && !e.metaKey && !e.ctrlKey && !e.altKey && page()) { setFilter(S.filter === "favorites" ? "all" : "favorites"); }
  });

  function start() {
    pickMailbox().then(function () {
      if (!S.mailbox) throw new Error("no mailbox");
      return Promise.all([loadList(), loadDoc()]);
    }).then(function () {
      var wanted = [];
      for (var e in S.doc.people) if (S.doc.people[e] && (S.doc.people[e].favorite || (S.doc.people[e].groups || []).length)) wanted.push(e);
      return fetchExtra(wanted.concat(FAMILY));
    }).then(function () {
      S.loaded = true;
      decorate(true);
      setStatus("");
      api("/api/auth/me").then(function (r) { S.meName = (r.user && r.user.name) || ""; decorate(true); }).catch(function () {});
      return Promise.all([loadAll(), loadPrefs()]).then(function () {
        decorate(true);
        if (/[?&]settings=1\b/.test(location.search)) openSettings();
        return pruneAutoAdded();
      });
    }).catch(function (err) {
      console.warn("[contacts] couldn't load the extras:", err && err.message);
      S.loaded = true;
      decorate(true);
      setStatus("Favorites and groups couldn't load. Reload to try again.");
    });
  }
  window.__mfc = { S: S, openCard: openCard, decorate: decorate, looksAutomated: looksAutomated, splitCards: splitCards, toVcard: toVcard, mergeDoc: mergeDoc,
    parseVcard: parseVcard, importVcf: importVcf, autoAdded: autoAdded, everyone: everyone, displayName: displayName, subtitle: subtitle, duplicates: duplicates };
  start();
})();
