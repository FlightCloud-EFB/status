// One run checks for about an hour (src/loop.mjs): a round on start, then one at each 5-minute mark, saving after each,
// until 55 minutes have passed — on a fake clock. The workflow: a scheduled run loops, a push or a run by hand does one
// round, one run at a time with one waiting, the job's limit above the loop, the check job without Pages' permissions.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loop } from "../src/loop.mjs";
import { loopRequested } from "../src/run.mjs";
import { TIMING } from "../src/config.mjs";

const MIN = 60_000;
const at = (s) => Date.parse(s);
const hhmmss = (ms) => new Date(ms).toISOString().slice(11, 19);

/** A fake clock: `sleep` moves it, each round takes `roundMs`, each save `saveMs`. */
function fakeClock(start, { roundMs = 20_000, saveMs = 2_000, failAt = [] } = {}) {
  let t = start;
  const rounds = [];
  const saves = [];
  const sleeps = [];
  const logs = [];
  return {
    rounds,
    saves,
    sleeps,
    logs,
    opts: {
      now: () => t,
      sleep: async (ms) => {
        sleeps.push(ms);
        t += ms;
      },
      work: async (k) => {
        rounds.push(t);
        t += roundMs;
        if (failAt.includes(k)) throw new Error("boom");
        saves.push(t);
        t += saveMs;
      },
      log: (s) => logs.push(s),
    },
  };
}

test("a round on start, then one at each 5-minute mark, until 55 minutes have passed", async () => {
  const c = fakeClock(at("2026-12-31T01:56:30Z"));
  const n = await loop(c.opts);
  assert.equal(n, 12);
  assert.deepEqual(c.rounds.map(hhmmss), ["01:56:30", "02:00:00", "02:05:00", "02:10:00", "02:15:00", "02:20:00", "02:25:00", "02:30:00", "02:35:00", "02:40:00", "02:45:00", "02:50:00"]);
  // Saved after every round; it ends before 55 minutes are up, so the waiting run takes over.
  assert.equal(c.saves.length, 12);
  assert.ok(c.saves.at(-1) + 2_000 <= at("2026-12-31T01:56:30Z") + 55 * MIN);
  assert.deepEqual([TIMING.loopMs, TIMING.everyMs], [55 * MIN, 5 * MIN]);
});

test("started on a mark, the next round is the next mark; a slow round never makes two rounds at once", async () => {
  const c = fakeClock(at("2026-12-31T03:00:00Z"));
  await loop(c.opts);
  assert.deepEqual(c.rounds.slice(0, 3).map(hhmmss), ["03:00:00", "03:05:00", "03:10:00"]);
  // 03:00 … 03:50: a round at 03:55 would start on the 55-minute deadline itself, so it's the next run's.
  assert.equal(c.rounds.length, 11);
  const slow = fakeClock(at("2026-12-31T03:00:00Z"), { roundMs: 6 * MIN });
  await loop(slow.opts);
  // A 6-minute round skips the mark it overran: never a round on top of another.
  assert.deepEqual(slow.rounds.slice(0, 3).map(hhmmss), ["03:00:00", "03:10:00", "03:20:00"]);
  assert.ok(slow.sleeps.every((ms) => ms > 0));
});

test("a round that fails is logged and the loop goes on", async () => {
  const c = fakeClock(at("2026-12-31T01:56:30Z"), { failAt: [1, 2] });
  const n = await loop(c.opts);
  assert.equal(n, 12);
  assert.equal(c.saves.length, 10);
  assert.deepEqual(c.logs, ["A round failed (Error); the next one goes on at its time.", "A round failed (Error); the next one goes on at its time."]);
});

test("a scheduled or chained run loops (the workflow's LOOP); a push never, even asked", () => {
  assert.equal(loopRequested({ LOOP: "1", GITHUB_EVENT_NAME: "schedule" }), true);
  assert.equal(loopRequested({ LOOP: "1", GITHUB_EVENT_NAME: "push" }), false);
  assert.equal(loopRequested({ LOOP: "1", GITHUB_EVENT_NAME: "workflow_dispatch" }), true); // chain: true (test/chain.test.mjs)
  assert.equal(loopRequested({ LOOP: "1" }), true); // a local run
  assert.equal(loopRequested({ GITHUB_EVENT_NAME: "schedule" }), false);
});

test("the workflow: every 5 minutes, one run at a time with one waiting, the job's limit above the hour, least privilege kept", () => {
  const yml = readFileSync(new URL("../.github/workflows/check.yml", import.meta.url), "utf8");
  assert.match(yml, /schedule:\n\s+- cron: "\*\/5 \* \* \* \*"/);
  assert.match(yml, /concurrency:\n\s+group: status-check\n\s+cancel-in-progress: false/);
  assert.match(yml, /LOOP: \$\{\{ \(github\.event_name == 'schedule' \|\| \(github\.event_name == 'workflow_dispatch' && inputs\.chain\)\) && '1' \|\| '' \}\}/);
  assert.match(yml, /SENTRY_CRON_URL: \$\{\{ vars\.SENTRY_CRON_URL \}\}/);
  const check = yml.slice(yml.indexOf("\n  check:\n"), yml.indexOf("\n  chain:\n"));
  const deploy = yml.slice(yml.indexOf("\n  deploy:\n"));
  assert.match(check, /timeout-minutes: 65\n/);
  assert.match(check, /permissions:\n\s+contents: write/);
  assert.doesNotMatch(check, /pages: write|id-token: write/);
  assert.match(deploy, /pages: write\n\s+id-token: write/);
  // The state is saved by the loop after every round (not once at the end).
  assert.match(check, /node src\/run\.mjs --data \.state\/data --out _site --save \.state/);
});
