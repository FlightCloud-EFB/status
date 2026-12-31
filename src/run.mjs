// The checker's runs. A round: read the last state, check the site, credit the time since the last round, apply it, say a
// gap if the checker was quiet, tell Slack, save the state, history and the live status.json, check in to Sentry. A finish:
// render the page and say whether it should be deployed. A scheduled or chained run loops rounds for about an hour
// (src/loop.mjs), then the workflow's chain job starts the next; a push or a run by hand does one round.
//
//   node src/run.mjs [--data <dir>] [--out <dir>] [--site <url>] [--save <dir>] [--force-deploy]
//
// --data: where state.json, status.json and history/ live (default .state/data; in Actions the status-data branch).
// --out: where the page is written (index.html, status.json, CNAME, .nojekyll); none: no page.
// --site: the site checked (default https://flightcloud.com, or FC_SITE). SLACK_WEBHOOK_URL: the webhook, if any.
// --save: the folder holding data/ to commit to the status-data branch after every round (Actions; a git checkout).
// LOOP=1 (the workflow, on a schedule or a dispatch with `chain: true`): rounds for about an hour. SLACK_TEST=1 (a run by
// hand only): one test message besides the check. SENTRY_CRON_URL (a repository variable): a Sentry Cron Monitor
// check-in each round. Writes deploy=true|false, and looped / loop_started as a loop starts, to $GITHUB_OUTPUT when set.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { DATA_BRANCH, PAGE_URL, REPOSITORY, SITE, TIMING } from "./config.mjs";
import { runChecks } from "./checks.mjs";
import { checkIn } from "./checkin.mjs";
import { credit, emptyMonth, monthOf, monthsBack, recentIncidents, recordIncidents, rollup } from "./history.mjs";
import { loop } from "./loop.mjs";
import { barLetters, incidentWords, renderPage, uptimeWords } from "./render.mjs";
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
 * Whether this run loops for about an hour: asked for (LOOP=1, which the workflow sets on a schedule and on a dispatch with
 * `chain: true` — the last run's successor, or the owner starting the chain), never on a push; locally when asked.
 */
export function loopRequested(env) {
  return env.LOOP === "1" && (env.GITHUB_EVENT_NAME === undefined || env.GITHUB_EVENT_NAME === "schedule" || env.GITHUB_EVENT_NAME === "workflow_dispatch");
}

/** As the loop starts: `looped=true` and when (epoch s) to $GITHUB_OUTPUT, so the chain job starts one successor, paced. */
export function markLoopStarted(env, nowMs) {
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `looped=true\nloop_started=${Math.floor(nowMs / 1000)}\n`);
}

/** The months the page reads, and the month of any incident still open. */
function loadMonths(data, prev, now) {
  const wanted = new Set([...monthsBack(now, TIMING.days), ...Object.values(prev.components).flatMap((c) => (c.incident ? [monthOf(Date.parse(c.incident.start))] : []))]);
  const months = {};
  for (const m of wanted) months[m] = readJson(join(data, "history", `${m}.json`), emptyMonth(m));
  return months;
}

/** status.json: the state for anyone, and all the page shows live — each component's days as letters, its uptime, the incidents in words. */
export function liveStatus(state, months, now) {
  const rolls = rollup(months, Object.keys(state.components), now);
  const pub = publicStatus(state);
  return {
    ...pub,
    bars: Object.fromEntries(Object.entries(state.components).map(([id, c]) => [id, barLetters(rolls[id], c.stale ? null : c.status)])),
    uptime: Object.fromEntries(Object.keys(state.components).map((id) => [id, uptimeWords(rolls[id])])),
    incidents: recentIncidents(months, now).map((i) => ({ ...incidentWords(i, now), worst: i.worst })),
  };
}

/**
 * One round. Everything outside is handed in, so the tests run it against a fake site and a fake Slack: `fetchImpl` for
 * both, `now` for the clock.
 */
export async function round({ data, site = SITE, webhook = process.env.SLACK_WEBHOOK_URL, now = Date.now(), fetchImpl = fetch, log = console.log, checkOptions = {}, slackTest = false, checkin = undefined }) {
  mkdirSync(join(data, "history"), { recursive: true });
  const prev = readJson(join(data, "state.json"), emptyState());
  const months = loadMonths(data, prev, now);
  const touched = new Set([monthOf(now)]);

  // A gap: the checker quiet for longer than a round's spacing allows (GitHub didn't start it, or a run didn't finish).
  const gap = prev.lastRun && now - Date.parse(prev.lastRun) > TIMING.gapMs ? { from: prev.lastRun, to: new Date(now).toISOString() } : undefined;
  if (gap) {
    const inc = { id: `${gap.from}~checker`, component: "checker", name: "The checker", start: gap.from, end: gap.to, worst: "gap", detail: "nothing was checked", lastDetail: "nothing was checked" };
    recordIncidents(months, [inc]);
    touched.add(monthOf(Date.parse(gap.from)));
  }

  const observations = await runChecks(site, { fetchImpl, ...checkOptions });
  credit(months, prev, now);
  if (prev.lastRun) for (const m of monthsBack(now, 2)) touched.add(m);
  const { state, events, incidents } = applyRound(prev, observations, now);
  const changed = [...incidents.opened, ...incidents.updated, ...incidents.closed];
  recordIncidents(months, changed);
  for (const i of changed) touched.add(monthOf(Date.parse(i.start)));

  // The gap's line goes first, with the round's own; one Slack didn't take waits for the next round (kept in the state).
  const gaps = [prev.pendingGap, gap].filter(Boolean).map((g) => ({ type: "gap", ...g }));
  const sent = await notify([...gaps, ...events], now, { webhook, fetchImpl, log, pageUrl: PAGE_URL });
  if (sent.delivered) markDelivered(state, events);
  state.pendingGap = gaps.length && !sent.delivered && sent.reason !== "not configured" ? (gaps.at(-1) && { from: gaps[0].from, to: gaps.at(-1).to }) : null;
  // Asked for by hand: one more message, after the round's own, changing nothing kept.
  const tested = slackTest ? await sendTest(gaps.length + events.length, { webhook, fetchImpl, log, pageUrl: PAGE_URL }) : undefined;

  writeJson(join(data, "state.json"), state);
  writeJson(join(data, "status.json"), liveStatus(state, months, now));
  for (const m of touched) if (months[m]) writeJson(join(data, "history", `${m}.json`), months[m]);

  const said = await checkIn(checkin, { fetchImpl, log });

  const counts = { ok: 0, degraded: 0, down: 0 };
  for (const c of Object.values(state.components)) counts[c.status] += 1;
  const n = gaps.length + events.length;
  log(`Checked ${site} at ${new Date(now).toISOString()}: ${counts.ok} ok, ${counts.degraded} degraded, ${counts.down} down; ${n} for Slack${n ? (sent.delivered ? " (sent)" : ` (not sent: ${sent.reason})`) : ""}.`);
  for (const [id, c] of Object.entries(state.components)) if (c.status !== "ok") log(`  ${c.status.padEnd(8)} ${id} — ${c.detail}`);
  return { state, events, delivered: sent.delivered, observations, ...(gap ? { gap } : {}), ...(tested ? { slackTest: tested } : {}), ...(checkin ? { checkin: said } : {}) };
}

/** The page: rendered from the state and history as they are now, and whether to deploy it (written to $GITHUB_OUTPUT). */
export function finish({ data, out, now = Date.now(), force = false, repository = process.env.GITHUB_REPOSITORY || REPOSITORY, log = console.log }) {
  const state = readJson(join(data, "state.json"), emptyState());
  const months = loadMonths(data, state, now);
  const recent = recentIncidents(months, now);
  const digest = pageDigest(state, recent, now);
  const deploy = shouldDeploy(state, digest, now, force);
  if (deploy) {
    state.lastDeploy = new Date(now).toISOString();
    state.deployedDigest = digest;
    writeJson(join(data, "state.json"), state);
  }
  const rawUrl = `https://raw.githubusercontent.com/${repository}/${DATA_BRANCH}/data/status.json`;
  mkdirSync(out, { recursive: true });
  const rolls = rollup(months, Object.keys(state.components), now);
  writeFileSync(join(out, "index.html"), renderPage({ state, rolls, incidents: recent, now, rawUrl, repoUrl: `https://github.com/${repository}` }));
  writeJson(join(out, "status.json"), liveStatus(state, months, now));
  writeFileSync(join(out, "CNAME"), `${new URL(PAGE_URL).host}\n`);
  writeFileSync(join(out, ".nojekyll"), "");
  log(`Page: deploy ${deploy}.`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `deploy=${deploy}\n`);
  return { deploy };
}

/** One round, then the page when `out` is given (the tests', and a push's or a run by hand's). */
export async function run(opts) {
  const r = await round(opts);
  const deploy = opts.out ? finish({ ...opts, now: opts.now ?? Date.now() }).deploy : false;
  return { ...r, deploy };
}

/**
 * Commits `dir` (holding data/) as the status-data branch's one commit and pushes it (a separate index: main's checkout
 * is never touched). Needs the git identity in the environment (the workflow sets it). A failure is logged, never thrown.
 */
export function saveState(dir, { log = console.log, env = process.env } = {}) {
  const index = join(env.RUNNER_TEMP || tmpdir(), "status-index");
  const git = (args, extra = {}) => execFileSync("git", args, { env: { ...env, GIT_INDEX_FILE: index, ...extra }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  try {
    rmSync(index, { force: true });
    git(["--work-tree", resolve(dir), "-C", dir, "add", "--all", "."]);
    const tree = git(["write-tree"]);
    const commit = git(["commit-tree", tree, "-m", `Status at ${new Date().toISOString().slice(0, 16)}Z`]);
    git(["push", "--quiet", "--force", "origin", `${commit}:refs/heads/${DATA_BRANCH}`]);
    return true;
  } catch (e) {
    log(`The state couldn't be saved (${e?.status ?? "error"}); the next round saves it again.`);
    return false;
  }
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
  const data = a.data ?? ".state/data";
  const opts = {
    data,
    site: (a.site ?? process.env.FC_SITE ?? SITE).replace(/\/+$/, ""),
    checkin: process.env.SENTRY_CRON_URL || undefined,
  };
  if (!opts.checkin) console.log("Sentry check-in: off (SENTRY_CRON_URL isn't set).");
  const save = () => (a.save ? saveState(a.save) : true);
  if (loopRequested(process.env)) {
    // Said first: the chain job starts one successor once this loop has begun, even if the job fails later.
    markLoopStarted(process.env, Date.now());
    const test = slackTestRequested(process.env);
    const n = await loop({ work: async (k) => (await round({ ...opts, slackTest: test && k === 0 }), save()) });
    console.log(`Looped ${n} rounds.`);
  } else {
    await round({ ...opts, slackTest: slackTestRequested(process.env) });
    save();
  }
  if (a.out) {
    finish({ data, out: a.out, force: !!a.force || process.env.FORCE_DEPLOY === "1" });
    save();
  }
}
