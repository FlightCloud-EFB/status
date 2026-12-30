// The checks (src/checks.mjs) against a fake FlightCloud on this machine (fake/fakes.mjs): what each answer says, the
// health report's components in its own words, the time limit, the user agent. No network.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { judgeAnswer, runChecks } from "../src/checks.mjs";
import { HEALTH_CHECK, SITE_CHECKS, TIMING } from "../src/config.mjs";
import { healthWith, startFakeSite } from "../fake/fakes.mjs";

let site;
before(async () => (site = await startFakeSite()));
after(() => site.close());

const byId = (list) => Object.fromEntries(list.map((o) => [o.id, o]));

test("everything as recorded: every page, route and health component ok", async () => {
  site.reset();
  const o = byId(await runChecks(site.url));
  assert.deepEqual(Object.keys(o).slice(0, 7), ["site:home", "site:map", "route:advisories", "route:tfr", "route:frames", "route:notams", "site:health"]);
  assert.equal(Object.keys(o).filter((k) => k.startsWith("data:")).length, 16);
  for (const x of Object.values(o)) assert.equal(x.result, "ok", `${x.id}: ${x.detail}`);
  assert.match(o["site:home"].detail, /^Answered in \d+ ms\.$/);
  assert.equal(o["data:gairmets"].detail, "4 snapshots, 1800Z to 0300Z · read 0 min ago.");
  assert.equal(o["data:gairmets"].name, "G-AIRMETs");
  // Every request named generically.
  assert.ok(site.hits.every((h) => h.userAgent === "FlightCloud-status-check"));
});

test("the health report's own words: degraded is degraded, down is a failure", async () => {
  site.reset();
  site.set("/api/health", healthWith({ gairmets: { status: "degraded", detail: "Missing the 2100Z hour (AWC didn't answer it) · read 1 min ago." }, radar: { status: "down", detail: "NOAA's radar frame list couldn't be read (MRMS)." } }));
  const o = byId(await runChecks(site.url));
  assert.deepEqual([o["data:gairmets"].result, o["data:gairmets"].detail], ["degraded", "Missing the 2100Z hour (AWC didn't answer it) · read 1 min ago."]);
  assert.deepEqual([o["data:radar"].result, o["data:radar"].detail], ["fail", "NOAA's radar frame list couldn't be read (MRMS)."]);
  assert.equal(o["site:health"].result, "ok");
});

test("a route failing, answering without its data or slowly; the health report missing", async () => {
  site.reset();
  site.set("/api/tfr", { status: 502, body: JSON.stringify({ error: "TFRs couldn't be loaded from the FAA." }) });
  site.set("/api/weather/frames", { status: 200, body: "{}" });
  site.set("/map", { status: 200, body: "<!DOCTYPE html><html><body>ok</body></html>", type: "text/html", delayMs: 300 });
  site.set("/api/health", { status: 404, body: "<html>not found</html>", type: "text/html" });
  const o = byId(await runChecks(site.url, { slowMs: 200 }));
  assert.deepEqual([o["route:tfr"].result, o["route:tfr"].detail], ["fail", "Answered HTTP 502 (TFRs couldn't be loaded from the FAA)."]);
  assert.deepEqual([o["route:frames"].result, o["route:frames"].detail], ["fail", "Answered without its data."]);
  assert.equal(o["site:map"].result, "slow");
  assert.match(o["site:map"].detail, /^Slow: answered in \d{3} ms\.$/);
  assert.deepEqual([o["site:health"].result, o["site:health"].detail], ["fail", "Answered HTTP 404."]);
  // No report: its components aren't observed at all (they keep their last state, stale).
  assert.equal(Object.keys(o).some((k) => k.startsWith("data:")), false);
});

test("an answer that never comes is a failure at the time limit", async () => {
  site.reset();
  site.set("/api/weather/advisories", { hang: true });
  const t0 = performance.now();
  const o = byId(await runChecks(site.url, { timeoutMs: 400 }));
  assert.ok(performance.now() - t0 < 2000);
  assert.deepEqual([o["route:advisories"].result, o["route:advisories"].detail], ["fail", "No answer in 0.4 s."]);
});

test("judging an answer: nothing at all, a page that isn't one, JSON that isn't", () => {
  const page = { expect: "html" };
  const json = { expect: () => true };
  assert.deepEqual(judgeAnswer(page, { status: 0, error: "network", ms: 3 }), { result: "fail", detail: "Couldn't connect." });
  assert.deepEqual(judgeAnswer(page, { status: 0, error: "timeout", ms: 15000 }), { result: "fail", detail: "No answer in 15 s." });
  assert.deepEqual(judgeAnswer(page, { status: 200, body: "hello", ms: 3 }), { result: "fail", detail: "Answered without a page." });
  assert.deepEqual(judgeAnswer(json, { status: 200, body: "<html>", ms: 3 }), { result: "fail", detail: "Answered with something other than JSON." });
  assert.deepEqual(judgeAnswer(json, { status: 503, body: JSON.stringify({ reason: "outdated" }), ms: 3 }), { result: "fail", detail: "Answered HTTP 503 (outdated)." });
  assert.deepEqual(judgeAnswer(json, { status: 200, body: "{}", ms: 6200 }), { result: "slow", detail: "Slow: answered in 6.2 s.", json: {} });
  assert.equal(judgeAnswer(json, { status: 200, body: "{}", ms: 340 }).detail, "Answered in 340 ms.");
});

test("each check's own slow mark, fitted to its measured cold answer; the 15 s limit the same for all", () => {
  const marks = Object.fromEntries([...SITE_CHECKS, HEALTH_CHECK].map((c) => [c.id, c.slowMs]));
  assert.deepEqual(marks, {
    "site:home": 5_000,
    "site:map": 5_000,
    "route:advisories": 10_000,
    "route:tfr": 10_000,
    "route:frames": 8_000,
    "route:notams": 8_000,
    "site:health": 10_000,
  });
  assert.equal(TIMING.timeoutMs, 15_000);
  assert.equal(TIMING.slowConfirm, 3);
  const report = JSON.stringify({ v: 1, components: { radar: { name: "Radar", status: "ok", detail: "Fine." } } });
  // The health report limits itself to about 9 s (a cold start): ok under 10 s, slow past it.
  assert.equal(judgeAnswer(HEALTH_CHECK, { status: 200, body: report, ms: 9_200 }).result, "ok");
  assert.deepEqual(judgeAnswer(HEALTH_CHECK, { status: 200, body: report, ms: 10_400 }).detail, "Slow: answered in 10.4 s.");
  const tfr = SITE_CHECKS.find((c) => c.id === "route:tfr");
  assert.equal(judgeAnswer(tfr, { status: 200, body: JSON.stringify({ tfrs: [] }), ms: 6_000 }).result, "ok");
  const home = SITE_CHECKS.find((c) => c.id === "site:home");
  assert.equal(judgeAnswer(home, { status: 200, body: "<html>", ms: 5_500 }).result, "slow");
  // A test's override wins over every check's own.
  assert.equal(judgeAnswer(HEALTH_CHECK, { status: 200, body: report, ms: 300 }, { slowMs: 200 }).result, "slow");
});
