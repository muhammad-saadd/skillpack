#!/usr/bin/env node
/**
 * Year in review, step 1: collect one year of engineering data and save it as JSON, one file per section.
 * Sections: code (GitHub + Azure DevOps), pipelines, releases (production database), jira. A section whose source
 * is not configured or fails is saved as { unavailable: "<why>" }, so the report still builds and says so.
 *
 *   node scripts/collect.mjs [--config <file>] [--year 2026] [--only code,jira] [--out <dir>]
 *
 * Without --config it reads config.json next to SKILL.md. Needs Node 20 or later, git, and no packages.
 *
 * Read-only against every source. Tokens come from `az`, `gh` and the environment and are never written or printed.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile, execFileSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const DEFAULT_CONFIG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "config.json");
/** Where work usually lands besides the default branch; the ones a repository lacks are ignored. */
const SHARED_BRANCHES = ["develop", "development", "main", "master"];
const BOT = /\[bot\]|dependabot|renovate|github-actions|build service|project collection|azure ?pipelines/i;
const AZDO_RESOURCE = "499b84ac-1321-427f-aa17-267ca6975798";

export function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 2) {
    if (!/^--[a-z]+$/.test(argv[i]) || argv[i + 1] === undefined) throw new Error(`Bad argument: ${argv[i]}`);
    out[argv[i].slice(2)] = argv[i + 1];
  }
  return out;
}

export function loadConfig(args) {
  const file = args.config ? path.resolve(args.config) : DEFAULT_CONFIG;
  if (!fs.existsSync(file)) throw new Error(`No config at ${file}. Copy the example in SKILL.md, or pass --config <file>.`);
  const config = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!config.team) throw new Error(`${file}: "team" is required.`);
  config.year = Number(args.year || config.year);
  if (!Number.isInteger(config.year)) throw new Error(`${file}: "year" is required.`);
  config.slug = slugOf(config.team);
  config.out = path.resolve(args.out || path.join(".local", "year-in-review", `${config.slug}-${config.year}`));
  return config;
}

const slugOf = (name) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-");
const SOURCES = ["azureDevOps", "github", "jira", "releases"];
/**
 * One full config per product. Settings at the top level are shared, but a product only reads the sources it names
 * itself, so leaving one out never falls back to another product's repositories or tickets.
 */
export function productConfigs(config) {
  if (!config.products) return [config];
  const list = config.products.map((p) => {
    if (!p.name) throw new Error('Every entry in "products" needs a "name".');
    const own = { ...config, notes: [], products: undefined, ...p, team: p.team || p.name, slug: slugOf(p.name) };
    for (const s of SOURCES) own[s] = p[s] && { ...config[s], ...p[s] };
    if (own.releases) own.releases.primary ||= p.name;
    own.out = path.join(config.out, own.slug);
    return own;
  });
  if (new Set(list.map((p) => p.slug)).size !== list.length) throw new Error("Two products have the same name.");
  return list;
}

export const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** Groups identities that share an email, a login or a full name, so one person with two addresses counts once. */
export function identityResolver(aliases = {}, ignoreWords = []) {
  const alias = new Map(Object.entries(aliases).map(([k, v]) => [k.toLowerCase(), v.toLowerCase()]));
  const canonical = new Set(alias.values());
  const ignored = new Set(ignoreWords.map((w) => w.toLowerCase()));
  // "AinaKhan-1", "aina.khan" and "Aina Khan" are the same two words. One word ("admin", "Ali") is too weak to merge on.
  const nameKey = (text) => {
    const words = text.replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2").toLowerCase().split(/[^\p{L}]+/u).filter((w) => w && !ignored.has(w));
    return words.length > 1 ? [`n:${words.sort().join(" ")}`] : [];
  };
  const parent = new Map();
  const find = (k) => { while (parent.get(k) !== k) k = parent.get(k); return k; };
  const keysOf = ({ name = "", email = "", login = "" }) => {
    const keys = [], mail = email.toLowerCase();
    const noreply = /^(?:\d+\+)?([^@]+)@users\.noreply\.github\.com$/.exec(mail);
    const user = noreply?.[1] || login.toLowerCase();
    if (mail && !noreply) keys.push(`e:${mail}`);
    if (user) keys.push(`l:${user}`);
    for (const v of [mail, mail.split("@")[0], user, name.toLowerCase()]) if (alias.has(v)) keys.push(`a:${alias.get(v)}`);
    // An alias may point at an email, login or name that also appears on its own.
    for (const v of [mail, user, name.toLowerCase()]) if (v && canonical.has(v)) keys.push(`a:${v}`);
    keys.push(...nameKey(name), ...nameKey(login || user), ...(noreply ? [] : nameKey(mail.split("@")[0])));
    return keys.length ? keys : [`x:${name.toLowerCase()}`];
  };
  return {
    add(who) {
      const keys = keysOf(who);
      for (const k of keys) if (!parent.has(k)) parent.set(k, k);
      for (const k of keys.slice(1)) parent.set(find(k), find(keys[0]));
    },
    id: (who) => find(keysOf(who)[0]),
  };
}

const run = (cmd, args, opts = {}) => new Promise((resolve, reject) => execFile(cmd, args, { maxBuffer: 1 << 30, windowsHide: true, ...opts },
  (error, stdout) => (error ? reject(new Error(`${cmd} ${args[0]} failed: ${String(error.stderr || error.message).split("\n").slice(-3).join(" ").slice(0, 300)}`)) : resolve(stdout))));

async function pool(items, size, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => { while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); } }));
  return out;
}

export async function getJson(url, init = {}, tries = 4) {
  for (let attempt = 1; ; attempt++) {
    let failure;
    try {
      const res = await fetch(url, { ...init, signal: AbortSignal.timeout(60_000) });
      const text = await res.text();
      if (res.ok && !text.startsWith("<")) return { body: JSON.parse(text), headers: res.headers };
      failure = new Error(`HTTP ${res.status} from ${new URL(url).pathname}`);
      if (res.status < 500 && res.status !== 429) throw Object.assign(failure, { fatal: true });
    } catch (error) { failure = error; }
    if (failure.fatal || attempt >= tries) throw failure;
    await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
  }
}

const monthOf = (date, year) => { const d = new Date(date); return d.getUTCFullYear() === year ? d.getUTCMonth() : -1; };
const twelve = (fn = () => 0) => Array.from({ length: 12 }, (_, i) => fn(i));
export const azHeaders = () => {
  // One fixed command through the shell: az is a .cmd on Windows, which execFile cannot start directly.
  const token = execFileSync(`az account get-access-token --resource ${AZDO_RESOURCE} --query accessToken -o tsv`, { shell: true, encoding: "utf8", windowsHide: true }).trim();
  return { Authorization: `Bearer ${token}` };
};
const project = (org, name) => `https://dev.azure.com/${encodeURIComponent(org)}/${encodeURIComponent(name)}/_apis`;

export async function azureRepos(config, headers) {
  const { body } = await getJson(`https://dev.azure.com/${encodeURIComponent(config.azureDevOps.organization)}/_apis/git/repositories?api-version=7.1`, { headers });
  return body.value.filter((r) => !r.isDisabled && r.defaultBranch).map((r) => ({
    host: "Azure DevOps", group: r.project.name, name: r.name, url: r.remoteUrl.replace(/\/\/[^@/]+@/, "//"), defaultBranch: r.defaultBranch.replace("refs/heads/", ""), id: r.id,
  }));
}

export async function githubRepos(config) {
  const list = JSON.parse(await run("gh", ["repo", "list", config.github.organization, "--limit", "1000", "--json", "name,url,defaultBranchRef,isFork"]));
  return list.filter((r) => !r.isFork && r.defaultBranchRef?.name).map((r) => ({ host: "GitHub", group: "GitHub", name: r.name, url: `${r.url}.git`, defaultBranch: r.defaultBranchRef.name }));
}

async function readHistory(repo, branches, auth) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yir-"));
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));
  Object.assign(env, { GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: `http.${new URL(repo.url).origin}/.extraheader`, GIT_CONFIG_VALUE_0: `Authorization: ${auth}` });
  try {
    // Commits only, no file contents: a 600 MB repository downloads in seconds.
    await run("git", ["clone", "-q", "--bare", "--filter=tree:0", repo.url, dir], { env });
    const refs = (await run("git", ["-C", dir, "for-each-ref", "--format=%(refname)", ...branches.map((b) => `refs/heads/${b}`)], { env })).split("\n").filter(Boolean);
    const log = await run("git", ["-C", dir, "log", "--no-merges", "--format=%H%x1f%aI%x1f%an%x1f%ae", ...refs, "--"], { env });
    return log.split("\n").filter(Boolean).map((line) => { const [sha, date, name, email] = line.split("\x1f"); return { sha, date, name, email }; });
  } finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); }
}

async function azurePullRequests(config, headers, projects) {
  const { year } = config, all = [];
  for (const name of projects) {
    const base = project(config.azureDevOps.organization, name);
    for (let skip = 0; ; skip += 1000) {
      const { body } = await getJson(`${base}/git/pullrequests?searchCriteria.status=completed&searchCriteria.queryTimeRangeType=closed&searchCriteria.minTime=${year}-01-01T00:00:00Z&searchCriteria.maxTime=${year + 1}-01-01T00:00:00Z&$top=1000&$skip=${skip}&api-version=7.1`, { headers });
      all.push(...body.value.map((p) => ({ group: name, repo: p.repository.name, repoId: p.repository.id, id: p.pullRequestId, opened: p.creationDate, merged: p.closedDate, source: p.sourceRefName.replace("refs/heads/", ""), who: { name: p.createdBy.displayName, email: p.createdBy.uniqueName }, authorId: p.createdBy.id, host: "Azure DevOps" })));
      if (body.value.length < 1000) break;
    }
  }
  const typeOf = (t) => t.properties?.CodeReviewThreadType?.$value;
  const reviewerOf = (t) => (typeOf(t) === "VoteUpdate" && Object.values(t.identities || {})[0]) || t.comments?.[0]?.author;
  await pool(all, 24, async (pr) => {
    try {
      const { body } = await getJson(`${project(config.azureDevOps.organization, pr.group)}/git/repositories/${pr.repoId}/pullRequests/${pr.id}/threads?api-version=7.1`, { headers });
      const human = body.value.filter((t) => {
        const first = t.comments?.[0], type = typeOf(t), by = reviewerOf(t);
        return by && by.id !== pr.authorId && !BOT.test(by.displayName) && !new RegExp(config.botPattern || "$^", "i").test(by.displayName) && (type === "VoteUpdate" || (!type && first.commentType === "text"));
      });
      pr.reviewed = human.map((t) => t.publishedDate).sort()[0];
      pr.reviewers = human.map(reviewerOf).map((by) => ({ name: by.displayName, email: by.uniqueName }));
    } catch { pr.reviewUnknown = true; }
  });
  return all;
}

async function githubPullRequests(config, repos) {
  const query = "query($o:String!,$r:String!,$c:String){repository(owner:$o,name:$r){pullRequests(states:MERGED,first:50,after:$c,orderBy:{field:UPDATED_AT,direction:DESC}){pageInfo{hasNextPage endCursor}nodes{number createdAt mergedAt updatedAt headRefName author{login ... on User{name}}reviews(first:20){nodes{submittedAt author{login ... on User{name}}}}}}}}";
  return (await pool(repos, 4, async (repo) => {
    const out = [];
    for (let cursor = null; ;) {
      const args = ["api", "graphql", "-f", `query=${query}`, "-f", `o=${config.github.organization}`, "-f", `r=${repo.name}`];
      if (cursor) args.push("-f", `c=${cursor}`);
      const page = JSON.parse(await run("gh", args)).data.repository.pullRequests;
      for (const p of page.nodes) if (monthOf(p.mergedAt, config.year) >= 0) {
        const reviews = p.reviews.nodes.filter((r) => r.author && r.author.login !== p.author?.login && !BOT.test(r.author.login));
        out.push({ host: "GitHub", group: "GitHub", repo: repo.name, id: p.number, opened: p.createdAt, merged: p.mergedAt, source: p.headRefName, who: { name: p.author?.name || p.author?.login || "ghost", login: p.author?.login || "ghost" },
          reviewed: reviews.map((r) => r.submittedAt).sort()[0], reviewers: reviews.map(({ author: a }) => ({ name: a.name || a.login, login: a.login })) });
      }
      if (!page.pageInfo.hasNextPage || new Date(page.nodes.at(-1).updatedAt).getUTCFullYear() < config.year) break;
      cursor = page.pageInfo.endCursor;
    }
    return out;
  })).flat();
}

/** A full name beats a login; then the spelling used most. */
const displayName = (names) => [...names].sort(([a, m], [b, n]) => b.includes(" ") - a.includes(" ") || n - m)[0][0];

/** Pure: raw commits and pull requests in, monthly counts out. Names, with each person's counts, leave only when showNames is set. */
export function summarizeCode({ histories, pullRequests, config }) {
  const { year } = config;
  const bot = new RegExp(config.botPattern || "$^", "i");
  const isBot = (w) => [w.name, w.email, w.login].some((v) => v && (BOT.test(v) || bot.test(v)));
  const ids = identityResolver(config.aliases, config.ignoreNameWords);
  const seen = new Set(), commits = [];
  for (const { repo, commits: list } of histories) for (const c of list) {
    if (seen.has(c.sha) || isBot(c)) continue; // the same commit in a mirror counts once
    seen.add(c.sha); ids.add(c); commits.push({ ...c, repo });
  }
  // A repository moved between hosts keeps its pull requests, with the same branch and times, on both.
  const hostOf = new Map(), stamp = (p) => [p.source, p.opened.slice(0, 16), p.merged.slice(0, 16)].join("|");
  const prs = pullRequests.filter((p) => {
    if (isBot(p.who) || monthOf(p.merged, year) < 0) return false;
    if (!hostOf.has(stamp(p))) hostOf.set(stamp(p), p.host);
    return hostOf.get(stamp(p)) === p.host;
  });
  const reviewersOf = (p) => (p.reviewers || []).filter((w) => !isBot(w));
  for (const p of prs) [p.who, ...reviewersOf(p)].forEach(ids.add);
  const months = twelve(() => ({ commits: 0, prs: 0, hotfixPrs: 0, people: new Set(), newcomers: 0, open: [], review: [], unreviewed: 0, reviewUnknown: 0 }));
  const repos = new Map(), groups = new Map(), first = new Map(), people = new Map();
  const person = (who) => {
    const id = ids.id(who), row = people.get(id) || { names: new Map(), commits: twelve(), prs: twelve(), reviews: 0, repos: new Set() };
    row.names.set(who.name, (row.names.get(who.name) || 0) + 1);
    people.set(id, row);
    return row;
  };
  const bump = (map, key, base, field, m, id) => {
    if (!map.has(key)) map.set(key, { ...base, commits: twelve(), prs: twelve(), people: new Set() });
    const row = map.get(key); row[field][m]++; row.people.add(id);
  };
  for (const c of commits) {
    const id = ids.id(c), time = new Date(c.date).getTime();
    if (time < (first.get(id) ?? Infinity)) first.set(id, time);
    const m = monthOf(c.date, year);
    if (m < 0) continue;
    months[m].commits++; months[m].people.add(id);
    const row = person(c); row.commits[m]++; row.repos.add(c.repo.name);
    bump(repos, `${c.repo.host}/${c.repo.group}/${c.repo.name}`, { host: c.repo.host, group: c.repo.group, name: c.repo.name }, "commits", m, id);
    bump(groups, c.repo.group, { name: c.repo.group }, "commits", m, id);
  }
  for (const p of prs) {
    const id = ids.id(p.who), m = monthOf(p.merged, year), row = months[m];
    row.prs++; row.people.add(id);
    const author = person(p.who); author.prs[m]++; author.repos.add(p.repo);
    for (const reviewer of new Map(reviewersOf(p).map((w) => [ids.id(w), w])).values()) if (ids.id(reviewer) !== id) person(reviewer).reviews++;
    if (config.hotfixBranch && new RegExp(config.hotfixBranch, "i").test(p.source)) row.hotfixPrs++;
    row.open.push((new Date(p.merged) - new Date(p.opened)) / 36e5);
    if (p.reviewUnknown) row.reviewUnknown++; else if (p.reviewed && p.reviewed <= p.merged) row.review.push((new Date(p.reviewed) - new Date(p.opened)) / 36e5); else row.unreviewed++;
    bump(repos, `${p.host}/${p.group}/${p.repo}`, { host: p.host, group: p.group, name: p.repo }, "prs", m, id);
    bump(groups, p.group, { name: p.group }, "prs", m, id);
  }
  for (const time of first.values()) { const m = monthOf(time, year); if (m >= 0) months[m].newcomers++; }
  const flat = (map) => [...map.values()].map((r) => ({ ...r, people: r.people.size })).sort((a, b) => sum(b.commits) - sum(a.commits));
  const all = (key) => median(months.flatMap((m) => m[key]));
  return {
    months: months.map((m) => ({ commits: m.commits, prs: m.prs, hotfixPrs: m.hotfixPrs, contributors: m.people.size, newcomers: m.newcomers, medianHoursToMerge: median(m.open), medianHoursToReview: median(m.review), withoutReview: m.unreviewed, reviewUnknown: m.reviewUnknown })),
    contributors: new Set(months.flatMap((m) => [...m.people])).size,
    medianHoursToMerge: all("open"), medianHoursToReview: all("review"),
    repos: flat(repos), groups: flat(groups),
    people: config.showNames ? [...people].map(([id, { names, ...p }]) => ({ name: displayName(names), ...p, repos: p.repos.size, isNew: monthOf(first.get(id) ?? 0, year) >= 0 })).sort((a, b) => a.name.localeCompare(b.name)) : undefined,
  };
}
const sum = (xs) => xs.reduce((a, b) => a + b, 0);

/** Raw commits and pull requests for one team or product. */
async function readCode(config) {
  if (!config.azureDevOps && !config.github) return { unavailable: "No code host is configured." };
  const gaps = [], skip = new Set(config.excludeRepos || []);
  const headers = config.azureDevOps && azHeaders();
  const ghAuth = config.github && `Basic ${Buffer.from(`x-access-token:${execFileSync("gh", ["auth", "token"], { encoding: "utf8" }).trim()}`).toString("base64")}`;
  const only = config.azureDevOps?.projects, onlyGithub = config.github?.repos;
  const visible = config.azureDevOps ? await azureRepos(config, headers) : [], listed = config.github ? await githubRepos(config) : [];
  const azure = visible.filter((r) => (!only || only.includes(r.group)) && !skip.has(r.name));
  const github = listed.filter((r) => (!onlyGithub || onlyGithub.includes(r.name)) && !skip.has(r.name));
  const hidden = [...(only || []).filter((p) => !visible.some((r) => r.group === p)).map((p) => `the Azure DevOps project ${p}`),
    ...(onlyGithub || []).filter((n) => !listed.some((r) => r.name === n)).map((n) => `the GitHub repository ${n}`)];
  const blocked = hidden.length && `The login that collected this data cannot open ${hidden.join(" or ")}.`;
  if (blocked && !azure.length && !github.length) return { unavailable: blocked };
  if (blocked) gaps.push(blocked);
  const repos = [...azure, ...github];
  const [histories, azurePrs, githubPrs] = await Promise.all([
    pool(repos, 6, async (repo) => {
      try { return { repo, commits: await readHistory(repo, config.branches?.[repo.name] || [repo.defaultBranch, ...SHARED_BRANCHES], repo.host === "GitHub" ? ghAuth : headers.Authorization) }; }
      catch (error) { gaps.push(`${repo.name}: commit history could not be read (${error.message.slice(0, 120)})`); return { repo, commits: [] }; }
    }),
    config.azureDevOps ? azurePullRequests(config, headers, [...new Set(azure.map((r) => r.group))]) : [],
    config.github ? githubPullRequests(config, github) : [],
  ]);
  const pullRequests = [...azurePrs, ...githubPrs].filter((p) => !skip.has(p.repo));
  return { histories, pullRequests, gaps };
}

const codeSummary = (raw, config) => (raw.unavailable ? raw : {
  ...summarizeCode({ ...raw, config }), gaps: raw.gaps,
  scanned: { azure: raw.histories.filter((h) => h.repo.host !== "GitHub").length, github: raw.histories.filter((h) => h.repo.host === "GitHub").length },
});

/** Every product read as one, so a person, commit or repository that belongs to two products counts once. */
export function combineCode(raws) {
  const found = raws.filter((r) => !r.unavailable);
  if (!found.length) return { unavailable: "No product's code could be read." };
  const once = (rows, key) => [...new Map(rows.map((r) => [key(r), r])).values()];
  return {
    histories: once(found.flatMap((r) => r.histories), ({ repo: r }) => `${r.host}/${r.group}/${r.name}`),
    pullRequests: once(found.flatMap((r) => r.pullRequests), (p) => `${p.host}/${p.group}/${p.repo}/${p.id}`),
    gaps: [],
  };
}

async function collectPipelines(config) {
  const names = config.azureDevOps?.releaseProjects;
  if (!names?.length) return { unavailable: "No Azure DevOps release projects are configured." };
  const headers = azHeaders(), skip = new RegExp(config.azureDevOps.ignoreStages || "$^", "i");
  const months = twelve(() => ({ succeeded: 0, failed: 0 }));
  for (const name of names) {
    try { await getJson(`https://vsrm.dev.azure.com/${encodeURIComponent(config.azureDevOps.organization)}/${encodeURIComponent(name)}/_apis/release/deployments?$top=1&api-version=7.1`, { headers }, 1); }
    catch (error) { return { unavailable: `The login that collected this data cannot open the release pipelines in ${name} (${error.message.split(" from ")[0]}).` }; }
  }
  await pool(names.flatMap((name) => twelve((m) => ({ name, m }))), 8, async ({ name, m }) => {
    const from = new Date(Date.UTC(config.year, m, 1)), to = new Date(Date.UTC(config.year, m + 1, 1));
    if (from > new Date()) return;
    for (let token = ""; ;) {
      const { body, headers: h } = await getJson(`https://vsrm.dev.azure.com/${encodeURIComponent(config.azureDevOps.organization)}/${encodeURIComponent(name)}/_apis/release/deployments?minStartedTime=${from.toISOString()}&maxStartedTime=${to.toISOString()}&$top=100&queryOrder=ascending${token && `&continuationToken=${token}`}&api-version=7.1`, { headers });
      for (const d of body.value) {
        if (skip.test(d.releaseEnvironment.name)) continue;
        if (d.deploymentStatus === "succeeded" || d.deploymentStatus === "partiallySucceeded") months[m].succeeded++;
        else if (d.deploymentStatus === "failed") months[m].failed++;
      }
      token = h.get("x-ms-continuationtoken");
      if (!token || !body.value.length) break;
    }
  });
  // Retention deletes old runs, but run numbers are sequential in each project, so the gaps show how many are gone.
  const ids = (await pool(names.flatMap((name) => twelve((m) => ({ name, m }))), 8, async ({ name, m }) => {
    const found = [], from = new Date(Date.UTC(config.year, m, 1)), to = new Date(Date.UTC(config.year, m + 1, 1));
    for (let token = ""; from <= new Date();) {
      const { body, headers: h } = await getJson(`https://vsrm.dev.azure.com/${encodeURIComponent(config.azureDevOps.organization)}/${encodeURIComponent(name)}/_apis/release/releases?minCreatedTime=${from.toISOString()}&maxCreatedTime=${to.toISOString()}&$top=100&queryOrder=ascending${token && `&continuationToken=${token}`}&api-version=7.1`, { headers });
      found.push(...body.value.map((r) => ({ id: r.id, m, project: name })));
      token = h.get("x-ms-continuationtoken");
      if (!token || !body.value.length) break;
    }
    return found;
  })).flat();
  return { months: withRetention(months, ids) };
}

/** Pure: adds runs started (from run numbers) and kept; blanks deployment counts for months where most runs were deleted. */
export function withRetention(months, ids) {
  const out = months.map((row) => ({ ...row, started: 0, kept: 0 }));
  for (const project of new Set(ids.map((r) => r.project))) {
    const mine = ids.filter((r) => r.project === project);
    let previous = Math.min(...mine.map((r) => r.id)) - 1;
    out.forEach((row, m) => {
      const found = mine.filter((r) => r.m === m).map((r) => r.id);
      if (!found.length) return;
      row.started += Math.max(...found) - previous;
      row.kept += found.length;
      previous = Math.max(...found);
    });
  }
  return out.map((row) => (row.started && row.kept / row.started < 0.9 ? { ...row, succeeded: null, failed: null } : row));
}

/** The query service is read-only too; this stops a mistyped config before it reaches a production database. */
export function assertReadOnly(sql) {
  const text = sql.replace(/'[^']*'/g, "''");
  if (!/^\s*select\b/i.test(text) || /;|--|\/\*|\b(insert|update|delete|merge|drop|alter|create|truncate|exec|execute|into|grant)\b/i.test(text)) throw new Error("Release queries must be a single SELECT.");
  const tables = text.match(/\b(?:from|join)\s+(?!\()/gi) || [], unlocked = text.match(/\b(?:from|join)\s+[^\s(]+(?:\s+(?:as\s+)?\w+)?\s+with\s*\(\s*nolock\s*\)/gi) || [];
  if (tables.length !== unlocked.length) throw new Error("Release queries need WITH (NOLOCK) on every table.");
}

/** One month of a release query, through the HTTP query service named in the config. */
export async function queryReleases(source, sql, year, month) {
  const url = process.env.VDM_API_URL || source.url, key = process.env.VDM_API_KEY;
  if (!url) throw new Error('No release query service is configured. Set "url" under "releases".');
  if (!key) throw new Error("VDM_API_KEY is not set.");
  const date = (m) => new Date(Date.UTC(year, m, 1)).toISOString().slice(0, 10);
  const query = sql.replaceAll("{{type}}", source.type).replaceAll("{{from}}", date(month)).replaceAll("{{to}}", date(month + 1));
  assertReadOnly(query);
  const { body } = await getJson(url, { method: "POST", redirect: "error", headers: { "X-Api-Key": key, "Content-Type": "application/json" },
    body: JSON.stringify({ query: query.replace(/^\s*select\b/i, "SELECT TOP (50)"), databaseName: source.database, reason: "Year in review report", referenceNumber: "YEAR-IN-REVIEW" }) });
  const rows = body.rows ?? [];
  if (rows.length >= 50) throw new Error(`Month ${month + 1} returned the 50-row limit, so it may be cut short. Narrow the query.`);
  return rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k.toLowerCase(), v])));
}

async function collectReleases(config) {
  const source = config.releases;
  if (source?.unavailable) return { unavailable: source.unavailable };
  if (!source?.database || !source.releasesSql) return { unavailable: "No release database is configured." };
  const ask = (sql, m) => queryReleases(source, sql, config.year, m);
  const months = twelve((m) => m).filter((m) => Date.UTC(config.year, m, 1) <= Date.now());
  const label = (p) => source.products?.[p] || p;
  const releases = (await pool(months, 4, (m) => ask(source.releasesSql, m))).flat().map((r) => ({ product: label(r.product), version: /^\d+(\.\d+)*/.exec(String(r.version))?.[0] || String(r.version), date: String(r.date).slice(0, 10), unstable: Boolean(Number(r.unstable)), clients: Number(r.clients) || 0 }));
  const deployments = source.deploymentsSql ? (await pool(months, 4, async (m) => (await ask(source.deploymentsSql, m)).map((r) => ({ month: m, product: label(r.product), deployments: Number(r.deployments), failed: Number(r.failed) || 0, rollbacks: Number(r.rollbacks) || 0 })))).flat() : [];
  return { primary: source.primary, hotfixVersion: source.hotfixVersion, hotfixLabel: source.hotfixLabel, releases, deployments };
}

/** Site address and login from the environment, or null when either is missing. */
export function jiraAccess() {
  const { JIRA_BASE_URL: base, JIRA_BEARER_TOKEN: bearer, JIRA_EMAIL: email, JIRA_API_TOKEN: token } = process.env;
  const auth = bearer ? `Bearer ${bearer}` : email && token && `Basic ${Buffer.from(`${email}:${token}`).toString("base64")}`;
  return base && auth ? { base: base.replace(/\/$/, ""), headers: { Authorization: auth, "Content-Type": "application/json" } } : null;
}

async function collectJira(config) {
  if (config.jira?.unavailable) return { unavailable: config.jira.unavailable };
  if (!config.jira?.projects?.length) return { unavailable: "No Jira projects are configured." };
  const jira = jiraAccess();
  if (!jira) return { unavailable: "JIRA_BASE_URL and Jira credentials are not set." };
  const kinds = Object.entries(config.jira.kinds).flatMap(([kind, types]) => types.map((t) => [t, kind]));
  const kindOf = new Map(kinds), dropped = new Set(config.jira.excludeResolutions || []);
  const months = twelve(() => ({})), epics = new Map(), unmapped = {};
  let excluded = 0;
  // Sprint boards close tickets on resolutiondate; status-only workflows never set it, so those tickets are not counted.
  const jql = `project in (${config.jira.projects.map((p) => `"${p}"`).join(",")}) AND statusCategory = Done AND resolved >= "${config.year}-01-01" AND resolved < "${config.year + 1}-01-01" ORDER BY key`;
  for (let token; ;) {
    const { body } = await getJson(`${jira.base}/rest/api/3/search/jql`, { method: "POST", headers: jira.headers, body: JSON.stringify({ jql, maxResults: 100, nextPageToken: token, fields: ["issuetype", "resolutiondate", "resolution", "parent"] }) });
    for (const { fields: f } of body.issues) {
      if (dropped.has(f.resolution?.name)) { excluded++; continue; }
      const type = f.issuetype.name, m = Number(f.resolutiondate.slice(5, 7)) - 1;
      if (type === "Epic") continue;
      const kind = kindOf.get(type) || "Other";
      if (!kindOf.has(type)) unmapped[type] = (unmapped[type] || 0) + 1;
      months[m][kind] = (months[m][kind] || 0) + 1;
      if (f.parent?.fields?.issuetype?.name === "Epic") {
        const e = epics.get(f.parent.key) || { key: f.parent.key, name: f.parent.fields.summary, done: f.parent.fields.status.statusCategory?.key === "done", tickets: 0 };
        e.tickets++; epics.set(f.parent.key, e);
      }
    }
    token = body.nextPageToken;
    if (!token) break;
  }
  return { kinds: [...new Set([...Object.keys(config.jira.kinds), ...(Object.keys(unmapped).length ? ["Other"] : [])])], months, excluded, epics: [...epics.values()].sort((a, b) => b.tickets - a.tickets).slice(0, 12) };
}

const SECTIONS = { code: readCode, pipelines: collectPipelines, releases: collectReleases, jira: collectJira };

async function main() {
  const args = parseArgs(process.argv.slice(2)), config = loadConfig(args), products = productConfigs(config);
  const wanted = args.only ? args.only.split(",") : Object.keys(SECTIONS);
  for (const s of wanted) if (!SECTIONS[s]) throw new Error(`Unknown section "${s}". Use: ${Object.keys(SECTIONS).join(", ")}.`);
  const collectedAt = new Date().toISOString();
  const save = (dir, name, value) => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, `${name}.json`), JSON.stringify(value, null, 1)); };
  const meta = (c) => ({ team: c.team, title: c.title, year: c.year, notes: c.notes || [], accent: c.accent });
  save(config.out, "meta", { ...meta(config), products: config.products && products.map(({ name, slug }) => ({ name, slug })) });
  const raws = [];
  // One product at a time: each already reads its own sources in parallel, and the code hosts throttle more than that.
  for (const product of products) {
    save(product.out, "meta", product === config ? { ...meta(config) } : meta(product));
    await Promise.all(wanted.map(async (name) => {
      const started = Date.now();
      let result;
      try { result = await SECTIONS[name](product); } catch (error) { result = { unavailable: error.message }; }
      if (name === "code") { raws.push(result); result = codeSummary(result, product); }
      save(product.out, name, { collectedAt, ...result });
      console.log(`${config.products ? `${product.name} ` : ""}${name}: ${result.unavailable ? `UNAVAILABLE - ${result.unavailable}` : "saved"} (${Math.round((Date.now() - started) / 1000)}s)`);
    }));
  }
  if (config.products && raws.length) save(config.out, "code", { collectedAt, ...codeSummary(combineCode(raws), config) });
  console.log(config.out);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch((error) => { console.error(error.message); process.exitCode = 1; });
