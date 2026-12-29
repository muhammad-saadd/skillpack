#!/usr/bin/env node
/**
 * Year in review, step 2: turn the collected JSON into one self-contained HTML page. Reads files only, so a page can
 * be rebuilt without touching production, Jira or a code host.
 *
 *   node scripts/render.mjs --dir .local/year-in-review/<team>-<year>
 *
 * Optional story.json beside the data holds the written parts:
 *   { "headline": "", "intro": "", "quarters": ["", "", "", ""], "findings": { "releases": "", "code": "", "speed": "", "work": "", "people": "" }, "thanks": [] }
 *
 * With "products" in the config, the folder holds one subfolder per product, each with its own story.json, and the page
 * opens on a dashboard that combines them.
 */
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const num = (v) => Number(v).toLocaleString("en-US");
const sum = (xs) => xs.reduce((a, b) => a + (b || 0), 0);
const plural = (n, one, many = `${one}s`) => `${num(n)} ${n === 1 ? one : many}`;
const day = (iso) => `${Number(iso.slice(8, 10))} ${LONG[Number(iso.slice(5, 7)) - 1]}`;
export const duration = (h) => (h == null ? "no data" : h < 1 ? `${Math.round(h * 60)} min` : h < 48 ? `${+h.toFixed(1)} hours` : `${+(h / 24).toFixed(1)} days`);
const middle = (xs) => { const s = [...xs].sort((a, b) => a - b), m = s.length >> 1; return s.length ? (s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2) : null; };

/** Pure: every figure the page states about releases, from the raw release list. */
export function releaseFacts({ releases, deployments = [], primary, hotfixVersion }) {
  const list = releases.filter((r) => !primary || r.product === primary).sort((a, b) => a.date.localeCompare(b.date));
  const patch = new RegExp(hotfixVersion || "$^");
  const months = MONTHS.map((_, m) => {
    const mine = list.filter((r) => Number(r.date.slice(5, 7)) - 1 === m);
    return { total: mine.length, unstable: mine.filter((r) => r.unstable).length, stable: mine.filter((r) => !r.unstable).length, patches: mine.filter((r) => patch.test(r.version)).length, list: mine };
  });
  const gaps = list.slice(1).map((r, i) => (Date.parse(r.date) - Date.parse(list[i].date)) / 864e5);
  let run = [], best = [];
  for (const r of list) { run = r.unstable ? [] : [...run, r]; if (run.length > best.length) best = run; }
  const products = [...new Set(deployments.map((d) => d.product))].sort((a, b) => (b === primary) - (a === primary));
  return {
    months, total: list.length, unstable: list.filter((r) => r.unstable).length, stable: list.filter((r) => !r.unstable).length, patches: list.filter((r) => patch.test(r.version)).length,
    medianGap: middle(gaps), longestGap: gaps.length ? Math.max(...gaps) : null, streak: best, streakIsCurrent: best.length > 0 && best.at(-1) === list.at(-1),
    biggest: [...list].sort((a, b) => b.clients - a.clients)[0],
    rollbacks: sum(deployments.filter((d) => !primary || d.product === primary).map((d) => d.rollbacks)),
    others: [...new Set(releases.map((r) => r.product))].filter((p) => p !== primary).map((p) => ({ product: p, total: releases.filter((r) => r.product === p).length })),
    deployments: products.map((p) => ({ name: p, values: MONTHS.map((_, m) => sum(deployments.filter((d) => d.product === p && d.month === m).map((d) => d.deployments))) })),
  };
}

function scale(max) {
  if (!(max > 0)) return { top: 1, ticks: [0, 1] };
  const raw = max / 3, unit = 10 ** Math.floor(Math.log10(raw));
  const step = Math.max([1, 2, 2.5, 5, 10].find((s) => s * unit >= raw && (max < 3 || Number.isInteger(s * unit))) * unit, 0.1), n = Math.ceil(max / step);
  return { top: step * n, ticks: Array.from({ length: n + 1 }, (_, i) => +(i * step).toFixed(2)) };
}
const table = (caption, head, rows) => `<details><summary>Show the numbers</summary><div class="scroll"><table><caption>${esc(caption)}</caption><thead><tr>${head.map((h) => `<th scope="col">${esc(h)}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c, i) => (i ? `<td>${esc(c)}</td>` : `<th scope="row">${esc(c)}</th>`)).join("")}</tr>`).join("")}</tbody></table></div></details>`;
const legend = (series) => (series.length < 2 ? "" : `<ul class="legend">${series.map((s) => `<li><i style="background:var(--${s.color})"></i>${esc(s.name)}</li>`).join("")}</ul>`);
const figure = (title, sub, body) => `<figure><figcaption><h3>${esc(title)}</h3>${sub ? `<p>${esc(sub)}</p>` : ""}</figcaption>${body}</figure>`;

function chart({ title, sub, series, last, line = false, format = num }) {
  const totals = MONTHS.map((_, m) => (line ? Math.max(...series.map((s) => s.values[m] ?? 0)) : sum(series.map((s) => s.values[m]))));
  const { top, ticks } = scale(Math.max(...totals)), peak = totals.indexOf(Math.max(...totals));
  const grid = ticks.map((t) => `<span class="tick" style="bottom:${(t / top) * 100}%"><b>${esc(num(t))}</b></span>`).join("");
  const lines = line ? `<svg viewBox="0 0 1200 100" preserveAspectRatio="none" aria-hidden="true">${series.map((s) => `<polyline style="stroke:var(--${s.color})" points="${s.values.slice(0, last + 1).map((v, m) => (v == null ? "" : `${m * 100 + 50},${100 - (v / top) * 100}`)).join(" ")}"/>`).join("")}</svg>` : "";
  const cols = MONTHS.map((name, m) => {
    if (m > last) return `<div class="col"><span class="m">${name}</span></div>`;
    const shown = [...(series.length > 1 && !line ? [["Total", totals[m]]] : []), ...series.map((s) => [s.name, s.values[m]])].map(([k, v]) => `${k}: ${v == null ? "no data" : format(v)}`);
    const marks = line ? series.map((s) => (s.values[m] == null ? "" : `<i class="dot" style="bottom:${(s.values[m] / top) * 100}%;background:var(--${s.color})"></i>`)).join("")
      : `<span class="bar" style="height:${(totals[m] / top) * 100}%">${m === peak ? `<b>${esc(format(totals[m]))}</b>` : ""}${[...series].reverse().map((s) => (s.values[m] ? `<i style="flex:${s.values[m]};background:var(--${s.color})"></i>` : "")).join("")}</span>`;
    return `<div class="col" tabindex="0" role="img" aria-label="${esc(`${LONG[m]}. ${shown.join(", ")}`)}" data-tip="${esc([LONG[m], ...shown].join("\n"))}">${marks}<span class="m">${name}</span></div>`;
  }).join("");
  return figure(title, sub, `${legend(series)}<div class="plot">${grid}${lines}<div class="cols">${cols}</div></div>${table(title, ["Month", ...series.map((s) => s.name)], MONTHS.slice(0, last + 1).map((n, m) => [n, ...series.map((s) => (s.values[m] == null ? "no data" : format(s.values[m])))]))}`);
}

const ranked = (title, sub, rows, unit) => figure(title, sub, `<ol class="rank">${rows.map((r) => `<li><span>${esc(r.name)}${r.note ? ` <small>${esc(r.note)}</small>` : ""}</span><b>${num(r.value)}</b><i style="width:${(r.value / rows[0].value) * 100}%"></i></li>`).join("")}</ol><p class="unit">${esc(unit)}</p>`);
const stats = (items) => `<dl class="stats">${items.map(([value, label]) => `<div><dt>${esc(label)}</dt><dd>${esc(value)}</dd></div>`).join("")}</dl>`;

const has = (s) => s && !s.unavailable && Object.keys(s).length > 0;

/** One stacked bar per quarter. The bar carries its total; numbers go inside segments only when there are several. */
function quarterChart({ title, series, last, partial }) {
  const of = (values, q) => sum(values.slice(q * 3, q * 3 + 3)), quarters = [0, 1, 2, 3].filter((q) => q * 3 <= last);
  const totals = quarters.map((q) => sum(series.map((x) => of(x.values, q)))), { top, ticks } = scale(Math.max(...totals));
  const cols = quarters.map((q) => {
    const span = `${LONG[q * 3]} to ${LONG[q * 3 + 2]}${partial && q === quarters.at(-1) ? ", so far" : ""}`;
    const lines = [...(series.length > 1 ? series.map((x) => `${x.name}: ${num(of(x.values, q))}`) : []), ...[0, 1, 2].map((i) => q * 3 + i).filter((m) => m <= last).map((m) => `${LONG[m]}: ${num(sum(series.map((x) => x.values[m])))}`)];
    return `<div class="col" tabindex="0" role="img" aria-label="${esc(`${span}. Total: ${num(totals[q])}, ${lines.join(", ")}`)}" data-tip="${esc([span, `Total: ${num(totals[q])}`, ...lines].join("\n"))}"><span class="bar" style="height:${(totals[q] / top) * 100}%"><b>${num(totals[q])}</b>${[...series].reverse().map((x) => (of(x.values, q) ? `<i style="flex:${of(x.values, q)};background:var(--${x.color})">${series.length > 1 && of(x.values, q) < totals[q] && of(x.values, q) / top > 0.08 ? num(of(x.values, q)) : ""}</i>` : "")).join("")}</span><span class="m">${MONTHS[q * 3]}–${MONTHS[q * 3 + 2]}</span></div>`;
  }).join("");
  return figure(title, "", `${legend(series)}<div class="plot">${ticks.map((t) => `<span class="tick" style="bottom:${(t / top) * 100}%"><b>${esc(num(t))}</b></span>`).join("")}<div class="cols">${cols}</div></div>`);
}

function productView({ meta, code = {}, pipelines = {}, releases = {}, jira = {}, story = {} }) {
  if (has(releases) && !releases.releases.length) releases = { ...releases, unavailable: `no releases are recorded for ${meta.year}.` };
  const stamp = [code, pipelines, releases, jira].map((s) => s?.collectedAt).filter(Boolean).sort()[0] || new Date().toISOString();
  const partial = Number(stamp.slice(0, 4)) === meta.year, last = partial ? Number(stamp.slice(5, 7)) - 1 : 11;
  const peakOf = (xs) => LONG[xs.indexOf(Math.max(...xs))];
  const f = has(releases) ? releaseFacts(releases) : null, product = releases.primary ? `${releases.primary} ` : "";
  const c = has(code) ? { commits: code.months.map((m) => m.commits), prs: code.months.map((m) => m.prs), people: code.months.map((m) => m.contributors), hours: code.medianHoursToMerge } : null;
  const work = has(jira) ? jira.kinds.map((k, i) => ({ name: k, color: `s${(i % 5) + 1}`, values: jira.months.map((m) => m[k] || 0) })) : null;
  const finding = (key, fallback) => `<h2>${esc(story.findings?.[key] || fallback)}</h2>`;
  const gaps = [];
  const missing = (heading, why) => { gaps.push([heading, why || "This section was not collected."]); return ""; };

  const headline = story.headline || (f ? `${num(f.total)} ${product}releases, ${Math.round((f.stable / f.total) * 100)}% of them stable` : c ? `${num(sum(c.commits))} commits to ${meta.team} in ${meta.year}` : work ? `${num(sum(work.flatMap((s) => s.values)))} ${meta.team} tickets closed` : `No ${meta.team} data could be collected yet`);
  const heroStats = [
    ...(f ? [[num(f.total), `${product}releases`], [num(f.unstable), "marked unstable"], [num(sum(f.deployments.flatMap((d) => d.values))), "client deployments"]] : []),
    ...(c ? [[num(sum(c.commits)), "commits"], [num(sum(c.prs)), "pull requests merged"], [num(code.contributors), "contributors"]] : []),
    ...(work ? [[num(sum(work.flatMap((s) => s.values))), "tickets closed"]] : []),
  ];
  const unitChart = f && figure(`Every ${product}release, by month`, "One block is one release. A cross marks a release later flagged unstable.", `${legend([{ name: "Stable", color: "s1" }, { name: "Unstable ×", color: "s2" }])}<div class="units">${f.months.map((m, i) => `<div class="col">${[...m.list].sort((a, b) => a.unstable - b.unstable).reverse().map((r) => `<i class="${r.unstable ? "bad" : "ok"}" tabindex="0" role="img" aria-label="${esc(`${r.version}, ${day(r.date)}, ${r.unstable ? "unstable" : "stable"}`)}" data-tip="${esc(`${r.version}\n${day(r.date)}\n${r.unstable ? "Unstable" : "Stable"}\n${plural(r.clients, "client")} deployed`)}">${r.unstable ? "×" : ""}</i>`).join("")}<b>${i <= last ? m.total : ""}</b><span class="m">${MONTHS[i]}</span></div>`).join("")}</div>${table(`${product}releases by month`, ["Month", "Releases", "Stable", "Unstable", "Patches"], [...f.months.slice(0, last + 1).map((m, i) => [MONTHS[i], m.total, m.stable, m.unstable, m.patches]), ["Year", f.total, f.stable, f.unstable, f.patches]])}`);

  const quarter = (q) => {
    if (story.quarters?.[q]) return story.quarters[q];
    const span = [0, 1, 2].map((i) => q * 3 + i), pick = (xs) => sum(span.map((m) => xs[m]));
    return [f && `${plural(pick(f.months.map((m) => m.total)), "release")}, ${pick(f.months.map((m) => m.unstable))} unstable.`, c && `${plural(pick(c.commits), "commit")} and ${plural(pick(c.prs), "merged pull request")}.`, work && `${plural(sum(work.map((s) => pick(s.values))), "ticket")} closed.`].filter(Boolean).join(" ");
  };
  const people = code.people || [];
  const highlights = [
    c && ["Busiest month for code", peakOf(c.commits), `${num(Math.max(...c.commits))} commits`],
    f?.biggest && ["Widest release", `${product}${f.biggest.version}`, `reached ${plural(f.biggest.clients, "client")}, uploaded ${day(f.biggest.date)}`],
    f && f.streak.length > 1 && ["Longest stable run", plural(f.streak.length, "release"), `${f.streak[0].version} to ${f.streak.at(-1).version}${f.streakIsCurrent ? ", still going" : ""}`],
    c && code.repos[0] && ["Most active repository", code.repos[0].name, `${num(sum(code.repos[0].commits))} commits`],
    c && ["First-time contributors", num(sum(code.months.map((m) => m.newcomers))), "first commit in these repositories was this year"],
    work && ["Most tickets closed", peakOf(MONTHS.map((_, m) => sum(work.map((s) => s.values[m])))), plural(Math.max(...MONTHS.map((_, m) => sum(work.map((s) => s.values[m])))), "ticket")],
  ].filter(Boolean);

  const releaseSection = !f ? missing("Releases", releases.unavailable) : `<section>${finding("releases", `Releases went out every ${f.medianGap} days on a typical gap`)}
${stats([[`${f.medianGap} days`, "median time between releases"], [`${f.longestGap} days`, "longest gap"], [num(f.patches), "patch releases"], [num(f.rollbacks), "rollbacks recorded"], [num(f.streak.length), "longest stable run, in releases"]])}
<div class="pair">${chart({ title: "Patch releases by month", sub: releases.hotfixLabel ? `A patch is ${releases.hotfixLabel}.` : "", last, series: [{ name: "Patch releases", color: "s1", values: f.months.map((m) => m.patches) }] })}
${f.deployments.length ? chart({ title: "Client deployments by month", sub: "One release sent to one client is one deployment.", last, series: f.deployments.map((d, i) => ({ ...d, color: `s${(i % 5) + 1}` })) }) : ""}</div></section>`;
  const codeSection = !c ? missing("Code", code.unavailable) : `<section>${finding("code", `${peakOf(c.commits)} was the busiest month for code`)}
<div class="pair">${chart({ title: "Commits by month", last, series: [{ name: "Commits", color: "s1", values: c.commits }] })}${chart({ title: "Pull requests merged by month", last, series: [{ name: "Pull requests", color: "s1", values: c.prs }] })}
${chart({ title: "Active contributors by month", sub: "People who committed or had a pull request merged that month.", last, line: true, series: [{ name: "Contributors", color: "s1", values: c.people }] })}
${ranked("Most active repositories", `Top ${Math.min(8, code.repos.length)} of ${code.repos.length} active, from ${code.scanned.azure + code.scanned.github} scanned.`, code.repos.slice(0, 8).map((r) => ({ name: r.name, note: r.host, value: sum(r.commits) })).filter((r) => r.value), "Commits")}</div>
<div class="scroll"><table class="open"><caption>Totals by project</caption><thead><tr><th scope="col">Project</th><th scope="col">Commits</th><th scope="col">Pull requests</th><th scope="col">Contributors</th></tr></thead><tbody>${code.groups.map((g) => `<tr><th scope="row">${esc(g.name)}</th><td>${num(sum(g.commits))}</td><td>${num(sum(g.prs))}</td><td>${num(g.people)}</td></tr>`).join("")}</tbody></table></div><p class="unit">A person who works in two projects is counted in each row, so contributors do not add up to the total.</p></section>`;
  const top = (title, sub, value, unit) => ranked(title, sub, people.map((p) => ({ name: p.name, value: value(p) })).filter((p) => p.value).sort((a, b) => b.value - a.value).slice(0, 10), unit);
  const leader = (key, m) => { const most = Math.max(...people.map((p) => p[key][m])); return most ? `${people.filter((p) => p[key][m] === most).map((p) => p.name).join(", ")} (${num(most)})` : "none"; };
  const newcomers = people.filter((p) => p.isNew).map((p) => p.name);
  const peopleSection = !people.length ? "" : `<section>${finding("people", "The people behind the work")}
<div class="pair">${top("Most commits", "Top 10. Merge commits are left out.", (p) => sum(p.commits), "Commits")}${top("Most pull requests raised", "Top 10, counting pull requests that were merged.", (p) => sum(p.prs), "Pull requests")}
${top("Most pull requests reviewed", "Top 10. Commented or voted on someone else's merged pull request.", (p) => p.reviews, "Pull requests")}${top("Most repositories contributed to", "Top 10. Repositories with a commit or merged pull request.", (p) => p.repos, "Repositories")}</div>
<div class="scroll"><table class="open names"><caption>Top contributor each month</caption><thead><tr><th scope="col">Month</th><th scope="col">Most commits</th><th scope="col">Most pull requests raised</th></tr></thead><tbody>${LONG.slice(0, last + 1).map((name, m) => `<tr><th scope="row">${name}</th><td>${esc(leader("commits", m))}</td><td>${esc(leader("prs", m))}</td></tr>`).join("")}</tbody></table></div>
${newcomers.length ? `<h3 class="new">New to these repositories in ${meta.year}</h3><p>${esc(newcomers.join(", "))}</p>` : ""}</section>`;
  const intact = has(pipelines) ? pipelines.months.map((m, i) => ({ ...m, i })).filter((m) => m.started && m.succeeded != null) : [];
  const lostRuns = has(pipelines) ? LONG.filter((_, m) => m < last && !pipelines.months[m].kept) : [];
  const deployed = !has(pipelines) ? "" : figure("Deployments by those runs", "Only for months whose run history is still complete.", intact.length ? `<div class="scroll"><table><thead><tr><th scope="col">Month</th><th scope="col">Succeeded</th><th scope="col">Failed</th></tr></thead><tbody>${intact.map((m) => `<tr><th scope="row">${LONG[m.i]}</th><td>${num(m.succeeded)}</td><td>${num(m.failed)}</td></tr>`).join("")}</tbody></table></div>` : `<p class="gap">No month has a complete history.</p>`);
  const unit = c && Math.max(...code.months.flatMap((m) => [m.medianHoursToMerge ?? 0, m.medianHoursToReview ?? 0])) < 2 ? { name: "minutes", perHour: 60 } : { name: "hours", perHour: 1 };
  const waits = (key) => code.months.map((m) => (m[key] == null ? null : m[key] * unit.perHour));
  const speedSection = !c && !has(pipelines) ? missing("Delivery speed", pipelines.unavailable) : `<section>${finding("speed", c ? `Half of pull requests merged within ${duration(c.hours)}` : "Pipeline deployments")}
${c ? stats([[duration(code.medianHoursToMerge), "median time from opening to merge"], [duration(code.medianHoursToReview), "median time to first review"], [num(sum(code.months.map((m) => m.withoutReview))), "merged with no recorded review"]]) : ""}
<div class="pair">${c ? chart({ title: "Pull request waiting time by month", sub: `Median ${unit.name}.`, last, line: true, format: (v) => duration(v == null ? v : v / unit.perHour), series: [{ name: "Opened to merged", color: "s1", values: waits("medianHoursToMerge") }, { name: "Opened to first review", color: "s2", values: waits("medianHoursToReview") }] }) : ""}
${has(pipelines) && sum(pipelines.months.map((m) => m.started)) ? chart({ title: "Azure release pipeline runs by month", sub: "Runs started, worked out from run numbers because older runs are deleted. Mostly test and staging." + (lostRuns.length ? ` No run from ${lostRuns.join(" or ")} survives, so those are counted in the next month shown.` : ""), last, series: [{ name: "Runs started", color: "s1", values: pipelines.months.map((m) => m.started) }] }) + deployed : `<p class="gap">Pipeline deployments not available: ${esc(pipelines.unavailable || "no release pipeline ran.")}</p>`}</div></section>`;
  const workSection = !work ? missing("Work delivered", jira.unavailable) : `<section>${finding("work", `${num(sum(work.flatMap((s) => s.values)))} tickets closed`)}
<div class="pair">${chart({ title: "Tickets closed by month", last, series: work })}${jira.epics.length ? ranked("Biggest epics", `By tickets closed in ${meta.year}.`, jira.epics.slice(0, 8).map((e) => ({ name: e.name, note: `${e.key}, ${e.done ? "finished" : "still open"}`, value: e.tickets })), "Tickets closed") : ""}</div></section>`;

  const anything = f || c || work || has(pipelines);
  const notes = !anything ? [] : [
    partial && `${LONG[last]} is incomplete. The data stops on ${day(stamp)}, so its bars will grow until the year ends.`,
    c && `Code: ${plural(code.scanned.azure, "Azure DevOps repository", "Azure DevOps repositories")} and ${plural(code.scanned.github, "GitHub repository", "GitHub repositories")}. Counts cover the main working branches, leave out merge commits and bots, and count work found in two places once.`,
    c && "One person using several email addresses is counted once where the name, email or login matches. A few people may still be counted twice.",
    c && sum(code.months.map((m) => m.reviewUnknown)) && `Reviews could not be read for ${plural(sum(code.months.map((m) => m.reviewUnknown)), "pull request")}.`,
    f && `Releases: the release database, dated by upload. "Unstable" is the flag stored there; teams set it after the fact, so recent releases could still change.`,
    f && "Rollbacks: deployments recorded as moving a client to a lower version. A rollback done outside the release system would not show.",
    f && f.others.length && `Other products are not in the ${product}release counts: ${f.others.map((o) => `${o.product} had ${plural(o.total, "release")}`).join(", ")}.`,
    has(pipelines) && sum(pipelines.months.map((m) => m.started)) && `Pipelines: classic release pipelines only. ${num(sum(pipelines.months.map((m) => m.kept)))} of about ${num(sum(pipelines.months.map((m) => m.started)))} runs still exist, because old ones are deleted automatically. Deployment counts by month are shown only where at least 90% of runs remain. A month with no surviving run is counted in the next one.`,
    work && `Tickets: ${meta.team} Jira tickets with a resolution date in ${meta.year}. ${num(jira.excluded)} closed as duplicate, won't do or similar are left out, and epics are counted separately.`,
    ...(code.gaps || []), ...(meta.notes || []),
    `Collected ${day(stamp)} ${stamp.slice(0, 4)}.`,
  ].filter(Boolean);

  const quarterSeries = [
    f && { title: `${product}releases`, series: [{ name: "Stable", color: "s1", values: f.months.map((m) => m.stable) }, { name: "Unstable", color: "s2", values: f.months.map((m) => m.unstable) }] },
    c && { title: "Commits", series: [{ name: "Commits", color: "s1", values: c.commits }] },
    c && { title: "Pull requests merged", series: [{ name: "Pull requests", color: "s1", values: c.prs }] },
    !c && work && { title: "Tickets closed", series: [{ name: "Tickets", color: "s1", values: MONTHS.map((_, m) => sum(work.map((k) => k.values[m]))) }] },
  ].filter(Boolean);
  const quarters = [0, 1, 2, 3].filter((q) => q * 3 <= last), QUARTERS = quarters.map((q) => `${LONG[q * 3]} to ${LONG[q * 3 + 2]}`);
  const quarterSection = !quarterSeries.length ? "" : `<section><h2>The year by quarter</h2><div class="byq">${quarterSeries.map((x) => quarterChart({ ...x, last, partial })).join("")}</div>${table("Totals by quarter", ["Quarter", ...quarterSeries.flatMap((x) => (x.series.length > 1 ? [x.title, ...x.series.map((y) => y.name)] : [x.title]))], quarters.map((q) => [QUARTERS[q], ...quarterSeries.flatMap((x) => { const n = x.series.map((y) => sum(y.values.slice(q * 3, q * 3 + 3))); return (n.length > 1 ? [sum(n), ...n] : n).map(num); })]))}
<div class="quarters">${quarters.map((q) => `<div><h3>${QUARTERS[q]}</h3><p>${esc(quarter(q))}</p></div>`).join("")}</div></section>`;
  const body = `${quarterSection}
${highlights.length ? `<section><h2>Highlights</h2><dl class="high">${highlights.map(([k, v, n]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd><dd>${esc(n)}</dd></div>`).join("")}</dl></section>` : ""}
${releaseSection}${codeSection}${peopleSection}${speedSection}${workSection}
${story.thanks?.length ? `<section><h2>Thank you</h2><p>${esc(story.thanks.join(", "))}</p></section>` : ""}
${gaps.length ? `<section><h2>Not available</h2><dl class="gaps">${gaps.map(([k, why]) => `<div><dt>${esc(k)}</dt><dd>${esc(why)}</dd></div>`).join("")}</dl></section>` : ""}
${notes.length ? `<section><h2>About this data</h2><ul class="notes">${notes.map((n) => `<li>${esc(n)}</li>`).join("")}</ul></section>` : ""}`;
  return {
    description: `${meta.team} ${meta.year} year in review: ${heroStats.map(([v, l]) => `${v} ${l}`).join(", ")}.`, stamp, last, partial,
    html: `<header><div class="wrap"><p class="who">${esc(meta.team)}, ${meta.year}</p><h1>${esc(headline)}</h1>${story.intro ? `<p class="intro">${esc(story.intro)}</p>` : ""}${stats(heroStats)}${unitChart || ""}</div></header>
<main class="wrap">${body}</main>`,
    totals: {
      releases: f && f.months.map((m) => m.total), unstable: f && f.months.map((m) => m.unstable), deployments: f && MONTHS.map((_, m) => sum(f.deployments.map((d) => d.values[m]))),
      commits: c && c.commits, prs: c && c.prs, contributors: c && code.contributors, tickets: work && MONTHS.map((_, m) => sum(work.map((k) => k.values[m]))),
    },
  };
}

/** The landing view: every product side by side, then month by month. Colours belong to a product, in config order. */
function dashboard({ meta, code, story = {}, products, views }) {
  const last = Math.max(...views.map((v) => v.last)), partial = views.some((v) => v.partial), stamp = views.map((v) => v.stamp).sort()[0];
  const rows = products.map((p, i) => ({ name: p.name, slug: p.slug, color: `s${i + 1}`, ...views[i].totals }));
  const total = (key) => sum(rows.map((x) => sum(x[key] || []))), any = (key) => rows.some((x) => x[key]);
  const combined = has(code) ? { commits: code.months.map((m) => m.commits), prs: code.months.map((m) => m.prs), people: code.months.map((m) => m.contributors) } : null;
  // ponytail: five validated hues, so products after the fifth share one "Other products" segment only if they have data.
  const series = (key) => {
    const withData = rows.filter((x) => x[key]), own = withData.filter((x) => Number(x.color.slice(1)) <= 5), rest = withData.filter((x) => !own.includes(x));
    return [...own.map((x) => ({ name: x.name, color: x.color, values: x[key] })), ...(rest.length ? [{ name: rest.length === 1 ? rest[0].name : "Other products", color: "soft", values: MONTHS.map((_, m) => sum(rest.map((x) => x[key][m]))) }] : [])];
  };
  const byProduct = (key, title, sub) => (any(key) ? chart({ title, sub, last, series: series(key) }) : "");
  const columns = [["releases", "Releases"], ["unstable", "Unstable"], ["deployments", "Client deployments"], ["commits", "Commits"], ["prs", "Pull requests merged"], ["contributors", "Contributors"], ["tickets", "Tickets closed"]];
  const value = (x, key) => (x[key] == null ? null : Array.isArray(x[key]) ? sum(x[key]) : x[key]);
  const whole = { releases: total("releases"), unstable: total("unstable"), deployments: total("deployments"), commits: combined && sum(combined.commits), prs: combined && sum(combined.prs), contributors: combined && code.contributors, tickets: total("tickets") };
  const headStats = [["releases", "releases"], ["unstable", "marked unstable"], ["deployments", "client deployments"], ["commits", "commits"], ["prs", "pull requests merged"], ["contributors", "contributors"], ["tickets", "tickets closed"]].filter(([k]) => any(k)).map(([k, l]) => [num(whole[k]), l]);
  const names = (key) => { const have = rows.filter((x) => x[key]).map((x) => x.name); return have.length === rows.length ? "" : `${have.join(have.length > 2 ? ", " : " and ")} only.`; };
  const shared = combined && total("commits") + total("prs") !== whole.commits + whole.prs;
  const notes = [
    partial && `${LONG[last]} is incomplete. The data stops on ${day(stamp)}, so its bars will grow until the year ends.`,
    "A dash means the source could not be read or does not exist. It does not mean zero. Each product's page gives the reason.",
    combined && `Combined contributors count a person once, even if they worked on several products, so the column adds up to more than its total.${shared ? " Work in a repository that two products share is counted once in the combined total and once in each product." : ""}`,
    ...(meta.notes || []), `Collected ${day(stamp)} ${stamp.slice(0, 4)}.`,
  ].filter(Boolean);
  const html = `<header><div class="wrap"><p class="who">${esc(meta.team)}, ${meta.year}</p><h1>${esc(story.headline || `${meta.team} in ${meta.year}`)}</h1>${story.intro ? `<p class="intro">${esc(story.intro)}</p>` : ""}${stats(headStats)}</div></header>
<main class="wrap"><section><h2>Every product at a glance</h2><div class="scroll"><table class="open glance"><thead><tr><th scope="col">Product</th>${columns.map(([, l]) => `<th scope="col">${esc(l)}</th>`).join("")}</tr></thead><tbody>${rows.map((x) => `<tr><th scope="row"><a href="#${esc(x.slug)}">${esc(x.name)}</a></th>${columns.map(([k]) => `<td>${value(x, k) == null ? '<span aria-label="not available">–</span>' : num(value(x, k))}</td>`).join("")}</tr>`).join("")}</tbody><tfoot><tr><th scope="row">Combined</th>${columns.map(([k]) => `<td>${any(k) ? num(whole[k]) : "–"}</td>`).join("")}</tr></tfoot></table></div></section>
${any("releases") ? `<section><h2>${esc(story.findings?.releases || "Releases across products")}</h2><div class="pair">${byProduct("releases", "Releases by month", names("releases"))}${byProduct("unstable", "Releases later flagged unstable", names("releases"))}${byProduct("deployments", "Client deployments by month", "One release sent to one client is one deployment.")}</div></section>` : ""}
${combined ? `<section><h2>${esc(story.findings?.code || "Code across products")}</h2><div class="pair">${byProduct("commits", "Commits by month", names("commits"))}${byProduct("prs", "Pull requests merged by month", names("prs"))}${chart({ title: "Active contributors by month", sub: "Each person counted once across products.", last, line: true, series: [{ name: "Contributors", color: "s1", values: combined.people }] })}</div></section>` : ""}
${any("tickets") ? `<section><h2>${esc(story.findings?.work || "Tickets closed across products")}</h2><div class="pair">${byProduct("tickets", "Tickets closed by month", names("tickets"))}${ranked("Tickets closed by product", "", rows.filter((x) => value(x, "tickets")).map((x) => ({ name: x.name, value: value(x, "tickets") })).sort((a, b) => b.value - a.value), "Tickets")}</div></section>` : ""}
<section><h2>About this data</h2><ul class="notes">${notes.map((n) => `<li>${esc(n)}</li>`).join("")}</ul></section></main>`;
  return { html, description: `${meta.team} ${meta.year} year in review across ${products.map((p) => p.name).join(", ")}: ${headStats.map(([v, l]) => `${v} ${l}`).join(", ")}.` };
}

const TIP = `{const tip=document.getElementById("tip");const show=e=>{const t=e.target.closest?.("[data-tip]");if(!t){tip.hidden=true;return}tip.textContent=t.dataset.tip;tip.hidden=false;const r=t.getBoundingClientRect(),w=tip.offsetWidth,h=tip.offsetHeight;tip.style.left=Math.max(8,Math.min(innerWidth-w-8,r.left+r.width/2-w/2))+"px";tip.style.top=(r.top-h-8<8?r.bottom+8:r.top-h-8)+"px"};for(const n of ["pointerover","focusin","click"])document.addEventListener(n,show);const hide=()=>{tip.hidden=true};document.addEventListener("focusout",hide);document.addEventListener("scroll",hide,{passive:true});document.addEventListener("keydown",e=>{if(e.key==="Escape")hide()})}`;
// Without script every view stays visible, one after the other.
const VIEWS = `{const views=[...document.querySelectorAll(".view")],links=[...document.querySelectorAll(".nav a")];const go=(id,focus)=>{if(!views.some(v=>v.id===id))id=views[0].id;for(const v of views)v.hidden=v.id!==id;for(const a of links)a.hash==="#"+id?a.setAttribute("aria-current","page"):a.removeAttribute("aria-current");if(focus){scrollTo(0,0);const h=document.querySelector("#"+id+" h1");h.tabIndex=-1;h.focus({preventScroll:true})}};document.addEventListener("click",e=>{const a=e.target.closest?.('a[href^="#"]');if(!a)return;e.preventDefault();try{history.pushState(null,"",a.hash)}catch{}go(a.hash.slice(1),true)});addEventListener("popstate",()=>go(location.hash.slice(1),true));go(location.hash.slice(1))}`;

const page = (title, description, body, script) => `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title>
<meta name="claude:search" content="${esc(description.slice(0, 590))}">
<meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Figtree:wght@400;600;800&display=swap">
<style>${CSS}</style></head><body>
${body}<div id="tip" role="status" hidden></div>
<script>${script}</script>
</body></html>
`;

export function render({ products, ...data }) {
  const title = data.meta.title || `${data.meta.team} ${data.meta.year}`;
  if (!products) { const view = productView(data); return page(title, view.description, view.html, TIP); }
  const views = products.map((p) => productView(p.data)), home = dashboard({ ...data, products, views });
  const links = [{ slug: "overview", name: "All products" }, ...products];
  return page(title, home.description, `<nav class="nav" aria-label="Products"><div class="wrap">${links.map((l) => `<a href="#${esc(l.slug)}">${esc(l.name)}</a>`).join("")}</div></nav>
${[home, ...views].map((v, i) => `<div class="view" id="${esc(links[i].slug)}">${v.html}</div>`).join("\n")}`, TIP + VIEWS);
}

const CSS = `
:root{color-scheme:light dark;--bg:light-dark(#fff,#0e1116);--field:light-dark(#e9f1fc,#151d29);--ink:light-dark(#14181f,#f1f3f6);--soft:light-dark(#525a66,#a7afbb);--rule:light-dark(#dfe3e8,#2c333d);--s1:light-dark(#257de0,#338ced);--s2:light-dark(#f47230,#e76624);--s3:light-dark(#00b894,#00a888);--s4:light-dark(#f2a600,#d28e05);--s5:light-dark(#ee7fac,#e24d8b)}
:root[data-theme=light]{color-scheme:light}:root[data-theme=dark]{color-scheme:dark}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:400 17px/1.5 Figtree,system-ui,sans-serif}
.wrap{max-width:1120px;margin:0 auto;padding:0 20px}h1,h2,h3,p,dl,dd,figure,ol,ul{margin:0}
header{background:var(--field);padding:36px 0 32px}.who{color:var(--soft)}h1{font-weight:800;font-size:clamp(32px,5.2vw,56px);line-height:1.06;letter-spacing:-.02em;margin:6px 0 12px;max-width:20ch;text-wrap:balance}
.intro{max-width:62ch;font-size:19px}section{padding:52px 0 0}main{padding-bottom:64px}h2{font-weight:800;font-size:clamp(24px,3vw,34px);line-height:1.15;letter-spacing:-.01em;margin-bottom:20px;max-width:28ch;text-wrap:balance}h3{font-weight:600;font-size:18px;line-height:1.3}
.stats{display:flex;flex-wrap:wrap;gap:18px 36px;margin:22px 0 28px}.stats div{display:flex;flex-direction:column-reverse;justify-content:flex-end}.stats dt{color:var(--soft);font-size:15px;max-width:22ch}.stats dd{font-weight:800;font-size:28px;line-height:1.15}
figcaption p,.unit{color:var(--soft);font-size:15px}figure{min-width:0}.pair{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,420px),1fr));gap:40px 48px;margin-bottom:28px}
.legend{list-style:none;display:flex;flex-wrap:wrap;gap:4px 18px;padding:0;margin:8px 0 0;font-size:15px}.legend i{display:inline-block;width:12px;height:12px;border-radius:3px;margin-right:7px}
.units{display:grid;grid-template-columns:repeat(12,1fr);gap:4px;align-items:end;margin-top:16px}.units .col{display:flex;flex-direction:column;align-items:center;gap:2px;min-width:0}.units i{display:grid;place-items:center;width:100%;max-width:56px;height:19px;border-radius:4px;font:800 15px/1 Figtree,sans-serif;color:#14181f}.units .ok{background:var(--s1)}.units .bad{background:var(--s2)}.units b{margin-top:6px;font-size:16px;line-height:1.2;min-height:19px}
.m{color:var(--soft);font-size:13px}.plot{position:relative;height:220px;margin:26px 0 30px 44px}.tick{position:absolute;left:0;right:0;border-top:1px solid var(--rule)}.tick b{position:absolute;right:100%;top:-10px;padding-right:8px;font-weight:400;font-size:13px;color:var(--soft);white-space:nowrap}
.cols{position:absolute;inset:0;display:grid;grid-template-columns:repeat(12,1fr)}.cols .col{position:relative;display:flex;align-items:end;justify-content:center}.cols .col:hover{background:color-mix(in srgb,var(--ink) 6%,transparent)}.cols .m{position:absolute;top:100%;padding-top:6px}
.bar{position:relative;width:min(24px,72%);display:flex;flex-direction:column;gap:2px}.bar i{min-height:1px}.bar b+i,.bar i:first-child{border-radius:4px 4px 0 0}.bar b{position:absolute;bottom:100%;left:50%;translate:-50%;font-weight:600;font-size:14px}
.plot svg{position:absolute;inset:0;width:100%;height:100%;overflow:visible}.plot polyline{fill:none;stroke-width:2;vector-effect:non-scaling-stroke;stroke-linejoin:round}.dot{position:absolute;width:10px;height:10px;border-radius:50%;translate:0 50%;border:2px solid var(--bg);box-sizing:content-box}
.rank{list-style:none;padding:0;margin-top:16px;display:grid;gap:12px}.rank li{display:grid;grid-template-columns:1fr auto;gap:3px 12px;font-size:16px;overflow-wrap:anywhere}.rank small{color:var(--soft);font-size:14px}.rank i{grid-column:1/-1;height:8px;border-radius:0 4px 4px 0;background:var(--s1)}.rank+.unit{margin-top:10px}
.quarters,.high{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,240px),1fr));gap:24px 32px}.quarters p{margin-top:6px}.high dt{color:var(--soft);font-size:15px}.high dd{font-size:16px;overflow-wrap:anywhere}.high dt+dd{font-weight:800;font-size:23px;line-height:1.25}
details{margin-top:12px;font-size:15px}summary{cursor:pointer;color:var(--soft);padding:4px 0}.scroll{overflow-x:auto}table{border-collapse:collapse;width:100%;font-size:15px;font-variant-numeric:tabular-nums}caption{text-align:left;font-weight:600;padding:8px 0}.open caption{font-size:18px}th,td{padding:7px 14px 7px 0;border-bottom:1px solid var(--rule);text-align:right}th:first-child,.names :is(th,td){text-align:left}h3.new{margin-top:36px}th{font-weight:600}.notes{padding-left:20px;max-width:75ch}.notes li+li{margin-top:8px}.gap{color:var(--soft)}
#tip{position:fixed;z-index:9;background:var(--ink);color:var(--bg);padding:8px 12px;border-radius:6px;font-size:14px;line-height:1.4;white-space:pre-line;pointer-events:none;max-width:260px}#tip[hidden]{display:none}
:focus-visible{outline:2px solid var(--ink);outline-offset:2px}
.byq{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,280px),1fr));gap:32px 40px;align-items:end}.byq .cols{grid-template-columns:repeat(4,1fr)}.byq .bar{width:min(44px,72%)}.byq .bar i{display:grid;place-items:center;font:600 14px/1 Figtree,sans-serif;color:#14181f}.byq .cols .col:nth-child(n) .m{display:block;white-space:nowrap}.byq+details{margin:0 0 32px}
.view{scroll-margin-top:70px}.nav{position:sticky;top:0;z-index:5;background:var(--bg);border-bottom:1px solid var(--rule)}.nav .wrap{display:flex;gap:4px 24px;overflow-x:auto}.nav a{padding:13px 0 11px;color:var(--soft);text-decoration:none;white-space:nowrap;border-bottom:3px solid transparent}.nav a:hover{color:var(--ink)}.nav a[aria-current]{color:var(--ink);font-weight:600;border-color:var(--s1)}.view[hidden]{display:none}h1:focus{outline:none}
.glance{font-size:17px;min-width:820px}.glance a{color:inherit;text-underline-offset:3px}.glance tfoot :is(th,td){border-bottom:0;font-weight:800}.gaps{display:grid;gap:16px;max-width:75ch}.gaps dt{font-weight:600}.gaps dd{color:var(--soft)}
@media (max-width:480px){.cols .col:nth-child(even) .m{display:none}}
@media print{details,#tip,.nav{display:none}.view[hidden]{display:block}*{print-color-adjust:exact}}
`;

function main() {
  const i = process.argv.indexOf("--dir");
  if (i < 0 || !process.argv[i + 1]) throw new Error("Pass --dir <folder written by collect.mjs>.");
  const root = path.resolve(process.argv[i + 1]);
  const load = (dir) => Object.fromEntries(["meta", "code", "pipelines", "releases", "jira", "story"].map((name) => [name, path.join(dir, `${name}.json`)]).filter(([, file]) => fs.existsSync(file)).map(([name, file]) => [name, JSON.parse(fs.readFileSync(file, "utf8"))]));
  const data = load(root);
  if (!data.meta) throw new Error(`No meta.json in ${root}. Run collect.mjs first.`);
  const out = path.join(root, "index.html");
  fs.writeFileSync(out, render({ ...data, products: data.meta.products?.map((p) => ({ ...p, data: load(path.join(root, p.slug)) })) }));
  console.log(out);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) { try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; } }
