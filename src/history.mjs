// History: how long each component spent ok, degraded, down or unseen each UTC day, and the incident log — kept in one
// file per month (data/history/YYYY-MM.json) so no file grows for long. Time is credited from the runs themselves: the
// span since the last run goes to the state each component was in (at most `maxCreditMs`: the rest of a longer gap is
// no data, as is a component the round couldn't see).

import { TIMING } from "./config.mjs";
import { utcDay } from "./words.mjs";

const DAY_MS = 86_400_000;
export const monthOf = (ms) => new Date(ms).toISOString().slice(0, 7);
export const emptyMonth = (month) => ({ v: 1, month, days: {}, incidents: [] });

/** The months a span of days touches, oldest first ("2026-10" … "2026-12"). */
export function monthsBack(now, days) {
  const out = [];
  for (let t = now - (days - 1) * DAY_MS; ; t += DAY_MS) {
    const m = monthOf(Math.min(t, now));
    if (out.at(-1) !== m) out.push(m);
    if (t >= now) break;
  }
  return out;
}

function add(months, id, from, to, bucket) {
  for (let t = from; t < to; ) {
    const dayStart = Date.parse(`${utcDay(t)}T00:00:00Z`);
    const end = Math.min(to, dayStart + DAY_MS);
    const month = (months[monthOf(t)] ??= emptyMonth(monthOf(t)));
    const day = (month.days[utcDay(t)] ??= {});
    const c = (day[id] ??= { ok: 0, degraded: 0, down: 0, none: 0 });
    c[bucket] += Math.round((end - t) / 1000);
    t = end;
  }
}

/**
 * Credits the span from the last run to `now` to each component's state then (`prev`, before this round). `months` is
 * changed in place (`{ "2026-12": {...} }`, created as needed).
 */
export function credit(months, prev, now, { maxCreditMs = TIMING.maxCreditMs } = {}) {
  if (!prev.lastRun) return months;
  const last = Date.parse(prev.lastRun);
  if (!(now > last)) return months;
  const counted = Math.min(now - last, maxCreditMs);
  // A longer gap isn't credited at all: those days read as no data (the checker didn't run).
  for (const [id, c] of Object.entries(prev.components)) add(months, id, now - counted, now, c.stale ? "none" : c.status);
  return months;
}

/** Writes each incident into the month it started (replacing its earlier copy). */
export function recordIncidents(months, list) {
  for (const inc of list) {
    const m = (months[monthOf(Date.parse(inc.start))] ??= emptyMonth(monthOf(Date.parse(inc.start))));
    const i = m.incidents.findIndex((x) => x.id === inc.id);
    if (i >= 0) m.incidents[i] = { ...inc };
    else m.incidents.push({ ...inc });
  }
  return months;
}

/**
 * Per component, the last `days` UTC days ending today: each day's seconds and its colour (down if any time down,
 * degraded if any degraded, ok if seen, else none), and the share of measured time not down.
 */
export function rollup(months, ids, now, days = TIMING.days) {
  const out = {};
  for (const id of ids) {
    const list = [];
    let up = 0;
    let measured = 0;
    for (let k = days - 1; k >= 0; k--) {
      const t = now - k * DAY_MS;
      const d = months[monthOf(t)]?.days[utcDay(t)]?.[id] ?? { ok: 0, degraded: 0, down: 0, none: 0 };
      const status = d.down > 0 ? "down" : d.degraded > 0 ? "degraded" : d.ok > 0 ? "ok" : "none";
      list.push({ day: utcDay(t), status, ...d });
      up += d.ok + d.degraded;
      measured += d.ok + d.degraded + d.down;
    }
    out[id] = { days: list, uptime: measured ? up / measured : null };
  }
  return out;
}

/** Every incident in these months that overlaps the last `days` days, newest first. */
export function recentIncidents(months, now, days = TIMING.days) {
  const from = now - days * DAY_MS;
  return Object.values(months)
    .flatMap((m) => m.incidents)
    .filter((i) => (i.end ? Date.parse(i.end) : now) >= from)
    .sort((a, b) => Date.parse(b.start) - Date.parse(a.start));
}
