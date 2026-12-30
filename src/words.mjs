// Times and durations in words, the same on the page, in Slack and in the incident log.

const pad = (n) => String(n).padStart(2, "0");

/** "18:50 UTC". */
export const utc = (ms) => {
  const d = new Date(ms);
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC`;
};

/** "2026-12-30". */
export const utcDay = (ms) => new Date(ms).toISOString().slice(0, 10);

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Dec 30". */
export const shortDay = (ms) => {
  const d = new Date(ms);
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
};

/** "Dec 30, 18:50 UTC". */
export const when = (ms) => `${shortDay(ms)}, ${utc(ms)}`;

/** "under a minute", "5 min", "1 h", "1 h 5 min", "2 d 3 h". */
export function duration(ms) {
  const m = Math.floor(Math.max(0, ms) / 60_000);
  if (m < 1) return "under a minute";
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
  const d = Math.floor(h / 24);
  return h % 24 ? `${d} d ${h % 24} h` : `${d} d`;
}

export const STATUS_WORDS = { ok: "Working", degraded: "Degraded", down: "Down" };
