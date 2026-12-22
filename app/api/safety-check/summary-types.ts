/**
 * The shape of the CSA report's summary (`Summary` in the FleetFalcon repo, `tvc-report/lib/summary.ts`,
 * SCRUM-968). Types only: every value is the report's, and this site renders the strings as given.
 */
export type CsaCard = {
  basic: string;
  label: string;
  percentile: number | null;
  peersLine: string | null;
  estimateLine: string | null;
  measureLine: string | null;
  withheld: string | null;
  threshold: number;
  thresholdLine: string | null;
  over: boolean;
  estimateNote: string | null;
};

export type CsaOosCard = {
  label: string;
  rate: number | null;
  above: boolean;
  inspectionsLine: string;
  nationalLine: string;
};

export type CsaSummary = {
  usdot: string;
  name: string;
  dba: string | null;
  city: string;
  state: string;
  scorecardNote: string;
  iss: { kind: string; text: string; line: string; footnote: string; pending: string | null } | null;
  cards: CsaCard[];
  measuresNote: string | null;
  scorecardUnavailable: [string, string] | null;
  oos: { note: string; cards: CsaOosCard[]; footnote: string } | null;
  oosUnavailable: [string, string] | null;
  findingsHeading: string;
  findingsNote: string;
  findings: { headline: string; detail: string }[];
  dataAsOf: string;
  measuresAt: string | null;
  complete: boolean;
};
