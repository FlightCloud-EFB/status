// One run checks for about an hour: a round on start, then one at each 5-minute mark (wall clock), until `durationMs` has
// passed; a round never starts on or after that deadline, so the run ends in time for the one waiting (the workflow's
// concurrency group keeps one). A round that fails is logged and the loop goes on at the next mark.

import { TIMING } from "./config.mjs";

/**
 * `work(k)` is round k with its save. Everything about time is handed in (`now`, `sleep`), so the tests run an hour in
 * no time. Resolves how many rounds ran.
 */
export async function loop({ work, durationMs = TIMING.loopMs, everyMs = TIMING.everyMs, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), log = console.log }) {
  const deadline = now() + durationMs;
  let rounds = 0;
  for (;;) {
    try {
      await work(rounds);
    } catch (e) {
      log(`A round failed (${e?.name ?? "error"}); the next one goes on at its time.`);
    }
    rounds += 1;
    const t = now();
    const next = Math.floor(t / everyMs) * everyMs + everyMs;
    if (next >= deadline) return rounds;
    await sleep(next - t);
  }
}
