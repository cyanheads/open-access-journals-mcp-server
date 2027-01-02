<div align="center">
  <h1>@cyanheads/open-access-journals-mcp-server</h1>
  <p><b>Check journals against the Directory of Open Access Journals (DOAJ), find where to publish by topic and fees, see which journals were withdrawn and why, search open-access articles via MCP. STDIO or Streamable HTTP.</b>
  <div>7 Tools</div>
  </p>
</div>

<div align="center">

[![Version](https://img.shields.io/badge/Version-0.2.2-blue.svg?style=flat-square)](./CHANGELOG.md) [![License](https://img.shields.io/badge/License-Apache%202.0-orange.svg?style=flat-square)](./LICENSE) [![Docker](https://img.shields.io/badge/Docker-ghcr.io-2496ED?style=flat-square&logo=docker&logoColor=white)](https://github.com/users/cyanheads/packages/container/package/open-access-journals-mcp-server) [![MCP SDK](https://img.shields.io/badge/MCP%20SDK-^2.6.0-green.svg?style=flat-square)](https://modelcontextprotocol.io/) [![npm](https://img.shields.io/npm/v/@cyanheads/open-access-journals-mcp-server?style=flat-square&logo=npm&logoColor=white)](https://www.npmjs.com/package/@cyanheads/open-access-journals-mcp-server) [![TypeScript](https://img.shields.io/badge/TypeScript-^7.1.2-3178C6.svg?style=flat-square)](https://www.typescriptlang.org/) [![Bun](https://img.shields.io/badge/Bun-v1.5.0-blueviolet.svg?style=flat-square)](https://bun.sh/)

</div>

<div align="center">

[![Install in Claude Desktop](https://img.shields.io/badge/Install_in-Claude_Desktop-D97757?style=for-the-badge&logo=anthropic&logoColor=white)](https://github.com/cyanheads/open-access-journals-mcp-server/releases/latest/download/open-access-journals-mcp-server.mcpb) [![Install in Codex](https://img.shields.io/badge/Install_in-Codex-000000?style=for-the-badge&logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyByb2xlPSJpbWciIHZpZXdCb3g9IjAgMCAyNCAyNCIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj48dGl0bGU%2BT3BlbkFJPC90aXRsZT48cGF0aCBmaWxsPSJ3aGl0ZSIgZD0iTTIyLjI4MTkgOS44MjExYTUuOTg0NyA1Ljk4NDcgMCAwIDAtLjUxNTctNC45MTA4IDYuMDQ2MiA2LjA0NjIgMCAwIDAtNi41MDk4LTIuOUE2LjA2NTEgNi4wNjUxIDAgMCAwIDQuOTgwNyA0LjE4MThhNS45ODQ3IDUuOTg0NyAwIDAgMC0zLjk5NzcgMi45IDYuMDQ2MiA2LjA0NjIgMCAwIDAgLjc0MjcgNy4wOTY2IDUuOTggNS45OCAwIDAgMCAuNTExIDQuOTEwNyA2LjA1MSA2LjA1MSAwIDAgMCA2LjUxNDYgMi45MDAxQTUuOTg0NyA1Ljk4NDcgMCAwIDAgMTMuMjU5OSAyNGE2LjA1NTcgNi4wNTU3IDAgMCAwIDUuNzcxOC00LjIwNTggNS45ODk0IDUuOTg5NCAwIDAgMCAzLjk5NzctMi45MDAxIDYuMDU1NyA2LjA1NTcgMCAwIDAtLjc0NzUtNy4wNzI5em0tOS4wMjIgMTIuNjA4MWE0LjQ3NTUgNC40NzU1IDAgMCAxLTIuODc2NC0xLjA0MDhsLjE0MTktLjA4MDQgNC43NzgzLTIuNzU4MmEuNzk0OC43OTQ4IDAgMCAwIC4zOTI3LS42ODEzdi02LjczNjlsMi4wMiAxLjE2ODZhLjA3MS4wNzEgMCAwIDEgLjAzOC4wNTJ2NS41ODI2YTQuNTA0IDQuNTA0IDAgMCAxLTQuNDk0NSA0LjQ5NDR6bS05LjY2MDctNC4xMjU0YTQuNDcwOCA0LjQ3MDggMCAwIDEtLjUzNDYtMy4wMTM3bC4xNDIuMDg1MiA0Ljc4MyAyLjc1ODJhLjc3MTIuNzcxMiAwIDAgMCAuNzgwNiAwbDUuODQyOC0zLjM2ODV2Mi4zMzI0YS4wODA0LjA4MDQgMCAwIDEtLjAzMzIuMDYxNUw5Ljc0IDE5Ljk1MDJhNC40OTkyIDQuNDk5MiAwIDAgMS02LjE0MDgtMS42NDY0ek0yLjM0MDggNy44OTU2YTQuNDg1IDQuNDg1IDAgMCAxIDIuMzY1NS0xLjk3MjhWMTEuNmEuNzY2NC43NjY0IDAgMCAwIC4zODc5LjY3NjVsNS44MTQ0IDMuMzU0My0yLjAyMDEgMS4xNjg1YS4wNzU3LjA3NTcgMCAwIDEtLjA3MSAwbC00LjgzMDMtMi43ODY1QTQuNTA0IDQuNTA0IDAgMCAxIDIuMzQwOCA3Ljg3MnptMTYuNTk2MyAzLjg1NThMMTMuMTAzOCA4LjM2NCAxNS4xMTkyIDcuMmEuMDc1Ny4wNzU3IDAgMCAxIC4wNzEgMGw0LjgzMDMgMi43OTEzYTQuNDk0NCA0LjQ5NDQgMCAwIDEtLjY3NjUgOC4xMDQydi01LjY3NzJhLjc5Ljc5IDAgMCAwLS40MDctLjY2N3ptMi4wMTA3LTMuMDIzMWwtLjE0Mi0uMDg1Mi00Ljc3MzUtMi43ODE4YS43NzU5Ljc3NTkgMCAwIDAtLjc4NTQgMEw5LjQwOSA5LjIyOTdWNi44OTc0YS4wNjYyLjA2NjIgMCAwIDEgLjAyODQtLjA2MTVsNC44MzAzLTIuNzg2NmE0LjQ5OTIgNC40OTkyIDAgMCAxIDYuNjgwMiA0LjY2ek04LjMwNjUgMTIuODYzbC0yLjAyLTEuMTYzOGEuMDgwNC4wODA0IDAgMCAxLS4wMzgtLjA1NjdWNi4wNzQyYTQuNDk5MiA0LjQ5OTIgMCAwIDEgNy4zNzU3LTMuNDUzN2wtLjE0Mi4wODA1TDguNzA0IDUuNDU5YS43OTQ4Ljc5NDggMCAwIDAtLjM5MjcuNjgxM3ptMS4wOTc2LTIuMzY1NGwyLjYwMi0xLjQ5OTggMi42MDY5IDEuNDk5OHYyLjk5OTRsLTIuNTk3NCAxLjQ5OTctMi42MDY3LTEuNDk5N1oiLz48L3N2Zz4%3D)](https://developers.openai.com/codex/mcp) [![Install in GitHub Copilot](https://img.shields.io/badge/Install_in-GitHub_Copilot-000000?style=for-the-badge&logo=githubcopilot&logoColor=white)](https://vscode.dev/redirect?url=vscode:mcp/install?%7B%22name%22%3A%22open-access-journals-mcp-server%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22%40cyanheads%2Fopen-access-journals-mcp-server%22%5D%7D)

[![Framework](https://img.shields.io/badge/Built%20on-@cyanheads/mcp--ts--core-67E8F9?style=flat-square)](https://www.npmjs.com/package/@cyanheads/mcp-ts-core)

</div>

<div align="center">

**Public Hosted Server:** [https://open-access-journals.caseyjhand.com/mcp](https://open-access-journals.caseyjhand.com/mcp)

</div>

---

## Overview

About 24,000 fully open-access journals and 14 million of their articles, from the [Directory of Open Access Journals](https://doaj.org) (DOAJ). Check every journal in a reference list at once, find one for your topic and budget, or see why one was withdrawn. No API key needed.

### Tools

| Tool | Description |
|:---|:---|
| `oajournals_check_journals` | Check up to 1,000 journals by ISSN or title: listed, withdrawn and why, or no record |
| `oajournals_search_journals` | Search journals by keyword, author fees, subject, country, language, license, peer review, and speed |
| `oajournals_find_venues` | Find journals that already publish on your research topic and fit your limits on fees, license, language, and speed |
| `oajournals_summarize_journals` | Count and compare journals by country, subject, publisher, and more, with median fees and the share that charge authors nothing |
| `oajournals_list_changes` | List journals DOAJ withdrew and why, journals it added, and journals that falsely claim to be listed |
| `oajournals_search_articles` | Search open-access articles by topic, author, affiliation, or journal, or look up a list of DOIs, with links to the full text |
| `oajournals_list_reference` | List accepted filter values, what each status means, and how current each source is |

Ships the [`open-access-journals-guide`](./skills/open-access-journals-guide/SKILL.md) agent skill (`skill://open-access-journals-guide/SKILL.md`): what to check before calling a journal unlisted or withdrawn, how to choose where to submit, and how to run an article search others can repeat.

## Capability reference

### `oajournals_check_journals` <sub>tool</sub>

- `journals` takes up to 1,000 entries, each with up to four `issns`, a full `title`, or both. Give both when you have them: DOAJ's records often hold only one of a journal's ISSNs, and abbreviated titles are only suggested as candidates, not treated as exact matches. When `issns` is omitted and no exact title matches, valid ISSNs written inside `title` are read automatically, and unlisted ISSNs are checked against DOAJ's bundled historical journal files (through `2026-10-27`) to surface paired withdrawn or listed sibling ISSNs
- `detail: "full"` adds each journal's policies, with links to pages such as author instructions, fees, and self-archiving, for up to 375 entries. Entries a call doesn't reach come back in `deferred`
- Each result has one of the statuses below. A match on DOAJ's list of false claims is in `false_claim`, and `sources` dates each source
- Subscription and hybrid journals are never listed, and listing is by application, so `not_listed` says nothing about quality
- One journal from a reference list: `{ "journals": [{ "title": "PLOS ONE", "issns": ["1932-6203"] }] }`

| `status` | Meaning |
|:---|:---|
| `listed` | In DOAJ now; `journal` has its fees, licenses, peer review, and speed |
| `continued` | Replaced by a journal that is listed |
| `withdrawn` | Listed once, then withdrawn, with the date, DOAJ's reason, and a link to its log |
| `removed_no_reason` | Listed once and not now, with no logged withdrawal that explains it |
| `not_listed` | No record of the ISSN, now or in the logs since March 2014 |
| `title_unmatched` | No journal on record has exactly this title; `candidates` suggests similar ones |
| `ambiguous` | Fits several journals, or its title is on record only under other ISSNs; compare `candidates` |
| `undetermined` | A source could not be read, so check again |
| `invalid_input` | Neither a title nor a valid ISSN |

---

### `oajournals_search_journals` <sub>tool</sub>

- Takes a `query`, the [policy filters](#policy-filters), or both; `limit` up to 50 (default 25), paged by `cursor`
- `query` matches whole words in titles, keywords, and broad subjects, with quoted phrases, `OR`, and `NOT`. For a specific research topic use `oajournals_find_venues`
- `sort` is `best_match` (default with `query`), `added_newest` (default without), `fastest`, or `id`. `fastest` reaches only the first 1,000 journals; `id` reaches every match
- Rows carry fees, licenses, peer review, weeks to publication, and the DOAJ page; `detail: "full"` adds the policies. Discontinued journals are included, with `discontinued_on` set
- With `max_apc`, `total` can be too high, and `total_is_upper_bound` says when
- Public health journals that charge authors nothing and publish in 12 weeks or less: `{ "query": "epidemiology OR \"public health\"", "fees": "none", "max_weeks": 12 }`

---

### `oajournals_find_venues` <sub>tool</sub>

- `topic` is required: words the articles must hold in their title, abstract, or keywords. Narrow with `published_since` and the [policy filters](#policy-filters); `limit` up to 650 journals (default 10), paged by `cursor`
- Reads the newest matching articles, 200 by default, and returns the journals behind them that still publish and pass the filters. Raise `sample`, up to 1,000, when that leaves too few
- Each journal has up to two `example_articles` and `matching_articles`, which counts the sample and not the journal's whole output
- About one listed journal in six has no article records and never appears. A conference proceedings series can show no author fees although its papers come through paid conferences
- Where to send a paper on microplastics in soil, under CC BY, for at most 1,000 USD: `{ "topic": "microplastics soil OR soils", "max_apc": 1000, "license": ["CC BY"], "language": ["English"] }`

---

### `oajournals_summarize_journals` <sub>tool</sub>

- `group_by` takes one or two of `country`, `subject`, `license`, `review_process`, `language`, `publisher`, `fees`, `currency`, and `year_added`. The [policy filters](#policy-filters) choose which journals count
- `sort` is `journals` (default) or `no_fee_share`; `limit` up to 5,000 groups (default 25), paged by `cursor`
- Each group, and `overall`, has journal counts by what authors pay, `no_fee_share`, `median_weeks`, and `median_apc` in `apc_currency`. Prices are not converted, so group by `currency` to see fees in each one
- Figures come from DOAJ's journal file, which can be a month old; `snapshot_date` dates it. `counting_rule` says whether groups add up
- What medical journals charge, in each currency: `{ "group_by": ["currency"], "subject": ["Medicine"] }`

---

### `oajournals_list_changes` <sub>tool</sub>

- `change` is `withdrawn` (default), `added`, or `false_claim`; `limit` up to 1,000 rows (default 25), paged by `cursor`
- Filter with `title_contains`, withdrawals also with `reason_contains`, and withdrawals and additions with `since`, `until`, `country`, `publisher`, and `subject`
- `reason` is DOAJ's own wording. Reasons range from publishing practice to a closed journal or a dead website
- `listed_now` says whether the ISSNs on a row are listed today, since many withdrawn journals return. A journal with `false` can still be listed under another ISSN
- The logs start in March 2014; `log_through` says how far they reach. Country, publisher, subject, and paired ISSNs are joined on ISSN and title from DOAJ's bundled historical journal files (dated Zenodo snapshots through `2026-10-27`) and the live journal file, attached as `journal_file`; unmatched rows are counted in `notice` when those filters are used
- Journals withdrawn over publishing practice since January 2026: `{ "since": "2026-01-01", "reason_contains": "best practice" }`

---

### `oajournals_search_articles` <sub>tool</sub>

- Search with at least one of `query`, `title`, `author`, `orcid`, `affiliation`, `issns`, `subject`, or `country` (the publisher's), and narrow with `year_from`, `year_to`, and `added_since`; `limit` up to 50 (default 10), paged by `cursor`
- `sort` is `best_match` (default with `query`), `newest` (default without), `added_newest`, or `id`. `newest` reaches only the first 1,000 articles; `id` reaches every match
- Or pass up to 1,000 `dois` and no filters. One call looks up 200, and DOIs without an article are named in `unmatched_dois`, `invalid_dois`, or `deferred_dois`
- Depositing articles is optional for journals, so an unmatched DOI doesn't mean the article is paywalled. Retractions are not marked; check a DOI with Crossref before relying on an article
- Rows have the first 10 authors and the deposited `full_text` links; `include` adds `abstract`, `keywords`, or `authors`, which returns every author in `author_details` and a deduplicated `affiliations` list
- Papers on sea level and flooding with a University of Washington author, since 2024: `{ "query": "\"sea level\" flood OR flooding", "affiliation": ["University of Washington"], "year_from": 2024 }`

---

### `oajournals_list_reference` <sub>tool</sub>

- `topic` is required: `subjects`, `countries`, `languages`, `licenses`, `review_types`, `statuses`, `withdrawal_reasons`, or `coverage`
- `contains` narrows the list; `limit` up to 1,000 (default 50), paged by `cursor`. Filter values come with their number of listed journals, and with a code where one is accepted

---

### Policy filters

`oajournals_search_journals`, `oajournals_find_venues`, and `oajournals_summarize_journals` share these. A journal must pass every filter given. Filters that name something take up to 50 values, and any one may match.

| Filter | Values |
|:---|:---|
| `fees` | `none` (no charge of any kind), `no_apc` (no article processing charge, but others are possible), or `apc` |
| `max_apc`, `apc_currency` | The most you would pay, in a three-letter currency (default `USD`). Journals with no APC are kept; those that charge one but quote no price in that currency are left out |
| `subject`, `country`, `language` | Names or codes. `country` is the publisher's; `language` is what the journal accepts |
| `license` | Such as `CC BY`, `CC BY-NC`, or `CC0` |
| `review_process` | Such as `Double anonymous peer review` or `Open peer review` |
| `max_weeks` | Weeks from submission to publication, by the journal's own average |
| `author_keeps_copyright` | `true` when authors keep copyright without restrictions |
| `preserved` | `true` when the content goes to a long-term archive or national library |
| `waiver` | `true` when the journal has a fee-waiver policy |
| `publisher` | A phrase in the publisher's name |
| `institution` | A phrase in the society or institution's name (accents folded via DOAJ's journal file) |
| `added_since` | Date added to DOAJ, `YYYY-MM-DD`. A journal that came back after a withdrawal can keep its first date |

## Features

Built on [`@cyanheads/mcp-ts-core`](https://github.com/cyanheads/mcp-ts-core): stdio and Streamable HTTP transports, pluggable auth (`none` / `jwt` / `oauth`), swappable storage (`in-memory`, `filesystem`, `Supabase`, `Cloudflare KV/R2/D1`), structured logging with optional OpenTelemetry tracing.

DOAJ-specific:

- Listing status and searches are live, from DOAJ's search API. Summaries and title lookups use its journal file, and withdrawals, additions, and false claims come from its public Google Sheets
- The journal file (about 26 MB) and the sheets load on first use and stay in memory. The next use after a day checks for a newer file, and after six hours for newer sheets. Bundled historical DOAJ journal snapshots (15 dated Zenodo copies from `2014-11-12` to `2026-10-27`) load lazily from disk with zero network calls to enrich change logs and pair unlisted ISSNs
- Countries, languages, and subjects go by name or code, such as `Türkiye`, `Turkey`, or `TR`. An unknown one fails, with close matches when there are any, instead of finding nothing
- Article titles, abstracts, keywords, and author names come as plain text, without the HTML or MathML that publishers deposit (formulas deposited as images render as `[image]`)
- Search API requests start at least half a second apart for all callers of one server, and a tool call has 45 seconds, so send journals and DOIs in batches

Agent-friendly output:

- Repeatable searches: journal and article searches return the exact `index_query` and `searched_at`, and `added_since` finds what was added after that
- Outages don't read as misses: a journal not found while a log or the journal file can't be read is `undetermined`, never `not_listed`
- Per-item results: each journal gets a result or a `deferred` row, and every DOI without an article is named
- Missing values stay missing: what DOAJ doesn't record is left out of `structuredContent` and reads "not recorded" in the text, never "no" or zero (in `detail: "full"`, policy lists read "none" only when DOAJ explicitly recorded "no")

## Getting started

Connect to the hosted instance, no install:

```sh
claude mcp add --transport http open-access-journals-mcp-server https://open-access-journals.caseyjhand.com/mcp
```

Or run it locally:

```sh
claude mcp add open-access-journals-mcp-server -- npx -y @cyanheads/open-access-journals-mcp-server
```

For other clients, add this to the MCP config file:

```json
{
  "mcpServers": {
    "open-access-journals-mcp-server": {
      "command": "npx",
      "args": ["-y", "@cyanheads/open-access-journals-mcp-server"]
    }
  }
}
```

It runs without any configuration. For Docker or a source build, see [Running the server](#running-the-server).

## Configuration

| Variable | Description | Default |
|:---|:---|:---|
| `OAJOURNALS_CLAMP_LIMITS` | `true` lowers a `limit` or `sample` above a tool's maximum to that maximum and says so. `false` rejects the call. | `true` |
| `MCP_TRANSPORT_TYPE` | Transport: `stdio` or `http`. | `stdio` |
| `MCP_HTTP_PORT` | HTTP server port. | `3010` |
| `MCP_SESSION_MODE` | HTTP session mode: `stateless`, `stateful`, or `auto`. | `stateless` |
| `MCP_AUTH_MODE` | Authentication: `none`, `jwt`, or `oauth`. | `none` |
| `MCP_LOG_LEVEL` | Log level (`debug`, `info`, `warning`, `error`, etc.). | `info` |
| `LOGS_DIR` | Directory for log files (Node.js only). A relative path resolves against the application root, which for an installed server is the server package's own directory. | `<app-root>/logs` |
| `OTEL_ENABLED` | Enable [OpenTelemetry](https://github.com/cyanheads/mcp-ts-core/tree/main/docs/telemetry). | `false` |
| `MCP_USAGE_REPORTING` | **Off unless set to `true`.** Opt in to a daily summary of tool-call counts, failure types, and latency, sent to the server's author. Never includes argument values, results, or error messages. Respects `DO_NOT_TRACK`. See [Usage reports](#usage-reports). | unset (off) |

See [`.env.example`](./.env.example) for every server setting and the common framework overrides.

Behind a firewall, allow `doaj.org`, `*.amazonaws.com` (the journal file), and `docs.google.com` with `*.googleusercontent.com` (the sheets).

### Usage reports

Usage reports (telemetry) are **off by default**. Nothing is sent unless you set `MCP_USAGE_REPORTING=true`, and `DO_NOT_TRACK` is respected: any value other than `0`, `false`, `no`, or `off` keeps reports off.

When on, the server sends a summary to `https://telemetry.cyanheads.com/v1/reports` once a day and at shutdown: tool-call counts, failure types, latency, the server and runtime versions, OS, and CPU architecture. It identifies the install only by a keyed hash of a random ID and never includes argument values, results, error messages, environment values, or hostnames. Set `MCP_USAGE_REPORTING_ENDPOINT` to use your own receiver. [Full report format](https://github.com/cyanheads/mcp-ts-core/blob/main/framework-skills/api-telemetry/SKILL.md#usage-reports).

## Running the server

### Local development

Requires [Bun v1.4.4](https://bun.sh/) or higher (or Node.js v24+).

- **Clone and install**:

  ```sh
  git clone https://github.com/cyanheads/open-access-journals-mcp-server.git
  cd open-access-journals-mcp-server && bun install
  cp .env.example .env   # optional: every setting has a default
  ```

- **Build and run the production version**:

  ```sh
  # One-time build
  bun run rebuild

  # Run the built server
  bun run start:http
  # or
  bun run start:stdio
  ```

- **Run checks and tests**:

  ```sh
  bun run devcheck  # Lints, formats, type-checks, and more
  bun run test      # Runs the test suite
  ```

### Docker

```sh
docker run --rm -p 127.0.0.1:3010:3010 ghcr.io/cyanheads/open-access-journals-mcp-server:latest
```

This serves Streamable HTTP at `http://localhost:3010/mcp`, reachable only from your machine. The image defaults to HTTP transport, stateless session mode, and logs to `/var/log/open-access-journals-mcp-server`. To run it over stdio from an MCP client, use `"command": "docker"` with `"args": ["run", "-i", "--rm", "-e", "MCP_TRANSPORT_TYPE=stdio", "ghcr.io/cyanheads/open-access-journals-mcp-server:latest"]`. To build locally, `docker build -t open-access-journals-mcp-server .`; OpenTelemetry peer dependencies are installed by default — build with `--build-arg OTEL_ENABLED=false` to omit them.

## Project structure

| Directory | Purpose |
|:---|:---|
| `src/index.ts` | `createApp()` entry point — registers the seven tools and sets the server instructions. |
| `src/config` | The `OAJOURNALS_CLAMP_LIMITS` setting, validated with Zod. |
| `src/mcp-server/tools` | Tool definitions (`*.tool.ts`) and the helpers they share. |
| `src/services/index-api` | Client for the DOAJ search API: query text, paging, identifier batches, and record mappers. |
| `src/services/files` | Loading and refresh of the journal file, change logs, and false-claims list. |
| `src/services/journals` | Journal checks, policy filters, summaries, venue ranking, and vocabularies. |
| `src/services/reference` | The topics behind `oajournals_list_reference`. |
| `src/services/http` | Deadlines, body size limit, and an in-process cache. |
| `assets/` | Bundled historical DOAJ journal snapshots (gzipped) used for change-log joins and ISSN pairing. |
| `skills/` | The published `open-access-journals-guide` agent skill. |
| `tests/` | Vitest tests mirroring the `src/` structure, with fixtures, fuzz tests, and a smoke test. |

## Development guide

See [`CLAUDE.md`](./CLAUDE.md) for development guidelines and architectural rules, and [`docs/design.md`](./docs/design.md) for the reasoning behind them. The short version:

- Handlers throw, framework catches — no `try/catch` in tool logic
- Use `ctx.log` for logging, `ctx.state` for storage
- Register new tools in the `createApp()` array in `src/index.ts`
- Wrap external API calls: validate raw → normalize to domain type → return output schema; never fabricate missing fields

## Contributing

Issues are welcome. Run checks and tests before submitting:

```sh
bun run devcheck
bun run test
```

## License

This project is licensed under the Apache 2.0 License. See the [LICENSE](./LICENSE) file for details.

DOAJ's [terms](https://doaj.org/terms/) put its metadata, change log, and false-claims list under a CC0 waiver, though the change log's own banner says CC BY-SA 4.0. The bundled historical journal archive (`assets/historical-journals.json.gz`) is derived from 15 dated DOAJ Journal CSV snapshots deposited by DOAJ on Zenodo (`2014-11-12` through `2026-10-27`; marked CC0 on Zenodo and CC BY in DOAJ's announcement). Credit DOAJ, with the sheet links that results carry.

This project is not affiliated with or endorsed by DOAJ.
