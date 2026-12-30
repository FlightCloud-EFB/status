// Each component's state from one round of observations, and what Slack should hear.
//
// - A failure once is "degraded" (checking again); two in a row are "down". A slow or partial answer is "degraded" at once.
// - Slack hears of a component only after `confirm` (2) failed or partial checks in a row — never of one blip — or, for an
//   answer that was only slow, after `slowConfirm` (3) slow checks in a row (a fresh server instance now and then is
//   slow; the page says so meanwhile); any other kind of check between starts the count again. Then again when it changes
//   between degraded and down, every `reminderMs` (2 h) while it stays, and once when it recovers, with how long it was out. `notified` is set only when a message was delivered, so a Slack that failed hears it next run,
//   and with no Slack at all nothing is marked (the first run with one says what's wrong now).
// - An incident is the same span — from the first check that wasn't ok to the first that was — once confirmed.

import { TIMING } from "./config.mjs";

const RANK = { ok: 0, degraded: 1, down: 2 };
const worse = (a, b) => (RANK[b] > RANK[a] ? b : a);

export const emptyState = () => ({ v: 1, lastRun: null, lastDeploy: null, deployedDigest: null, components: {} });

const fresh = (o) => ({ name: o.name, group: o.group, status: "ok", detail: "", since: null, worst: "ok", fails: 0, bad: 0, slows: 0, notified: null, recovery: null, incident: null, lastChecked: null, stale: false });

/**
 * One round. `prev` is the last state (not changed); returns the new state, the Slack events due, and the incidents opened,
 * updated and closed. A component not observed this round (the health report didn't answer) keeps its state, marked stale.
 */
export function applyRound(prev, observations, now, { confirm = TIMING.confirm, slowConfirm = TIMING.slowConfirm, reminderMs = TIMING.reminderMs } = {}) {
  const at = new Date(now).toISOString();
  const state = structuredClone(prev);
  state.lastRun = at;
  const events = [];
  const incidents = { opened: [], updated: [], closed: [] };
  const seen = new Set();

  for (const o of observations) {
    seen.add(o.id);
    const c = state.components[o.id] ?? fresh(o);
    state.components[o.id] = c;
    c.name = o.name;
    c.group = o.group;
    c.lastChecked = at;
    c.stale = false;

    // `bad` counts failed or partial checks in a row, `slows` slow ones in a row: each kind of check resets the other's.
    let status;
    c.slows ??= 0;
    if (o.result === "fail") {
      c.fails += 1;
      c.bad += 1;
      c.slows = 0;
      status = c.fails >= confirm ? "down" : "degraded";
      c.detail = c.fails >= confirm ? o.detail : `Failed once, checking again: ${o.detail}`;
    } else if (o.result === "degraded") {
      c.fails = 0;
      c.bad += 1;
      c.slows = 0;
      status = "degraded";
      c.detail = o.detail;
    } else if (o.result === "slow") {
      c.fails = 0;
      c.bad = 0;
      c.slows += 1;
      status = "degraded";
      c.detail = o.detail;
    } else {
      c.fails = 0;
      c.slows = 0;
      status = "ok";
      c.detail = o.detail;
    }

    if (status !== "ok") {
      if (c.since === null) {
        c.since = at;
        c.worst = status;
        c.recovery = null;
      }
      c.worst = worse(c.worst, status);
      c.status = status;
      if (c.bad >= confirm || c.slows >= slowConfirm) {
        if (!c.incident) {
          c.incident = { id: `${c.since}~${o.id}`, component: o.id, name: o.name, start: c.since, end: null, worst: c.worst, detail: c.detail, lastDetail: c.detail };
          incidents.opened.push(c.incident);
        } else {
          c.incident.worst = c.worst;
          c.incident.lastDetail = c.detail;
          incidents.updated.push(c.incident);
        }
        const base = { id: o.id, name: o.name, status, detail: c.detail, since: c.since, at };
        if (!c.notified || c.notified.status !== status) events.push({ ...base, type: c.notified ? "changed" : "alert" });
        else if (now - Date.parse(c.notified.at) >= reminderMs) events.push({ ...base, type: "reminder" });
      }
    } else {
      if (c.since !== null) {
        // The span ends at this check: told to Slack only if Slack heard of it.
        if (c.notified) c.recovery = { since: c.since, worst: c.worst, at };
        if (c.incident) {
          c.incident.end = at;
          incidents.closed.push(c.incident);
          c.incident = null;
        }
        c.since = null;
        c.worst = "ok";
      }
      c.status = "ok";
      c.bad = 0;
      if (c.notified && c.recovery) {
        events.push({ type: "recovered", id: o.id, name: o.name, status: "ok", detail: c.detail, since: c.recovery.since, worst: c.recovery.worst, at: c.recovery.at, outMs: Date.parse(c.recovery.at) - Date.parse(c.recovery.since) });
      }
    }
  }
  for (const [id, c] of Object.entries(state.components)) if (!seen.has(id)) c.stale = true;
  return { state, events, incidents };
}

/** After a delivery: what Slack now knows. */
export function markDelivered(state, events) {
  for (const e of events) {
    const c = state.components[e.id];
    if (!c) continue;
    if (e.type === "recovered") {
      c.notified = null;
      c.recovery = null;
    } else {
      c.notified = { status: e.status, at: e.at };
    }
  }
  return state;
}

/** The worst component (a stale one counts as it was last seen). */
export const overall = (state) => Object.values(state.components).reduce((w, c) => worse(w, c.status), "ok");

/** What the page and anyone else may read: no counters, nothing about Slack. */
export function publicStatus(state) {
  return {
    v: 1,
    lastRun: state.lastRun,
    overall: overall(state),
    components: Object.fromEntries(
      Object.entries(state.components).map(([id, c]) => [id, { name: c.name, group: c.group, status: c.status, detail: c.detail, since: c.since, lastChecked: c.lastChecked, stale: c.stale }]),
    ),
  };
}
