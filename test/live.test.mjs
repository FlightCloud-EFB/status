// The page shows the live state without a Pages deploy each round: status.json on the status-data branch carries all it
// shows (each component, its 90 days, its uptime, the incidents in words), the page's script applies a newer one, and
// says plainly when the checker hasn't run for 15 minutes (rounds every 5, GitHub's cache up to 5).
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "../src/run.mjs";
import { PAGE_SCRIPT, incidentWords } from "../src/render.mjs";
import { TIMING } from "../src/config.mjs";
import { startFakeSite } from "../fake/fakes.mjs";

const at = (s) => Date.parse(s);
const MIN = 60_000;
let site;
before(async () => (site = await startFakeSite()));
after(() => site.close());

const dirs = () => {
  const d = mkdtempSync(join(tmpdir(), "fc-status-live-"));
  return { data: join(d, "data"), out: join(d, "site") };
};
const once = (d, now) => run({ ...d, site: site.url, webhook: "", now, log: () => {}, repository: "FlightCloud-EFB/status" });
const json = (f) => JSON.parse(readFileSync(f, "utf8"));

test("status.json carries what the page shows: each component, its 90 days as letters, its uptime, the incidents in words", async () => {
  site.reset();
  const d = dirs();
  await once(d, at("2026-12-31T02:00:00Z"));
  site.set("/api/tfr", { status: 502, body: "{}" });
  await once(d, at("2026-12-31T02:05:00Z"));
  await once(d, at("2026-12-31T02:10:00Z"));
  const s = json(join(d.data, "status.json"));
  assert.equal(s.lastRun, "2026-12-31T02:10:00.000Z");
  assert.equal(s.components["route:tfr"].status, "down");
  // o ok, d degraded, D down, n no data; today at least as bad as the state now.
  assert.equal(s.bars["route:tfr"].length, TIMING.days);
  assert.match(s.bars["route:tfr"], /^n{89}D$/);
  assert.match(s.bars["site:home"], /^n{89}o$/);
  assert.equal(s.uptime["site:home"], "100.00% up");
  // Degraded time counts as up (it answered); down time doesn't, and this round's down has no time credited yet.
  assert.equal(s.uptime["route:tfr"], "100.00% up");
  assert.deepEqual(s.incidents, [{ when: "Since Dec 31, 02:05 UTC", text: "TFRs has been down for 5 min: Answered HTTP 502.", ongoing: true, worst: "down" }]);
  assert.deepEqual(s.incidents[0], { ...incidentWords({ name: "TFRs", start: "2026-12-31T02:05:00.000Z", end: null, worst: "down", detail: "Answered HTTP 502.", lastDetail: "Answered HTTP 502." }, at("2026-12-31T02:10:00Z")), worst: "down" });
  site.reset();
});

/** The page's one script on a stand-in page: two rows, the incidents box, its clock `nowMs`; `fetched` its status.json. */
function standIn(nowMs, fetched, lastRun = "2026-12-31T02:00:00.000Z") {
  const el = (o = {}) => ({ textContent: "", className: "", hidden: false, innerHTML: "", ...o });
  const row = (id) => {
    const bars = Array.from({ length: TIMING.days }, () => el({ className: "ok" }));
    const parts = { ".pill": el({ className: "pill ok", textContent: "Working" }), ".detail": el({ textContent: "Answered in 0.4 s." }), ".up": el({ textContent: "100.00% up" }) };
    return { id, bars, parts, querySelector: (q) => parts[q] ?? null, querySelectorAll: (q) => (q === ".bars i" ? bars : []) };
  };
  const rows = { "site:home": row("site:home"), "route:tfr": row("route:tfr") };
  const els = { stale: el({ hidden: true }), ago: el(), checked: el({ setAttribute() {} }), summary: el({ className: "card summary s-ok" }), headline: el({ textContent: "Everything is working" }), incidents: el() };
  els.checked.setAttribute = (k, v) => (els.checked[k] = v);
  const body = { getAttribute: (k) => ({ "data-raw": "https://raw.githubusercontent.com/FlightCloud-EFB/status/status-data/data/status.json", "data-stale-ms": String(TIMING.staleMs), "data-last-run": lastRun })[k] };
  const doc = { body, getElementById: (id) => els[id] ?? null, querySelectorAll: () => [], querySelector: (q) => rows[/data-id="([^"]+)"/.exec(q)?.[1]] ?? null };
  const asked = [];
  const fetchImpl = (url, init) => {
    asked.push({ url, init });
    return Promise.resolve({ ok: true, json: () => Promise.resolve(fetched) });
  };
  // The page's clock stays `nowMs` until the test has let its fetch answer (`settle`).
  const realNow = Date.now;
  Date.now = () => nowMs;
  new Function("document", "window", "setInterval", "fetch", PAGE_SCRIPT)(doc, { fetch: fetchImpl }, () => 0, fetchImpl);
  const settle = async () => {
    await new Promise((r) => setTimeout(r, 10));
    Date.now = realNow;
  };
  return { rows, els, asked, settle };
}

test("the page applies a newer status.json: headline, rows, every day's bar, uptime and incidents, escaped; an older one never", async () => {
  const fresh = {
    lastRun: "2026-12-31T02:10:00.000Z",
    overall: "down",
    components: { "route:tfr": { status: "down", detail: "Answered HTTP 502.", since: "2026-12-31T02:05:00.000Z", stale: false } },
    bars: { "route:tfr": `${"o".repeat(88)}dD` },
    uptime: { "route:tfr": "50.00% up" },
    incidents: [{ when: "Since Dec 31, 02:05 UTC", text: "TFRs has been down for 5 min: <b>502</b>.", ongoing: true, worst: "down" }],
  };
  const page = standIn(at("2026-12-31T02:12:00Z"), fresh);
  await page.settle();
  assert.equal(page.asked[0].url, "https://raw.githubusercontent.com/FlightCloud-EFB/status/status-data/data/status.json");
  assert.equal(page.els.headline.textContent, "Something is down");
  assert.equal(page.els.summary.className, "card summary s-down");
  const tfr = page.rows["route:tfr"];
  assert.deepEqual([tfr.parts[".pill"].className, tfr.parts[".pill"].textContent], ["pill down", "Down"]);
  assert.equal(tfr.parts[".detail"].textContent, "Answered HTTP 502. Since 02:05 UTC.");
  assert.deepEqual(tfr.bars.slice(-3).map((b) => b.className), ["ok", "degraded", "down"]);
  assert.equal(tfr.parts[".up"].textContent, "50.00% up");
  assert.match(page.els.incidents.innerHTML, /Since Dec 31, 02:05 UTC<span class="tag down">Ongoing<\/span><\/p><p>TFRs has been down for 5 min: &lt;b&gt;502&lt;\/b&gt;\.<\/p>/);
  // A status.json older than what the page shows changes nothing.
  const old = standIn(at("2026-12-31T02:12:00Z"), { ...fresh, lastRun: "2026-12-31T01:00:00.000Z" });
  await old.settle();
  assert.equal(old.els.headline.textContent, "Everything is working");
  assert.equal(old.els.incidents.innerHTML, "");
});

test("stale past 15 minutes: the page says the checker hasn't run, by the time in the newest status.json", async () => {
  assert.equal(TIMING.staleMs, 15 * MIN);
  const late = standIn(at("2026-12-31T02:16:00Z"), { lastRun: "2026-12-31T02:00:00.000Z", overall: "ok", components: {} });
  await late.settle();
  assert.equal(late.els.stale.hidden, false);
  assert.equal(late.els.stale.textContent, "The checker hasn’t run since 02:00 UTC (16 min ago), so this page may be out of date. GitHub may have paused its schedule.");
  const ontime = standIn(at("2026-12-31T02:14:00Z"), { lastRun: "2026-12-31T02:00:00.000Z", overall: "ok", components: {} });
  await ontime.settle();
  assert.equal(ontime.els.stale.hidden, true);
});

test("the page built long ago never flashes the stale notice while its live status.json is on the way (the owner's red flash, 2026-12-31)", async () => {
  // Pages deployed at 02:00, the page opened at 02:40 (past 15 minutes), the live status.json says the checker ran at 02:38:
  // the notice stays hidden before the fetch answers and after it.
  const page = standIn(at("2026-12-31T02:40:00Z"), { lastRun: "2026-12-31T02:38:00.000Z", overall: "ok", components: {} });
  assert.equal(page.els.stale.hidden, true, "before the live status.json answers");
  assert.equal(page.els.ago.textContent, "", "no age said from the deploy's time");
  await page.settle();
  assert.equal(page.els.stale.hidden, true, "after it answers");
});

test("the live status.json can't be read: the stale notice by the deploy's own time, once the fetch has failed", async () => {
  const el = (o = {}) => ({ textContent: "", className: "", hidden: false, innerHTML: "", ...o });
  const els = { stale: el({ hidden: true }), ago: el(), checked: el({ setAttribute() {} }), summary: el(), headline: el(), incidents: el() };
  const body = { getAttribute: (k) => ({ "data-raw": "https://raw.githubusercontent.com/FlightCloud-EFB/status/status-data/data/status.json", "data-stale-ms": String(TIMING.staleMs), "data-last-run": "2026-12-31T02:00:00.000Z" })[k] };
  const doc = { body, getElementById: (id) => els[id] ?? null, querySelectorAll: () => [], querySelector: () => null };
  const realNow = Date.now;
  Date.now = () => at("2026-12-31T02:40:00Z");
  try {
    const failing = () => Promise.reject(new Error("offline"));
    new Function("document", "window", "setInterval", "fetch", PAGE_SCRIPT)(doc, { fetch: failing }, () => 0, failing);
    assert.equal(els.stale.hidden, true, "not before the fetch has failed");
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(els.stale.hidden, false);
    assert.match(els.stale.textContent, /hasn’t run since 02:00 UTC \(40 min ago\)/);
    // A browser with no fetch: the deploy's time at once.
    const els2 = { ...els, stale: el({ hidden: true }), ago: el() };
    const doc2 = { ...doc, getElementById: (id) => els2[id] ?? null };
    new Function("document", "window", "setInterval", "fetch", PAGE_SCRIPT)(doc2, {}, () => 0, undefined);
    assert.equal(els2.stale.hidden, false);
  } finally {
    Date.now = realNow;
  }
});
