// The Slack test message (Actions → Check FlightCloud → Run workflow → "Send a Slack test message"): asked for by hand
// only, sent once, through the same rules as an alert's, changing nothing the checker keeps.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sendTest, testMessage } from "../src/slack.mjs";
import { run, slackTestRequested } from "../src/run.mjs";
import { startFakeSite, startFakeSlack } from "../fake/fakes.mjs";

const T0 = Date.parse("2026-12-30T23:55:00Z");
const MIN = 60_000;
const TEST_LINE = "Test from FlightCloud status: Slack alerts are connected. https://status.flightcloud.com";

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

const dir = () => join(mkdtempSync(join(tmpdir(), "fc-status-test-")), "data");
/** Every file a run keeps, its measured answer times blanked (they differ run to run). */
const files = (d) => {
  const read = (f) => readFileSync(f, "utf8").replace(/Answered in \d+ ms\./g, "Answered in # ms.");
  return Object.fromEntries([["state.json", read(join(d, "state.json"))], ["status.json", read(join(d, "status.json"))], ...readdirSync(join(d, "history")).map((f) => [f, read(join(d, "history", f))])]);
};

test("the words: one line and the page; one more when the same run also found something", () => {
  assert.deepEqual(testMessage(0), { text: TEST_LINE });
  assert.deepEqual(testMessage(1), { text: `${TEST_LINE}\nThis run also found 1 change to report, in its own message.` });
  assert.deepEqual(testMessage(3), { text: `${TEST_LINE}\nThis run also found 3 changes to report, in their own message.` });
});

test("sent once, as JSON, to the webhook; its address never logged", async () => {
  slack.messages.length = 0;
  const logs = [];
  assert.deepEqual(await sendTest(0, { webhook: slack.url, log: (s) => logs.push(s) }), { delivered: true });
  assert.equal(slack.messages.length, 1);
  assert.equal(slack.messages[0].contentType, "application/json");
  assert.deepEqual(slack.messages[0].body, { text: TEST_LINE });
  assert.deepEqual(logs, ["Slack test sent."]);
});

test("a failed delivery is said in words and never thrown; the address never said", async () => {
  const logs = [];
  slack.refuse(404);
  try {
    assert.deepEqual(await sendTest(0, { webhook: slack.url, log: (s) => logs.push(s) }), { delivered: false, reason: "HTTP 404" });
  } finally {
    slack.refuse(200);
  }
  assert.deepEqual(await sendTest(0, { webhook: "http://127.0.0.1:9/services/x", log: (s) => logs.push(s) }), { delivered: false, reason: "no answer" });
  assert.deepEqual(logs, ["Slack test not delivered: HTTP 404", "Slack test not delivered: no answer"]);
  assert.equal(logs.join("\n").includes("127.0.0.1") || logs.join("\n").includes("/services/"), false);
});

test("no webhook: 'Slack not configured', the message logged, nothing thrown", async () => {
  const logs = [];
  assert.deepEqual(await sendTest(0, { webhook: "", log: (s) => logs.push(s) }), { delivered: false, reason: "not configured" });
  assert.deepEqual(logs, ["Slack not configured; the test message would be:", TEST_LINE]);
});

test("only a run asked for by hand sends it: the input passed through as SLACK_TEST, never on a schedule", () => {
  assert.equal(slackTestRequested({ SLACK_TEST: "1", GITHUB_EVENT_NAME: "workflow_dispatch" }), true);
  assert.equal(slackTestRequested({ SLACK_TEST: "1" }), true); // a local run
  assert.equal(slackTestRequested({ SLACK_TEST: "1", GITHUB_EVENT_NAME: "schedule" }), false);
  assert.equal(slackTestRequested({ SLACK_TEST: "", GITHUB_EVENT_NAME: "workflow_dispatch" }), false);
  assert.equal(slackTestRequested({ GITHUB_EVENT_NAME: "workflow_dispatch" }), false);
  // The workflow: a boolean input, off by default, passed only on a run by hand.
  const yml = readFileSync(new URL("../.github/workflows/check.yml", import.meta.url), "utf8");
  assert.match(yml, /workflow_dispatch:\n\s+inputs:\n(?:.*\n)*?\s+slack_test:\n\s+description: "Send a Slack test message"\n\s+type: boolean\n\s+default: false\n/);
  assert.match(yml, /SLACK_TEST: \$\{\{ github\.event_name == 'workflow_dispatch' && inputs\.slack_test && '1' \|\| '' \}\}/);
});

test("a run asked to send it: the normal check, the test message once, and nothing it keeps changed", async () => {
  site.reset();
  slack.messages.length = 0;
  const [a, b] = [dir(), dir()];
  const base = { site: site.url, webhook: slack.url, log: () => {}, repository: "FlightCloud-EFB/status" };
  const plain = await run({ ...base, data: a, now: T0 });
  const tested = await run({ ...base, data: b, now: T0, slackTest: true });
  assert.equal(slack.messages.length, 1);
  assert.deepEqual(slack.messages[0].body, { text: TEST_LINE });
  assert.deepEqual(tested.slackTest, { delivered: true });
  assert.equal(plain.slackTest, undefined);
  // The same check either way: every file it keeps byte for byte (but the measured times), nothing marked as told.
  assert.deepEqual(files(b), files(a));
  assert.equal(Object.values(tested.state.components).some((c) => c.notified || c.incident), false);
});

test("with real events in the same run: their message as ever, then the test with its extra line; only the real ones marked", async () => {
  site.reset();
  slack.messages.length = 0;
  const d = dir();
  const base = { site: site.url, webhook: slack.url, log: () => {}, repository: "FlightCloud-EFB/status", data: d };
  site.set("/api/tfr", { status: 502, body: "{}" });
  await run({ ...base, now: T0 });
  const r = await run({ ...base, now: T0 + 5 * MIN, slackTest: true });
  assert.equal(slack.messages.length, 2);
  assert.match(slack.messages[0].body.text, /^FlightCloud status\n• TFRs is down: Answered HTTP 502\./);
  assert.equal(slack.messages[1].body.text, `${TEST_LINE}\nThis run also found 1 change to report, in its own message.`);
  assert.deepEqual(Object.entries(r.state.components).filter(([, c]) => c.notified).map(([id]) => id), ["route:tfr"]);
  site.reset();
});

test("Slack refusing the round's alert but taking the test: the alert isn't marked as told, and is sent again next run", async () => {
  site.reset();
  slack.messages.length = 0;
  const d = dir();
  let posts = 0;
  // A Slack that refuses its first message only (a passing fault), then takes the rest.
  const flaky = async (url, init) => (String(url) === slack.url && ++posts === 1 ? new Response("no", { status: 500 }) : fetch(url, init));
  const base = { site: site.url, webhook: slack.url, log: () => {}, data: d, fetchImpl: flaky };
  site.set("/api/tfr", { status: 502, body: "{}" });
  await run({ ...base, now: T0 });
  const r = await run({ ...base, now: T0 + 5 * MIN, slackTest: true });
  assert.equal(r.delivered, false);
  assert.deepEqual(r.slackTest, { delivered: true });
  assert.equal(r.state.components["route:tfr"].notified, null);
  // The next run says it again.
  const next = await run({ ...base, now: T0 + 10 * MIN });
  assert.deepEqual(next.events.map((e) => `${e.type}:${e.id}`), ["alert:route:tfr"]);
  assert.equal(next.delivered, true);
  site.reset();
});

test("a failed test delivery or no webhook never fails the run", async () => {
  site.reset();
  slack.refuse(500);
  try {
    const r = await run({ site: site.url, webhook: slack.url, log: () => {}, data: dir(), now: T0, slackTest: true });
    assert.deepEqual(r.slackTest, { delivered: false, reason: "HTTP 500" });
  } finally {
    slack.refuse(200);
  }
  const logs = [];
  const r = await run({ site: site.url, webhook: "", log: (s) => logs.push(s), data: dir(), now: T0, slackTest: true });
  assert.deepEqual(r.slackTest, { delivered: false, reason: "not configured" });
  assert.ok(logs.includes("Slack not configured; the test message would be:"));
});
