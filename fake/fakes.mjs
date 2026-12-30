// A fake FlightCloud and a fake Slack, both local HTTP servers, for the tests and for running the checker by hand.
//
//   node fake/fakes.mjs [site port] [slack port]      # 4010 and 4011 by default
//
// The site answers / and /map with a page, the four data routes with flightcloud.com's recorded answers
// (fixtures/routes-2026-12-30.json) and /api/health with the web's report (fixtures/health-ok.json), everything else
// 404. `site.set(path, answer)` changes one: { status, body, delayMs, hang }. Slack keeps every message it's sent.
// By hand: POST /_fake/set on the site with {"path": …, "answer": …} changes it the same way.

import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));
export const ROUTES = fixture("routes-2026-12-30.json");
export const HEALTH = fixture("health-ok.json").report;

const PAGE = '<!DOCTYPE html><html lang="en"><head><title>FlightCloud</title></head><body>FlightCloud</body></html>';

/** The site's answers as recorded, by path. */
export function defaultAnswers() {
  const json = (v) => ({ status: 200, body: JSON.stringify(v), type: "application/json" });
  return {
    "/": { status: 200, body: PAGE, type: "text/html" },
    "/map": { status: 200, body: PAGE, type: "text/html" },
    "/api/weather/advisories": json(ROUTES["/api/weather/advisories"]),
    "/api/tfr": json(ROUTES["/api/tfr"]),
    "/api/weather/frames": json(ROUTES["/api/weather/frames"]),
    "/api/notams?airport=KPAO": json(ROUTES["/api/notams?airport=KPAO"]),
    "/api/health": json(HEALTH),
  };
}

/** The health report with some components changed: { radar: { status: "down", detail: "…" } }. */
export function healthWith(changes) {
  const h = structuredClone(HEALTH);
  for (const [id, c] of Object.entries(changes)) h.components[id] = { ...h.components[id], ...c };
  const rank = { ok: 0, degraded: 1, down: 2 };
  h.overall = Object.values(h.components).reduce((w, c) => (rank[c.status] > rank[w] ? c.status : w), "ok");
  return { status: 200, body: JSON.stringify(h), type: "application/json" };
}

const listen = (server, port) => new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve(server.address().port)));

export async function startFakeSite(port = 0) {
  const answers = defaultAnswers();
  const hits = [];
  const open = new Set();
  const server = createServer((req, res) => {
    hits.push({ path: req.url, userAgent: req.headers["user-agent"] });
    if (req.method === "POST" && req.url === "/_fake/set") {
      let body = "";
      req.on("data", (d) => (body += d));
      req.on("end", () => {
        const { path, answer } = JSON.parse(body);
        if (answer === "reset") Object.assign(answers, defaultAnswers());
        else answers[path] = answer?.health ? healthWith(answer.health) : answer;
        res.end("ok");
      });
      return;
    }
    const a = answers[req.url];
    if (!a) {
      res.writeHead(404, { "content-type": "text/html" }).end(PAGE);
      return;
    }
    if (a.hang) {
      open.add(res);
      return;
    }
    setTimeout(() => res.writeHead(a.status, { "content-type": a.type ?? "application/json" }).end(a.body ?? ""), a.delayMs ?? 0);
  });
  server.on("connection", (s) => s.unref());
  const actual = await listen(server, port);
  return {
    url: `http://127.0.0.1:${actual}`,
    hits,
    set: (path, answer) => (answers[path] = answer),
    reset: () => Object.assign(answers, defaultAnswers()),
    close: () => new Promise((r) => (open.forEach((res) => res.destroy()), server.close(() => r()), server.closeAllConnections?.())),
  };
}

export async function startFakeSlack(port = 0, { status = 200 } = {}) {
  const messages = [];
  const state = { status };
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      if (state.status === 200) messages.push({ path: req.url, contentType: req.headers["content-type"], body: JSON.parse(body) });
      res.writeHead(state.status, { "content-type": "text/plain" }).end(state.status === 200 ? "ok" : "no");
    });
  });
  const actual = await listen(server, port);
  return { url: `http://127.0.0.1:${actual}/services/T000/B000/fake`, messages, refuse: (s) => (state.status = s), close: () => new Promise((r) => (server.close(() => r()), server.closeAllConnections?.())) };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const site = await startFakeSite(Number(process.argv[2] ?? 4010));
  const slack = await startFakeSlack(Number(process.argv[3] ?? 4011));
  const show = setInterval(() => {
    while (slack.messages.length) console.log(`--- Slack got:\n${slack.messages.shift().body.text}`);
  }, 500);
  void show;
  console.log(`Fake FlightCloud at ${site.url}; fake Slack webhook at ${slack.url}`);
  console.log(`Break something: curl -X POST ${site.url}/_fake/set -d '{"path":"/api/health","answer":{"health":{"radar":{"status":"down","detail":"NOAA's radar frame list couldn't be read (MRMS)."}}}}'`);
}
