// A gap is said (src/run.mjs `round`): a round that starts more than 15 minutes after the last tells Slack one line and
// lists the gap among the incidents — once per gap; a line Slack didn't take goes with the next round.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "../src/run.mjs";
import { startFakeSite, startFakeSlack } from "../fake/fakes.mjs";

const at = (s) => Date.parse(s);
const LINE = "• The checker was quiet from 02:09 to 03:12 UTC (1 h 3 min: GitHub didn't start it, or a run didn't finish); nothing was checked in that time.";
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
  const d = mkdtempSync(join(tmpdir(), "fc-status-gap-"));
  return { data: join(d, "data"), out: join(d, "site") };
};
const once = (d, now, extra = {}) => run({ ...d, site: site.url, webhook: slack.url, now, log: () => {}, repository: "FlightCloud-EFB/status", ...extra });
const json = (f) => JSON.parse(readFileSync(f, "utf8"));

test("a round after 63 quiet minutes: Slack hears one line, once; the incidents list the gap", async () => {
  site.reset();
  slack.messages.length = 0;
  const d = dirs();
  await once(d, at("2026-12-31T02:09:00Z"));
  const r = await once(d, at("2026-12-31T03:12:00Z"));
  assert.equal(slack.messages.length, 1);
  assert.equal(slack.messages[0].body.text, `FlightCloud status\n${LINE}\nhttps://status.flightcloud.com`);
  assert.deepEqual(r.gap, { from: "2026-12-31T02:09:00.000Z", to: "2026-12-31T03:12:00.000Z" });
  await once(d, at("2026-12-31T03:17:00Z"));
  assert.equal(slack.messages.length, 1);
  const gaps = json(join(d.data, "history", "2026-12.json")).incidents.filter((i) => i.component === "checker");
  assert.deepEqual(gaps, [{ id: "2026-12-31T02:09:00.000Z~checker", component: "checker", name: "The checker", start: "2026-12-31T02:09:00.000Z", end: "2026-12-31T03:12:00.000Z", worst: "gap", detail: "nothing was checked", lastDetail: "nothing was checked" }]);
  const page = readFileSync(join(d.out, "index.html"), "utf8");
  assert.match(page, /Dec 31, 02:09–03:12 UTC<\/p><p>The checker was quiet for 1 h 3 min: nothing was checked\.<\/p>/);
});

test("15 minutes or less is no gap, nor is the first run ever; just over 15 is one", async () => {
  site.reset();
  slack.messages.length = 0;
  const d = dirs();
  const first = await once(d, at("2026-12-31T02:09:00Z"));
  assert.equal(first.gap, undefined);
  assert.equal((await once(d, at("2026-12-31T02:24:00Z"))).gap, undefined);
  assert.equal(slack.messages.length, 0);
  const r = await once(d, at("2026-12-31T02:39:01Z"));
  assert.deepEqual(r.gap, { from: "2026-12-31T02:24:00.000Z", to: "2026-12-31T02:39:01.000Z" });
  assert.match(slack.messages[0].body.text, /The checker was quiet from 02:24 to 02:39 UTC \(15 min:/);
});

test("a gap line Slack didn't take goes with the next round, then never again", async () => {
  site.reset();
  slack.messages.length = 0;
  const d = dirs();
  await once(d, at("2026-12-31T02:09:00Z"));
  slack.refuse(500);
  try {
    const r = await once(d, at("2026-12-31T03:12:00Z"));
    assert.equal(r.delivered, false);
  } finally {
    slack.refuse(200);
  }
  await once(d, at("2026-12-31T03:17:00Z"));
  assert.equal(slack.messages.length, 1);
  assert.equal(slack.messages[0].body.text, `FlightCloud status\n${LINE}\nhttps://status.flightcloud.com`);
  await once(d, at("2026-12-31T03:22:00Z"));
  assert.equal(slack.messages.length, 1);
  assert.equal(json(join(d.data, "state.json")).pendingGap, null);
});

test("with no webhook the gap line is logged and dropped: a webhook set later doesn't hear of an old gap", async () => {
  site.reset();
  slack.messages.length = 0;
  const d = dirs();
  const logs = [];
  await once(d, at("2026-12-31T02:09:00Z"), { webhook: "" });
  await once(d, at("2026-12-31T03:12:00Z"), { webhook: "", log: (s) => logs.push(s) });
  assert.ok(logs.includes("Slack not configured; the message would be:"));
  assert.ok(logs.some((l) => l.includes("The checker was quiet from 02:09 to 03:12 UTC")));
  await once(d, at("2026-12-31T03:17:00Z"));
  assert.equal(slack.messages.length, 0);
});

test("a gap is measured from the last round, never the last deploy: a round 5 minutes after the last, the page deployed 50 minutes ago, is no gap (the coordinator's check)", async () => {
  site.reset();
  slack.messages.length = 0;
  const d = dirs();
  const { mkdirSync, writeFileSync } = await import("node:fs");
  mkdirSync(d.data, { recursive: true });
  writeFileSync(join(d.data, "state.json"), JSON.stringify({ v: 1, lastRun: "2026-12-31T02:55:00.000Z", lastDeploy: "2026-12-31T02:10:00.000Z", deployedDigest: null, components: {} }));
  const r = await once(d, at("2026-12-31T03:00:00Z"));
  assert.equal(r.gap, undefined);
  assert.equal(slack.messages.length, 0);
});
