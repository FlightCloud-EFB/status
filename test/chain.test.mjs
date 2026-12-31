// The checker chains its own runs (2026-12-31: GitHub's */5 schedule didn't fire for hours): a run that looped starts the
// next with one workflow_dispatch (chain: true) from a small job of its own holding only `actions: write` — GitHub lets a
// GITHUB_TOKEN start workflow_dispatch runs. No runaways: exactly one successor, never after a cancelled run or a run that
// didn't loop, never sooner than 5 minutes after the loop began; the schedule is the backup.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loopRequested, markLoopStarted } from "../src/run.mjs";

const yml = readFileSync(new URL("../.github/workflows/check.yml", import.meta.url), "utf8");
/** One job's lines: from `  name:` to the next line at the jobs' indent (another job, or its comment). */
const job = (name) => {
  const start = yml.indexOf(`\n  ${name}:\n`);
  assert.ok(start > 0, name);
  const rest = yml.slice(start + 1);
  const body = rest.slice(rest.indexOf("\n"));
  const next = body.search(/\n  \S/);
  return next < 0 ? rest : rest.slice(0, rest.indexOf("\n") + next);
};

test("a run by hand can start the chain: workflow_dispatch has a boolean `chain`, off by default; the Slack box as before", () => {
  assert.match(yml, /workflow_dispatch:\n\s+inputs:\n(?:.*\n)*?\s+chain:\n\s+description: "[^"]+"\n\s+type: boolean\n\s+default: false\n/);
  assert.match(yml, /\s+slack_test:\n\s+description: "Send a Slack test message"\n\s+type: boolean\n\s+default: false\n/);
});

test("only a scheduled run or a chained one loops; a push, or a run by hand without `chain`, does one round", () => {
  assert.match(yml, /LOOP: \$\{\{ \(github\.event_name == 'schedule' \|\| \(github\.event_name == 'workflow_dispatch' && inputs\.chain\)\) && '1' \|\| '' \}\}/);
  assert.equal(loopRequested({ LOOP: "1", GITHUB_EVENT_NAME: "schedule" }), true);
  assert.equal(loopRequested({ LOOP: "1", GITHUB_EVENT_NAME: "workflow_dispatch" }), true); // chain: true (the workflow sets LOOP only then)
  assert.equal(loopRequested({ LOOP: "", GITHUB_EVENT_NAME: "workflow_dispatch" }), false); // by hand, no chain
  assert.equal(loopRequested({ LOOP: "1", GITHUB_EVENT_NAME: "push" }), false);
  assert.equal(loopRequested({ GITHUB_EVENT_NAME: "schedule" }), false);
});

test("the loop says it started (looped, loop_started) as it starts; the check job passes both on and keeps its least privilege", () => {
  const out = join(mkdtempSync(join(tmpdir(), "fc-status-chain-")), "output");
  writeFileSync(out, "");
  markLoopStarted({ GITHUB_OUTPUT: out }, Date.parse("2026-12-31T05:20:00Z"));
  assert.equal(readFileSync(out, "utf8"), `looped=true\nloop_started=${Date.parse("2026-12-31T05:20:00Z") / 1000}\n`);
  markLoopStarted({}, Date.now()); // no output file: nothing, nothing thrown
  const check = job("check");
  assert.match(check, /outputs:\n\s+deploy: \$\{\{ steps\.check\.outputs\.deploy \}\}\n\s+looped: \$\{\{ steps\.check\.outputs\.looped \}\}\n\s+loop_started: \$\{\{ steps\.check\.outputs\.loop_started \}\}\n/);
  assert.match(check, /permissions:\n\s+contents: write[^\n]*\n\s+outputs:/);
  assert.doesNotMatch(check, /actions: write|pages: write|id-token: write/);
});

test("the chain job: after the check job, only when it looped (even if it then failed), never after a cancelled run; `actions: write` only", () => {
  const chain = job("chain");
  assert.match(chain, /\n\s+needs: check\n/);
  assert.match(chain, /\n\s+if: \$\{\{ !cancelled\(\) && needs\.check\.outputs\.looped == 'true' \}\}\n/);
  assert.match(chain, /\n\s+permissions:\n\s+actions: write\n\s+steps:/);
  assert.doesNotMatch(chain, /contents:|pages:|id-token:|secrets\./);
});

test("exactly one successor, chained, on the default branch, never sooner than 5 minutes after this loop began", () => {
  const dispatches = yml.match(/gh workflow run/g) ?? [];
  assert.equal(dispatches.length, 1);
  const chain = job("chain");
  assert.match(chain, /gh workflow run check\.yml --repo "\$GITHUB_REPOSITORY" --ref "\$BRANCH" -f chain=true\n/);
  assert.match(chain, /BRANCH: \$\{\{ github\.event\.repository\.default_branch \}\}/);
  assert.match(chain, /GH_TOKEN: \$\{\{ github\.token \}\}/);
  assert.match(chain, /wait=\$\(\( LOOP_STARTED \+ 300 - \$\(date \+%s\) \)\)/);
  // An unreadable start time waits the full 5 minutes.
  assert.match(chain, /case "\$LOOP_STARTED" in ''\|\*\[!0-9\]\*\) LOOP_STARTED=\$\(date \+%s\) ;; esac/);
  assert.doesNotMatch(chain, /\|\| *gh workflow run|retry|for .* in /);
});

test("the concurrency stays as it was: one run going, one waiting, none cancelled", () => {
  assert.match(yml, /\nconcurrency:\n\s+group: status-check\n\s+cancel-in-progress: false\n/);
});
