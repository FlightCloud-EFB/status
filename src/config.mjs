// What the checker checks, how long it waits, and when it speaks. One place; README.md says the same in words.

/** The site checked (FC_SITE overrides it: a local build, the tests' fake site). */
export const SITE = "https://flightcloud.com";

/** Where the page is served (GitHub Pages, CNAME). */
export const PAGE_URL = "https://status.flightcloud.com";

/** The repository on GitHub (Actions sets GITHUB_REPOSITORY); the page reads the live state from its data branch. */
export const REPOSITORY = "FlightCloud-EFB/status";
export const DATA_BRANCH = "status-data";

/** A generic name: nothing personal in any request. */
export const USER_AGENT = "FlightCloud-status-check";

export const TIMING = {
  /** A page or route answering 200 slower than its own mark (`slowMs` on each check; this one when it has none) is slow. */
  slowMs: 5_000,
  /** No answer within this long is a failure. */
  timeoutMs: 15_000,
  /** Failures in a row before a component is down; failed or partial checks in a row before Slack hears of it. */
  confirm: 2,
  /** Slow checks in a row (an answer, only slow) before Slack hears of it: a fresh server instance now and then never pages. */
  slowConfirm: 3,
  /** While a component stays down or degraded, Slack is reminded this often. */
  reminderMs: 2 * 3600_000,
  /** Without a change, the page is deployed again at most this often (GitHub Pages; the live state is status.json). */
  deployEveryMs: 3600_000,
  /**
   * The page calls the checker stale when it hasn't run for this long: rounds every 5 minutes, a run's hand-over to the
   * next under a minute, GitHub's cache of status.json up to 5 minutes.
   */
  staleMs: 15 * 60_000,
  /** A scheduled run checks for this long, one round at each 5-minute mark, then hands over to the run waiting. */
  loopMs: 55 * 60_000,
  everyMs: 5 * 60_000,
  /** A round starting more than this long after the last tells Slack the checker was quiet (once per gap). */
  gapMs: 15 * 60_000,
  /** A gap between two runs longer than this is counted only up to this long; the rest is "no data". */
  maxCreditMs: 15 * 60_000,
  /** Days of history on the page. */
  days: 90,
};

/**
 * The site's own pages and public data routes, checked directly: each must answer 200 with what it serves, in time.
 * What their data says is the health report's job (`/api/health`), so a partial answer here is still an answer.
 *
 * Each check's slow mark (`slowMs`) is fitted to its cold answer (measured 2026-12-30 from outside, warm unless said; a
 * cold answer is a fresh server instance's first read of its sources): the pages are static from Vercel's CDN (0.35–0.48 s);
 * the advisories 0.34–0.46 s warm, cold up to AWC's slowest G-AIRMET hour (6.2 s) and the instance's start; the TFRs
 * 2.2–2.4 s warm with their details kept, cold reading the FAA's list, shapes and up to 60 details; the radar frames
 * 0.29–0.37 s warm, cold three NOAA capability documents (NOAA's limit 8 s); NOTAMs 0.65 s warm, cold a database connection
 * and the FAA cycle data's manifest.
 */
export const SITE_CHECKS = [
  { id: "site:home", name: "Home page", group: "site", path: "/", expect: "html", slowMs: 5_000 },
  { id: "site:map", name: "Map", group: "site", path: "/map", expect: "html", slowMs: 5_000 },
  { id: "route:advisories", name: "Advisories", group: "routes", path: "/api/weather/advisories", expect: (j) => Array.isArray(j?.advisories) && typeof j?.parts === "object", slowMs: 10_000 },
  { id: "route:tfr", name: "TFRs", group: "routes", path: "/api/tfr", expect: (j) => Array.isArray(j?.tfrs), slowMs: 10_000 },
  { id: "route:frames", name: "Radar frames", group: "routes", path: "/api/weather/frames", expect: (j) => Array.isArray(j?.radar?.frames), slowMs: 8_000 },
  { id: "route:notams", name: "NOTAMs at KPAO", group: "routes", path: "/api/notams?airport=KPAO", expect: (j) => j?.status === "ok" || j?.status === "stale", slowMs: 8_000 },
];

/**
 * The health report: one check for the route itself, and each of its components as a component of its own. It limits
 * itself to about 9 s on a fresh instance (a cold read waited for up to 9 s; 4 s warm), so its slow mark is 10 s.
 */
export const HEALTH_CHECK = { id: "site:health", name: "Health report", group: "site", path: "/api/health", slowMs: 10_000 };

export const GROUPS = [
  { id: "site", name: "Website" },
  { id: "routes", name: "Data routes" },
  { id: "data", name: "Data sources" },
];
