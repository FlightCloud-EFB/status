// One run of the checker: read the last state, check the site, credit the time since the last run, apply the round,
// tell Slack, save the state and history, render the page and say whether it should be deployed.
//
//   node src/run.mjs [--data <dir>] [--out <dir>] [--site <url>] [--force-deploy]
//
// --data: where state.json, status.json and history/ live (default .state/data; in Actions the status-data branch).
// --out: where the page is written (index.html, status.json, CNAME, .nojekyll); none: no page.
// --site: the site checked (default https://flightcloud.com, or FC_SITE). SLACK_WEBHOOK_URL: the webhook, if any.
// SLACK_TEST=1 (the workflow's "Send a Slack test message", a run by hand only): one test message besides the check.
// Writes deploy=true|false to $GITHUB_OUTPUT when it's set.

import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { DATA_BRANCH, PAGE_URL, REPOSITORY, SITE, TIMING } from "./config.mjs";
import { runChecks } from "./checks.mjs";
import { credit, emptyMonth, monthOf, monthsBack, recentIncidents, recordIncidents, rollup } from "./history.mjs";
import { renderPage } from "./render.mjs";
import { notify, sendTest } from "./slack.mjs";
import { applyRound, emptyState, markDelivered, publicStatus } from "./state.mjs";
import { utcDay } from "./words.mjs";

const readJson = (file, fallback) => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : fallback);
const writeJson = (file, value) => writeFileSync(file, `${JSON.stringify(value, null, 1)}\n`);

/** What the page shows that a deploy must carry: each component's status, the incidents, the day (the bars move). */
export function pageDigest(state, incidents, now) {
  const parts = [utcDay(now), ...Object.entries(state.components).map(([id, c]) => `${id}=${c.status}`), ...incidents.map((i) => `${i.id}:${i.worst}:${i.end ?? ""}`)];
  return createHash("sha256").update(parts.join("\n")).digest("hex").slice(0, 16);
}

/** Whether to deploy the page now: something on it changed, it's an hour since the last, a code change, or never. */
export function shouldDeploy(state, digest, now, force = false) {
  if (force || !state.lastDeploy) return true;
  if (state.deployedDigest !== digest) return true;
  return now - Date.parse(state.lastDeploy) >= TIMING.deployEveryMs;
}

/** Whether this run should send the Slack test message: asked for (SLACK_TEST=1) and never on a schedule. */
export function slackTestRequested(env) {
  return env.SLACK_TEST === "1" && env.GITHUB_EVENT_NAME !== "schedule";
}

/**
 * One run. Everything outside is handed in, so the tests run it against a fake site and a fake Slack: `fetchImpl` for
 * both, `now` for the clock.
 */
export async function run({ data, out = null, site = SITE, webhook = process.env.SLACK_WEBHOOK_URL, now = Date.now(), fetchImpl = fetch, log = console.log, force = false, repository = process.env.GITHUB_REPOSITORY || REPOSITORY, checkOptions = {}, slackTest = false }) {
  mkdirSync(join(data, "history"), { recursive: true });
  const prev = readJson(join(data, "state.json"), emptyState());

  // History: the months on the page, and the month of any incident still open.
  const wanted = new Set([...monthsBack(now, TIMING.days), ...Object.values(prev.components).flatMap((c) => (c.incident ? [monthOf(Date.parse(c.incident.start))] : []))]);
  const months = {};
  for (const m of wanted) months[m] = readJson(join(data, "history", `${m}.json`), emptyMonth(m));
  const touched = new Set([monthOf(now)]);

  const observations = await runChecks(site, { fetchImpl, ...checkOptions });
  credit(months, prev, now);
  if (prev.lastRun) for (const m of monthsBack(now, 2)) touched.add(m);
  const { state, events, incidents } = applyRound(prev, observations, now);
  const changed = [...incidents.opened, ...incidents.updated, ...incidents.closed];
  recordIncidents(months, changed);
  for (const i of changed) touched.add(monthOf(Date.parse(i.start)));

  const sent = await notify(events, now, { webhook, fetchImpl, log, pageUrl: PAGE_URL });
  if (sent.delivered) markDelivered(state, events);
  // Asked for by hand: one more message, after the round's own, changing nothing kept.
  const tested = slackTest ? await sendTest(events.length, { webhook, fetchImpl, log, pageUrl: PAGE_URL }) : undefined;

  const recent = recentIncidents(months, now);
  const digest = pageDigest(state, recent, now);
  const deploy = out ? shouldDeploy(state, digest, now, force) : false;
  if (deploy) {
    state.lastDeploy = new Date(now).toISOString();
    state.deployedDigest = digest;
  }

  writeJson(join(data, "state.json"), state);
  writeJson(join(data, "status.json"), publicStatus(state));
  for (const m of touched) if (months[m]) writeJson(join(data, "history", `${m}.json`), months[m]);

  const rawUrl = `https://raw.githubusercontent.com/${repository}/${DATA_BRANCH}/data/status.json`;
  if (out) {
    mkdirSync(out, { recursive: true });
    const rolls = rollup(months, Object.keys(state.components), now);
    writeFileSync(join(out, "index.html"), renderPage({ state, rolls, incidents: recent, now, rawUrl, repoUrl: `https://github.com/${repository}` }));
    writeJson(join(out, "status.json"), publicStatus(state));
    writeFileSync(join(out, "CNAME"), `${new URL(PAGE_URL).host}\n`);
    writeFileSync(join(out, ".nojekyll"), "");
  }

  const counts = { ok: 0, degraded: 0, down: 0 };
  for (const c of Object.values(state.components)) counts[c.status] += 1;
  log(`Checked ${site} at ${new Date(now).toISOString()}: ${counts.ok} ok, ${counts.degraded} degraded, ${counts.down} down; ${events.length} for Slack${events.length ? (sent.delivered ? " (sent)" : ` (not sent: ${sent.reason})`) : ""}; deploy ${deploy}.`);
  for (const [id, c] of Object.entries(state.components)) if (c.status !== "ok") log(`  ${c.status.padEnd(8)} ${id} — ${c.detail}`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `deploy=${deploy}\n`);
  return { state, events, delivered: sent.delivered, deploy, observations, ...(tested ? { slackTest: tested } : {}) };
}

function args(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--force-deploy") out.force = true;
    else if (a.startsWith("--")) out[a.slice(2)] = argv[++i];
  }
  return out;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const a = args(process.argv.slice(2));
  await run({
    data: a.data ?? ".state/data",
    out: a.out ?? null,
    site: (a.site ?? process.env.FC_SITE ?? SITE).replace(/\/+$/, ""),
    force: !!a.force || process.env.FORCE_DEPLOY === "1",
    slackTest: slackTestRequested(process.env),
  });
}
