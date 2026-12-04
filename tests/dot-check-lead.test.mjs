/**
 * SCRUM-676: the free safety check records every lookup as a lead, server-side, with no personal data,
 * not for bots, within a rate limit. Nothing real is called: `fetch` is a recorder.
 *
 * Run: npm test   (Node 22+ strips the TypeScript types itself)
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  SiteLimiter,
  callerKey,
  dotCheckUrl,
  isBot,
  leadFor,
  pageOf,
  recordDotCheck,
  referrerOf,
  usdotOf,
} from "../app/api/safety-check/lead.ts";

const BROWSER = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 Safari/605.1.15";
const SITE_KEY = "test-site-key-0123456789";

function lookup(query, headers = {}) {
  return new Request(`https://fleetfalcon.io/api/safety-check?${query}`, {
    headers: { "user-agent": BROWSER, "x-forwarded-for": "203.0.113.77, 76.76.21.21", ...headers },
  });
}

function recorder(status = 204) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    return new Response(null, { status });
  };
  return { calls, fetchImpl };
}

const env = { DOT_CHECK_SITE_KEY: SITE_KEY, VERCEL_ENV: "production" };

test("a lookup becomes a lead with the page, referring host and UTM, and nothing personal", async () => {
  const req = lookup(
    "dot=1234567&page=/violation-radar&ref=www.google.com&utm_source=linkedin&utm_medium=owner@carrier.example&utm_campaign=dec",
  );
  const lead = leadFor(req, "1234567", true);
  assert.deepEqual(lead, {
    usdot: "1234567",
    source: "site",
    rendered: true,
    page: "/violation-radar",
    referrer: "https://www.google.com",
    utmSource: "linkedin",
    utmMedium: null,
    utmCampaign: "dec",
  });

  const { calls, fetchImpl } = recorder();
  assert.equal(await recordDotCheck(req, lead, { fetchImpl, env, limit: new SiteLimiter() }), "sent");
  const [call] = calls;
  assert.equal(call.url, "https://supervision-prod-ff-production.up.railway.app/api/public/dot-checks");
  const sent = JSON.stringify(call.body) + JSON.stringify(call.init.headers);
  assert.ok(!sent.includes("203.0.113.77"), "the visitor's address never leaves the site");
  assert.ok(!sent.includes("@"), "no email");
  assert.equal(call.init.headers["X-DotCheck-Key"], SITE_KEY);
  assert.match(call.init.headers["X-DotCheck-Caller"], /^[0-9a-f]{32}$/);
  assert.equal(call.init.headers["User-Agent"], BROWSER);
  assert.deepEqual(Object.keys(call.body).sort(), ["page", "referrer", "rendered", "source", "usdot", "utmCampaign", "utmMedium", "utmSource"]);
});

test("without a query, the page and UTM come from the same-origin Referer; an outside Referer is ignored", () => {
  const same = lookup("dot=1234567", { referer: "https://fleetfalcon.io/?utm_source=google&email=a@b.c" });
  assert.equal(leadFor(same, "1234567", true).page, "/");
  assert.equal(leadFor(same, "1234567", true).utmSource, "google");
  const outside = lookup("dot=1234567", { referer: "https://evil.example/path?utm_source=x" });
  assert.equal(leadFor(outside, "1234567", true).page, null);
  assert.equal(leadFor(outside, "1234567", true).utmSource, null);
});

test("bots and scripts are not recorded", async () => {
  for (const ua of ["Googlebot/2.1 (+http://www.google.com/bot.html)", "curl/8.4.0", "python-requests/2.31", "HeadlessChrome/120", ""]) {
    assert.ok(isBot(ua), ua);
    const { calls, fetchImpl } = recorder();
    const req = lookup("dot=1234567", { "user-agent": ua });
    assert.equal(await recordDotCheck(req, leadFor(req, "1234567", true), { fetchImpl, env, limit: new SiteLimiter() }), "bot");
    assert.equal(calls.length, 0);
  }
  assert.ok(!isBot(BROWSER));
});

test("one visitor is rate limited; another is not", async () => {
  const limit = new SiteLimiter(3);
  const { calls, fetchImpl } = recorder();
  const a = lookup("dot=1234567");
  const b = lookup("dot=1234567", { "x-forwarded-for": "198.51.100.9" });
  for (let i = 0; i < 3; i++) assert.equal(await recordDotCheck(a, leadFor(a, "1234567", true), { fetchImpl, env, limit }), "sent");
  assert.equal(await recordDotCheck(a, leadFor(a, "1234567", true), { fetchImpl, env, limit }), "limited");
  assert.equal(await recordDotCheck(b, leadFor(b, "1234567", true), { fetchImpl, env, limit }), "sent");
  assert.equal(calls.length, 4);
  // The API's own 429 is reported as limited too.
  const busy = recorder(429);
  assert.equal(await recordDotCheck(b, leadFor(b, "1234567", true), { fetchImpl: busy.fetchImpl, env, limit: new SiteLimiter() }), "limited");
});

test("the limiter forgets after its window", () => {
  let now = 0;
  const limit = new SiteLimiter(1, 1000, () => now);
  assert.ok(limit.take("a"));
  assert.ok(!limit.take("a"));
  now = 1000;
  assert.ok(limit.take("a"));
});

test("the rate-limit key is an opaque daily hash, not the address", () => {
  const req = lookup("dot=1");
  const today = callerKey(req, SITE_KEY, new Date("2026-12-03T12:00:00Z"));
  assert.match(today, /^[0-9a-f]{32}$/);
  assert.ok(!today.includes("203"));
  assert.equal(today, callerKey(req, SITE_KEY, new Date("2026-12-03T23:00:00Z")));
  assert.notEqual(today, callerKey(req, SITE_KEY, new Date("2026-12-04T00:00:00Z")));
  assert.notEqual(today, callerKey(req, "another-salt-000000000", new Date("2026-12-03T12:00:00Z")));
});

test("without the site key the lead still goes, but no key or caller header is sent", async () => {
  const { calls, fetchImpl } = recorder();
  const req = lookup("dot=1234567");
  assert.equal(await recordDotCheck(req, leadFor(req, "1234567", true), { fetchImpl, env: { VERCEL_ENV: "preview" }, limit: new SiteLimiter() }), "sent");
  assert.equal(calls[0].url, "https://supervision-ff-staging.up.railway.app/api/public/dot-checks");
  assert.equal(calls[0].init.headers["X-DotCheck-Key"], undefined);
  assert.equal(calls[0].init.headers["X-DotCheck-Caller"], undefined);
});

test("the API being down never breaks the lookup", async () => {
  const req = lookup("dot=1234567");
  const fetchImpl = async () => {
    throw new Error("network down");
  };
  assert.equal(await recordDotCheck(req, leadFor(req, "1234567", true), { fetchImpl, env, limit: new SiteLimiter() }), "failed");
});

test("inputs are cleaned: not a USDOT, odd pages and referrers are dropped", () => {
  assert.equal(usdotOf("0001234567"), "1234567");
  assert.equal(usdotOf("123456789"), null);
  assert.equal(usdotOf("abc"), null);
  assert.equal(usdotOf("0000"), null);
  assert.equal(leadFor(lookup("dot=x"), "abc", true), null);
  assert.equal(pageOf("/violation-radar/?x=1#y"), "/violation-radar");
  assert.equal(pageOf("https://fleetfalcon.io/pricing?e=a@b.c"), "/pricing");
  assert.equal(pageOf("/owner@carrier.example"), null);
  assert.equal(pageOf("javascript:alert(1)"), null);
  assert.equal(referrerOf("https://mail.example.com/inbox/owner@carrier.example?token=secret"), "https://mail.example.com");
  assert.equal(referrerOf("javascript:alert(1)"), null);
  assert.equal(dotCheckUrl({ DOT_CHECK_URL: "http://localhost:5192/api/public/dot-checks" }), "http://localhost:5192/api/public/dot-checks");
});

test("the route records found, not-found and failed lookups after responding", () => {
  const route = readFileSync(new URL("../app/api/safety-check/route.ts", import.meta.url), "utf8");
  assert.match(route, /after\(\(\) => recordDotCheck\(req, leadFor\(req, dot, true\)\)\)/);
  assert.equal(route.match(/after\(\(\) => recordDotCheck\(req, leadFor\(req, digits, false\)\)\)/g)?.length, 2);
  const box = readFileSync(new URL("../app/components/safety-check.tsx", import.meta.url), "utf8");
  assert.match(box, /\/api\/safety-check\?\$\{lookupQuery\(cleaned\)\}/);
  const layout = readFileSync(new URL("../app/layout.tsx", import.meta.url), "utf8");
  assert.match(layout, /<Analytics \/>/);
});
