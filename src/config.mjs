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
  /** A page or route answering 200 slower than this is degraded. */
  slowMs: 5_000,
  /** No answer within this long is a failure. */
  timeoutMs: 15_000,
  /** Failures in a row before a component is down; non-ok checks in a row before Slack hears of it. */
  confirm: 2,
  /** While a component stays down or degraded, Slack is reminded this often. */
  reminderMs: 2 * 3600_000,
  /** Without a change, the page is deployed again at most this often (GitHub Pages; the live state is status.json). */
  deployEveryMs: 3600_000,
  /** The page calls the checker stale when it hasn't run for this long. */
  staleMs: 30 * 60_000,
  /** A gap between two runs longer than this is counted only up to this long; the rest is "no data". */
  maxCreditMs: 15 * 60_000,
  /** Days of history on the page. */
  days: 90,
};

/**
 * The site's own pages and public data routes, checked directly: each must answer 200 with what it serves, in time.
 * What their data says is the health report's job (`/api/health`), so a partial answer here is still an answer.
 */
export const SITE_CHECKS = [
  { id: "site:home", name: "Home page", group: "site", path: "/", expect: "html" },
  { id: "site:map", name: "Map", group: "site", path: "/map", expect: "html" },
  { id: "route:advisories", name: "Advisories", group: "routes", path: "/api/weather/advisories", expect: (j) => Array.isArray(j?.advisories) && typeof j?.parts === "object" },
  { id: "route:tfr", name: "TFRs", group: "routes", path: "/api/tfr", expect: (j) => Array.isArray(j?.tfrs) },
  { id: "route:frames", name: "Radar frames", group: "routes", path: "/api/weather/frames", expect: (j) => Array.isArray(j?.radar?.frames) },
  { id: "route:notams", name: "NOTAMs at KPAO", group: "routes", path: "/api/notams?airport=KPAO", expect: (j) => j?.status === "ok" || j?.status === "stale" },
];

/** The health report: one check for the route itself, and each of its components as a component of its own. */
export const HEALTH_CHECK = { id: "site:health", name: "Health report", group: "site", path: "/api/health" };

export const GROUPS = [
  { id: "site", name: "Website" },
  { id: "routes", name: "Data routes" },
  { id: "data", name: "Data sources" },
];
