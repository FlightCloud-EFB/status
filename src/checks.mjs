// One round of checks against the site: each page and route answered and judged, and the health report's components.
// An observation is { id, name, group, result, detail, ms? }: result "ok"; "slow" (it answered as it should, only past its
// check's slow mark); "degraded" (a partial answer: the health report's own degraded); or "fail".

import { HEALTH_CHECK, SITE_CHECKS, TIMING, USER_AGENT } from "./config.mjs";

/** A GET with a time limit on the whole answer, body included. Never rejects. */
export async function get(url, { timeoutMs = TIMING.timeoutMs, fetchImpl = fetch } = {}) {
  const t0 = performance.now();
  try {
    const res = await fetchImpl(url, { headers: { "User-Agent": USER_AGENT, Accept: "*/*" }, redirect: "follow", signal: AbortSignal.timeout(timeoutMs) });
    const body = await res.text();
    return { status: res.status, ms: Math.round(performance.now() - t0), body };
  } catch (e) {
    const timeout = e?.name === "TimeoutError" || e?.name === "AbortError";
    return { status: 0, ms: Math.round(performance.now() - t0), error: timeout ? "timeout" : "network" };
  }
}

/** "340 ms" under a second, "6.2 s" from one. */
const seconds = (ms) => (ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`);

/** A short reason a JSON error body gives ("error" or "reason"), if it gives one. */
function reasonOf(body) {
  try {
    const j = JSON.parse(body);
    const r = typeof j?.reason === "string" ? j.reason : typeof j?.error === "string" ? j.error : null;
    return r && r.length <= 120 ? r : null;
  } catch {
    return null;
  }
}

/**
 * What one answer says about a page or route: failed, slow (past the check's own mark; `slowMs` here overrides every
 * check's, for tests), or ok — and the parsed JSON when it is JSON.
 */
export function judgeAnswer(check, r, { slowMs, timeoutMs = TIMING.timeoutMs } = {}) {
  const slowMark = slowMs ?? check.slowMs ?? TIMING.slowMs;
  if (r.status === 0) return { result: "fail", detail: r.error === "timeout" ? `No answer in ${+(timeoutMs / 1000).toFixed(1)} s.` : "Couldn't connect." };
  if (r.status !== 200) {
    const why = reasonOf(r.body ?? "");
    return { result: "fail", detail: `Answered HTTP ${r.status}${why ? ` (${why.replace(/\.$/, "")})` : ""}.` };
  }
  let json = null;
  if (check.expect === "html") {
    if (!/<html[\s>]/i.test(r.body ?? "")) return { result: "fail", detail: "Answered without a page." };
  } else {
    try {
      json = JSON.parse(r.body);
    } catch {
      return { result: "fail", detail: "Answered with something other than JSON." };
    }
    if (typeof check.expect === "function" && !check.expect(json)) return { result: "fail", detail: "Answered without its data." };
  }
  if (r.ms > slowMark) return { result: "slow", detail: `Slow: answered in ${seconds(r.ms)}.`, json };
  return { result: "ok", detail: `Answered in ${seconds(r.ms)}.`, json };
}

const RESULT = { ok: "ok", degraded: "degraded", down: "fail" };

/** The health report's components as observations (its own words); null when it isn't a report. */
export function healthComponents(json) {
  if (!json || json.v !== 1 || typeof json.components !== "object" || json.components === null) return null;
  const out = [];
  for (const [id, c] of Object.entries(json.components)) {
    if (!c || !RESULT[c.status] || typeof c.detail !== "string") continue;
    out.push({ id: `data:${id}`, name: String(c.name ?? id), group: "data", result: RESULT[c.status], detail: c.detail });
  }
  return out.length ? out : null;
}

/** Every check, at once. The health report's components are observed only when the report answers. */
export async function runChecks(site, options = {}) {
  const all = [...SITE_CHECKS, HEALTH_CHECK];
  const answers = await Promise.all(all.map((c) => get(`${site}${c.path}`, options)));
  const observations = [];
  all.forEach((check, i) => {
    const r = answers[i];
    const j = judgeAnswer(check, r, options);
    if (check === HEALTH_CHECK && j.result !== "fail") {
      const parts = healthComponents(j.json);
      if (!parts) {
        observations.push({ id: check.id, name: check.name, group: check.group, result: "fail", detail: "Answered without a health report.", ms: r.ms });
        return;
      }
      observations.push({ id: check.id, name: check.name, group: check.group, result: j.result, detail: j.detail, ms: r.ms }, ...parts);
      return;
    }
    observations.push({ id: check.id, name: check.name, group: check.group, result: j.result, detail: j.detail, ms: r.ms });
  });
  return observations;
}
