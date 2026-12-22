import { NextResponse, after } from "next/server";
import { leadFor, recordDotCheck } from "./lead";
import type { CsaSummary } from "./summary-types";

/**
 * Free safety check — a small subset of FleetFalcon's CSA report, word for word and number for number
 * (SCRUM-968).
 *
 * This route computes nothing. It asks the CSA report (csa.fleetfalcon.io, `GET /api/summary/<usdot>`)
 * for the summary it builds from the same functions the report page renders — the Estimated ISS, the
 * seven BASIC cards and the out-of-service rates — and passes it through. A prospect who runs the check
 * here and then opens the report sees the same numbers in the same words, because there is one
 * calculation, not two.
 *
 * Until SCRUM-968 this route ranked a carrier against every carrier in the measures file, used its own
 * national averages and counted all-time inspections, so its figures disagreed with the report's
 * (USDOT 1200859: Hours-of-Service "better than 76% of carriers" here, 66% and over its threshold on the
 * report).
 *
 * The only read made here is the census, to turn an MC number into a USDOT when the number typed is not
 * a USDOT the report knows.
 */

const CENSUS = "https://data.transportation.gov/resource/az4n-8mr2.json";
const SUMMARY_URL = (process.env.CSA_SUMMARY_URL || "https://csa.fleetfalcon.io/api/summary").replace(/\/+$/, "");

/** The report answers in about a second; a cold report instance gets more before we give up. */
const SUMMARY_TIMEOUT_MS = 20_000;

type SummaryAnswer =
  | { kind: "ok"; summary: CsaSummary; reportLink: string }
  | { kind: "not-found" }
  | { kind: "failed" };

async function summaryOf(dot: string): Promise<SummaryAnswer> {
  const secret = process.env.CSA_SUMMARY_SECRET?.trim();
  const res = await fetch(`${SUMMARY_URL}/${dot}`, {
    headers: { accept: "application/json", ...(secret ? { authorization: `Bearer ${secret}` } : {}) },
    cache: "no-store",
    signal: AbortSignal.timeout(SUMMARY_TIMEOUT_MS),
  });
  if (res.status === 404) return { kind: "not-found" };
  if (!res.ok) return { kind: "failed" };
  const body = (await res.json()) as { status: string; summary?: CsaSummary; reportLink?: string };
  if (body.status !== "ok" || !body.summary) return { kind: "failed" };
  return { kind: "ok", summary: body.summary, reportLink: body.reportLink || body.summary.reportUrl };
}

/** The USDOT an MC docket number belongs to, or null. */
async function usdotOfMc(digits: string): Promise<string | null> {
  const q = new URLSearchParams({ $select: "dot_number", $where: `docket1prefix='MC' AND docket1='${digits}'`, $limit: "1" });
  const headers: Record<string, string> = { accept: "application/json" };
  const token = process.env.SOCRATA_APP_TOKEN; // optional — raises Socrata's anon rate limit
  if (token) headers["X-App-Token"] = token;
  const res = await fetch(`${CENSUS}?${q}`, { headers, next: { revalidate: 3600 }, signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`Socrata ${res.status}`);
  const rows = (await res.json()) as { dot_number?: string }[];
  return rows[0]?.dot_number ? String(rows[0].dot_number) : null;
}

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const digits = (searchParams.get("dot") || "").replace(/[^0-9]/g, "").slice(0, 8);
  if (digits.length < 2) {
    return NextResponse.json({ found: false, error: "Enter a USDOT or MC number." }, { status: 400 });
  }

  try {
    // As a USDOT first; the box also takes an MC number, so a USDOT the report does not know is tried as one.
    let r = await summaryOf(digits);
    if (r.kind === "not-found") {
      const dot = await usdotOfMc(digits);
      if (dot && dot !== digits) r = await summaryOf(dot);
    }
    if (r.kind === "not-found") {
      // SCRUM-676: still a lead to list (a typo or an unknown number); the API makes no company for it.
      after(() => recordDotCheck(req, leadFor(req, digits, false)));
      return NextResponse.json({ found: false });
    }
    if (r.kind === "failed") throw new Error("CSA summary unavailable");

    const dot = r.summary.usdot;
    // SCRUM-676: the number FMCSA answered for (the box also takes an MC number), shown to the visitor.
    after(() => recordDotCheck(req, leadFor(req, dot, true)));
    return NextResponse.json({ found: true, summary: r.summary, reportLink: r.reportLink });
  } catch {
    // SCRUM-676: nothing was shown; the API reads the census again later.
    after(() => recordDotCheck(req, leadFor(req, digits, false)));
    return NextResponse.json(
      { found: false, error: "FMCSA lookup is temporarily unavailable — try again in a moment." },
      { status: 502 }
    );
  }
}
