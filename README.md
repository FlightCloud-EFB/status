# FlightCloud status

The status page at **https://status.flightcloud.com** and the Slack alerts that say when something on flightcloud.com is
down or not working properly. A small Node script, run by GitHub Actions every 5 minutes, checks the site from outside;
GitHub Pages serves the page. Nothing here runs on Vercel or touches the site's database, so the page and the alerts
keep working when the website, its hosting or its database don't.

## What it checks

Every 5 minutes. GitHub's schedule can't promise that — it fires late and skips firings, sometimes for hours — so a run
**checks for about an hour** (a round when it starts, then one at each 5-minute mark on the clock, until 55 minutes have
passed) and then **starts the next run itself**; the schedule is only the backup (below, How it keeps checking). A push or
a run by hand does one round.

| Check | ok | degraded | down |
|---|---|---|---|
| The home page `/` and `/map` | 200 with a page within **5 s** | 200, slower (slow) | no answer in 15 s, or anything but 200 with a page, **twice in a row** |
| `/api/weather/advisories` | 200 with its data within **10 s** | 200, slower (slow) | no answer, an error, or 200 without the data, **twice in a row** |
| `/api/tfr` | 200 with its data within **10 s** | 200, slower (slow) | the same |
| `/api/weather/frames` (the radar frame list) | 200 with its data within **8 s** | 200, slower (slow) | the same |
| `/api/notams?airport=KPAO` | 200 with the copy within **8 s** | 200, slower (slow) | the same (a 503 when the copy can't be served) |
| The health report `/api/health` | 200 with a report within **10 s** | slower (slow) | no answer or no report, twice in a row |
| Each component of the health report (SIGMETs, G-AIRMETs, international SIGMETs, METARs, TAFs, radar, satellite, TFRs, NOTAMs, special use airspace, winds aloft, turbulence, icing, the FAA cycle data, the database, sign-in) | the report says ok | the report says degraded | the report says down, twice in a row |

**The slow marks** are each check's own, fitted to how long it takes a fresh server instance — a cold start, which reads its
sources for the first time — to answer (measured from outside on 2026-12-30; `src/config.mjs`). The time limit is 15 s for
every check.

| Check | Measured | Slow past |
|---|---|---|
| `/`, `/map` | 0.48 s, 0.35 s (static, from Vercel's CDN) | 5 s |
| advisories | 0.34–0.46 s warm; cold, AWC's G-AIRMET hours up to 6.2 s plus the instance's start | 10 s |
| TFRs | 2.2–2.4 s warm with each TFR's details kept; cold, the FAA's list, shapes and up to 60 details | 10 s |
| radar frames | 0.29–0.37 s warm; cold, three NOAA capability documents (NOAA's own limit 8 s) | 8 s |
| NOTAMs at KPAO | 0.65 s warm; cold, a database connection and the FAA cycle data's manifest | 8 s |
| health report | 4.0–4.3 s on fresh instances before 2026-12-30's fix; it now waits for a cold read up to 9 s (4 s warm) | 10 s |

The health report's own thresholds — what makes radar degraded, how old a NOTAM copy may be — are the website's, in
flightcloud-web's `docs/STATUS.md`; this checker repeats the report's words. A route that answers but with partial data
(a G-AIRMET hour missing) is the health report's to say, so each problem is said once.

**One blip never alerts.** A failure once shows on the page as degraded ("Failed once, checking again"); two in a row is
down. Slack hears of a component when either of two counts reaches its mark:

- **failed or partial checks in a row: two** (about 10 minutes). A slow or good check starts this count again.
- **checks in a row that weren't ok, of any kind — slow, partial or failed: three** (about 15 minutes). Only a good check
  starts this count again.

So an answer that came as it should but only past its slow mark — degraded on the page at once, in its own words ("Slow:
answered in 6.2 s") — pages only when it's slow on **three checks in a row**, and a fresh server instance now and then never
pages anyone; while a component that is never ok — slow, partial and failed answers in any mix — pages on its third check
(fail, slow, fail pages on the third, never the second).

When the health report itself doesn't answer, its components keep their last state on the page, marked "Not checked in
the last run", and Slack gets one line about the health report, not sixteen.

## Slack

One short message per run, a line per change, the worst first, then the page's address:

```
FlightCloud status
• G-AIRMETs is down: Missing the 2100Z hour (AWC didn't answer it) · read 1 min ago. Since 18:50 UTC.
https://status.flightcloud.com
```

- **Down or degraded**: when a component has failed or answered in part for two checks in a row, or hasn't been ok for
  three (slow, partial or failed); again when it gets worse (degraded to down) at once, and when it gets better (down to
  degraded) only once that has lasted three checks — down, one slow answer, then working sends only the recovery.
- **A reminder every 2 hours** while it stays so: "Still down after 2 h 5 min: …".
- **Recovered**, with how long it was out (from the first bad check to the first good one): "Recovered: TFRs is working
  again after 25 min (down since 18:20 UTC)." Only for something Slack was told about.
- A message Slack didn't take is sent again the next run. With no webhook set, the run logs "Slack not configured" and
  what it would have sent, and carries on; once a webhook is set, the first run says what's wrong at that moment.

The webhook is the repository secret `SLACK_WEBHOOK_URL`; the checker never logs or writes it.

### Test Slack

To prove the webhook works without waiting for an outage: **Actions → Check FlightCloud → Run workflow**, tick **Send a
Slack test message**, then **Run workflow**. That run checks the site as usual and sends one more message, "Test from
FlightCloud status: Slack alerts are connected." with the page's address (and a line saying so if the same run also found
something to report, which comes in its own message). It changes nothing the checker keeps — no state, no incident, nothing
marked as told — and a scheduled run never sends it. If it doesn't arrive, the run's log says why in words ("Slack test not
delivered: HTTP 404", or "Slack not configured" when the secret isn't set); the run itself still succeeds.

## The page

Each component's state in plain words, 90-day bars (a day is red with any time down, amber with any time degraded, grey
with no data; hover for the minutes), the share of measured time not down, the incidents of the last 90 days worded from
the log, "Last checked" in UTC and in the reader's own time, and how long ago the checker ran — **said plainly in red once
it's more than 15 minutes** (rounds every 5 minutes, a run's hand-over under a minute, GitHub's cache of `status.json` up
to 5). Light and dark follow the reader's setting; readable on a phone. No cookies, no analytics, and nothing loaded from
anyone else: the HTML and CSS are one file, its one small script is pinned by hash in the page's
Content-Security-Policy, and the only request it makes is for `status.json` below.

### How it keeps checking

- **One run, about an hour.** A run started by the schedule, or chained from the last, loops: a round, the state saved, a
  wait to the next 5-minute mark, and so on; it starts no round 55 minutes or more after it began, so it ends inside its
  job's 65-minute limit. About an hour rather than longer (a job may last 6 hours): a loop runs the code it started with,
  so a push takes effect within the hour, and the page's own deploy (at a run's end) stays about hourly; a hand-over costs
  under two minutes and never a gap.
- **The chain: each run starts the next.** After a run that looped, a small job of its own (`chain`, holding only
  `actions: write`; the check job keeps just `contents: write`) starts exactly one successor with `workflow_dispatch` and
  `chain: true`, using the run's own `GITHUB_TOKEN`. GitHub allows exactly that: "events triggered by the `GITHUB_TOKEN`
  will not create a new workflow run", except that "`workflow_dispatch` and `repository_dispatch` events always create
  workflow runs" ([GitHub Docs, GITHUB_TOKEN → When `GITHUB_TOKEN` triggers workflow runs](https://docs.github.com/en/actions/concepts/security/github_token)).
  It chains even when the run's job failed after its loop began (a failed step after the rounds), but never after a
  cancelled run, nor after a run that didn't loop.
- **No runaways.** One dispatch per run, never retried; never sooner than 5 minutes after the loop began, so a run that
  fails at once can't chain faster than the schedule would run; and the concurrency group runs one run at a time and keeps
  one waiting (never cancelling the one running), so a successor arriving while another run waits replaces it. To stop the
  checker, disable the workflow (Actions → Check FlightCloud → ⋯ → Disable workflow); cancelling the running run stops the
  chain until the schedule starts it again.
- **Starting the chain** (after a push, or if it ever broke): **Actions → Check FlightCloud → Run workflow**, tick **Loop for
  an hour, then start the next run**. A run by hand without it does one round, as before; the Slack test box works as
  before (ticked with the chain, the test goes with the loop's first round).
- **The schedule is the backup.** It stays `*/5`: when it fires (GitHub skips many firings), it starts a looping run that
  chains too, so a chain that broke — a failed dispatch, a cancelled run — starts again at its next firing. And the Sentry
  monitor (below) alerts when check-ins stop, whatever the reason.
- **A push or a run by hand does one round.** Started while an hour's run is going, it waits; being the one waiting, it is
  replaced if the run's successor (or a scheduled run) arrives after it — that one checks the newest code anyway.
- **A gap is said.** When a round starts more than 15 minutes after the last, Slack hears one line — "The checker was quiet
  from 02:09 to 03:12 UTC (1 h 3 min: GitHub didn't start it, or a run didn't finish); nothing was checked in that time." —
  and the page's incidents list it. Once per gap (a line Slack didn't take goes with the next round; with no webhook it's
  logged and dropped).
- **Cost.** Standard GitHub-hosted runners are free for public repositories, so this costs nothing as it is. If the
  repository ever went private, the checker would run about 24 hours a day — about 43,000 runner-minutes a month, far past
  a plan's included minutes (a few thousand); at GitHub's published per-minute rate for a standard Linux runner (well under
  a cent a minute) that's a few hundred dollars a month. Check GitHub's current prices before making it private.

### Sentry check-ins (optional: a dead man's switch outside GitHub)

If GitHub stops running the checker at all, the checker can't say so. A Sentry Cron Monitor can: each round checks in to
it (one GET, no SDK; its address never logged), and Sentry tells Slack through its own Slack integration when the
check-ins stop. Off until `SENTRY_CRON_URL` is set. The owner's steps:

1. In Sentry (the FlightCloud organization), **Crons → Add Monitor** (under Insights in newer menus). Name it
   `flightcloud-status`, any project (the website's is fine). Schedule: **Interval, every 5 minutes**. Check-in margin
   (grace period): **10 minutes**, so a run's hand-over never trips it. Failure tolerance: 1. Max runtime: leave as is (the
   checker sends only "ok" check-ins).
2. In the monitor's alert, notify your Slack channel (Sentry's Slack integration, under Settings → Integrations, connects
   it once).
3. From the monitor's setup instructions (the **cURL** / HTTP tab), copy the check-in address — it looks like
   `https://o0000000.ingest.us.sentry.io/api/0000000/cron/flightcloud-status/<public key>/` — without the `?status=…` part
   (the checker adds `status=ok`).
4. In this repository: **Settings → Secrets and variables → Actions → Variables → New repository variable**, name
   `SENTRY_CRON_URL`, the address as its value. (A variable, not a secret: the address carries only a public key.)
5. **Actions → Check FlightCloud → Run workflow**; the monitor shows a check-in. Sentry's free plan includes one cron
   monitor (check your plan).

### State, history and GitHub's limits (and why)

- **The state lives in the repository, on the `status-data` branch**: `data/state.json` (each component's state, its
  counters, what Slack was told), `data/status.json` (the public summary the page reads) and `data/history/YYYY-MM.json`
  (seconds ok / degraded / down / no data per component per UTC day, and the incident log: one entry per confirmed span,
  from the first bad check to the first good one, with its worst state and words).
- **Each round replaces that branch's single commit** (force-pushed; a separate index, so `main` is never touched). The next
  round must know the last state every 5 minutes, and the page's "last checked" must be honest to the minute; committing to
  `main` every 5 minutes would bury the code under 288 commits a day. The history files carry the record, so nothing is
  lost by not keeping the branch's history.
- **The page is live without a deploy each round.** `status.json` carries everything the page shows — each component's
  state and words, its 90 days as letters, its uptime, the incidents in words — and the page reads it from
  `https://raw.githubusercontent.com/FlightCloud-EFB/status/status-data/data/status.json` when it opens and every 2
  minutes, and updates itself (headline, rows, every day's bar, uptime, incidents). Measured on 2026-12-31: that address
  answers `access-control-allow-origin: *`, `cross-origin-resource-policy: cross-origin` and `cache-control: max-age=300`,
  so the page can be up to 5 minutes behind the last round. Pages deploys stay in their own job (the only one with the
  Pages and id-token permissions; the job that checks has none): at the end of a run, only when what the page shows changed
  (a state, an incident, the day) or an hour has passed, and on a code push — never every round. Without script, the page
  shows the state as of its last deploy, its time stated.
- **Uptime is time, not samples**: each run credits the time since the last run (at most 15 minutes; a longer gap is no
  data) to the state each component was in.

## Limits — what it can't tell you

- **If GitHub Actions stops running the checker altogether, Slack hears nothing from it** — unless the Sentry check-ins
  (above) are set up, which alert from outside GitHub. GitHub can delay scheduled runs, skip them (on 2026-12-31 it fired
  `*/5` once in about 3 hours, then not at all for hours more), or switch a public repository's schedule off after 60 days
  without activity. So the checker doesn't depend on the schedule: each run starts the next; the schedule only restarts a
  broken chain; a gap is said when the checker comes back; the workflow pushes an empty "keep alive" commit to `main` when
  it's been 45 days; and the page shows plainly when the checker hasn't run for 15 minutes. If the
  page says the checker is stale, open the repository's Actions tab (re-enable the workflow if GitHub turned it off).
  When a scheduled run fails outright, GitHub notifies the person who last changed the workflow's schedule (their
  notification settings permitting).
- It sees the site from GitHub's machines (US data centres): a problem only some places see may not show.
- It reads the public routes as any visitor would — through Vercel's CDN — so a cached answer can hide a failure behind it
  for that route's cache time (the health report is never cached).
- It doesn't sign in or test accounts, sync, uploads or payments.

## Setting it up (the owner's steps)

1. **Slack**: in Slack, create an app (api.slack.com/apps → Create New App → From scratch), turn on **Incoming Webhooks**,
   **Add New Webhook to Workspace** and pick the channel. Copy the webhook URL.
2. **The secret**: in this repository, Settings → Secrets and variables → Actions → **New repository secret**, name
   `SLACK_WEBHOOK_URL`, the URL as its value.
3. **Pages**: Settings → Pages → Build and deployment → Source: **GitHub Actions**.
4. **Verify the domain** (so nobody else can claim `status.flightcloud.com` on GitHub): the organization's Settings → Pages
   → **Add a domain** → `flightcloud.com`; GitHub shows a TXT record (`_github-pages-challenge-flightcloud-efb.flightcloud.com`)
   to add at the DNS host, then Verify.
5. **DNS**: at the DNS host, a **CNAME** record `status` → `flightcloud-efb.github.io` (no other record for `status`).
6. **The custom domain**: Settings → Pages → Custom domain `status.flightcloud.com` → Save (the workflow also publishes a
   `CNAME` file); once the certificate is issued, tick **Enforce HTTPS**.
7. **Run it**: Actions → Check FlightCloud → **Run workflow**, tick **Loop for an hour, then start the next run** to start
   the chain (and **Send a Slack test message** to check the webhook).
   The first run makes the `status-data` branch and deploys the page; from then on it runs every 5 minutes. The website's
   `/status` redirects here.

The health report must be live on flightcloud.com (`GET /api/health`) before this goes on: until it is, the health report
check fails and Slack says so after 10 minutes.

## Running it locally

Node 22 or later, nothing to install.

```bash
npm test                               # node --test: the rules against a fake site and a fake Slack (no network)

node fake/fakes.mjs                    # a fake FlightCloud on :4010 and a fake Slack on :4011 that prints what it gets
FC_SITE=http://127.0.0.1:4010 SLACK_WEBHOOK_URL=http://127.0.0.1:4011/services/fake \
  node src/run.mjs --data /tmp/fc-status/data --out /tmp/fc-status/site
open /tmp/fc-status/site/index.html    # the page

# Break something on the fake site, then run twice (two failures are down) and watch the fake Slack:
curl -X POST http://127.0.0.1:4010/_fake/set \
  -d '{"path":"/api/health","answer":{"health":{"radar":{"status":"down","detail":"NOAA'"'"'s radar frame list couldn'"'"'t be read (MRMS)."}}}}'
curl -X POST http://127.0.0.1:4010/_fake/set -d '{"answer":"reset"}'   # everything as recorded again
```

`--site` (or `FC_SITE`) points it at any copy of the site, such as a local `next start` of flightcloud-web. Without
`SLACK_WEBHOOK_URL` it logs "Slack not configured" and the message instead. The fake site answers with flightcloud.com's
recorded answers of 2026-12-30 (`fake/fixtures/`).

## The code

- `src/config.mjs` — what's checked, the time limits, the thresholds above.
- `src/checks.mjs` — one round of checks: a time-limited GET each, judged; the health report's components.
- `src/state.mjs` — down after two, degraded, when Slack is told, incidents.
- `src/history.mjs` — time per day, the 90-day rollup, the incident log by month.
- `src/slack.mjs` — the message and the webhook.
- `src/render.mjs` — the page.
- `src/run.mjs` — a round (read, check, credit, apply, say a gap, notify, save, check in), the page (render, decide on a
  deploy), the state saved to `status-data`, and the command line.
- `src/loop.mjs` — a scheduled run's hour of rounds, one at each 5-minute mark.
- `src/checkin.mjs` — the optional Sentry Cron Monitor check-in.
- `.github/workflows/check.yml` — the schedule, the state branch, the deploy.
