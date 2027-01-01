// The status page: one static HTML file, its CSS inline, no third-party script, font or tracker. Readable without
// script (the state as of its deploy, times in UTC); with it, the reader's local times, how long ago the checker ran
// (stale past 30 minutes, said plainly), and the live state read from the data branch's status.json.

import { createHash } from "node:crypto";
import { GROUPS, PAGE_URL, TIMING } from "./config.mjs";
import { overall } from "./state.mjs";
import { duration, shortDay, STATUS_WORDS, utc, when } from "./words.mjs";

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const sha256 = (s) => createHash("sha256").update(s, "utf8").digest("base64");

const HEADLINE = { ok: "Everything is working", degraded: "Something isn't working fully", down: "Something is down" };

const MARK = `<svg class="mark" viewBox="0 0 1024 1024" width="28" height="28" aria-hidden="true"><rect width="1024" height="1024" rx="230" fill="currentColor"/><g transform="translate(-173.45 27.481) scale(8.874667)" class="mark-f"><path d="M35 85 L35 55 Q35 25 65 25 H125 L105 45 H65 Q55 45 55 55 V65 H95 L75 85 Z"/><circle cx="115" cy="75" r="10"/></g></svg>`;
const ICON = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024"><rect width="1024" height="1024" rx="230" fill="#0a66b0"/><g transform="translate(-173.45 27.481) scale(8.874667)" fill="#fff"><path d="M35 85 L35 55 Q35 25 65 25 H125 L105 45 H65 Q55 45 55 55 V65 H95 L75 85 Z"/><circle cx="115" cy="75" r="10"/></g></svg>')}`;

const STYLE = `
:root{color-scheme:light dark;--bg:#f2f4f7;--surface:#fff;--ink:#191c20;--muted:#4b525a;--line:#d8dce2;--accent:#0a66b0;
--ok:#177a45;--ok-bg:#ddf2e5;--ok-bar:#2f9e63;--warn:#9a5b00;--warn-bg:#fcebcb;--warn-bar:#e0a030;--down:#c0262d;--down-bg:#fce1df;--down-bar:#d2434a;--none-bar:#dfe3e8}
@media (prefers-color-scheme:dark){:root{--bg:#0d0f12;--surface:#16181c;--ink:#e4e6ea;--muted:#a9afb8;--line:#3a3f46;--accent:#9cd0fa;
--ok:#63d297;--ok-bg:#163525;--ok-bar:#3fae74;--warn:#f2b544;--warn-bg:#3d2c0d;--warn-bar:#d99a2b;--down:#ff8c85;--down-bg:#47191b;--down-bar:#e0575d;--none-bar:#2c3035}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;-webkit-text-size-adjust:100%}
a{color:var(--accent)}
.wrap{max-width:760px;margin:0 auto;padding:0 16px}
.top{display:flex;align-items:center;gap:10px;padding:20px 0 12px}
.brand{display:flex;align-items:center;gap:10px;color:var(--ink);text-decoration:none;font-weight:650;font-size:18px}
.mark{color:var(--ink)}.mark-f{fill:var(--bg)}
.top .label{color:var(--muted);font-size:18px}
.card{background:var(--surface);border:1px solid var(--line);border-radius:14px;padding:16px;margin:0 0 16px}
.summary{display:flex;gap:14px;align-items:flex-start}
.dot{flex:none;width:14px;height:14px;border-radius:50%;margin-top:6px;background:var(--ok)}
.s-degraded .dot{background:var(--warn)}.s-down .dot{background:var(--down)}
h1{font-size:21px;line-height:1.25;margin:0 0 4px}
h2{font-size:13px;letter-spacing:.06em;text-transform:uppercase;color:var(--muted);margin:24px 0 8px;font-weight:650}
.meta{margin:0;color:var(--muted)}
.stale{margin:10px 0 0;padding:10px 12px;border-radius:10px;background:var(--down-bg);color:var(--down);font-weight:600}
.rows{list-style:none;margin:0;padding:0}
.row{padding:12px 0;border-top:1px solid var(--line)}.row:first-child{border-top:0;padding-top:0}.row:last-child{padding-bottom:0}
.head{display:flex;justify-content:space-between;align-items:baseline;gap:12px}
.name{font-weight:600}
.pill{flex:none;font-size:13px;font-weight:650;padding:2px 9px;border-radius:999px;color:var(--ok);background:var(--ok-bg)}
.pill.degraded{color:var(--warn);background:var(--warn-bg)}.pill.down{color:var(--down);background:var(--down-bg)}
.detail{margin:2px 0 8px;color:var(--muted);overflow-wrap:anywhere}
.bars{display:flex;gap:2px;height:26px}
.bars i{flex:1 1 0;min-width:0;border-radius:2px;background:var(--none-bar)}
.bars i.ok{background:var(--ok-bar)}.bars i.degraded{background:var(--warn-bar)}.bars i.down{background:var(--down-bar)}
.scale{display:flex;justify-content:space-between;font-size:12px;color:var(--muted);margin-top:4px}
.incidents{list-style:none;margin:0;padding:0}
.incidents li{padding:10px 0;border-top:1px solid var(--line)}.incidents li:first-child{border-top:0;padding-top:0}.incidents li:last-child{padding-bottom:0}
.incidents .when{margin:0;font-size:13px;color:var(--muted)}
.incidents p{margin:2px 0 0}
.tag{font-size:12px;font-weight:650;padding:1px 7px;border-radius:999px;margin-left:6px;color:var(--down);background:var(--down-bg)}
.tag.degraded{color:var(--warn);background:var(--warn-bg)}
.empty{margin:0;color:var(--muted)}
footer{color:var(--muted);font-size:13px;padding:8px 0 40px}
footer p{margin:0 0 8px}
@media (max-width:480px){.bars{gap:1px;height:24px}h1{font-size:19px}}
`;

// Fixed text: the data it needs is in the body's data- attributes, so its hash (in the CSP) never changes with the state.
// The age and the stale notice wait for the live status.json to answer or fail (`tried`): the page is deployed less often than
// the checker runs, so its own time would say "hasn't run" for the moment before the live one arrives (the owner's red flash,
// 2026-12-31). With no live file or no fetch, the deploy's own time at once.
const SCRIPT = `(function(){
var b=document.body,raw=b.getAttribute("data-raw"),staleMs=+b.getAttribute("data-stale-ms"),last=Date.parse(b.getAttribute("data-last-run")),tried=!raw||!window.fetch;
var cls={o:"ok",d:"degraded",D:"down",n:"none"};function esc(s){return String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;")}
var words={ok:"Working",degraded:"Degraded",down:"Down"},head={ok:"Everything is working",degraded:"Something isn't working fully",down:"Something is down"};
function dur(ms){var m=Math.floor(Math.max(0,ms)/60000);if(m<1)return"under a minute";if(m<60)return m+" min";var h=Math.floor(m/60);if(h<24)return m%60?h+" h "+m%60+" min":h+" h";var d=Math.floor(h/24);return h%24?d+" d "+h%24+" h":d+" d"}
function utc(t){var d=new Date(t);return("0"+d.getUTCHours()).slice(-2)+":"+("0"+d.getUTCMinutes()).slice(-2)+" UTC"}
function local(t){try{return new Date(t).toLocaleTimeString([],{hour:"numeric",minute:"2-digit",timeZoneName:"short"})}catch(e){return""}}
function times(){var ts=document.querySelectorAll("time[data-local]");for(var i=0;i<ts.length;i++){var t=Date.parse(ts[i].getAttribute("datetime")),l=local(t);var s=ts[i].nextElementSibling;if(s&&s.className==="local"&&l)s.textContent=" ("+l+" your time)"}}
function tick(){if(!tried)return;var age=Date.now()-last,a=document.getElementById("ago"),s=document.getElementById("stale");if(a)a.textContent=" · "+dur(age)+" ago";
if(s){if(age>staleMs){s.hidden=false;s.textContent="The checker hasn\\u2019t run since "+utc(last)+" ("+dur(age)+" ago), so this page may be out of date. GitHub may have paused its schedule."}else s.hidden=true}}
function apply(j){if(!j||!j.lastRun||Date.parse(j.lastRun)<=last)return;last=Date.parse(j.lastRun);
var t=document.getElementById("checked");if(t){t.setAttribute("datetime",j.lastRun);t.textContent=utc(last)}
var sum=document.getElementById("summary");if(sum&&words[j.overall]){sum.className="card summary s-"+j.overall;document.getElementById("headline").textContent=head[j.overall]}
for(var id in j.components){var c=j.components[id],row=document.querySelector('[data-id="'+id.replace(/"/g,"")+'"]');if(!row||!words[c.status])continue;
var p=row.querySelector(".pill");p.className="pill "+c.status;p.textContent=words[c.status];
row.querySelector(".detail").textContent=c.detail+(c.since&&c.status!=="ok"?" Since "+utc(Date.parse(c.since))+".":"")+(c.stale?" (Not checked in the last run.)":"");
var bs=row.querySelectorAll(".bars i"),bl=j.bars&&j.bars[id];if(bl&&bs.length===bl.length)for(var k=0;k<bl.length;k++)if(cls[bl[k]])bs[k].className=cls[bl[k]];
var u=row.querySelector(".up");if(u&&j.uptime&&j.uptime[id])u.textContent=j.uptime[id]}
var box=document.getElementById("incidents");if(box&&j.incidents){var h="";for(var n=0;n<j.incidents.length;n++){var i=j.incidents[n];h+='<li><p class="when">'+esc(i.when)+(i.ongoing?'<span class="tag '+(i.worst==="down"?"down":"degraded")+'">Ongoing</span>':"")+"</p><p>"+esc(i.text)+"</p></li>"}
box.innerHTML=h?'<ol class="incidents">'+h+"</ol>":'<p class="empty">No incidents in the last ${TIMING.days} days.</p>'}
times()}
function refresh(){if(!raw||!window.fetch)return;fetch(raw,{cache:"no-store"}).then(function(r){return r.ok?r.json():null}).then(function(j){apply(j)}).catch(function(){}).then(function(){tried=true;tick()})}
times();tick();refresh();setInterval(tick,30000);setInterval(refresh,120000);
})();`;

const RANK = { none: -1, ok: 0, degraded: 1, down: 2 };

/** A component's days for the bars: today's at least as bad as the state now (a span begun this round has no time credited yet). */
export function barDays(roll, current) {
  return (roll?.days ?? []).map((d, i, all) => (i === all.length - 1 && current && RANK[current] > RANK[d.status] ? { ...d, status: current } : d));
}

/** The days as letters for the live page (status.json): o ok, d degraded, D down, n no data. */
export const barLetters = (roll, current) => barDays(roll, current).map((d) => ({ ok: "o", degraded: "d", down: "D" })[d.status] ?? "n").join("");

/** "99.95% up", or "no data yet". */
export const uptimeWords = (roll) => (roll?.uptime === null || roll?.uptime === undefined ? "no data yet" : `${(Math.floor(roll.uptime * 10000) / 100).toFixed(2)}% up`);

function bars(roll, label, current) {
  const days = barDays(roll, current);
  const title = (d) => {
    const parts = [];
    if (d.down) parts.push(`${duration(d.down * 1000)} down`);
    if (d.degraded) parts.push(`${duration(d.degraded * 1000)} degraded`);
    if (!parts.length) parts.push(d.ok ? "working" : "no data");
    return `${shortDay(Date.parse(`${d.day}T00:00:00Z`))}: ${parts.join(", ")}`;
  };
  const up = uptimeWords(roll);
  const bad = days.filter((d) => d.status === "down").length;
  const aria = `${label}, the last ${days.length} days: ${up}${bad ? `, ${bad} ${bad === 1 ? "day" : "days"} with time down` : ""}.`;
  return `<div class="bars" role="img" aria-label="${esc(aria)}">${days.map((d) => `<i class="${d.status}" title="${esc(title(d))}"></i>`).join("")}</div>
<div class="scale" aria-hidden="true"><span>${days.length} days ago</span><span class="up">${esc(up)}</span><span>Today</span></div>`;
}

function row(id, c, roll) {
  const since = c.since && c.status !== "ok" ? ` Since ${utc(Date.parse(c.since))}.` : "";
  const stale = c.stale ? " (Not checked in the last run.)" : "";
  return `<li class="row" data-id="${esc(id)}">
<div class="head"><span class="name">${esc(c.name)}</span><span class="pill ${c.status}">${STATUS_WORDS[c.status]}</span></div>
<p class="detail">${esc(c.detail + since + stale)}</p>
${bars(roll, c.name, c.stale ? null : c.status)}
</li>`;
}

/** An incident in words, from the log. */
export function incidentWords(i, now) {
  const start = Date.parse(i.start);
  if (i.component === "checker") {
    // A gap: the checker itself was quiet (src/run.mjs `round`).
    const end = Date.parse(i.end ?? new Date(now).toISOString());
    const sameDay = new Date(start).toISOString().slice(0, 10) === new Date(end).toISOString().slice(0, 10);
    const span = sameDay ? `${shortDay(start)}, ${utc(start).replace(" UTC", "")}–${utc(end)}` : `${when(start)} – ${when(end)}`;
    return { when: span, text: `The checker was quiet for ${duration(end - start)}: nothing was checked.`, ongoing: false };
  }
  const word = i.worst === "down" ? "down" : "degraded";
  if (!i.end) return { when: `Since ${when(start)}`, text: `${i.name} has been ${word} for ${duration(now - start)}: ${i.lastDetail ?? i.detail}`, ongoing: true };
  const end = Date.parse(i.end);
  const sameDay = new Date(start).toISOString().slice(0, 10) === new Date(end).toISOString().slice(0, 10);
  const span = sameDay ? `${shortDay(start)}, ${utc(start).replace(" UTC", "")}–${utc(end)}` : `${when(start)} – ${when(end)}`;
  return { when: span, text: `${i.name} was ${word} for ${duration(end - start)}: ${i.detail}`, ongoing: false };
}

/**
 * The page. `rolls` is history.rollup's answer for every component; `incidents` the recent incidents, newest first;
 * `rawUrl` the data branch's status.json (the live state).
 */
export function renderPage({ state, rolls, incidents, now, rawUrl, repoUrl, pageUrl = PAGE_URL }) {
  const worst = overall(state);
  const lastRun = state.lastRun ?? new Date(now).toISOString();
  const groups = GROUPS.map((g) => {
    const items = Object.entries(state.components).filter(([, c]) => c.group === g.id);
    if (!items.length) return "";
    return `<h2>${esc(g.name)}</h2>
<section class="card"><ul class="rows">
${items.map(([id, c]) => row(id, c, rolls[id])).join("\n")}
</ul></section>`;
  }).join("\n");
  const incidentList = incidents.length
    ? `<ol class="incidents">${incidents
        .map((i) => {
          const w = incidentWords(i, now);
          return `<li><p class="when">${esc(w.when)}${w.ongoing ? `<span class="tag ${i.worst === "down" ? "down" : "degraded"}">Ongoing</span>` : ""}</p><p>${esc(w.text)}</p></li>`;
        })
        .join("")}</ol>`
    : `<p class="empty">No incidents in the last ${TIMING.days} days.</p>`;
  const csp = `default-src 'none'; style-src 'sha256-${sha256(STYLE)}'; script-src 'sha256-${sha256(SCRIPT)}'; connect-src https://raw.githubusercontent.com; img-src data:; base-uri 'none'; form-action 'none'`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="referrer" content="no-referrer">
<meta name="color-scheme" content="light dark">
<title>FlightCloud status</title>
<meta name="description" content="Whether flightcloud.com and the data it shows are working, checked every 5 minutes from outside the site.">
<link rel="icon" href="${ICON}">
<link rel="canonical" href="${esc(pageUrl)}">
<style>${STYLE}</style>
</head>
<body data-last-run="${esc(lastRun)}" data-stale-ms="${TIMING.staleMs}" data-raw="${esc(rawUrl ?? "")}">
<div class="wrap">
<header class="top"><a class="brand" href="https://flightcloud.com">${MARK}FlightCloud</a><span class="label">Status</span></header>
<main>
<section id="summary" class="card summary s-${worst}">
<span class="dot" aria-hidden="true"></span>
<div>
<h1 id="headline">${HEADLINE[worst]}</h1>
<p class="meta">Last checked <time id="checked" data-local datetime="${esc(lastRun)}">${utc(Date.parse(lastRun))}</time><span class="local"></span><span id="ago"></span></p>
<p class="meta">Checked every 5 minutes from GitHub, independent of the website.</p>
<p id="stale" class="stale" hidden></p>
</div>
</section>
${groups}
<h2>Incidents</h2>
<section class="card" id="incidents">${incidentList}</section>
</main>
<footer>
<p>FlightCloud's checker runs on GitHub Actions every 5 minutes, outside flightcloud.com and its hosting, so this page still answers when the site doesn't. It reads the site's pages, its public data routes and its health report; a failure twice in a row is down. Times are UTC; GitHub's schedule can run a few minutes late.</p>
<p>This page sets no cookies. Besides itself, it loads only its live status file, from GitHub, which also hosts it. ${repoUrl ? `<a href="${esc(repoUrl)}">How it works</a> · ` : ""}${rawUrl ? `<a href="${esc(rawUrl)}">status.json</a> · ` : ""}<a href="https://flightcloud.com">flightcloud.com</a></p>
</footer>
</div>
<script>${SCRIPT}</script>
</body>
</html>
`;
}

export const PAGE_STYLE = STYLE;
export const PAGE_SCRIPT = SCRIPT;
