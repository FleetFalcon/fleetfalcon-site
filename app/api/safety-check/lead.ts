/**
 * SCRUM-676: every USDOT typed into the free safety check becomes a lead.
 *
 * The check is recorded here, on the server, right after the FMCSA lookup: an ad blocker or a closed
 * tab cannot lose it the way a browser beacon can. It goes to FleetFalcon's own API
 * (`POST /api/public/dot-checks`, Supervision), which keeps one row per USDOT per day, reads the
 * carrier's census, upserts the HubSpot company and sends Val the daily digest.
 *
 * What leaves this server: the USDOT number (a public registration), whether the report was shown,
 * the path of the page the box was on, the referring site's host, and plain UTM tokens. Never the
 * visitor's IP address, a full referrer URL, an email or any other personal data. The rate limit
 * counts visitors by a salted hash of their address made here and sent as an opaque key.
 *
 * Bots and scripts are not recorded, and a lookup never waits on this: it runs after the response.
 */
import { createHash } from "node:crypto";

/** Same list the API uses: no user agent, or one that names a crawler or a script. */
const BOT =
  /bot|crawl|spider|slurp|headless|lighthouse|pagespeed|preview|python|curl|wget|httpclient|okhttp|java\/|go-http|axios|node-fetch|scrapy|phantom|selenium|puppeteer|playwright/i;

/** A UTM value is kept only when it is a short plain token (never an email address or a URL). */
const TOKEN = /^[A-Za-z0-9._\- +]{1,100}$/;

/** A page path with plain segments only. */
const PAGE = /^\/[A-Za-z0-9._\-/]{0,199}$/;

export type DotCheckLead = {
  usdot: string;
  source: "site";
  rendered: boolean;
  page: string | null;
  referrer: string | null;
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
};

export function isBot(userAgent: string | null | undefined): boolean {
  return !userAgent || !userAgent.trim() || BOT.test(userAgent);
}

/** 1–8 digits, leading zeros dropped; anything else is not a USDOT number. */
export function usdotOf(raw: string | null | undefined): string | null {
  const t = String(raw ?? "").trim();
  if (!/^\d{1,12}$/.test(t)) return null;
  const n = t.replace(/^0+/, "");
  return n.length >= 1 && n.length <= 8 ? n : null;
}

export function cleanToken(value: string | null | undefined): string | null {
  const t = value?.trim();
  return t && TOKEN.test(t) ? t : null;
}

/** The path only: no query, fragment or host; null when it is anything but plain path characters. */
export function pageOf(value: string | null | undefined): string | null {
  let t = value?.trim();
  if (!t) return null;
  try {
    if (/^https?:\/\//i.test(t)) t = new URL(t).pathname;
  } catch {
    return null;
  }
  t = t.split(/[?#]/)[0];
  if (t.length > 1) t = t.replace(/\/+$/, "");
  return PAGE.test(t) ? t : null;
}

/** The referring site as `https://host` only: never its path or query. */
export function referrerOf(value: string | null | undefined): string | null {
  const t = value?.trim();
  if (!t) return null;
  try {
    const u = new URL(t.includes("://") ? t : `https://${t}`);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    const host = u.hostname.toLowerCase();
    return host && host.length <= 255 && /^[a-z0-9.-]+$/.test(host) ? `https://${host}` : null;
  } catch {
    return null;
  }
}

/**
 * The lead for one lookup. The page, outside referrer and UTM come from the query the safety-check box
 * adds (`page`, `ref`, `utm_*`); if it did not, from the `Referer` of the same-origin request.
 */
export function leadFor(req: Request, usdot: string, rendered: boolean): DotCheckLead | null {
  const dot = usdotOf(usdot);
  if (!dot) return null;
  const q = new URL(req.url).searchParams;
  let pageQuery: URLSearchParams | null = null;
  let page = pageOf(q.get("page"));
  const referer = req.headers.get("referer");
  if (referer) {
    try {
      const r = new URL(referer);
      if (r.host === new URL(req.url).host) {
        page ??= pageOf(r.pathname);
        pageQuery = r.searchParams;
      }
    } catch {
      /* no page from the header */
    }
  }
  const utm = (k: string) => cleanToken(q.get(k) ?? pageQuery?.get(k));
  return {
    usdot: dot,
    source: "site",
    rendered,
    page,
    referrer: referrerOf(q.get("ref")),
    utmSource: utm("utm_source"),
    utmMedium: utm("utm_medium"),
    utmCampaign: utm("utm_campaign"),
  };
}

/** The visitor's address as the edge saw it. Used only to make the opaque rate-limit key below. */
function addressOf(req: Request): string {
  const forwarded = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || req.headers.get("x-real-ip")?.trim() || "unknown";
}

/**
 * An opaque per-visitor key for the API's rate limit: a SHA-256 of the address with a secret salt and
 * today's date, so it cannot be turned back into the address or followed from one day to the next.
 */
export function callerKey(req: Request, salt: string, now: Date = new Date()): string {
  return createHash("sha256")
    .update(`${salt}|${now.toISOString().slice(0, 10)}|${addressOf(req)}`)
    .digest("hex")
    .slice(0, 32);
}

/** Where the API is: an explicit setting, else the production API for production, staging otherwise. */
export function dotCheckUrl(env: Record<string, string | undefined> = process.env): string {
  if (env.DOT_CHECK_URL?.trim()) return env.DOT_CHECK_URL.trim();
  return env.VERCEL_ENV === "production"
    ? "https://supervision-prod-ff-production.up.railway.app/api/public/dot-checks"
    : "https://supervision-ff-staging.up.railway.app/api/public/dot-checks";
}

/**
 * A small per-instance limit in front of the API's own, so one visitor hammering the box does not
 * spend the API's shared allowance. The API is the real limit (one process, every visitor).
 */
export class SiteLimiter {
  private readonly hits = new Map<string, number[]>();
  private readonly perWindow: number;
  private readonly windowMs: number;
  private readonly now: () => number;

  constructor(perWindow = 20, windowMs = 10 * 60 * 1000, now: () => number = Date.now) {
    this.perWindow = perWindow;
    this.windowMs = windowMs;
    this.now = now;
  }

  take(key: string): boolean {
    const t = this.now();
    if (this.hits.size > 5000) {
      for (const [k, v] of this.hits) if (!v.length || t - v[v.length - 1] >= this.windowMs) this.hits.delete(k);
    }
    const recent = (this.hits.get(key) ?? []).filter((x) => t - x < this.windowMs);
    if (recent.length >= this.perWindow) {
      this.hits.set(key, recent);
      return false;
    }
    recent.push(t);
    this.hits.set(key, recent);
    return true;
  }
}

const limiter = new SiteLimiter();

export type RecordOutcome = "sent" | "bot" | "limited" | "invalid" | "failed";

/**
 * Send one lead to the API. Never throws and never blocks the lookup (the caller runs it in `after`).
 * `fetchImpl` and `env` are for tests: nothing real is called from a test.
 */
export async function recordDotCheck(
  req: Request,
  lead: DotCheckLead | null,
  opts: { fetchImpl?: typeof fetch; env?: Record<string, string | undefined>; limit?: SiteLimiter; now?: Date } = {},
): Promise<RecordOutcome> {
  try {
    if (!lead) return "invalid";
    const ua = req.headers.get("user-agent");
    if (isBot(ua)) return "bot";
    const env = opts.env ?? process.env;
    const siteKey = env.DOT_CHECK_SITE_KEY?.trim() ?? "";
    // Without the shared key the salt is still unguessable per deploy: the key's absence only means the
    // API counts this server's own address, not the visitor.
    const caller = callerKey(req, siteKey || env.VERCEL_DEPLOYMENT_ID || "fleetfalcon-site", opts.now);
    if (!(opts.limit ?? limiter).take(caller)) return "limited";

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      // The visitor's browser, so the API's own bot filter sees what we saw.
      "User-Agent": ua!.slice(0, 512),
    };
    if (siteKey.length >= 16) {
      headers["X-DotCheck-Key"] = siteKey;
      headers["X-DotCheck-Caller"] = caller;
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await (opts.fetchImpl ?? fetch)(dotCheckUrl(env), {
        method: "POST",
        headers,
        body: JSON.stringify(lead),
        signal: controller.signal,
        cache: "no-store",
      });
      return res.ok ? "sent" : res.status === 429 ? "limited" : "failed";
    } finally {
      clearTimeout(timeout);
    }
  } catch {
    return "failed";
  }
}
