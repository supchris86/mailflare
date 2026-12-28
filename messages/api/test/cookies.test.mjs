import test from "node:test";
import assert from "node:assert/strict";
import { parseCookies } from "../src/bridge.js";

const want = { SID: "s1", HSID: "h1", SSID: "ss1", OSID: "o1", APISID: "a1", SAPISID: "sa1", "__Secure-1PSIDTS": "t1" };
const header = "SID=s1; HSID=h1; SSID=ss1; OSID=o1; APISID=a1; SAPISID=sa1; __Secure-1PSIDTS=t1; NID=x";

test("cURL (bash) with -b", () => {
  assert.deepEqual(parseCookies(`curl 'https://messages.google.com/web/config' -H 'accept: */*' -b '${header}' -H 'x: y'`), want);
});
test("cURL (bash) with a cookie header", () => {
  assert.deepEqual(parseCookies(`curl 'https://messages.google.com/' \\\n  -H 'cookie: ${header}' \\\n  -H 'accept: */*'`), want);
});
test("cURL (cmd) with ^ escapes", () => {
  assert.deepEqual(parseCookies(`curl ^"https://messages.google.com/^" -b ^"${header.replace(/;/g, "^;")}^"`), want);
});
test("plain header, JSON object and cookie-editor list", () => {
  assert.deepEqual(parseCookies("Cookie: " + header), want);
  assert.deepEqual(parseCookies(JSON.stringify(want)), want);
  assert.deepEqual(parseCookies(JSON.stringify(Object.entries(want).map(([name, value]) => ({ name, value, domain: ".google.com" })))), want);
});
test("nothing useful", () => { assert.deepEqual(parseCookies("hello"), {}); });
