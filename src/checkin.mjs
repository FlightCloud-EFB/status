// A dead man's switch outside GitHub: with SENTRY_CRON_URL set (a repository variable, not a secret: a Sentry Cron
// Monitor's check-in address), each round sends one GET with status=ok, so Sentry tells Slack (through its own
// integration) when the check-ins stop — GitHub not starting the checker, or the checker failing. Off when unset. No SDK.
// The address is never logged or written; a failure is said in words and never fails the round.

const LOCAL = new Set(["127.0.0.1", "localhost"]);

/** The check-in address with status=ok (kept if it's there), or null when it isn't an https address (a local one for tests). */
export function checkInUrl(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && LOCAL.has(url.hostname))) return null;
  if (!url.searchParams.has("status")) url.searchParams.set("status", "ok");
  return url.toString();
}

export async function checkIn(raw, { fetchImpl = fetch, log = console.log } = {}) {
  if (!raw) return { sent: false, reason: "off" };
  const url = checkInUrl(raw);
  if (!url) {
    log("Sentry check-in not sent: SENTRY_CRON_URL isn't an https address.");
    return { sent: false, reason: "not https" };
  }
  try {
    const res = await fetchImpl(url, { method: "GET", signal: AbortSignal.timeout(10_000) });
    if (!res.ok) {
      log(`Sentry check-in not delivered: HTTP ${res.status}`);
      return { sent: false, reason: `HTTP ${res.status}` };
    }
    log("Sentry check-in sent.");
    return { sent: true };
  } catch {
    log("Sentry check-in not delivered: no answer");
    return { sent: false, reason: "no answer" };
  }
}
