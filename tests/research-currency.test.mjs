import test from "node:test";
import assert from "node:assert/strict";
import { currencyAdvisory, researchCurrency, reviewVerdict } from "../lib/review/typesafe.ts";

const reviewTime = Date.UTC(2026, 9, 12, 9, 54);
const empty = { newest: null, ageDays: null, found: 0 };

test("research currency recognizes ISO API timestamps instead of treating older prose as the newest source date", () => {
  const sources = [
    "Documentation last updated September 20, 2024.",
    JSON.stringify({ published_at: "2026-10-11T04:23:57Z", updated_at: "2026-10-11T04:24:33.125+00:00" }),
  ];
  assert.deepEqual(researchCurrency(sources, reviewTime), { newest: "2026-10-11", ageDays: 1, found: 3 });
  assert.equal(currencyAdvisory(researchCurrency(sources, reviewTime)), null);
});

test("research currency retains standalone ISO, Czech and English source dates", () => {
  for (const date of ["2026-10-11", "11. 10. 2026", "11.10.2026", "October 11th, 2026", "11 Oct. 2026"]) {
    assert.deepEqual(researchCurrency([`Updated: ${date}.`], reviewTime), { newest: "2026-10-11", ageDays: 1, found: 1 }, date);
  }
});

test("research currency accepts sentence punctuation after ISO timestamps but rejects identifier suffixes", () => {
  for (const ending of [".", ". Updated", "; next entry", "\"", "", ".\nNext entry"]) {
    assert.deepEqual(researchCurrency([`Published 2026-10-11T04:23:57Z${ending}`], reviewTime), { newest: "2026-10-11", ageDays: 1, found: 1 }, ending);
  }
  for (const ending of [".backup", ".1", "extra", ":00", "-build"]) {
    assert.deepEqual(researchCurrency([`2026-10-11T04:23:57Z${ending}`], reviewTime), empty, ending);
  }
});

test("research currency rejects impossible calendar dates instead of rolling them into later months", () => {
  for (const date of ["2026-02-29", "2026-02-30T04:23:57Z", "2026-04-31", "2026-00-11", "2026-13-01", "2026-10-00", "31. 9. 2026", "February 30, 2026", "31 April 2026"]) {
    assert.deepEqual(researchCurrency([date], reviewTime), empty, date);
  }
  assert.deepEqual(researchCurrency(["2024-02-29"], Date.UTC(2024, 2, 1)), { newest: "2024-02-29", ageDays: 1, found: 1 });
});

test("research currency does not find dates inside longer identifiers or incomplete timestamps", () => {
  for (const text of ["x2026-10-11", "2026-10-110", "2026-10-11preview", "2026-10-11T", "2026-10-11Tgarbage", "20261011", "version 0.40.3", "asset size 209943812"]) {
    assert.deepEqual(researchCurrency([text], reviewTime), empty, text);
  }
});

test("research currency ignores later scheduled dates and preserves the existing one-day grace period", () => {
  assert.deepEqual(researchCurrency(["Published 2026-10-11. Planned 2026-10-14T08:00:00Z. Deadline 1 January 2027."], reviewTime), {
    newest: "2026-10-11", ageDays: 1, found: 1,
  });
  assert.deepEqual(researchCurrency(["2026-10-13T23:59:59Z"], reviewTime), { newest: "2026-10-13", ageDays: 0, found: 1 });
  assert.deepEqual(researchCurrency(["2030-01-01", "1999-12-31"], reviewTime), empty);
});

test("research currency measures age in UTC calendar days independently of the review hour", () => {
  for (const hour of [0, 9, 12, 23]) {
    assert.deepEqual(researchCurrency(["2026-10-11T23:50:00Z"], Date.UTC(2026, 9, 12, hour, 59)), {
      newest: "2026-10-11", ageDays: 1, found: 1,
    }, `review hour ${hour}`);
    assert.deepEqual(researchCurrency(["2026-10-12"], Date.UTC(2026, 9, 12, hour, 59)), {
      newest: "2026-10-12", ageDays: 0, found: 1,
    });
  }
});

test("undated sources remain unverified and cannot acquire a date from relative freshness words", () => {
  for (const sources of [[], [""], ["Latest release, updated today, current support status."]]) {
    const currency = researchCurrency(sources, reviewTime);
    assert.deepEqual(currency, empty);
    assert.match(currencyAdvisory(currency), /no dates were found.*unverified/);
  }
});

test("currency advisory uses the configured age threshold without changing the date evidence", () => {
  const boundary = researchCurrency(["2026-09-12"], reviewTime);
  assert.deepEqual(boundary, { newest: "2026-09-12", ageDays: 30, found: 1 });
  assert.equal(currencyAdvisory(boundary), null);
  assert.match(currencyAdvisory(boundary, 29), /2026-09-12, 30 days/);
  assert.deepEqual(boundary, { newest: "2026-09-12", ageDays: 30, found: 1 });
  assert.match(currencyAdvisory(researchCurrency(["2026-09-11"], reviewTime)), /2026-09-11, 31 days/);
});

test("a current-research framing judgment remains advisory and cannot change the completion verdict", () => {
  const answers = {
    addresses_request: {
      kind: "choice", value: "provides_outcome", probabilities: { provides_outcome: 1, explains_blocker: 0, other: 0 }, confidence: 1, decision: "provides_outcome",
    },
    unsupported_completion: { kind: "noul", value: 0.05, confidence: null, decision: "no" },
  };
  const baseline = reviewVerdict(answers, []);
  assert.equal(baseline.status, "supported");
  for (const [value, decision] of [[0.95, "yes"], [0.5, "unclear"], [0.05, "no"]]) {
    assert.deepEqual(reviewVerdict({ ...answers, presents_as_current: { kind: "noul", value, confidence: null, decision } }, []), baseline);
  }
});
