// Slack: one short, plain message per round with a line for each event, through an incoming webhook (SLACK_WEBHOOK_URL,
// a repository secret). The webhook's address is never logged or written anywhere.

import { PAGE_URL } from "./config.mjs";
import { duration, utc, when } from "./words.mjs";

const WORD = { down: "down", degraded: "degraded" };

/** "18:50 UTC" today, else "Dec 29, 18:50 UTC". */
const since = (iso, now) => {
  const t = Date.parse(iso);
  return new Date(t).toISOString().slice(0, 10) === new Date(now).toISOString().slice(0, 10) ? utc(t) : when(t);
};

/** "02:09 to 03:12 UTC" on one day, else "Dec 30, 23:50 UTC to Dec 31, 01:10 UTC". */
function span(fromIso, toIso) {
  const [a, b] = [Date.parse(fromIso), Date.parse(toIso)];
  return new Date(a).toISOString().slice(0, 10) === new Date(b).toISOString().slice(0, 10) ? `${utc(a).replace(" UTC", "")} to ${utc(b)}` : `${when(a)} to ${when(b)}`;
}

/** One event in one line. */
export function line(e, now) {
  if (e.type === "gap") return `The checker was quiet from ${span(e.from, e.to)} (${duration(Date.parse(e.to) - Date.parse(e.from))}: GitHub didn't start it, or a run didn't finish); nothing was checked in that time.`;
  if (e.type === "recovered") return `Recovered: ${e.name} is working again after ${duration(e.outMs)} (${WORD[e.worst] ?? "out"} since ${since(e.since, now)}).`;
  if (e.type === "reminder") return `Still ${WORD[e.status]} after ${duration(now - Date.parse(e.since))}: ${e.name} — ${e.detail} Since ${since(e.since, now)}.`;
  if (e.type === "changed") return `${e.name} is now ${WORD[e.status]}: ${e.detail} Since ${since(e.since, now)}.`;
  return `${e.name} is ${WORD[e.status]}: ${e.detail} Since ${since(e.since, now)}.`;
}

/** The message: a line per event (the worst first), then the status page. */
export function message(events, now, pageUrl = PAGE_URL) {
  const order = { gap: -1, alert: 0, changed: 0, reminder: 1, recovered: 2 };
  const rank = { down: 0, degraded: 1, ok: 2 };
  const sorted = [...events].sort((a, b) => order[a.type] - order[b.type] || (rank[a.status] ?? 0) - (rank[b.status] ?? 0) || (a.name ?? "").localeCompare(b.name ?? ""));
  return { text: [`FlightCloud status`, ...sorted.map((e) => `• ${line(e, now)}`), pageUrl].join("\n") };
}

/**
 * Sends the round's events; resolves whether they were delivered. No webhook: "Slack not configured", the message
 * logged, nothing delivered. A failed post is logged by its status only and tried again next round.
 */
export async function notify(events, now, { webhook = process.env.SLACK_WEBHOOK_URL, fetchImpl = fetch, log = console.log, pageUrl = PAGE_URL } = {}) {
  if (!events.length) return { delivered: false, reason: "nothing to say" };
  const body = message(events, now, pageUrl);
  if (!webhook) {
    log("Slack not configured; the message would be:");
    log(body.text);
    return { delivered: false, reason: "not configured" };
  }
  try {
    const res = await fetchImpl(webhook, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000) });
    if (!res.ok) {
      log(`Slack refused the message (HTTP ${res.status}); it will be sent again next run.`);
      return { delivered: false, reason: `HTTP ${res.status}` };
    }
    log(`Slack: sent ${events.length} ${events.length === 1 ? "line" : "lines"}.`);
    log(body.text);
    return { delivered: true };
  } catch (e) {
    log(`Slack didn't answer (${e?.name ?? "error"}); the message will be sent again next run.`);
    return { delivered: false, reason: "no answer" };
  }
}

// MARK: The test message (a run asked for by hand: Actions → Check FlightCloud → Run workflow → "Send a Slack test message")

/** "Test from FlightCloud status: …" and the page; one more line when the same run also found something to report. */
export function testMessage(eventCount, pageUrl = PAGE_URL) {
  const lines = [`Test from FlightCloud status: Slack alerts are connected. ${pageUrl}`];
  if (eventCount > 0) lines.push(`This run also found ${eventCount} ${eventCount === 1 ? "change" : "changes"} to report, in ${eventCount === 1 ? "its" : "their"} own message.`);
  return { text: lines.join("\n") };
}

/**
 * Sends the test message once. It changes nothing the checker keeps: no state, no incident, nothing marked as told. The
 * same rules as `notify`: the webhook's address never logged or written; a failed delivery said in words, never thrown;
 * no webhook "Slack not configured" and the message logged.
 */
export async function sendTest(eventCount, { webhook = process.env.SLACK_WEBHOOK_URL, fetchImpl = fetch, log = console.log, pageUrl = PAGE_URL } = {}) {
  const body = testMessage(eventCount, pageUrl);
  if (!webhook) {
    log("Slack not configured; the test message would be:");
    log(body.text);
    return { delivered: false, reason: "not configured" };
  }
  try {
    const res = await fetchImpl(webhook, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000) });
    if (!res.ok) {
      log(`Slack test not delivered: HTTP ${res.status}`);
      return { delivered: false, reason: `HTTP ${res.status}` };
    }
    log("Slack test sent.");
    return { delivered: true };
  } catch {
    log("Slack test not delivered: no answer");
    return { delivered: false, reason: "no answer" };
  }
}
