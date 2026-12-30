// History (src/history.mjs): time credited per UTC day from the runs, gaps as no data, the 90-day bars and uptime,
// the incident log per month.
import { test } from "node:test";
import assert from "node:assert/strict";
import { credit, monthsBack, recentIncidents, recordIncidents, rollup } from "../src/history.mjs";

const MIN = 60_000;
const at = (s) => Date.parse(s);
const prev = (lastRun, components) => ({ lastRun, components });

test("the span since the last run goes to each component's state then", () => {
  const months = {};
  credit(months, prev("2026-12-30T18:50:00Z", { a: { status: "ok" }, b: { status: "down" }, c: { status: "degraded", stale: true } }), at("2026-12-30T18:55:00Z"));
  assert.deepEqual(months["2026-12"].days["2026-12-30"], {
    a: { ok: 300, degraded: 0, down: 0, none: 0 },
    b: { ok: 0, degraded: 0, down: 300, none: 0 },
    c: { ok: 0, degraded: 0, down: 0, none: 300 },
  });
});

test("a span across midnight UTC (and a month) is split between the days", () => {
  const months = {};
  credit(months, prev("2026-12-31T23:57:00Z", { a: { status: "degraded" } }), at("2027-01-01T00:02:00Z"));
  assert.equal(months["2026-12"].days["2026-12-31"].a.degraded, 180);
  assert.equal(months["2027-01"].days["2027-01-01"].a.degraded, 120);
});

test("a long gap counts only 15 minutes; the first run counts nothing", () => {
  const months = {};
  credit(months, prev("2026-12-30T10:00:00Z", { a: { status: "ok" } }), at("2026-12-30T13:00:00Z"));
  assert.equal(months["2026-12"].days["2026-12-30"].a.ok, 900);
  const none = {};
  credit(none, prev(null, { a: { status: "ok" } }), at("2026-12-30T13:00:00Z"));
  assert.deepEqual(none, {});
});

test("rollup: 90 days ending today, each day's colour by its worst time, uptime over measured time", () => {
  const now = at("2026-12-30T19:00:00Z");
  const months = {
    "2026-12": {
      days: {
        "2026-12-30": { a: { ok: 3000, degraded: 600, down: 0, none: 0 } },
        "2026-12-29": { a: { ok: 86_100, degraded: 0, down: 300, none: 0 } },
        "2026-12-28": { a: { ok: 0, degraded: 0, down: 0, none: 900 } },
      },
      incidents: [],
    },
  };
  const r = rollup(months, ["a", "b"], now);
  assert.equal(r.a.days.length, 90);
  assert.equal(r.a.days[0].day, "2026-10-02");
  assert.deepEqual(r.a.days.slice(-3).map((d) => d.status), ["none", "down", "degraded"]);
  assert.equal(r.a.uptime, (3000 + 600 + 86_100) / (3000 + 600 + 86_100 + 300));
  assert.equal(r.b.uptime, null);
  assert.deepEqual([...new Set(r.b.days.map((d) => d.status))], ["none"]);
});

test("the months the page reads, and incidents kept in the month they started, newest first", () => {
  assert.deepEqual(monthsBack(at("2026-12-30T19:00:00Z"), 90), ["2026-10", "2026-11", "2026-12"]);
  const months = {};
  const inc = { id: "x", component: "route:tfr", name: "TFRs", start: "2026-11-30T23:50:00.000Z", end: null, worst: "degraded", detail: "Slow.", lastDetail: "Slow." };
  recordIncidents(months, [inc]);
  recordIncidents(months, [{ ...inc, end: "2026-12-01T00:20:00.000Z", worst: "down" }]);
  recordIncidents(months, [{ ...inc, id: "y", start: "2026-12-30T10:00:00.000Z", end: "2026-12-30T10:10:00.000Z" }]);
  assert.equal(months["2026-11"].incidents.length, 1);
  assert.equal(months["2026-11"].incidents[0].worst, "down");
  assert.deepEqual(recentIncidents(months, at("2026-12-30T19:00:00Z")).map((i) => i.id), ["y", "x"]);
  // Older than 90 days: off the page.
  assert.deepEqual(recentIncidents(months, at("2027-04-15T00:00:00Z")).map((i) => i.id), []);
});
