// The state machine (src/state.mjs): down after two failures, degraded at once, Slack only after two checks, a change,
// the 2-hour reminder, recovery with how long it was out, delivery and incidents.
import { test } from "node:test";
import assert from "node:assert/strict";
import { applyRound, emptyState, markDelivered, overall, publicStatus } from "../src/state.mjs";

const T0 = Date.parse("2026-12-30T18:50:00Z");
const MIN = 60_000;
const WORDS = { ok: "Answered in 0.4 s.", slow: "Slow: answered in 6.2 s.", fail: "Answered HTTP 502.", degraded: "3 of 59 TFRs without their times." };
const obs = (result, detail = WORDS[result]) => [{ id: "route:tfr", name: "TFRs", group: "routes", result, detail }];

/** Runs rounds every 5 minutes from T0, delivering every event (a Slack that works); returns each round's events. */
function rounds(results, { deliver = true, start = emptyState(), every = 5 * MIN } = {}) {
  let state = start;
  const out = [];
  results.forEach((r, k) => {
    const round = applyRound(state, Array.isArray(r) ? r : obs(r), T0 + k * every);
    if (deliver && round.events.length) markDelivered(round.state, round.events);
    state = round.state;
    out.push(round);
  });
  return { state, out };
}

test("one failure is degraded and says it's checking again; two in a row are down", () => {
  const { out } = rounds(["fail", "fail"]);
  assert.equal(out[0].state.components["route:tfr"].status, "degraded");
  assert.equal(out[0].state.components["route:tfr"].detail, "Failed once, checking again: Answered HTTP 502.");
  assert.deepEqual(out[0].events, []);
  assert.equal(out[1].state.components["route:tfr"].status, "down");
  assert.equal(out[1].state.components["route:tfr"].detail, "Answered HTTP 502.");
  assert.deepEqual(out[1].events.map((e) => [e.type, e.status, e.since]), [["alert", "down", "2026-12-30T18:50:00.000Z"]]);
});

test("one blip — a failure, then ok — never reaches Slack and is no incident", () => {
  const { out, state } = rounds(["fail", "ok", "ok"]);
  assert.deepEqual(out.flatMap((r) => r.events), []);
  assert.deepEqual(out.flatMap((r) => r.incidents.opened), []);
  assert.equal(state.components["route:tfr"].status, "ok");
  assert.equal(state.components["route:tfr"].since, null);
});

test("a slow or partial answer is degraded at once; Slack hears of it on the second check", () => {
  const { out } = rounds(["degraded", "degraded", "degraded"]);
  assert.equal(out[0].state.components["route:tfr"].status, "degraded");
  assert.deepEqual(out[0].events, []);
  assert.deepEqual(out[1].events.map((e) => [e.type, e.status]), [["alert", "degraded"]]);
  assert.deepEqual(out[2].events, []);
});

test("degraded then down: one alert, then 'now down'; never again for the same state", () => {
  const { out } = rounds(["degraded", "degraded", "fail", "fail", "fail"]);
  assert.deepEqual(
    out.map((r) => r.events.map((e) => `${e.type}:${e.status}`).join()),
    ["", "alert:degraded", "", "changed:down", ""],
  );
  // The span started at the first check that wasn't ok.
  assert.equal(out[3].events[0].since, new Date(T0).toISOString());
});

test("a reminder every 2 hours while it stays down, not before", () => {
  // 30 rounds 5 minutes apart: down from the second (18:55); reminders at 20:55 and 22:55.
  const { out } = rounds(Array(50).fill("fail"));
  const at = out.flatMap((r) => r.events.map((e) => `${e.type} ${e.at.slice(11, 16)}`));
  assert.deepEqual(at, ["alert 18:55", "reminder 20:55", "reminder 22:55"]);
});

test("the reminder counts from the last delivered message: a Slack that failed hears the alert next round", () => {
  let state = emptyState();
  const r1 = applyRound(state, obs("fail"), T0);
  const r2 = applyRound(r1.state, obs("fail"), T0 + 5 * MIN);
  assert.equal(r2.events[0].type, "alert");
  // Not delivered: the next round says it again.
  const r3 = applyRound(r2.state, obs("fail"), T0 + 10 * MIN);
  assert.deepEqual(r3.events.map((e) => e.type), ["alert"]);
  markDelivered(r3.state, r3.events);
  const r4 = applyRound(r3.state, obs("fail"), T0 + 15 * MIN);
  assert.deepEqual(r4.events, []);
  assert.equal(r4.state.components["route:tfr"].notified.at, new Date(T0 + 10 * MIN).toISOString());
});

test("recovery: told once, with how long it was out, from the first bad check to the first good one", () => {
  const { out, state } = rounds(["ok", "fail", "fail", "fail", "ok", "ok"]);
  const rec = out[4].events;
  assert.equal(rec.length, 1);
  assert.equal(rec[0].type, "recovered");
  assert.equal(rec[0].since, new Date(T0 + 5 * MIN).toISOString());
  assert.equal(rec[0].outMs, 15 * MIN);
  assert.equal(rec[0].worst, "down");
  assert.deepEqual(out[5].events, []);
  assert.equal(state.components["route:tfr"].notified, null);
});

test("a recovery Slack didn't take is sent again next round; one never alerted isn't sent at all", () => {
  const { state } = rounds(["fail", "fail"]);
  const r1 = applyRound(state, obs("ok"), T0 + 10 * MIN);
  assert.equal(r1.events[0].type, "recovered");
  const r2 = applyRound(r1.state, obs("ok"), T0 + 15 * MIN);
  assert.deepEqual(r2.events.map((e) => [e.type, e.outMs]), [["recovered", 10 * MIN]]);
  // No Slack at all: nothing marked, so a recovery has nothing to report.
  const quiet = rounds(["fail", "fail", "ok"], { deliver: false });
  assert.deepEqual(quiet.out[2].events, []);
});

test("an incident opens when confirmed, keeps its worst state and closes at the first good check", () => {
  const { out } = rounds(["degraded", "degraded", "fail", "fail", "ok"]);
  assert.equal(out[0].incidents.opened.length, 0);
  const opened = out[1].incidents.opened[0];
  assert.equal(opened.start, new Date(T0).toISOString());
  assert.equal(opened.worst, "degraded");
  const closed = out[4].incidents.closed[0];
  assert.equal(closed.id, opened.id);
  assert.equal(closed.worst, "down");
  assert.equal(closed.end, new Date(T0 + 20 * MIN).toISOString());
});

test("a component the round couldn't see keeps its state, marked stale; the overall is the worst", () => {
  const both = [...obs("ok"), { id: "data:radar", name: "Radar", group: "data", result: "degraded", detail: "The newest radar frame is 16 min old." }];
  const r1 = applyRound(emptyState(), both, T0);
  const r2 = applyRound(r1.state, obs("ok"), T0 + 5 * MIN);
  assert.equal(r2.state.components["data:radar"].stale, true);
  assert.equal(r2.state.components["data:radar"].status, "degraded");
  assert.equal(overall(r2.state), "degraded");
  const pub = publicStatus(r2.state);
  assert.deepEqual(Object.keys(pub.components["data:radar"]).sort(), ["detail", "group", "lastChecked", "name", "since", "stale", "status"]);
  assert.equal(JSON.stringify(pub).includes("notified"), false);
});

// Slowness alone (2026-12-30, the coordinator: "a fresh server instance now and then never pages the owner").

test("slow alone: degraded on the page at once, in its own words; Slack only on the third slow check in a row", () => {
  const { out } = rounds(["slow", "slow", "slow", "slow"]);
  assert.deepEqual(out.map((r) => r.state.components["route:tfr"].status), ["degraded", "degraded", "degraded", "degraded"]);
  assert.equal(out[0].state.components["route:tfr"].detail, "Slow: answered in 6.2 s.");
  assert.deepEqual(out.map((r) => r.events.map((e) => `${e.type}:${e.status}`).join()), ["", "", "alert:degraded", ""]);
  assert.equal(out[2].events[0].since, new Date(T0).toISOString());
  assert.equal(out[2].events[0].detail, "Slow: answered in 6.2 s.");
  // The incident opens with the alert, from the first slow check.
  assert.deepEqual(out.map((r) => r.incidents.opened.length), [0, 0, 1, 0]);
  assert.equal(out[2].incidents.opened[0].start, new Date(T0).toISOString());
});

test("a fresh instance now and then never pages: slow twice, or slow between good checks, says nothing and opens nothing", () => {
  for (const seq of [["slow", "slow", "ok"], ["slow", "ok", "slow", "ok", "slow", "slow", "ok"]]) {
    const { out, state } = rounds(seq);
    assert.deepEqual(out.flatMap((r) => r.events), [], seq.join());
    assert.deepEqual(out.flatMap((r) => r.incidents.opened), [], seq.join());
    assert.equal(state.components["route:tfr"].status, "ok");
  }
});

const said = (out) => out.map((r) => r.events.map((e) => `${e.type}:${e.status}`).join());

test("never ok for three checks pages on the third, whatever the mix: two slow then a failure is degraded there, down on the next", () => {
  const { out } = rounds(["slow", "slow", "fail", "fail"]);
  assert.deepEqual(out.map((r) => r.state.components["route:tfr"].status), ["degraded", "degraded", "degraded", "down"]);
  assert.deepEqual(said(out), ["", "", "alert:degraded", "changed:down"]);
  // A failure after checks that weren't ok isn't "once": its own words.
  assert.equal(out[2].state.components["route:tfr"].detail, "Answered HTTP 502.");
  assert.equal(out[2].events[0].since, new Date(T0).toISOString());
});

test("fail, slow, fail pages on the third check, never the second; slow, fail, slow likewise; two partial answers still page on the second", () => {
  const a = rounds(["fail", "slow", "fail"]).out;
  assert.deepEqual(said(a), ["", "", "alert:degraded"]);
  assert.equal(a[2].events[0].detail, "Answered HTTP 502.");
  assert.equal(a[2].events[0].since, new Date(T0).toISOString());
  assert.deepEqual(said(rounds(["slow", "fail", "slow"]).out), ["", "", "alert:degraded"]);
  // A partial answer (the health report's degraded) is a fault: two in a row page, as before.
  assert.deepEqual(said(rounds(["degraded", "degraded"]).out), ["", "alert:degraded"]);
});

test("alternating slow and partial answers for six checks pages exactly once, on the third", () => {
  const { out } = rounds(["slow", "degraded", "slow", "degraded", "slow", "degraded"]);
  assert.deepEqual(said(out), ["", "", "alert:degraded", "", "", ""]);
  assert.deepEqual(out.map((r) => r.incidents.opened.length), [0, 0, 1, 0, 0, 0]);
  assert.equal(out[2].incidents.opened[0].start, new Date(T0).toISOString());
});

test("alternating failures and slow answers pages on the third, then stays quiet while nothing changes", () => {
  assert.deepEqual(said(rounds(["fail", "slow", "fail", "slow", "fail", "slow"]).out), ["", "", "alert:degraded", "", "", ""]);
});

test("only a good check starts the count again: slow, slow, ok, slow says nothing", () => {
  const { out } = rounds(["slow", "slow", "ok", "slow"]);
  assert.deepEqual(out.flatMap((r) => r.events), []);
  assert.deepEqual(out.flatMap((r) => r.incidents.opened), []);
});

test("alerted for slowness, then failing twice: 'now down'; answering slowly again says 'now degraded' only on the third; recovered once", () => {
  const { out } = rounds(["slow", "slow", "slow", "fail", "fail", "slow", "slow", "slow", "ok"]);
  assert.deepEqual(
    out.map((r) => r.events.map((e) => `${e.type}:${e.status}`).join()),
    ["", "", "alert:degraded", "", "changed:down", "", "", "changed:degraded", "recovered:ok"],
  );
  assert.equal(out[8].events[0].outMs, 40 * MIN);
  // Down, then slow once, then working: no "now degraded" in between, just the recovery.
  const quick = rounds(["fail", "fail", "slow", "ok"]).out;
  assert.deepEqual(quick.map((r) => r.events.map((e) => e.type).join()), ["", "alert", "", "recovered"]);
});

test("a failure right after a slow or partial check says the failure in its own words, never 'Failed once'", () => {
  for (const first of ["slow", "degraded"]) {
    const { out } = rounds(["ok", first, "fail"]);
    const c = out[2].state.components["route:tfr"];
    assert.equal(c.status, "degraded", first);
    assert.equal(c.detail, "Answered HTTP 502.", first);
  }
});
