#!/usr/bin/env node
/**
 * Year in review, step 0: can this login read everything the config names, and is anything it can see left out?
 *
 *   node scripts/check.mjs [--config <file>] [--year 2026]
 *
 * Prints one line per source. Exits 1 if a source the config names cannot be read. Read-only; never prints a token.
 */
import { execFileSync } from "node:child_process";
import { azHeaders, azureRepos, getJson, githubRepos, jiraAccess, loadConfig, parseArgs, productConfigs, queryReleases } from "./collect.mjs";

let failed = 0;
const say = (status, what, detail) => { if (status === "FAIL") failed++; console.log(`${status.padEnd(5)} ${what}${detail ? `: ${detail}` : ""}`); };
const attempt = async (what, fn, fix) => {
  try { return await fn(); }
  catch (error) { say("FAIL", what, `${error.message.split("\n")[0].slice(0, 200)}${fix ? `. ${fix}` : ""}`); return null; }
};
const on = (command) => { try { execFileSync(command, { shell: true, stdio: "ignore", windowsHide: true }); return true; } catch { return false; } };

/** Names the login can see that no product claims. A product that sets no list claims everything on that host. */
export const unclaimed = (seen, lists) => (lists.some((l) => !l) ? [] : seen.filter((n) => !lists.flat().includes(n)));

async function main() {
  const config = loadConfig(parseArgs(process.argv.slice(2))), products = productConfigs(config);
  const using = (source) => products.filter((p) => p[source] && !p[source].unavailable);
  console.log(`${config.team} ${config.year}: ${products.map((p) => p.team).join(", ")}\n`);
  if (Number(process.versions.node.split(".")[0]) < 20) say("FAIL", "Node", `version 20 or later is needed, this is ${process.versions.node}`);
  if (!on("git --version")) say("FAIL", "git", "not installed or not on PATH");

  const azure = using("azureDevOps");
  if (azure.length) {
    const headers = await attempt("Azure DevOps sign-in", async () => azHeaders(), "Install the Azure CLI and run: az login");
    const seen = headers && await attempt("Azure DevOps repositories", () => azureRepos(azure[0], headers));
    if (seen) {
      const groups = [...new Set(seen.map((r) => r.group))];
      for (const p of azure) for (const name of p.azureDevOps.projects || []) {
        const n = seen.filter((r) => r.group === name).length;
        say(n ? "OK" : "FAIL", `${p.team}, Azure DevOps project ${name}`, n ? `${n} repositories` : "not visible to this login, or it has no repositories");
      }
      for (const p of azure) for (const name of p.azureDevOps.releaseProjects || []) {
        const ok = await attempt(`${p.team}, release pipelines in ${name}`, () => getJson(`https://vsrm.dev.azure.com/${encodeURIComponent(p.azureDevOps.organization)}/${encodeURIComponent(name)}/_apis/release/deployments?$top=1&api-version=7.1`, { headers }, 1));
        if (ok) say(ok.body.value.length ? "OK" : "EMPTY", `${p.team}, release pipelines in ${name}`, ok.body.value.length ? "" : "readable, but no deployments recorded");
      }
      const extra = unclaimed(groups, azure.map((p) => p.azureDevOps.projects));
      if (extra.length) say("ASK", "Azure DevOps projects in no product", extra.join(", "));
    }
  }

  const github = using("github");
  if (github.length) {
    const seen = await attempt("GitHub", () => githubRepos(github[0]), "Install the GitHub CLI and run: gh auth login");
    if (seen) {
      const names = seen.map((r) => r.name);
      for (const p of github) {
        const wanted = p.github.repos, missing = (wanted || []).filter((n) => !names.includes(n)), skip = new Set(p.excludeRepos || []);
        if (missing.length) say("FAIL", `${p.team}, GitHub`, `not visible to this login: ${missing.join(", ")}`);
        else say("OK", `${p.team}, GitHub`, wanted ? `${wanted.length} repositories` : `every repository not excluded: ${names.filter((n) => !skip.has(n)).join(", ")}`);
      }
      const extra = unclaimed(names, github.map((p) => p.github.repos)).filter((n) => !(config.excludeRepos || []).includes(n));
      if (extra.length) say("ASK", "GitHub repositories in no product", extra.join(", "));
    }
  }

  const jira = using("jira");
  if (jira.length) {
    const access = jiraAccess();
    if (!access) say("FAIL", "Jira", "set JIRA_BASE_URL, JIRA_EMAIL and JIRA_API_TOKEN");
    else {
      const seen = await attempt("Jira", async () => {
        const found = [];
        for (let startAt = 0; ;) {
          const { body } = await getJson(`${access.base}/rest/api/3/project/search?maxResults=50&startAt=${startAt}`, { headers: access.headers });
          found.push(...body.values);
          if (body.isLast || !body.values.length) return found;
          startAt += body.values.length;
        }
      });
      if (seen) {
        const named = new Map(seen.map((p) => [p.key, p.name]));
        for (const p of jira) for (const key of p.jira.projects || []) say(named.has(key) ? "OK" : "FAIL", `${p.team}, Jira ${key}`, named.get(key) || "not visible to this login");
        const extra = unclaimed([...named.keys()], jira.map((p) => p.jira.projects || []));
        if (extra.length) say("ASK", "Jira projects in no product", extra.map((k) => `${k} (${named.get(k)})`).join(", "));
      }
    }
  }

  for (const p of using("releases")) if (p.releases.releasesSql) {
    const rows = await attempt(`${p.team}, releases`, () => queryReleases(p.releases, p.releases.releasesSql, p.year, 0));
    if (rows) say(rows.length ? "OK" : "EMPTY", `${p.team}, releases`, `${rows.length} in January ${p.year}`);
  }
  for (const p of products) for (const s of ["azureDevOps", "github", "jira", "releases"]) if (p[s]?.unavailable) say("SKIP", `${p.team}, ${s}`, p[s].unavailable);

  console.log(failed ? `\n${failed} source${failed === 1 ? "" : "s"} cannot be read. The report still builds and marks them not available.` : "\nEverything the config names can be read.");
  if (failed) process.exitCode = 1;
}

if (process.argv[1]?.endsWith("check.mjs")) main().catch((error) => { console.error(error.message); process.exitCode = 1; });
