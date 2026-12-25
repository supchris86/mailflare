// node worker/packages-detect.test.mjs
import assert from "node:assert/strict";
import { readEmail, detect, carrierForNumber, trackingUrl } from "./packages-detect.js";

const mail = (from, subject, body, html = false) =>
  `From: ${from}\r\nSubject: ${subject}\r\nDate: Thu, 24 Dec 2026 10:00:00 -0600\r\nContent-Type: ${html ? "text/html" : "text/plain"}; charset=utf-8\r\n\r\n${body}`;

// UPS from a store, with a tracking link
let e = readEmail(mail('"Best Buy" <orders@bestbuy.com>', "Your order has shipped!", '<p>Good news! Your Sony headphones are on the way.</p><a href="https://www.ups.com/track?loc=en_US&tracknum=1Z999AA10123456784">Track package</a><p>Estimated delivery: Dec 28</p>', true));
let d = detect(e);
assert.equal(d.length, 1); assert.equal(d[0].carrier, "ups"); assert.equal(d[0].number, "1Z999AA10123456784");
assert.equal(d[0].status, "in_transit"); assert.equal(new Date(d[0].eta).getUTCDate(), 28); assert.equal(d[0].store, "Best Buy");

// USPS out for delivery
e = readEmail(mail("USPS <auto-reply@usps.com>", "USPS® Expected Delivery Today: 9400111899223197428490 is Out for Delivery", "Your item is out for delivery on December 24, 2026. Tracking Number: 9400111899223197428490"));
d = detect(e);
assert.equal(d[0].carrier, "usps"); assert.equal(d[0].status, "out_for_delivery");

// Amazon with no tracking number: order number stands in
e = readEmail(mail("Amazon.com <shipment-tracking@amazon.com>", 'Delivered: "Anker USB-C Charger 65W..." and 1 more item', "Your package was delivered. Order # 113-4567890-1234567 Track package"));
d = detect(e);
assert.equal(d[0].carrier, "amazon"); assert.equal(d[0].number, "113-4567890-1234567"); assert.equal(d[0].status, "delivered");
assert.equal(d[0].title, "Anker USB-C Charger 65W");

// FedEx needs the word FedEx and tracking nearby; a newsletter with a 12-digit number is not a package
e = readEmail(mail("FedEx <TrackingUpdates@fedex.com>", "Your FedEx shipment is on its way", "Tracking number 771234567890 Scheduled delivery: Monday"));
d = detect(e);
assert.equal(d[0].carrier, "fedex"); assert.equal(d[0].number, "771234567890"); assert.ok(d[0].eta);
e = readEmail(mail("News <news@shop.com>", "Holiday sale", "Call 123456789012 for our order desk. FedEx shipping available."));
assert.equal(detect(e).length, 0);

// Not a shipping email at all
e = readEmail(mail("Mom <mom@example.com>", "Dinner Sunday", "See you at 6!"));
assert.equal(detect(e).length, 0);

// Quoted-printable multipart
const mp = `From: Target <orders@target.com>\r\nSubject: Your order is on the way\r\nDate: Thu, 24 Dec 2026 10:00:00 -0600\r\nContent-Type: multipart/alternative; boundary="b1"\r\n\r\n--b1\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\nTrack your package: 1Z999AA1012345=\r\n6784 Arriving tomorrow\r\n--b1--\r\n`;
d = detect(readEmail(mp));
assert.equal(d[0].number, "1Z999AA10123456784"); assert.ok(d[0].eta);

assert.equal(carrierForNumber("1z999aa10123456784"), "ups");
assert.equal(carrierForNumber("9400111899223197428490"), "usps");
assert.equal(carrierForNumber("771234567890"), "fedex");
assert.ok(trackingUrl("usps", "9400111899223197428490").includes("tLabels=9400111899223197428490"));
console.log("packages-detect: all tests passed");
