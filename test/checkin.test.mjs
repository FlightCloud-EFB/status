// The dead man's switch outside GitHub (src/checkin.mjs): with SENTRY_CRON_URL set (a repository variable), each round
// checks in to that Sentry Cron Monitor — one GET with status=ok — so Sentry alerts when the check-ins stop. Off when unset;
// its URL never logged; a failure said in words and never fails the round.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkIn, checkInUrl } from "../src/checkin.mjs";
import { run } from "../src/run.mjs";
import { startFakeSite } from "../fake/fakes.mjs";

let site;
let monitor;
let hits = [];
let answer = 202;
before(async () => {
  site = await startFakeSite();
  monitor = createServer((req, res) => {
    hits.push({ method: req.method, url: req.url });
    res.writeHead(answer).end();
  });
  await new Promise((r) => monitor.listen(0, "127.0.0.1", r));
});
after(async () => {
  await site.close();
  await new Promise((r) => monitor.close(r));
});
const base = () => `http://127.0.0.1:${monitor.address().port}/api/1234/cron/flightcloud-status/abcdef0123456789/`;

test("the monitor's URL with status=ok (kept if already there); https only, or a local address for tests", () => {
  assert.equal(checkInUrl("https://o1.ingest.us.sentry.io/api/9/cron/flightcloud-status/abc/"), "https://o1.ingest.us.sentry.io/api/9/cron/flightcloud-status/abc/?status=ok");
  assert.equal(checkInUrl("https://o1.ingest.us.sentry.io/api/9/cron/x/abc/?status=ok"), "https://o1.ingest.us.sentry.io/api/9/cron/x/abc/?status=ok");
  assert.equal(checkInUrl("http://example.com/x"), null);
  assert.equal(checkInUrl("not a url"), null);
  assert.equal(checkInUrl("http://127.0.0.1:9/x"), "http://127.0.0.1:9/x?status=ok");
});

test("one GET per round with status=ok; its URL never logged", async () => {
  hits = [];
  const logs = [];
  assert.deepEqual(await checkIn(base(), { log: (s) => logs.push(s) }), { sent: true });
  assert.deepEqual(hits, [{ method: "GET", url: "/api/1234/cron/flightcloud-status/abcdef0123456789/?status=ok" }]);
  assert.deepEqual(logs, ["Sentry check-in sent."]);
  // Through a whole round.
  hits = [];
  const d = mkdtempSync(join(tmpdir(), "fc-status-checkin-"));
  const runLogs = [];
  await run({ data: join(d, "data"), site: site.url, webhook: "", log: (s) => runLogs.push(s), checkin: base() });
  assert.equal(hits.length, 1);
  const said = runLogs.join("\n");
  assert.equal(said.includes(`:${monitor.address().port}`) || said.includes("/cron/") || said.includes("abcdef0123456789"), false);
  assert.ok(runLogs.includes("Sentry check-in sent."));
});

test("off when unset: no request at all", async () => {
  hits = [];
  const logs = [];
  assert.deepEqual(await checkIn("", { log: (s) => logs.push(s) }), { sent: false, reason: "off" });
  assert.deepEqual(await checkIn(undefined, { log: (s) => logs.push(s) }), { sent: false, reason: "off" });
  const d = mkdtempSync(join(tmpdir(), "fc-status-checkin-"));
  await run({ data: join(d, "data"), site: site.url, webhook: "", log: () => {} });
  assert.deepEqual(hits, []);
  assert.deepEqual(logs, []);
});

test("a refused or unreachable check-in, or a URL that isn't one, is said in words and never fails the round", async () => {
  const logs = [];
  answer = 403;
  try {
    assert.deepEqual(await checkIn(base(), { log: (s) => logs.push(s) }), { sent: false, reason: "HTTP 403" });
  } finally {
    answer = 202;
  }
  assert.deepEqual(await checkIn("http://127.0.0.1:9/x/", { log: (s) => logs.push(s) }), { sent: false, reason: "no answer" });
  assert.deepEqual(await checkIn("http://example.com/x", { log: (s) => logs.push(s) }), { sent: false, reason: "not https" });
  assert.deepEqual(logs, ["Sentry check-in not delivered: HTTP 403", "Sentry check-in not delivered: no answer", "Sentry check-in not sent: SENTRY_CRON_URL isn't an https address."]);
  const d = mkdtempSync(join(tmpdir(), "fc-status-checkin-"));
  const r = await run({ data: join(d, "data"), site: site.url, webhook: "", log: () => {}, checkin: "http://127.0.0.1:9/x/" });
  assert.deepEqual(r.checkin, { sent: false, reason: "no answer" });
});
