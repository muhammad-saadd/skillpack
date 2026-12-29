# Year in review

A Claude Code skill that builds a yearly engineering report as one web page: commits, pull requests, contributors, releases, deployments and tickets, month by month. It covers one team, or several products with a combined dashboard.

## Install

Run this in a terminal:

```bash
claude plugin install year-in-review --marketplace muhammad-saadd/skillpack
```

If your Claude Code does not recognize `--marketplace`, run `claude update` first, or use these two commands inside Claude Code:

```text
/plugin marketplace add muhammad-saadd/skillpack
/plugin install year-in-review@skillpack
```

## Set up once

1. Install [Node.js](https://nodejs.org) 20 or later and git.
2. Set up only the sources you want in the report. Anything you leave out is marked as not available.

   | Source | What it needs |
   |---|---|
   | Azure DevOps | Azure CLI, signed in with `az login` |
   | GitHub | GitHub CLI, signed in with `gh auth login` |
   | Jira | Environment variables `JIRA_BASE_URL`, `JIRA_EMAIL` and `JIRA_API_TOKEN` |
   | Release database | Environment variable `VDM_API_KEY`, for the query service named in your config |

3. Save your config as `config.json` in the folder you will work from. If you don't have one, Claude helps you write it on the first run. The [skill guide](skills/year-in-review/SKILL.md#config) has examples for one team and for several products.

Never put keys in the config, and never commit it to a public repository: it names internal projects and people.

## Run

From the folder that holds your config:

```bash
claude "/year-in-review:year-in-review Create the 2026 report using ./config.json"
```

If Claude Code is already open, type the part inside the quotes. You can also just ask: "Create our 2026 year in review using ./config.json".

Claude then:

1. Checks what your sign-ins can read, and asks about any repositories or projects that no product claims.
2. Collects the year. This only reads from your sources, and can take several minutes or longer for a large organization.
3. Writes the summary and builds the page at `.local/year-in-review/<team>-<year>/index.html`.

Open that file in a browser. A report made before the year ends is marked partial, so run it again in January.

## Update or remove

```bash
claude plugin update year-in-review@skillpack
claude plugin uninstall year-in-review@skillpack
```
