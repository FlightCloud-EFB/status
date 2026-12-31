// The page (src/render.mjs) rendered from a state: each component's state, 90 bars, the incidents in words, the last
// check in UTC with the reader's time added by its one script, the stale line's rule, nothing loaded from anyone else.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { incidentWords, PAGE_SCRIPT, PAGE_STYLE, renderPage } from "../src/render.mjs";
import { rollup } from "../src/history.mjs";

const NOW = Date.parse("2026-12-30T19:05:00Z");
const comp = (name, group, status, detail, since = null) => ({ name, group, status, detail, since, lastChecked: new Date(NOW).toISOString(), stale: false });
const state = {
  v: 1,
  lastRun: "2026-12-30T19:05:00.000Z",
  components: {
    "site:home": comp("Home page", "site", "ok", "Answered in 0.4 s."),
    "route:tfr": comp("TFRs", "routes", "degraded", "Slow: answered in 6.2 s."),
    "data:gairmets": comp("G-AIRMETs", "data", "down", "Missing the 2100Z hour (AWC didn't answer it) · read 1 min ago.", "2026-12-30T18:50:00.000Z"),
  },
};
const months = { "2026-12": { days: { "2026-12-30": { "data:gairmets": { ok: 60000, degraded: 0, down: 900, none: 0 } } }, incidents: [] } };
const incidents = [
  { id: "a", component: "data:gairmets", name: "G-AIRMETs", start: "2026-12-30T18:50:00.000Z", end: null, worst: "down", detail: "Failed.", lastDetail: "Missing the 2100Z hour (AWC didn't answer it) · read 1 min ago." },
  { id: "b", component: "route:tfr", name: "TFRs", start: "2026-12-29T14:10:00.000Z", end: "2026-12-29T14:35:00.000Z", worst: "degraded", detail: "Slow: answered in 7.0 s.", lastDetail: "x" },
];
const RAW = "https://raw.githubusercontent.com/FlightCloud-EFB/status/status-data/data/status.json";
const html = renderPage({ state, rolls: rollup(months, Object.keys(state.components), NOW), incidents, now: NOW, rawUrl: RAW, repoUrl: "https://github.com/FlightCloud-EFB/status" });
const text = (h) => h.replace(/<style>[\s\S]*?<\/style>|<script>[\s\S]*?<\/script>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

test("the headline is the worst component's; each row its state, words and since", () => {
  assert.match(html, /<section id="summary" class="card summary s-down">/);
  assert.match(text(html), /Something is down/);
  assert.match(html, /data-id="data:gairmets"[\s\S]*?<span class="pill down">Down<\/span>[\s\S]*?<p class="detail">Missing the 2100Z hour \(AWC didn't answer it\) · read 1 min ago\. Since 18:50 UTC\.<\/p>/);
  assert.match(html, /data-id="route:tfr"[\s\S]*?<span class="pill degraded">Degraded<\/span>/);
  assert.match(html, /data-id="site:home"[\s\S]*?<span class="pill ok">Working<\/span>/);
  // Grouped: Website, Data routes, Data sources.
  assert.deepEqual([...html.matchAll(/<h2>([^<]+)<\/h2>/g)].map((m) => m[1]), ["Website", "Data routes", "Data sources", "Incidents"]);
});

test("90 bars a row, today's red for the 15 minutes down, uptime said", () => {
  const row = html.slice(html.indexOf('data-id="data:gairmets"'));
  const from = row.slice(row.indexOf('<div class="bars"'));
  const bars = from.slice(0, from.indexOf("</div>"));
  assert.equal((bars.match(/<i /g) ?? []).length, 90);
  assert.match(bars, /<i class="down" title="Dec 30: 15 min down"><\/i>$/);
  assert.match(row, /98\.52% up/);
  assert.match(row, /aria-label="G-AIRMETs, the last 90 days: 98\.52% up, 1 day with time down\."/);
  assert.match(html.slice(html.indexOf('data-id="site:home"')), /no data yet/);
});

test("today's bar is at least as bad as the state now (a span begun this run has no time yet); a stale one isn't", () => {
  const today = { "2026-12": { days: { "2026-12-30": { "route:tfr": { ok: 600, degraded: 0, down: 0, none: 0 } } }, incidents: [] } };
  const page = (stale) => renderPage({ state: { ...state, components: { "route:tfr": { ...state.components["route:tfr"], status: "down", stale } } }, rolls: rollup(today, ["route:tfr"], NOW), incidents: [], now: NOW, rawUrl: RAW });
  const last = (h) => [...h.matchAll(/<i class="(\w+)"/g)].at(-1)[1];
  assert.equal(last(page(false)), "down");
  assert.equal(last(page(true)), "ok");
});

test("incidents in words: ongoing with its latest words, ended with its span and duration", () => {
  assert.deepEqual(incidentWords(incidents[0], NOW), { when: "Since Dec 30, 18:50 UTC", text: "G-AIRMETs has been down for 15 min: Missing the 2100Z hour (AWC didn't answer it) · read 1 min ago.", ongoing: true });
  assert.deepEqual(incidentWords(incidents[1], NOW), { when: "Dec 29, 14:10–14:35 UTC", text: "TFRs was degraded for 25 min: Slow: answered in 7.0 s.", ongoing: false });
  assert.deepEqual(incidentWords({ ...incidents[1], end: "2026-12-30T01:00:00.000Z" }, NOW).when, "Dec 29, 14:10 UTC – Dec 30, 01:00 UTC");
  assert.match(text(html), /Since Dec 30, 18:50 UTC Ongoing G-AIRMETs has been down/);
  const quiet = renderPage({ state, rolls: {}, incidents: [], now: NOW, rawUrl: RAW });
  assert.match(text(quiet), /No incidents in the last 90 days\./);
});

test("last checked in UTC, with the reader's time and the checker's age filled in by the page's one script", () => {
  assert.match(html, /Last checked <time id="checked" data-local datetime="2026-12-30T19:05:00.000Z">19:05 UTC<\/time><span class="local"><\/span><span id="ago"><\/span>/);
  assert.match(html, /<body data-last-run="2026-12-30T19:05:00.000Z" data-stale-ms="900000" data-raw="https:\/\/raw\.githubusercontent\.com\/FlightCloud-EFB\/status\/status-data\/data\/status\.json">/);
  assert.match(text(html), /Checked every 5 minutes from GitHub, independent of the website\./);
  assert.match(html, /<p id="stale" class="stale" hidden><\/p>/);
  // The script's stale rule: past data-stale-ms since the last run, said in words.
  assert.match(PAGE_SCRIPT, /if\(age>staleMs\)\{s\.hidden=false;s\.textContent="The checker hasn\\u2019t run since "/);
});

test("the stale line, run: past 15 minutes the page says the checker hasn't run", () => {
  // The script on a stand-in page: the clock 16 minutes after the last run, then 10.
  const run = (ageMin) => {
    const els = { stale: { hidden: true, textContent: "" }, ago: { textContent: "" } };
    const body = { getAttribute: (k) => ({ "data-raw": "", "data-stale-ms": "900000", "data-last-run": "2026-12-30T19:05:00.000Z" })[k] };
    const doc = { body, getElementById: (id) => els[id] ?? null, querySelectorAll: () => [], querySelector: () => null };
    const realNow = Date.now;
    Date.now = () => Date.parse("2026-12-30T19:05:00Z") + ageMin * 60_000;
    try {
      new Function("document", "window", "setInterval", "fetch", PAGE_SCRIPT)(doc, {}, () => 0, undefined);
    } finally {
      Date.now = realNow;
    }
    return els;
  };
  const late = run(16);
  assert.equal(late.stale.hidden, false);
  assert.equal(late.stale.textContent, "The checker hasn’t run since 19:05 UTC (16 min ago), so this page may be out of date. GitHub may have paused its schedule.");
  assert.equal(late.ago.textContent, " · 16 min ago");
  assert.equal(run(10).stale.hidden, true);
});

test("nothing from anyone else: no external script, font, stylesheet or image; a CSP that allows only its own two", () => {
  const sha = (s) => createHash("sha256").update(s, "utf8").digest("base64");
  assert.equal(/<script[^>]+src=|<link[^>]+stylesheet|@import|url\(http|<img[^>]+src="http|fonts\.googleapis/.test(html), false);
  assert.match(html, new RegExp(`script-src 'sha256-${sha(PAGE_SCRIPT).replace(/[+/]/g, "\\$&")}'`));
  assert.match(html, new RegExp(`style-src 'sha256-${sha(PAGE_STYLE).replace(/[+/]/g, "\\$&")}'`));
  assert.match(html, /connect-src https:\/\/raw\.githubusercontent\.com;/);
  assert.ok(html.includes(`<style>${PAGE_STYLE}</style>`) && html.includes(`<script>${PAGE_SCRIPT}</script>`));
  // Light and dark; a phone's width.
  assert.match(PAGE_STYLE, /@media \(prefers-color-scheme:dark\)/);
  assert.match(html, /<meta name="viewport" content="width=device-width, initial-scale=1">/);
  assert.match(text(html), /FlightCloud Status/);
});

test("text from a report is escaped", () => {
  const evil = { ...state, components: { "data:x": comp("<b>X</b>", "data", "degraded", '<img src=x onerror="alert(1)">') } };
  const h = renderPage({ state: evil, rolls: {}, incidents: [], now: NOW, rawUrl: RAW });
  assert.equal(h.includes("<img src=x"), false);
  assert.match(h, /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;/);
});

test("the page says what it loads: its live status file from GitHub, and nothing else (the coordinator's check)", async () => {
  const { renderPage } = await import("../src/render.mjs");
  const src = (await import("node:fs")).readFileSync(new URL("../src/render.mjs", import.meta.url), "utf8");
  assert.match(src, /connect-src https:\/\/raw\.githubusercontent\.com;/);
  assert.match(src, /Besides itself, it loads only its live status file, from GitHub, which also hosts it\./);
  assert.doesNotMatch(src, /loads nothing from anyone else/);
  assert.equal(typeof renderPage, "function");
});

test("the page reads its live file again every 2 minutes, and its clock every 30 seconds (the coordinator's check)", () => {
  assert.match(PAGE_SCRIPT, /setInterval\(refresh,120000\)/);
  assert.match(PAGE_SCRIPT, /setInterval\(tick,30000\)/);
});
