"use client";

import { useState } from "react";
import { track } from "@vercel/analytics";
import { motion, AnimatePresence, useReducedMotion } from "framer-motion";
import { Search, ArrowRight, Loader2 } from "lucide-react";
import type { CsaCard, CsaOosCard, CsaSummary } from "../api/safety-check/summary-types";
import { registerUrl } from "../signup";

type Result = {
  found: boolean;
  summary?: CsaSummary;
  error?: string;
};

/**
 * SCRUM-676: the lookup's query. Besides the number, where the box is (`page`), the site that sent the
 * visitor (`ref`, its host only) and this page's UTM tokens, so the server can record the check as a
 * lead. No email, name or full URL is ever added.
 */
function lookupQuery(dot: string): string {
  const q = new URLSearchParams({ dot });
  try {
    q.set("page", window.location.pathname);
    if (document.referrer) {
      const r = new URL(document.referrer);
      if (r.host !== window.location.host) q.set("ref", r.host);
    }
    const here = new URLSearchParams(window.location.search);
    for (const k of ["utm_source", "utm_medium", "utm_campaign"]) {
      const v = here.get(k)?.trim();
      if (v && /^[A-Za-z0-9._\- +]{1,100}$/.test(v)) q.set(k, v);
    }
  } catch {
    /* the number alone */
  }
  return q.toString();
}

/**
 * The free safety check (SCRUM-968): a small subset of FleetFalcon's CSA report, word for word and
 * number for number — the top three findings, the BASIC scorecard, the Estimated ISS and the
 * out-of-service rates. Every string below comes from the report (via /api/safety-check); this
 * component only lays it out, in the report's order. "Get your full report" is sign-up, not a link to
 * the report itself (Val, 2026-12-22).
 */
export function SafetyCheck() {
  const [value, setValue] = useState("");
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reduce = useReducedMotion();

  const cleaned = value.replace(/[^0-9]/g, "").slice(0, 8);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (cleaned.length < 2) {
      setError("Enter a USDOT or MC number.");
      return;
    }
    setLoading(true);
    setError(null);
    setResult(null);
    try {
      const res = await fetch(`/api/safety-check?${lookupQuery(cleaned)}`);
      const data: Result = await res.json();
      if (!res.ok || data.error) {
        setError(data.error || "Lookup failed — try again.");
      } else if (!data.found || !data.summary) {
        setError(`No carrier found for ${cleaned}. Double-check the USDOT or MC number.`);
      } else {
        setResult(data);
        track("DOT check", { source: "site", rendered: true });
      }
    } catch {
      setError("Couldn't reach FMCSA just now — try again in a moment.");
    }
    setLoading(false);
  }

  const s = result?.found ? result.summary : undefined;

  return (
    <div className="w-full">
      <form onSubmit={onSubmit} className="flex flex-col gap-2 sm:flex-row">
        <label htmlFor="dot" className="sr-only">
          Enter your USDOT or MC number
        </label>
        <div className="flex flex-1 items-center gap-2 rounded-lg border-2 border-border-strong bg-surface px-3 focus-within:border-accent">
          <Search className="h-4 w-4 shrink-0 text-foreground-faint" aria-hidden />
          <input
            id="dot"
            inputMode="numeric"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder="Enter your USDOT or MC number"
            className="w-full bg-transparent py-3 font-mono text-sm text-foreground outline-none placeholder:text-foreground-faint"
          />
        </div>
        <button
          type="submit"
          disabled={loading}
          className="lift inline-flex items-center justify-center gap-1.5 rounded-lg bg-accent-strong px-5 py-3 text-sm font-bold text-accent-foreground shadow-sm hover:shadow-lg disabled:opacity-70"
        >
          {loading ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
              Checking FMCSA…
            </>
          ) : (
            <>
              Run my free safety check
              <ArrowRight className="h-4 w-4" />
            </>
          )}
        </button>
      </form>
      <p className="text-eyebrow mt-3 text-foreground-faint">Free · live FMCSA data · no account</p>

      {error && <p className="mt-4 text-sm font-medium text-accent">{error}</p>}

      <AnimatePresence>
        {s && (
          <motion.div
            initial={{ opacity: 0, height: 0, y: reduce ? 0 : 8 }}
            animate={{ opacity: 1, height: "auto", y: 0 }}
            exit={{ opacity: 0, height: 0 }}
            transition={{ duration: 0.45, ease: [0.16, 1, 0.3, 1] }}
            className="overflow-hidden"
          >
            <div className="mt-5 rounded-lg border border-border bg-surface p-5 text-left" data-testid="safety-check-result">
              <span className="text-eyebrow text-foreground-faint">From our CSA report</span>
              <p className="mt-2 font-display text-lg leading-tight">{s.name}</p>
              <p className="text-sm text-foreground-muted">
                USDOT {s.usdot}
                {s.dba ? ` · dba ${s.dba}` : ""}
                {s.city ? ` · ${s.city}, ${s.state}` : ""}
              </p>

              {/* The report's page 1: its first three findings, the scorecard, then the Estimated ISS. */}
              <Heading title={s.findingsHeading} note={s.findingsNote} />
              <ol className="mt-2 flex flex-col gap-1.5" data-testid="findings">
                {s.findings.map((f, n) => (
                  <li key={f.headline} className="flex gap-2">
                    <span className="text-data w-4 shrink-0 text-sm font-bold text-accent">{n + 1}</span>
                    <div>
                      <p className="text-sm font-semibold leading-snug text-foreground">{f.headline}</p>
                      <p className="text-xs leading-snug text-foreground-muted">{f.detail}</p>
                    </div>
                  </li>
                ))}
              </ol>

              <Heading title="BASIC scorecard" note={s.scorecardNote} />
              {s.scorecardUnavailable ? (
                <Unavailable lines={s.scorecardUnavailable} />
              ) : (
                <>
                  <ul className="mt-2 grid grid-cols-2 gap-1.5 sm:grid-cols-4" data-testid="basic-cards">
                    {s.cards.map((c) => (
                      <BasicCard key={c.basic} c={c} />
                    ))}
                  </ul>
                  {s.iss && (
                    <div className="mt-2 rounded-md border border-border bg-surface-2 px-3 py-2" data-testid="estimated-iss">
                      <p className="text-data text-[15px] font-bold leading-snug text-foreground">{s.iss.text}</p>
                      <p className="mt-1 text-sm leading-snug text-foreground-muted">{s.iss.line}</p>
                      {s.iss.pending && <p className="mt-1 text-xs text-foreground-faint">{s.iss.pending}</p>}
                      <p className="mt-1 text-xs text-foreground-faint">{s.iss.footnote}</p>
                    </div>
                  )}
                  {s.measuresNote && <p className="mt-1.5 text-xs leading-snug text-foreground-faint">{s.measuresNote}</p>}
                </>
              )}

              {/* The report's page 3: vehicle and driver out-of-service rates, never combined. */}
              <Heading title="Out-of-service rates" note={s.oos?.note ?? null} />
              {s.oos ? (
                <>
                  <div className="mt-2 grid grid-cols-1 gap-1.5 sm:grid-cols-2" data-testid="oos-rates">
                    {s.oos.cards.map((c) => (
                      <OosCard key={c.label} c={c} />
                    ))}
                  </div>
                  <p className="mt-1.5 text-xs leading-snug text-foreground-faint">{s.oos.footnote}</p>
                </>
              ) : (
                s.oosUnavailable && <Unavailable lines={s.oosUnavailable} />
              )}

              <a
                href={registerUrl("safety_check")}
                className="lift mt-5 inline-flex items-center gap-1.5 rounded-lg bg-accent-strong px-5 py-3 text-sm font-bold text-accent-foreground shadow-sm hover:shadow-lg"
              >
                Get your full report
                <ArrowRight className="h-4 w-4" />
              </a>

              <p className="mt-4 text-xs leading-relaxed text-foreground-faint" data-testid="check-footer">
                Percentiles and the ISS are our reproduction of FMCSA&apos;s method from its public data. FMCSA
                shows its own scores only to the carrier. Data {s.dataAsOf}.
              </p>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function Heading({ title, note }: { title: string; note: string | null }) {
  return (
    <div className="mt-5 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 border-b border-border pb-1">
      <p className="text-sm font-bold text-foreground">{title}</p>
      {note && <p className="text-xs text-foreground-faint">{note}</p>}
    </div>
  );
}

/** One BASIC card, as the report draws it: the percentile, or "No percentile" and the report's reason. */
function BasicCard({ c }: { c: CsaCard }) {
  return (
    <li
      className={`rounded-md border px-2 py-1.5 ${c.over ? "border-accent/40 bg-accent-faint" : "border-border bg-surface-2"}`}
      data-over={c.over ? "true" : undefined}
    >
      <p className="text-[10px] font-bold uppercase leading-tight tracking-wide text-foreground-muted">{c.label}</p>
      {c.percentile != null ? (
        <>
          <p className={`text-data text-2xl font-bold leading-none ${c.over ? "text-accent" : "text-foreground"}`}>
            {c.percentile}
            <span className="text-sm font-semibold">%</span>
          </p>
          {c.peersLine && <p className="text-[11px] text-foreground-faint">{c.peersLine}</p>}
          {c.estimateLine && <p className="text-[11px] font-semibold text-foreground-muted">{c.estimateLine}</p>}
          {c.measureLine && <p className="text-data mt-1 text-[11px] font-semibold text-foreground-muted">{c.measureLine}</p>}
        </>
      ) : (
        <>
          <p className="text-sm font-bold leading-tight text-foreground-faint">No percentile</p>
          {c.withheld && <p className="mt-0.5 text-[11px] leading-tight text-foreground-faint">{c.withheld}</p>}
          {c.measureLine && <p className="text-data mt-1 text-[11px] font-semibold text-foreground-muted">{c.measureLine}</p>}
        </>
      )}
      {c.thresholdLine && <p className="mt-0.5 text-[11px] text-foreground-faint">{c.thresholdLine}</p>}
      {c.estimateNote && <p className="mt-1 text-[11px] leading-tight text-foreground-muted">{c.estimateNote}</p>}
    </li>
  );
}

/** One out-of-service card, as on the report's page 3. */
function OosCard({ c }: { c: CsaOosCard }) {
  return (
    <div className="rounded-md border border-border bg-surface-2 px-3 py-2">
      <p className="text-[10px] font-bold uppercase tracking-wide text-foreground-muted">{c.label}</p>
      {c.rate != null ? (
        <p className={`text-data text-2xl font-bold leading-none ${c.above ? "text-accent" : "text-foreground"}`}>
          {c.rate}
          <span className="text-sm font-semibold">%</span>
        </p>
      ) : (
        <p className="text-sm font-bold leading-tight text-foreground-faint">No rate</p>
      )}
      <p className="mt-0.5 text-xs text-foreground-muted">{c.inspectionsLine}</p>
      <p className="text-xs text-foreground-faint">{c.nationalLine}</p>
    </div>
  );
}

/** A section the report could not read, in the report's words. */
function Unavailable({ lines }: { lines: [string, string] }) {
  return (
    <p className="mt-2 rounded-md border border-border bg-surface-2 px-3 py-2 text-sm text-foreground-muted">
      <strong className="text-foreground">{lines[0]}</strong> {lines[1]}
    </p>
  );
}
