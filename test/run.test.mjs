// Whole runs (src/run.mjs) against the fake FlightCloud and the fake Slack: healthy; a component down twice (Slack told
// on the second run), the page and the files; recovery; the deploy rule; the health report gone.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pageDigest, run, shouldDeploy } from "../src/run.mjs";
import { healthWith, startFakeSite, startFakeSlack } from "../fake/fakes.mjs";

const T0 = Date.parse("2026-12-30T18:50:00Z");
const MIN = 60_000;
let site;
let slack;
before(async () => {
  site = await startFakeSite();
  slack = await startFakeSlack();
});
after(async () => {
  await site.close();
  await slack.close();
});

const dirs = () => {
  const d = mkdtempSync(join(tmpdir(), "fc-status-"));
  return { data: join(d, "data"), out: join(d, "site") };
};
const once = (d, now, extra = {}) => run({ ...d, site: site.url, webhook: slack.url, now, log: () => {}, repository: "FlightCloud-EFB/status", ...extra });
const json = (f) => JSON.parse(readFileSync(f, "utf8"));

test("healthy, then a component down twice: Slack told once on the second run, the page and the files say so; then recovered", async () => {
  site.reset();
  slack.messages.length = 0;
  const d = dirs();
  const r1 = await once(d, T0);
  assert.equal(r1.events.length, 0);
  assert.equal(Object.values(r1.state.components).every((c) => c.status === "ok"), true);
  assert.equal(Object.keys(r1.state.components).length, 7 + 16);
  assert.equal(r1.deploy, true); // never deployed

  site.set("/api/health", healthWith({ radar: { status: "down", detail: "NOAA's radar frame list couldn't be read (MRMS)." } }));
  const r2 = await once(d, T0 + 5 * MIN);
  assert.equal(r2.state.components["data:radar"].status, "degraded");
  assert.equal(slack.messages.length, 0);
  const r3 = await once(d, T0 + 10 * MIN);
  assert.equal(r3.state.components["data:radar"].status, "down");
  assert.equal(slack.messages.length, 1);
  assert.equal(slack.messages[0].body.text, "FlightCloud status\n• Radar is down: NOAA's radar frame list couldn't be read (MRMS). Since 18:55 UTC.\nhttps://status.flightcloud.com");
  assert.equal(r3.deploy, true); // a status changed on the page

  // The files: the state, the public status, this month's history with the incident.
  const status = json(join(d.data, "status.json"));
  assert.equal(status.overall, "down");
  assert.deepEqual(status.components["data:radar"], { name: "Radar", group: "data", status: "down", detail: "NOAA's radar frame list couldn't be read (MRMS).", since: "2026-12-30T18:55:00.000Z", lastChecked: "2026-12-30T19:00:00.000Z", stale: false });
  const month = json(join(d.data, "history", "2026-12.json"));
  assert.equal(month.incidents.length, 1);
  assert.equal(month.incidents[0].end, null);
  assert.deepEqual(month.days["2026-12-30"]["data:radar"], { ok: 300, degraded: 300, down: 0, none: 0 });
  const page = readFileSync(join(d.out, "index.html"), "utf8");
  assert.match(page, /Something is down/);
  assert.match(page, /data-id="data:radar"[\s\S]*?<span class="pill down">Down<\/span>/);
  assert.deepEqual(readdirSync(d.out).sort(), [".nojekyll", "CNAME", "index.html", "status.json"]);
  assert.equal(readFileSync(join(d.out, "CNAME"), "utf8"), "status.flightcloud.com\n");

  // Still down: no message; then the report ok again: recovered, out 15 min (18:55 to 19:10).
  const r4 = await once(d, T0 + 15 * MIN);
  assert.equal(r4.events.length, 0);
  assert.equal(r4.deploy, false); // nothing on the page changed and it's under an hour
  site.reset();
  const r5 = await once(d, T0 + 20 * MIN);
  assert.equal(slack.messages.length, 2);
  assert.equal(slack.messages[1].body.text, "FlightCloud status\n• Recovered: Radar is working again after 15 min (down since 18:55 UTC).\nhttps://status.flightcloud.com");
  assert.equal(r5.state.components["data:radar"].notified, null);
  const closed = json(join(d.data, "history", "2026-12.json")).incidents[0];
  assert.deepEqual([closed.start, closed.end, closed.worst], ["2026-12-30T18:55:00.000Z", "2026-12-30T19:10:00.000Z", "down"]);
  assert.match(readFileSync(join(d.out, "index.html"), "utf8"), /Radar was down for 15 min: NOAA's radar frame list couldn't be read \(MRMS\)\./);
});

test("the health report gone: one component down, its parts kept as last seen and marked stale — not 16 messages", async () => {
  site.reset();
  slack.messages.length = 0;
  const d = dirs();
  await once(d, T0);
  site.set("/api/health", { status: 500, body: "<html>error</html>", type: "text/html" });
  await once(d, T0 + 5 * MIN);
  const r = await once(d, T0 + 10 * MIN);
  assert.equal(slack.messages.length, 1);
  assert.equal(slack.messages[0].body.text.split("\n").length, 3);
  assert.match(slack.messages[0].body.text, /Health report is down: Answered HTTP 500\./);
  assert.equal(r.state.components["data:gairmets"].stale, true);
  assert.equal(r.state.components["data:gairmets"].status, "ok");
  assert.match(readFileSync(join(d.out, "index.html"), "utf8"), /\(Not checked in the last run\.\)/);
});

test("a slow health report (a fresh instance): the page says so at once, Slack only when it's slow a third time in a row", async () => {
  site.reset();
  slack.messages.length = 0;
  const d = dirs();
  const slowHealth = { ...healthWith({}), delayMs: 300 };
  site.set("/api/health", slowHealth);
  const opts = { checkOptions: { slowMs: 200 } };
  const r1 = await once(d, T0, opts);
  assert.equal(r1.state.components["site:health"].status, "degraded");
  assert.match(r1.state.components["site:health"].detail, /^Slow: answered in \d{3} ms\.$/);
  await once(d, T0 + 5 * MIN, opts);
  assert.equal(slack.messages.length, 0);
  // A fast one between: the count starts again.
  site.reset();
  await once(d, T0 + 10 * MIN, opts);
  site.set("/api/health", slowHealth);
  await once(d, T0 + 15 * MIN, opts);
  await once(d, T0 + 20 * MIN, opts);
  assert.equal(slack.messages.length, 0);
  await once(d, T0 + 25 * MIN, opts);
  assert.equal(slack.messages.length, 1);
  assert.match(slack.messages[0].body.text, /^FlightCloud status\n• Health report is degraded: Slow: answered in \d{3} ms\. Since 19:05 UTC\.\nhttps:\/\/status\.flightcloud\.com$/);
  site.reset();
});

test("Slack absent: the run carries on and says so; nothing marked, so the first run with Slack says what's wrong", async () => {
  site.reset();
  site.set("/api/tfr", { status: 502, body: "{}" });
  const d = dirs();
  const logs = [];
  await run({ ...d, site: site.url, webhook: "", now: T0, log: (s) => logs.push(s) });
  const r = await run({ ...d, site: site.url, webhook: "", now: T0 + 5 * MIN, log: (s) => logs.push(s) });
  assert.equal(r.delivered, false);
  assert.ok(logs.includes("Slack not configured; the message would be:"));
  assert.ok(logs.some((l) => /^Checked .* 1 down; 1 for Slack \(not sent: not configured\)/.test(l)));
  slack.messages.length = 0;
  await once(d, T0 + 10 * MIN);
  assert.equal(slack.messages.length, 1);
  assert.match(slack.messages[0].body.text, /TFRs is down: Answered HTTP 502\. Since 18:50 UTC\./);
  site.reset();
});

test("deploy: when the page's statuses, incidents or day change, after an hour, on a code change; otherwise not", () => {
  const state = { lastDeploy: "2026-12-30T18:00:00.000Z", deployedDigest: "d", components: { a: { status: "ok" } } };
  const now = Date.parse("2026-12-30T18:30:00Z");
  const digest = pageDigest(state, [], now);
  assert.equal(shouldDeploy({ ...state, deployedDigest: digest }, digest, now), false);
  assert.equal(shouldDeploy({ ...state, deployedDigest: digest }, digest, Date.parse("2026-12-30T19:00:00Z")), true);
  assert.equal(shouldDeploy(state, digest, now), true);
  assert.equal(shouldDeploy({ ...state, deployedDigest: digest }, digest, now, true), true);
  assert.equal(shouldDeploy({ ...state, lastDeploy: null }, digest, now), true);
  assert.notEqual(pageDigest({ components: { a: { status: "down" } } }, [], now), digest);
  assert.notEqual(pageDigest(state, [], Date.parse("2026-12-31T00:01:00Z")), digest);
  assert.notEqual(pageDigest(state, [{ id: "i", worst: "down", end: null }], now), digest);
});
