/**
 * SCRUM-968: the free safety check is a small subset of FleetFalcon's CSA report, word for word and
 * number for number. The numbers are held equal on the report's side (`tvc-report/tests/
 * summary-parity.test.ts` in the FleetFalcon repo replays recorded carriers through the report page
 * and the summary route). What this file holds is that the site cannot drift from it again: it reads
 * no SMS dataset, computes no figure, and shows the report's strings as they come.
 *
 * Run: npm test
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
/** Source without comments: what can reach a visitor. */
const code = (src) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\{\/\*[\s\S]*?\*\/\}/g, "").replace(/^\s*\/\/.*$/gm, "").replace(/\s\/\/.*$/gm, "");

const ROUTE = code(read("app/api/safety-check/route.ts"));
const BOX = code(read("app/components/safety-check.tsx"));

test("the route reads no SMS, inspection, violation or crash file: the report computes every figure", () => {
  for (const dataset of ["4y6x-dmck", "rbkj-cgst", "fx4q-ay7w", "8mt8-2mdr", "876r-jsdb", "aayw-vxb3", "4wxs-vbns"]) {
    assert.doesNotMatch(ROUTE, new RegExp(dataset), `the route reads ${dataset}`);
  }
  assert.match(ROUTE, /csa\.fleetfalcon\.io\/api\/summary/, "the route asks the CSA report's summary");
  // The census is read only to turn an MC number into a USDOT.
  assert.equal(ROUTE.match(/az4n-8mr2/g)?.length, 1);
  assert.doesNotMatch(ROUTE, /percentile|measure|NATL|national/i, "the route derives a figure");
});

test("the box shows the report's own words and computes no figure", () => {
  // No arithmetic on a figure, no local national average, no ranking of its own.
  assert.doesNotMatch(BOX, /22\.3|6\.7|22\.26|6\.67/, "a national average is hard-coded");
  assert.doesNotMatch(BOX, /100\s*-\s*|Math\.round|toFixed|worse than|better than/, "the box computes or rewords a figure");
  // Every figure and sentence it prints is a field of the report's summary.
  for (const field of [
    "c.percentile", "c.peersLine", "c.measureLine", "c.withheld", "c.thresholdLine", "c.over", "c.estimateLine",
    "c.estimateNote", "s.iss.text", "s.iss.line", "s.iss.footnote", "s.iss.pending", "s.scorecardNote", "s.measuresNote",
    "c.rate", "c.inspectionsLine", "c.nationalLine", "s.oos?.note", "s.oos.footnote",
    "s.findingsHeading", "s.findingsNote", "f.headline", "f.detail", "s.dataAsOf",
  ]) assert.ok(BOX.includes(field), `the box does not show ${field}`);
});

test("the button is sign-up, and nothing links to the partner-branded report", () => {
  assert.match(BOX, /Get your full report/);
  assert.match(BOX, /registerUrl\("safety_check"\)/);
  for (const src of [BOX, ROUTE]) {
    assert.doesNotMatch(src, /reportLink|reportUrl|csa\.fleetfalcon\.io\/report|\/report\//, "a link to the CSA report");
  }
});

/** The CSA report's own list (tvc-report/lib/findings.ts BANNED), plus the site's rules. */
const BANNED = [
  "contestable", "contest", "defensible", "winnable", "beatable", "fightable",
  "dataq", "dataqs", "challenge", "challengeable", "dispute", "disputable",
  "appeal", "overturn", "expunge", "dismissable", "merit",
  "official", "supervision", "classic", "legacy", "hard-to-defend",
];

test("no legal-merit or DataQs vocabulary, never 'official', no internal product names in the check's copy", () => {
  const copy = `${BOX}\n${ROUTE}`.toLowerCase();
  for (const w of BANNED) assert.ok(!copy.includes(w), `the safety check's copy says "${w}"`);
});
