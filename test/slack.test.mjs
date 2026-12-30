// Slack (src/slack.mjs) through a fake incoming webhook on this machine: the words, one message a round, Slack absent,
// Slack refusing; the webhook's address never logged.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { line, message, notify } from "../src/slack.mjs";
import { startFakeSlack } from "../fake/fakes.mjs";

const NOW = Date.parse("2026-12-30T21:00:00Z");
const ev = (o) => ({ id: "data:gairmets", name: "G-AIRMETs", status: "down", detail: "Missing the 2100Z hour (AWC didn't answer it) · read 1 min ago.", since: "2026-12-30T18:50:00.000Z", at: new Date(NOW).toISOString(), type: "alert", ...o });

let slack;
before(async () => (slack = await startFakeSlack()));
after(() => slack.close());

test("the lines: what's wrong in the report's words, since when; reminders and recoveries with durations", () => {
  assert.equal(line(ev(), NOW), "G-AIRMETs is down: Missing the 2100Z hour (AWC didn't answer it) · read 1 min ago. Since 18:50 UTC.");
  assert.equal(line(ev({ type: "changed", status: "degraded" }), NOW), "G-AIRMETs is now degraded: Missing the 2100Z hour (AWC didn't answer it) · read 1 min ago. Since 18:50 UTC.");
  assert.equal(line(ev({ type: "reminder" }), NOW), "Still down after 2 h 10 min: G-AIRMETs — Missing the 2100Z hour (AWC didn't answer it) · read 1 min ago. Since 18:50 UTC.");
  assert.equal(line(ev({ type: "recovered", status: "ok", worst: "down", outMs: 2 * 3600_000 + 10 * 60_000 }), NOW), "Recovered: G-AIRMETs is working again after 2 h 10 min (down since 18:50 UTC).");
  // A span begun on another day names the day.
  assert.equal(line(ev({ since: "2026-12-29T23:00:00.000Z" }), NOW).endsWith("Since Dec 29, 23:00 UTC."), true);
});

test("one message a round, the worst first, then the status page", () => {
  const m = message([ev({ type: "recovered", name: "TFRs", status: "ok", worst: "degraded", outMs: 600_000 }), ev({ name: "Radar", status: "degraded", detail: "The newest radar frame is 16 min old." }), ev()], NOW);
  assert.deepEqual(m.text.split("\n"), [
    "FlightCloud status",
    "• G-AIRMETs is down: Missing the 2100Z hour (AWC didn't answer it) · read 1 min ago. Since 18:50 UTC.",
    "• Radar is degraded: The newest radar frame is 16 min old. Since 18:50 UTC.",
    "• Recovered: TFRs is working again after 10 min (degraded since 18:50 UTC).",
    "https://status.flightcloud.com",
  ]);
});

test("posted as JSON to the webhook; delivered", async () => {
  const logs = [];
  const r = await notify([ev()], NOW, { webhook: slack.url, log: (s) => logs.push(s) });
  assert.deepEqual(r, { delivered: true });
  assert.equal(slack.messages.length, 1);
  assert.equal(slack.messages[0].contentType, "application/json");
  assert.match(slack.messages[0].body.text, /^FlightCloud status\n• G-AIRMETs is down/);
  assert.equal(logs.join("\n").includes(slack.url), false);
  assert.equal(logs.join("\n").includes("/services/"), false);
});

test("Slack absent: 'Slack not configured', the message logged, nothing delivered, nothing thrown", async () => {
  const logs = [];
  const r = await notify([ev()], NOW, { webhook: "", log: (s) => logs.push(s) });
  assert.deepEqual(r, { delivered: false, reason: "not configured" });
  assert.equal(logs[0], "Slack not configured; the message would be:");
  assert.match(logs[1], /G-AIRMETs is down/);
});

test("Slack refusing or unreachable: not delivered (tried again next round), its address never said", async () => {
  slack.refuse(500);
  const logs = [];
  assert.deepEqual(await notify([ev()], NOW, { webhook: slack.url, log: (s) => logs.push(s) }), { delivered: false, reason: "HTTP 500" });
  slack.refuse(200);
  assert.deepEqual(await notify([ev()], NOW, { webhook: "http://127.0.0.1:9/services/x", log: (s) => logs.push(s) }), { delivered: false, reason: "no answer" });
  assert.equal(logs.some((l) => l.includes("127.0.0.1") || l.includes("/services/")), false);
  assert.deepEqual(await notify([], NOW, { webhook: slack.url }), { delivered: false, reason: "nothing to say" });
});
