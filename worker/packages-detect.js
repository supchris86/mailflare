// Package Tracking: finding packages in email. Pure functions (no Worker APIs), so they can be tested with plain Node:
//   node worker/packages-detect.test.mjs
// readEmail() turns a raw RFC 822 message into { from, subject, date, text }; detect() finds the shipments in it:
// the carrier and tracking number (or, for Amazon's own deliveries, the order number), the status the email
// announces, the expected delivery day, and a name for the package.

const CARRIERS = {
  ups: { name: "UPS", url: (n) => "https://www.ups.com/track?tracknum=" + encodeURIComponent(n) },
  usps: { name: "USPS", url: (n) => "https://tools.usps.com/go/TrackConfirmAction?tLabels=" + encodeURIComponent(n) },
  fedex: { name: "FedEx", url: (n) => "https://www.fedex.com/fedextrack/?trknbr=" + encodeURIComponent(n) },
  dhl: { name: "DHL", url: (n) => "https://www.dhl.com/us-en/home/tracking/tracking-express.html?tracking-id=" + encodeURIComponent(n) },
  amazon: { name: "Amazon", url: (n) => (/^TBA/i.test(n) ? "https://track.amazon.com/tracking/" + encodeURIComponent(n) : "https://www.amazon.com/gp/your-account/order-details?orderID=" + encodeURIComponent(n)) },
  ontrac: { name: "OnTrac", url: (n) => "https://www.ontrac.com/tracking/?number=" + encodeURIComponent(n) },
  lasership: { name: "LaserShip", url: (n) => "https://www.ontrac.com/tracking/?number=" + encodeURIComponent(n) },
  // Any other carrier, added by hand (Porch, for example) and followed through 17TRACK, which works out who it is.
  other: { name: "Carrier", url: (n) => "https://t.17track.net/en#nums=" + encodeURIComponent(n) },
};
export const carrierName = (c) => (CARRIERS[c] ? CARRIERS[c].name : c);
export const trackingUrl = (c, n) => (CARRIERS[c] ? CARRIERS[c].url(n) : "");

/** Status, in the order a package moves through them (a later email never moves a package backwards, except exception). */
export const STATUSES = ["ordered", "in_transit", "out_for_delivery", "delivered"];
export const STATUS_TEXT = { ordered: "Ordered", in_transit: "On the way", out_for_delivery: "Out for delivery", delivered: "Delivered", exception: "Delayed" };

// ── Reading a raw email ──

function decodeQP(s) {
  return s.replace(/=\r?\n/g, "").replace(/=([0-9A-F]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
}
function bytesToText(bin, charset) {
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0) & 255);
  try { return new TextDecoder(/utf-?8/i.test(charset || "utf-8") ? "utf-8" : charset || "utf-8", { fatal: false }).decode(bytes); }
  catch { return new TextDecoder("utf-8").decode(bytes); }
}
function decodeWords(s) {
  // RFC 2047 encoded words in headers.
  return String(s || "").replace(/=\?([^?]+)\?([BbQq])\?([^?]*)\?=/g, (_, cs, e, t) => {
    try {
      const bin = e.toUpperCase() === "B" ? atob(t) : decodeQP(t.replace(/_/g, " "));
      return bytesToText(bin, cs);
    } catch { return t; }
  }).replace(/\?=\s+=\?/g, "?==?");
}
function splitHeaders(part) {
  const i = part.search(/\r?\n\r?\n/);
  const head = i < 0 ? part : part.slice(0, i);
  const body = i < 0 ? "" : part.slice(i).replace(/^\r?\n\r?\n/, "");
  const headers = {};
  for (const line of head.replace(/\r?\n[ \t]+/g, " ").split(/\r?\n/)) {
    const c = line.indexOf(":");
    if (c > 0) headers[line.slice(0, c).trim().toLowerCase()] = line.slice(c + 1).trim();
  }
  return { headers, body };
}
function param(value, name) {
  const m = new RegExp(name + '\\s*=\\s*"?([^";]+)"?', "i").exec(value || "");
  return m ? m[1] : "";
}
export function htmlToText(html) {
  return html
    .replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<a\s[^>]*href\s*=\s*"([^"]+)"[^>]*>/gi, " $1 ")
    .replace(/<(br|\/p|\/div|\/tr|\/li|\/h\d)[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n");
}
function walk(part, out, depth = 0) {
  if (depth > 6) return;
  const { headers, body } = splitHeaders(part);
  const type = (headers["content-type"] || "text/plain").toLowerCase();
  if (type.startsWith("multipart/")) {
    const b = param(headers["content-type"], "boundary");
    if (!b) return;
    for (const sub of body.split("--" + b).slice(1)) {
      if (sub.startsWith("--")) break;
      walk(sub.replace(/^\r?\n/, ""), out, depth + 1);
    }
    return;
  }
  if (!type.startsWith("text/")) return;
  const cte = (headers["content-transfer-encoding"] || "").toLowerCase();
  let bin = body;
  try { bin = cte === "base64" ? atob(body.replace(/\s+/g, "")) : cte === "quoted-printable" ? decodeQP(body) : body; } catch {}
  const textBody = cte === "base64" || cte === "quoted-printable" ? bytesToText(bin, param(headers["content-type"], "charset")) : bin;
  if (type.startsWith("text/html")) out.html.push(textBody); else out.plain.push(textBody);
}

/** A raw message (string or bytes) as { from, fromName, subject, date, text }. */
export function readEmail(raw) {
  const s = typeof raw === "string" ? raw : Array.from(new Uint8Array(raw), (b) => String.fromCharCode(b)).join("");
  const { headers } = splitHeaders(s);
  const out = { plain: [], html: [] };
  walk(s, out);
  const from = decodeWords(headers.from || "");
  const text = (out.plain.length ? out.plain.join("\n") : "") + "\n" + out.html.map(htmlToText).join("\n");
  return {
    from,
    fromName: (from.match(/^\s*"?([^"<]+?)"?\s*</) || [, from.replace(/<.*>/, "")])[1].trim(),
    fromAddress: ((from.match(/<([^>]+)>/) || [, from])[1] || "").trim().toLowerCase(),
    subject: decodeWords(headers.subject || "").trim(),
    date: Date.parse(headers.date || "") || Date.now(),
    text: text.slice(0, 200000),
  };
}

// ── Finding shipments ──

const CONTEXT = /\b(track(ing)?|shipment|shipped|package|parcel|delivery|delivered|order)\b/i;
const PATTERNS = [
  { carrier: "ups", re: /\b1Z[0-9A-Z]{16}\b/g },
  { carrier: "amazon", re: /\bTBA\d{12}\b/g },
  { carrier: "lasership", re: /\b1LS[0-9A-Z]{12,15}\b/g },
  { carrier: "usps", re: /\b(?:9[1-5]\d{20}|9[1-5]\d{24}|82\d{8}|[A-Z]{2}\d{9}US)\b/g },
  { carrier: "ontrac", re: /\b[CD]\d{14}\b/g, needs: /ontrac/i },
  { carrier: "fedex", re: /\b(?:\d{12}|\d{15}|\d{20})\b/g, needs: /fed\s?ex/i },
  { carrier: "dhl", re: /\b\d{10,11}\b/g, needs: /\bdhl\b/i },
];
// Tracking links name the carrier and number for us.
const LINKS = [
  { carrier: "ups", re: /ups\.com\/[^\s"']*?(?:tracknum|InquiryNumber1|trackNums?)=([0-9A-Z]{18})/gi },
  { carrier: "usps", re: /usps\.com\/[^\s"']*?(?:tLabels|qtc_tLabels1|label)=(\d{10,34}|[A-Z]{2}\d{9}US)/gi },
  { carrier: "fedex", re: /fedex\.com\/[^\s"']*?(?:trknbr|tracknumbers|trackingnumber)=(\d{12,22})/gi },
  { carrier: "dhl", re: /dhl\.com\/[^\s"']*?(?:tracking-id|AWB|trackingNumber)=(\d{10,11})/gi },
];

function statusOf(subject, text) {
  const s = (subject + "\n" + text.slice(0, 3000)).toLowerCase();
  const sub = subject.toLowerCase();
  if (/\b(delivered|was delivered|has been delivered|delivery complete)\b/.test(sub)) return "delivered";
  if (/out for delivery/.test(sub)) return "out_for_delivery";
  if (/\b(delay(ed)?|exception|unable to deliver|delivery attempt|held at)\b/.test(sub)) return "exception";
  if (/\b(shipped|on (its|the) way|in transit|has shipped|is shipping|shipment|tracking number)\b/.test(sub)) return "in_transit";
  if (/\b(order (confirmation|confirmed|received)|thanks for your order|thank you for your order|ordered:)\b/.test(sub)) return "ordered";
  if (/\byour package (was|has been) delivered\b|\bdelivered (today|on|at)\b/.test(s)) return "delivered";
  if (/out for delivery/.test(s)) return "out_for_delivery";
  if (/\b(shipped|in transit|on its way)\b/.test(s)) return "in_transit";
  return "ordered";
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
/** The expected delivery day as midnight local-ish UTC ms, or null. `sent` anchors "today", "tomorrow" and weekdays. */
function etaOf(text, sent) {
  const t = text.slice(0, 6000);
  const m = /(?:arriv(?:es|ing)|estimated delivery(?: date)?|expected delivery(?: date)?|scheduled delivery(?: date)?|delivery (?:date|estimate)|get it|will arrive)\s*(?:by|on|:)?\s*([^\n]{0,60})/i.exec(t);
  if (!m) return null;
  const s = m[1].toLowerCase();
  const base = new Date(sent);
  const day = (offset) => Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), base.getUTCDate() + offset);
  if (/\btoday\b/.test(s)) return day(0);
  if (/\btomorrow\b/.test(s)) return day(1);
  const md = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})\b/.exec(s) || /\b(\d{1,2})\/(\d{1,2})\b/.exec(s);
  if (md) {
    const month = isNaN(Number(md[1])) ? MONTHS.indexOf(md[1]) : Number(md[1]) - 1;
    const d = Number(md[2]);
    if (month >= 0 && d >= 1 && d <= 31) {
      let y = base.getUTCFullYear();
      if (month < base.getUTCMonth() - 6) y += 1;
      return Date.UTC(y, month, d);
    }
  }
  const wd = /\b(sun|mon|tue|wed|thu|fri|sat)[a-z]*\b/.exec(s);
  if (wd) {
    const target = WEEKDAYS.indexOf(wd[1]);
    const diff = (target - base.getUTCDay() + 7) % 7;
    return day(diff);
  }
  return null;
}

/** A short name for the package: the item from an Amazon-style subject, else the subject without the status words. */
function titleOf(subject, fromName) {
  const quoted = /["“]([^"”]{3,80})["”]/.exec(subject);
  if (quoted) return quoted[1].replace(/\.{3}$|…$/, "").trim();
  const cleaned = subject
    .replace(/^(re|fwd?):\s*/i, "")
    .replace(/^(shipped|delivered|out for delivery|arriving[^:]*|ordered|your order|update)\s*:\s*/i, "")
    .trim();
  const generic = !cleaned || /^(your |an? )?([\w&'.-]+ ){0,3}(order|package|shipment|item|parcel|delivery)s?\b/i.test(cleaned) || /^(usps|ups|fedex|dhl)\b/i.test(cleaned);
  if (generic) return fromName && !/^(usps|ups|fedex|dhl|amazon\.com)$/i.test(fromName) ? "Package from " + fromName.slice(0, 60) : "Package";
  return cleaned.slice(0, 100);
}

const STOP = new Set(["000000000000", "111111111111", "123456789012"]);
function plausible(carrier, n) {
  if (STOP.has(n)) return false;
  if (/^(\d)\1+$/.test(n)) return false;
  // Phone-number-like and date-like digit runs inside FedEx/DHL emails are skipped by requiring nearby context.
  return !(carrier === "dhl" && /^(19|20)\d{8}$/.test(n));
}

/**
 * The shipments an email talks about: [{ carrier, number, status, eta, title, store }]. Empty when it's not a shipping
 * email. A number is only taken from free text when the email talks about tracking or delivery (or names the carrier,
 * for carriers whose numbers are plain digits).
 */
export function detect(email) {
  const { subject, text, fromName, fromAddress, date } = email;
  const hay = subject + "\n" + text;
  const found = new Map();
  const add = (carrier, number) => {
    const n = number.toUpperCase().replace(/\s+/g, "");
    if (!plausible(carrier, n) || found.has(n)) return;
    found.set(n, carrier);
  };
  for (const l of LINKS) for (const m of hay.matchAll(l.re)) add(l.carrier, m[1]);
  if (CONTEXT.test(hay)) {
    for (const p of PATTERNS) {
      if (p.needs && !p.needs.test(hay)) continue;
      for (const m of hay.matchAll(p.re)) {
        // Digit-only numbers need tracking words close by, not just anywhere in a long email.
        if (/^\d+$/.test(m[0]) && p.carrier !== "usps") {
          const near = hay.slice(Math.max(0, m.index - 120), m.index + m[0].length + 40);
          if (!/track|shipment|waybill|awb/i.test(near)) continue;
        }
        add(p.carrier, m[0]);
      }
    }
  }
  const status = statusOf(subject, text);
  const eta = status === "delivered" ? null : etaOf(hay, date);
  const store = /amazon/i.test(fromAddress) ? "Amazon" : fromName || "";
  const title = titleOf(subject, store);
  const out = [...found].slice(0, 5).map(([number, carrier]) => ({ carrier, number, status, eta, title, store }));
  // Amazon's own deliveries often carry no tracking number at all: the order number stands in for the package.
  if (!out.length && /amazon\.(com|ca|co\.uk|de)$/i.test(fromAddress.split("@")[1] || "") && /^(shipped|delivered|out for delivery|arriving|your package)/i.test(subject)) {
    const order = /\b(\d{3}-\d{7}-\d{7})\b/.exec(hay);
    if (order) out.push({ carrier: "amazon", number: order[1], status, eta, title, store: "Amazon" });
  }
  return out;
}

/** The carrier for a number someone types in by hand (or null when it can't be told). */
export function carrierForNumber(raw) {
  const n = String(raw || "").toUpperCase().replace(/\s+/g, "");
  if (/^1Z[0-9A-Z]{16}$/.test(n)) return "ups";
  if (/^TBA\d{12}$/.test(n)) return "amazon";
  if (/^\d{3}-\d{7}-\d{7}$/.test(n)) return "amazon";
  if (/^1LS[0-9A-Z]{12,15}$/.test(n)) return "lasership";
  if (/^(9[1-5]\d{20}|9[1-5]\d{24}|82\d{8}|[A-Z]{2}\d{9}US)$/.test(n)) return "usps";
  if (/^[CD]\d{14}$/.test(n)) return "ontrac";
  if (/^(\d{12}|\d{15}|\d{20})$/.test(n)) return "fedex";
  if (/^\d{10,11}$/.test(n)) return "dhl";
  return null;
}

/** How far along a status is (exception sits beside in_transit). */
export function rank(status) {
  return status === "exception" ? 1.5 : STATUSES.indexOf(status);
}
