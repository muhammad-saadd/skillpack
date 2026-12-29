---
name: year-in-review
description: Use when asked for a year in review, annual engineering report, yearly wrap-up, or month-by-month totals of commits, pull requests, contributors, releases, stable versus unstable releases, deployments, or tickets closed, for one team or for several products with a combined dashboard.
---

# Year in review

Three scripts, no packages: one checks access, one collects a year of data, one turns it into a self-contained page. With one team, the page is that team's year. With a `products` list, it opens on a dashboard that combines every product, and each product has its own section. The scripts are read-only against every source.

This folder is all you need. To share the skill, copy the folder into `~/.claude/skills/` (every project) or a repository's `.claude/skills/`.

## Run it

Run from any working folder; data goes to `.local/year-in-review/` inside it. `<skill>` is the folder holding this file. The scripts read `<skill>/config.json` unless you pass `--config <file>`. If the skill was installed as a plugin, keep the config elsewhere and pass `--config`, because an update replaces the plugin folder. A config names internal projects and people, so never commit it to a public repository.

```bash
node <skill>/scripts/check.mjs                       # what can this login read, and what is left out?
node <skill>/scripts/collect.mjs                     # add --year 2027 for another year
node <skill>/scripts/render.mjs --dir .local/year-in-review/<team>-<year>
```

1. **Config.** Use `config.json` next to this file, or the one the user names. If there is none, create it from the example below with the user. For a new year, change `year` and remove `notes` that describe the old year.
2. **Check access.** Run `check.mjs` and act on every line that is not OK:
   - `FAIL`: this login cannot read a source the config names. Fix the sign-in or access, or tell the user that section will be missing.
   - `ASK`: the login can see repositories or projects that no product claims, so they would be left out of the report. Show the list and ask which product each one belongs to. Do not guess from the name. Shared services can go under one product or several.
   - `SKIP`: a gap the config already explains. Ask whether a source exists now.
   - `EMPTY`: readable, but nothing there. Check the name or query.
3. **Collect.** A large organization can take a long time, so run it in the background. `--only code,pipelines,releases,jira` refreshes just those sections. A source that fails is saved as unavailable with the reason; tell the user which ones.
4. **Check the totals** before writing anything. Compare one month per section against its source, and look for months that are oddly empty or huge. The first time a product's repositories are read, also check its people and branches as described under Settings.
5. **Write `story.json`** in the data folder: `headline`, `intro`, four `quarters`, and `findings` for `releases`, `code`, `speed` and `work`. State only what the data shows, and check every figure in the text against the data. Do not guess at causes. With products, write one `story.json` in each product's folder, plus one in the main folder for the dashboard (`headline`, `intro`, and `findings` for `releases`, `code` and `work`).
6. **Render**, look at every section once at desktop and phone width, then give the user `index.html`. It works as a file or as a private artifact. Sharing it is the user's decision.

## Config

Only `team` and `year` are required. Leave a section out and the report marks it not available.

```json
{
  "team": "Payments",
  "year": 2026,
  "azureDevOps": { "organization": "my-org", "projects": ["Payments"], "releaseProjects": ["Payments"], "ignoreStages": "approval" },
  "github": { "organization": "my-org" },
  "branches": { "payments-api": ["develop", "main"] },
  "excludeRepos": ["sandbox"],
  "botPattern": "build-user",
  "aliases": { "old@example.com": "new@example.com", "github-login": "new@example.com" },
  "ignoreNameWords": ["acme"],
  "hotfixBranch": "^hotfix/",
  "jira": {
    "projects": ["PAY"],
    "kinds": { "Features": ["Story"], "Bugs": ["Bug"], "Support": ["Support"], "Tasks": ["Task", "Sub-task"] },
    "excludeResolutions": ["Won't Do", "Duplicate"]
  },
  "releases": {
    "url": "https://query.example.com/api/query",
    "database": "ReleaseDb",
    "primary": "Payments",
    "hotfixVersion": "^\\d+\\.\\d+\\.\\d+\\.[1-9]",
    "hotfixLabel": "a fourth version number above zero",
    "releasesSql": "SELECT ... AS product, ... AS version, ... AS date, ... AS unstable, ... AS clients FROM Releases WITH (NOLOCK) WHERE ReleasedOn >= '{{from}}' AND ReleasedOn < '{{to}}'",
    "deploymentsSql": "SELECT ... AS product, ... AS deployments, ... AS failed, ... AS rollbacks FROM Deployments WITH (NOLOCK) WHERE ... GROUP BY ..."
  },
  "notes": ["Anything readers should know about the numbers."]
}
```

### Several products

Add a `products` list. Settings outside it are shared; each product names only its own sources.

```json
{
  "team": "Acme",
  "year": 2026,
  "azureDevOps": { "organization": "my-org" },
  "github": { "organization": "my-org" },
  "jira": { "kinds": { "Bugs": ["Bug"], "Tasks": ["Task"] } },
  "releases": { "database": "ReleaseDb", "releasesSql": "SELECT ... WHERE Product = '{{type}}' AND ..." },
  "products": [
    { "name": "Payments", "azureDevOps": { "projects": ["Payments"], "releaseProjects": ["Payments"] }, "jira": { "projects": ["PAY"] }, "releases": { "type": "PAYMENTS" } },
    { "name": "Ledger", "github": { "repos": ["ledger-api"] }, "jira": { "projects": ["LED"] }, "releases": { "unavailable": "Ledger releases are not recorded in the release database." } }
  ]
}
```

- A product reads only the sources it names. It never falls back to another product's data. Give `releases` or `jira` an `unavailable` reason to explain a gap on the page.
- `type` fills `{{type}}` in the release queries.
- A project the login cannot open is reported as not available, never as zero. The dashboard shows a dash and leaves it out of the totals.
- A repository listed under two products counts in both sections but once in the combined totals, and so does a person.
- Up to five products get their own chart colour. More than that share a neutral one, so combine small products.
- Data goes to `<team>-<year>/<product>/`, with the combined figures in the main folder.

### Settings

- With several products, give each one `github.repos`. A product without it takes every repository in the organization, including the other products'.
- `projects` limits Azure DevOps to those projects; omit it to include every repository you can see. `github.repos` does the same for GitHub. `excludeRepos` drops single repositories, for example ones that belong to another product.
- Commits come from the default branch plus `develop`, `development`, `main` and `master`. Set `branches` for a repository whose work lands elsewhere; many pull requests but few commits is the sign.
- People merge on email, login and full name. Check it once: run with `showNames: true` to a scratch `--out`, look for duplicates and automation accounts (a reviewer that answers most pull requests within seconds is a bot), then set `aliases` (email, the part before its @, login or name, to one canonical value), `ignoreNameWords` (a company suffix in logins, such as `aina-khan-acme`) and `botPattern`.
- `releases.url` is an HTTP query service that takes `{ query, databaseName, reason, referenceNumber }` with an `X-Api-Key` header and returns `{ rows }`. A team with a different release source changes `queryReleases` in `scripts/collect.mjs`.
- Release queries run once per month with `{{from}}` and `{{to}}` filled in. Only a single SELECT is accepted. Put `WITH (NOLOCK)` on every table. A month that returns 50 rows fails rather than being cut short.
- A release is unstable only if the database says so. If nothing records it, agree a rule with the team and state it in `notes`.

## Access

| Section | Needs |
|---|---|
| All | Node.js 20 or later, and git |
| Azure DevOps, pipelines | Azure CLI, signed in with `az login`, with read access to code and releases in each project |
| GitHub | GitHub CLI, signed in with `gh auth login` |
| Releases | `VDM_API_KEY` for the query service in `releases.url` |
| Jira | `JIRA_BASE_URL` with `JIRA_BEARER_TOKEN`, or `JIRA_EMAIL` and `JIRA_API_TOKEN` |

Set keys as environment variables on your own machine. Never put them in `config.json`, a chat or the shared folder.

## Rules

- No lines of code. `showNames: true` adds a People section: top tens for commits, merged pull requests, reviews and repositories, the leader each month, and newcomers. It is off by default; turn it on only when the user asks for names, and check for duplicates and bots first. The same goes for `thanks` in `story.json`.
- Never copy release notes, unstable reasons or client names into the story; they can identify customers. Check epic names too.
- A run before year end is marked partial. Run it again in January for the final version.
- The data stays in `.local/`. Make sure git ignores it, and leave it out when you share the skill.
