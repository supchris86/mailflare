// The header pieces every Worker app shares, so Messages, Packages, Clock and Tasks & Notes look and work the same as
// Mailflare's own header: the search box, the apps menu (a grid of Post's picture icons, as in Mailflare's menu) and
// the account menu (photo, name, Settings, Sign out).
//
// The browser code is the function below; pages get it inlined (their CSP allows inline scripts only):
//   - Messages and Packages: messages.js / packages.js put MF_CHROME_SCRIPT where the page has <!--MF_CHROME-->.
//   - Clock and Tasks & Notes: tools/build-tasks-notes.mjs does the same when it embeds them into WORKER.js.
// Pages then use window.MFChrome: search({ placeholder, value, onInput }), apps(current), account(),
// appsPanel(current) (just the grid, for pages that draw their own button) and mount(header, { ... }).

function mfChrome() {
  if (window.MFChrome) return;
  var NS = "http://www.w3.org/2000/svg";
  function el(tag, attrs, kids) {
    var e = document.createElement(tag);
    for (var k in attrs || {}) {
      var v = attrs[k];
      if (v == null || v === false) continue;
      if (k === "text") e.textContent = v;
      else if (k === "class") e.className = v;
      else if (k.slice(0, 2) === "on") e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, v === true ? "" : v);
    }
    (kids || []).forEach(function (c) { if (c != null) e.appendChild(typeof c === "string" ? document.createTextNode(c) : c); });
    return e;
  }
  function icon(d, size) {
    var s = document.createElementNS(NS, "svg");
    s.setAttribute("viewBox", "0 0 24 24"); s.setAttribute("width", size || 20); s.setAttribute("height", size || 20); s.setAttribute("aria-hidden", "true");
    var p = document.createElementNS(NS, "path"); p.setAttribute("fill", "currentColor"); p.setAttribute("d", d); s.appendChild(p);
    return s;
  }
  var GRID = "M6 8a2 2 0 1 0 0-4 2 2 0 0 0 0 4zm6 0a2 2 0 1 0 0-4 2 2 0 0 0 0 4zm6 0a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM6 14a2 2 0 1 0 0-4 2 2 0 0 0 0 4zm6 0a2 2 0 1 0 0-4 2 2 0 0 0 0 4zm6 0a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM6 20a2 2 0 1 0 0-4 2 2 0 0 0 0 4zm6 0a2 2 0 1 0 0-4 2 2 0 0 0 0 4zm6 0a2 2 0 1 0 0-4 2 2 0 0 0 0 4z";
  var SEARCH = "M15.5 14h-.79l-.28-.27a6.5 6.5 0 1 0-.7.7l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z";
  var CLOSE = "M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z";

  var css = [
    ".mfc { --mfc-bg: #fff; --mfc-fg: #202124; --mfc-sub: #5f6368; --mfc-line: #dadce0; --mfc-hover: #f1f3f4; --mfc-field: #e9eef6; --mfc-sheet: #f8fafd; }",
    "@media (prefers-color-scheme: dark) { .mfc { --mfc-bg: #28292c; --mfc-fg: #e8eaed; --mfc-sub: #9aa0a6; --mfc-line: #3c4043; --mfc-hover: #34353a; --mfc-field: #303134; --mfc-sheet: #1f2023; } }",
    ".mfc [hidden], .mfc[hidden] { display: none !important; }",
    ".mfc-rel { position: relative; display: inline-flex; }",
    ".mfc-round { width: 40px; height: 40px; border: 0; border-radius: 999px; background: transparent; color: var(--mfc-sub); display: inline-flex; align-items: center; justify-content: center; cursor: pointer; padding: 0; }",
    ".mfc-round:hover, .mfc-round[aria-expanded=true] { background: var(--mfc-hover); color: var(--mfc-fg); }",
    ".mfc-avatar-btn { border: 0; background: transparent; border-radius: 999px; padding: 4px; display: inline-flex; cursor: pointer; }",
    ".mfc-avatar-btn:hover, .mfc-avatar-btn[aria-expanded=true] { background: var(--mfc-hover); }",
    ".mfc-avatar { width: 32px; height: 32px; border-radius: 999px; display: inline-flex; align-items: center; justify-content: center; overflow: hidden; font: 600 14px/1 system-ui, sans-serif; color: #202124; flex: none; }",
    ".mfc-avatar.lg { width: 56px; height: 56px; font-size: 20px; }",
    ".mfc-avatar img { width: 100%; height: 100%; object-fit: cover; display: block; }",
    ".mfc-pop { position: absolute; right: 0; top: calc(100% + 8px); z-index: 1000; color: var(--mfc-fg); animation: mfc-in .14s ease-out both; transform-origin: top right; font-family: inherit; }",
    "@keyframes mfc-in { from { opacity: 0; transform: scale(.96) translateY(-4px); } to { opacity: 1; transform: none; } }",
    ".mfc-apps { width: 320px; max-width: calc(100vw - 24px); max-height: calc(100vh - 90px); overflow-y: auto; background: var(--mfc-bg); border: 1px solid var(--mfc-line); border-radius: 22px; padding: 10px; box-shadow: 0 24px 48px -12px rgba(0,0,0,.35); }",
    ".mfc-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 4px; }",
    ".mfc-grid a { display: flex; flex-direction: column; align-items: center; gap: 8px; padding: 14px 4px 16px; border-radius: 14px; text-decoration: none; color: var(--mfc-fg); font-size: 13px; font-weight: 500; line-height: 1.2; text-align: center; }",
    ".mfc-grid a:hover, .mfc-grid a.on { background: var(--mfc-hover); }",
    ".mfc-grid img { width: 44px; height: 44px; object-fit: contain; transition: transform .15s ease-out; }",
    ".mfc-grid a:hover img { transform: scale(1.08); }",
    ".mfc-acct { width: 340px; max-width: calc(100vw - 16px); background: var(--mfc-sheet); border: 1px solid var(--mfc-line); border-radius: 26px; padding: 10px; box-shadow: 0 24px 48px -12px rgba(0,0,0,.35); }",
    ".mfc-card { background: var(--mfc-bg); border-radius: 20px; padding: 14px; display: flex; align-items: center; gap: 14px; text-decoration: none; color: var(--mfc-fg); }",
    ".mfc-card > div { min-width: 0; }",
    ".mfc-card div b { display: block; font-size: 16px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }",
    ".mfc-card div span { display: block; font-size: 13px; color: var(--mfc-sub); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }",
    ".mfc-list { margin-top: 8px; background: var(--mfc-bg); border-radius: 18px; overflow: hidden; }",
    ".mfc-list a, .mfc-list button { display: block; width: 100%; text-align: left; border: 0; background: transparent; padding: 14px 18px; color: var(--mfc-fg); text-decoration: none; font: 500 14px/1.3 inherit; font-family: inherit; cursor: pointer; }",
    ".mfc-list > * + * { border-top: 1px solid var(--mfc-line); }",
    ".mfc-list a:hover, .mfc-list button:hover { background: var(--mfc-hover); }",
    ".mfc-search { flex: 1 1 auto; max-width: 720px; min-width: 0; height: 48px; display: flex; align-items: center; gap: 10px; padding: 0 8px 0 16px; border-radius: 999px; background: var(--mfc-field); color: var(--mfc-sub); }",
    ".mfc-search:focus-within { background: var(--mfc-bg); box-shadow: 0 1px 3px rgba(0,0,0,.25); }",
    ".mfc-search input { flex: 1; min-width: 0; border: 0; outline: 0; background: transparent; color: var(--mfc-fg); font: 400 16px/1 inherit; font-family: inherit; }",
    ".mfc-search input::-webkit-search-cancel-button { display: none; }",
    ".mfc-search .mfc-clear { width: 32px; height: 32px; }",
    ".mfc-spacer { flex: 1 1 0; }",
    // Phones: the search box takes a row of its own under the header's buttons.
    "@media (max-width: 640px) { .mfc-search { height: 44px; order: 50; flex: 1 0 100% !important; max-width: none; margin: 4px 0 0 !important; } .mfc-hide-sm { display: none !important; } }",
  ].join("\n");
  var style = el("style", { id: "mfc-style" }); style.textContent = css;
  (document.head || document.documentElement).appendChild(style);

  // ---------- who's signed in ----------
  var COLORS = ["#FFCDD2", "#F8BBD0", "#E1BEE7", "#C5CAE9", "#BBDEFB", "#B2DFDB", "#C8E6C9", "#FFE0B2", "#D7CCC8", "#CFD8DC"];
  function color(id) { var h = 0; id = String(id || "").trim().toLowerCase(); for (var i = 0; i < id.length; i++) h = (Math.imul(h, 31) + id.charCodeAt(i)) | 0; return COLORS[(h >>> 0) % COLORS.length]; }
  var me = { name: "", email: "", role: "" }, photo = "";
  try { photo = localStorage.getItem("mf-me-photo") || ""; } catch (e) {}
  var faces = [];
  function face(large) {
    var a = el("span", { class: "mfc-avatar" + (large ? " lg" : "") });
    paintFace(a);
    if (!large) faces.push(a);
    return a;
  }
  function paintFace(a) {
    a.style.background = color(me.email || me.name);
    a.replaceChildren();
    if (photo) a.appendChild(el("img", { src: photo, alt: "" }));
    else a.textContent = ((me.name || me.email || "").trim().charAt(0) || "M").toUpperCase();
  }
  function repaint() { faces = faces.filter(function (f) { return f.isConnected; }); faces.forEach(paintFace); }
  var get = function (u) { return fetch(u, { credentials: "same-origin", headers: { Accept: "application/json" } }).then(function (r) { return r.ok ? r.json() : null; }); };
  get("/api/auth/me").then(function (b) {
    if (!b || !b.user) return;
    me = { name: b.user.name || "", email: b.user.email || "", role: b.user.role || "" };
    repaint();
    return get("/api/mailboxes?view=selection").then(function (mb) {
      var list = (mb && mb.mailboxes) || [];
      var ids = list.filter(function (m) { return m.isPrimary; }).concat(list).map(function (m) { return m.id; }).filter(function (id, i, a) { return id && a.indexOf(id) === i; });
      (function next(i) {
        if (i >= ids.length || !me.email) return;
        fetch("/api/contacts/avatar?" + new URLSearchParams({ mailboxId: ids[i], address: me.email }).toString(), { credentials: "same-origin", cache: "no-cache" })
          .then(function (r) { return r.ok ? r.blob() : null; })
          .then(function (blob) {
            if (!blob || !/^image\//.test(blob.type) || !blob.size) return next(i + 1);
            var fr = new FileReader();
            fr.onload = function () { photo = String(fr.result || ""); try { localStorage.setItem("mf-me-photo", photo); } catch (e) {} repaint(); };
            fr.readAsDataURL(blob);
          }).catch(function () {});
      })(0);
    });
  }).catch(function () {});

  // ---------- the apps (Mailflare's /api/apps, drawn as Mailflare's patched menu draws them) ----------
  // Post's picture icons and names (vps/patches/web/post-app-icons.tsx; Mailflare serves the pictures at /post-icons/).
  var POST = [
    [/book/, "booking", "Bookings"], [/task|note/, "notes", null], [/package|parcel/, "packages", null], [/messages|sms/, "messages", null],
    [/clock|alarm/, "clock", null], [/calendar/, "calendar", "Calendar"], [/contact|people/, "contacts", "Contacts"],
    [/drive|files/, "drive", "Drive"], [/call|meet|video/, "calls", "Calls"], [/setting/, "settings", "Settings"], [/mail|inbox/, "mail", "Email"],
  ];
  function post(a) {
    var s = (String(a.href || "") + " " + String(a.labelKey || a.name || "")).toLowerCase();
    for (var i = 0; i < POST.length; i++) if (POST[i][0].test(s)) return POST[i];
    return a.href === "/" ? POST[POST.length - 1] : null;
  }
  function label(a) {
    var p = post(a);
    if (p && p[2]) return p[2];
    var k = String(a.labelKey || a.name || "");
    return /^[a-z]+\.[A-Za-z.]+$/.test(k) ? k.split(".").pop().replace(/^./, function (c) { return c.toUpperCase(); }) : k;
  }
  function picture(a) {
    var p = post(a);
    if (p && p[1] === "messages") return "/messages/icon-192.png";
    return p ? "/post-icons/" + p[1] + ".png" : a.icon;
  }
  var FALLBACK = [
    { href: "/inbox", labelKey: "Email" }, { href: "/calendar", labelKey: "Calendar" }, { href: "/drive", labelKey: "Drive" },
    { href: "/contacts", labelKey: "Contacts" }, { href: "/messages", labelKey: "Messages" }, { href: "/tasks-notes", labelKey: "Tasks & Notes" },
    { href: "/clock", labelKey: "Clock" }, { href: "/packages", labelKey: "Packages" },
  ];
  var apps = null, loading = null;
  try { var cached = JSON.parse(sessionStorage.getItem("mfc-apps") || "null"); if (Array.isArray(cached) && cached.length) apps = cached; } catch (e) {}
  function loadApps() {
    if (!loading) loading = get("/api/apps").then(function (b) {
      var list = ((b && b.apps) || []).filter(function (a) { return a && a.menu && a.href; });
      if (list.length) { apps = list; try { sessionStorage.setItem("mfc-apps", JSON.stringify(list)); } catch (e) {} }
      document.querySelectorAll(".mfc-apps[data-current]").forEach(function (p) { fillGrid(p, p.getAttribute("data-current")); });
    }).catch(function () {});
    return loading;
  }
  function fillGrid(panel, current) {
    var here = current || location.pathname;
    panel.replaceChildren(el("div", { class: "mfc-grid" }, (apps || FALLBACK).map(function (a) {
      var on = a.href === here || (a.href !== "/" && here.indexOf(a.href + "/") === 0);
      return el("a", { href: a.href, class: on ? "on" : null, "aria-current": on ? "page" : null }, [el("img", { src: picture(a), alt: "" }), label(a)]);
    })));
  }
  /** Just the apps grid (for pages that draw their own button): a popup positioned under its button. */
  function appsPanel(current) {
    var p = el("div", { class: "mfc mfc-pop mfc-apps", role: "menu", "data-current": current || location.pathname, onclick: function (e) { e.stopPropagation(); } });
    fillGrid(p, current);
    loadApps();
    return p;
  }

  // ---------- popups: one open at a time, closed by a click elsewhere or Escape ----------
  var openPop = null;
  function closeAll() {
    if (!openPop) return;
    openPop.pop.remove(); openPop.btn.setAttribute("aria-expanded", "false"); openPop = null;
  }
  document.addEventListener("click", closeAll);
  document.addEventListener("keydown", function (e) { if (e.key === "Escape") closeAll(); });
  function toggle(wrap, btn, make) {
    return function (e) {
      e.stopPropagation();
      var was = openPop && openPop.btn === btn;
      closeAll();
      if (was) return;
      var pop = make();
      pop.addEventListener("click", function (ev) { ev.stopPropagation(); });
      wrap.appendChild(pop); btn.setAttribute("aria-expanded", "true");
      openPop = { pop: pop, btn: btn };
    };
  }

  /** The apps button with its grid. */
  function appsButton(current) {
    var wrap = el("div", { class: "mfc mfc-rel" });
    var btn = el("button", { type: "button", class: "mfc-round", title: "Apps", "aria-label": "Open apps menu", "aria-expanded": "false", "aria-haspopup": "menu" }, [icon(GRID, 22)]);
    btn.addEventListener("click", toggle(wrap, btn, function () { return appsPanel(current); }));
    wrap.appendChild(btn);
    loadApps();
    return wrap;
  }

  function signOut() {
    fetch("/api/auth/logout", { method: "POST", credentials: "same-origin" }).then(function (r) { return r.json().catch(function () { return null; }); })
      .then(function (b) { location.href = b && b.token ? "/inbox" : "/login"; }).catch(function () { location.href = "/login"; });
  }
  /** The photo button with Mailflare's account menu. */
  function accountButton() {
    var wrap = el("div", { class: "mfc mfc-rel" });
    var btn = el("button", { type: "button", class: "mfc-avatar-btn", title: "Account", "aria-label": "Open account menu", "aria-expanded": "false", "aria-haspopup": "menu" }, [face(false)]);
    btn.addEventListener("click", toggle(wrap, btn, function () {
      return el("div", { class: "mfc mfc-pop mfc-acct", role: "menu" }, [
        el("a", { class: "mfc-card", href: "/inbox" }, [face(true), el("div", null, [el("b", { text: me.name || "My account" }), el("span", { text: me.email })])]),
        el("div", { class: "mfc-list" }, [
          el("a", { href: "/login?add=1", text: "Add another account" }),
          el("a", { href: "/settings/account", text: "Settings" }),
          me.role === "admin" ? el("a", { href: "/admin", text: "Admin" }) : null,
          el("button", { type: "button", text: "Sign out", onclick: signOut }),
        ]),
      ]);
    }));
    wrap.appendChild(btn);
    return wrap;
  }

  /** Mailflare's search box. onInput(value) on every change; Escape clears it. */
  function search(opts) {
    opts = opts || {};
    var input = el("input", { type: "search", placeholder: opts.placeholder || "Search", "aria-label": opts.placeholder || "Search", autocomplete: "off", enterkeyhint: "search", id: opts.id || null });
    if (opts.value) input.value = opts.value;
    var clear = el("button", { type: "button", class: "mfc-round mfc-clear", title: "Clear search", "aria-label": "Clear search", hidden: !opts.value }, [icon(CLOSE, 18)]);
    var fire = function () { clear.hidden = !input.value; if (opts.onInput) opts.onInput(input.value); };
    input.addEventListener("input", fire);
    input.addEventListener("keydown", function (e) { if (e.key === "Escape" && input.value) { e.stopPropagation(); input.value = ""; fire(); } });
    clear.addEventListener("mousedown", function (e) { e.preventDefault(); });
    clear.addEventListener("click", function () { input.value = ""; fire(); input.focus(); });
    document.addEventListener("keydown", function (e) {
      if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey) return;
      var t = e.target; if (t && (t.isContentEditable || /^(input|textarea|select)$/i.test(t.tagName))) return;
      if (!input.isConnected) return;
      e.preventDefault(); input.focus();
    });
    return el("form", { class: "mfc mfc-search", role: "search", onsubmit: function (e) { e.preventDefault(); } }, [icon(SEARCH, 22), input, clear]);
  }

  window.MFChrome = { search: search, apps: appsButton, account: accountButton, appsPanel: appsPanel, close: closeAll };
}

export const MF_CHROME_SCRIPT = "<script>(" + mfChrome.toString() + ")();</script>";
