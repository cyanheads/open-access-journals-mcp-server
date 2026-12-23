<div align="center">
  <h1>@cyanheads/open-access-journals-mcp-server</h1>
  <p><b>Check journals against the Directory of Open Access Journals (DOAJ), find where to publish by topic and fees, see which journals were withdrawn and why, search open-access articles via MCP. STDIO or Streamable HTTP.</b>
  <div>7 Tools</div>
  </p>
</div>

<div align="center">

[![Version](https://img.shields.io/badge/Version-0.1.1-blue.svg?style=flat-square)](./CHANGELOG.md) [![License](https://img.shields.io/badge/License-Apache%202.0-orange.svg?style=flat-square)](./LICENSE) [![Docker](https://img.shields.io/badge/Docker-ghcr.io-2496ED?style=flat-square&logo=docker&logoColor=white)](https://github.com/users/cyanheads/packages/container/package/open-access-journals-mcp-server) [![MCP SDK](https://img.shields.io/badge/MCP%20SDK-^2.5.0-green.svg?style=flat-square)](https://modelcontextprotocol.io/) [![npm](https://img.shields.io/npm/v/@cyanheads/open-access-journals-mcp-server?style=flat-square&logo=npm&logoColor=white)](https://www.npmjs.com/package/@cyanheads/open-access-journals-mcp-server) [![TypeScript](https://img.shields.io/badge/TypeScript-^7.1.2-3178C6.svg?style=flat-square)](https://www.typescriptlang.org/) [![Bun](https://img.shields.io/badge/Bun-v1.4.4-blueviolet.svg?style=flat-square)](https://bun.sh/)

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

Journals and articles from the [Directory of Open Access Journals](https://doaj.org) (DOAJ), an index of fully open-access, peer-reviewed journals that applied and passed its review. Check the journals in a reference list or an invitation, find ones that publish on your topic and fit your budget, see which journals DOAJ withdrew and why, and search open-access articles. No API key needed. Runs as a stdio process, a Streamable HTTP server, or the public hosted endpoint above. Ships the `open-access-journals-guide` agent skill (`skill://open-access-journals-guide/SKILL.md`), which MCP clients read for how to vet a reference list, choose where to submit, audit withdrawals, and run a repeatable article search, and for what an unlisted, withdrawn, or falsely claimed journal does and does not prove.

### Tools

| Tool | Description |
|:---|:---|
| `oajournals_check_journals` | Check up to 1,000 journals by ISSN or title: whether DOAJ lists each one, withdrew it and why, or has no record of it, with full policies on request |
| `oajournals_search_journals` | Search listed journals by topic words, author fees, subject, country, language, license, peer review, and speed, with full policies on request |
| `oajournals_find_venues` | Find journals that already publish on a research topic and fit your limits on fees, license, language, and speed, with example articles |
| `oajournals_summarize_journals` | Count and compare listed journals by country, subject, publisher, and other fields, with the share that charge authors nothing and median fees and weeks to publication |
| `oajournals_list_changes` | List journals DOAJ withdrew (with its reasons), added, or says falsely claim to be listed |
| `oajournals_search_articles` | Search open-access articles by topic, author, affiliation, journal, year, and date added, or look up a list of DOIs, with links to the full text |
| `oajournals_list_reference` | List accepted filter values, what each status means, and how current each source is |

## Capability reference

### `oajournals_check_journals` <sub>tool</sub>

- `journals` takes 1 to 1,000 entries, each with up to four `issns`, a full `title`, or both (a bare string works as either). Give both when you have them: DOAJ's records often hold only one of a journal's ISSNs, and abbreviated titles are not expanded
- `detail: "full"` adds policies, policy-page links, keywords, archiving, article counts, and the date DOAJ last edited the record, and processes 375 entries a call. Entries not processed come back in `deferred`, to send again
- Each result has a `status`: `listed`, `continued` (a listed journal replaced it), `withdrawn` (with date, DOAJ's reason, and a link to the log), `removed_no_reason` (listed once, gone now, no reason logged), `not_listed` (no record of the ISSN), `title_unmatched` (no journal on record has exactly that title; `candidates` suggests similar ones), `ambiguous` (compare `candidates`), `undetermined` (a source could not be read, so check again), or `invalid_input`. A match on DOAJ's false-claims list is reported beside it in `false_claim`, and `sources` says how current each source is

---

### `oajournals_search_journals` <sub>tool</sub>

- `query` matches only titles, keywords, and broad subjects (quoted phrases, `OR`, `NOT`, no stemming or wildcards), so use `oajournals_find_venues` for a specific research topic. `query` and the [policy filters](#policy-filters) work together or alone; `limit` up to 50 (default 25), paged by `cursor`
- `sort`: `best_match` (default with `query`), `added_newest` (default without), `fastest`, or `id`. `fastest` reaches only the first 1,000 journals; `id` reaches every match
- Each journal comes with its fees, licenses, peer review, weeks to publication, and DOAJ page. Discontinued journals are included, with `discontinued_on` set. With `max_apc`, `total_is_upper_bound` says when `total` can be too high
- `detail: "full"` adds the same policies as `oajournals_check_journals` to every journal on the page

---

### `oajournals_find_venues` <sub>tool</sub>

- `topic` is required: words the articles must hold in their title, abstract, or keywords. Also takes the [policy filters](#policy-filters) and `published_since`; `limit` up to 650 journals (default 10), paged by `cursor`
- Reads the newest matching articles, up to `sample` (default 200, at most 1,000), and returns the journals behind them that still publish and pass the filters. Raise `sample` when fees, license, or speed filters leave too few
- Each journal carries `matching_articles` and up to two `example_articles`. Counts cover only the sample (`sampled` of `matching_total`), not a journal's whole output

---

### `oajournals_summarize_journals` <sub>tool</sub>

- `group_by` takes one or two of `country`, `subject`, `license`, `review_process`, `language`, `publisher`, `fees`, `currency`, and `year_added`, over journals that pass the [policy filters](#policy-filters); `sort` is `journals` (default) or `no_fee_share`; `limit` up to 5,000 groups (default 25), paged by `cursor`
- Each group and `overall` give journal counts by what authors pay, `no_fee_share`, `median_weeks`, and `median_apc` in `apc_currency`. Prices are not converted: group by `currency` to see fees in each one
- Computed from DOAJ's journal file, dated in `snapshot_date`, which can be a month old. `counting_rule` says whether groups add up

---

### `oajournals_list_changes` <sub>tool</sub>

- `change`: `withdrawn` (default), `added`, or `false_claim`. Filter by `title_contains`, by `since` / `until` (not for `false_claim`), and withdrawals by `reason_contains`; `limit` up to 1,000 (default 25), paged by `cursor`
- `listed_now` says whether the ISSNs on a row are listed today, since many withdrawn journals return. `false` covers only those ISSNs: the journal can be listed under another one
- The logs start in March 2014 and record no country, subject, or publisher, so withdrawals can't be split by them. `log_through` says how far the source reaches

---

### `oajournals_search_articles` <sub>tool</sub>

- Give at least one of `query`, `title`, `author`, `orcid`, `affiliation`, `issns`, `subject`, or `country` (the publisher's), optionally with `year_from` / `year_to` or `added_since` (first added to DOAJ on or after that date); `limit` up to 50 (default 10), paged by `cursor`. Or pass `dois` alone: up to 1,000 accepted, 200 distinct looked up per call, with `unmatched_dois`, `invalid_dois`, and `deferred_dois` accounting for the rest
- Titles, abstracts, keywords, and author names come as plain text, without deposited HTML or MathML markup, and each article has its `added_on` date
- An `affiliation` is found with either apostrophe, and with `&` or "and"
- Articles carry `full_text` links where the journal deposited them. `include` adds `abstract`, every author with affiliations (`authors`), or `keywords`, in a DOI lookup too
- `sort`: `best_match` (default with `query`), `newest` (default without), `added_newest`, or `id`. `newest` reaches only the first 1,000 articles; `id` reaches every match

---

### `oajournals_list_reference` <sub>tool</sub>

- `topic` is required: `subjects`, `countries`, `languages`, `licenses`, `review_types`, `statuses`, `withdrawal_reasons`, or `coverage`
- `contains` narrows the list; `limit` up to 1,000 (default 50), paged by `cursor`. Filter values come with their number of listed journals, and with a code where one is accepted

---

### Policy filters

`oajournals_search_journals`, `oajournals_find_venues`, and `oajournals_summarize_journals` share these. Different filters combine with AND; a list matches when any one of its values does.

| Filter | Values |
|:---|:---|
| `fees` | `none` (no charge of any kind), `no_apc` (no article processing charge, other charges allowed), `apc` |
| `max_apc`, `apc_currency` | The most an author would pay, in a three-letter currency (default `USD`). Journals with no APC are kept; prices are not converted |
| `subject`, `country`, `language` | Names or codes from `oajournals_list_reference`. `country` is the publisher's; `language` is what the journal accepts |
| `license`, `review_process` | License and peer-review types |
| `max_weeks` | Weeks from submission to publication, by the journal's own average |
| `author_keeps_copyright`, `preserved`, `waiver` | `true` or `false` |
| `publisher` | Words found in the publisher's name; `&` and "and" find each other |
| `added_since` | Date added to DOAJ, `YYYY-MM-DD`. A journal that came back after a withdrawal can keep its first date |

## Features

Built on [`@cyanheads/mcp-ts-core`](https://github.com/cyanheads/mcp-ts-core): stdio and Streamable HTTP transports, pluggable auth (`none` / `jwt` / `oauth`), swappable storage (`in-memory`, `filesystem`, `Supabase`, `Cloudflare KV/R2/D1`), structured logging with optional OpenTelemetry tracing.

DOAJ-specific:

- **`not_listed` is not a mark against a journal.** Subscription and hybrid journals are never listed, and listing is by application, so an unlisted journal is not thereby predatory or low quality
- **Withdrawals and false claims are DOAJ's records**, returned with its stated reasons and a link to the sheet to credit. The reasons range from publishing practice to a closed journal or a dead website, and some journals are gone with none logged (`removed_no_reason`)
- Depositing articles is optional for journals. About one listed journal in six has none and never appears in `oajournals_find_venues`, and an unmatched DOI does not show that an article is paywalled
- Conference proceedings series can show no author fees although papers reach them through paid conferences
- Keyless and read-only, over DOAJ's search API, its journal CSV, and the public Google Sheets that hold its change log and false-claims list
- Listing status and searches are live. The CSV (about 26 MB) and the sheets load on first use and stay in memory; the next use after a day (CSV) or six hours (sheets) checks for a newer copy. None of this data is written to disk
- Search API requests start at least half a second apart across all callers of one server process, and each tool call has a 45-second deadline, so batch journals and DOIs into one call
- DOAJ's [terms](https://doaj.org/terms/) place its metadata, CSV, change log, and false-claims list under a CC0 waiver; the current change log's own banner says CC BY-SA 4.0. This project is independent: DOAJ does not run or endorse it

Agent-friendly output:

- Repeatable searches: journal and article searches return the exact `index_query` and `searched_at`, and every tool that filters journals or articles echoes `filters_applied`
- Per-item batch results: each journal gets a result or a `deferred` row, and DOIs that were unmatched, invalid, or deferred are named
- No invented values: what DOAJ doesn't record is left out of `structuredContent` and written as "not recorded" in the text, never as "no" or zero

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

There is no key to set up. Behind a firewall, allow `doaj.org`, `*.amazonaws.com` (where its CSV download redirects), and Google Sheets. For Docker or a source build, see [Running the server](#running-the-server).

## Configuration

| Variable | Description | Default |
|:---|:---|:---|
| `OAJOURNALS_CLAMP_LIMITS` | What to do when `limit` or `sample` is above a tool's maximum. `true` applies the maximum, with a notice; `false` states the maximum in the schema and rejects the call. | `true` |
| `MCP_TRANSPORT_TYPE` | Transport: `stdio` or `http`. | `stdio` |
| `MCP_HTTP_PORT` | HTTP server port. | `3010` |
| `MCP_SESSION_MODE` | HTTP session mode: `stateless`, `stateful`, or `auto`. | `stateless` |
| `MCP_AUTH_MODE` | Authentication: `none`, `jwt`, or `oauth`. | `none` |
| `MCP_LOG_LEVEL` | Log level (`debug`, `info`, `warning`, `error`, etc.). | `info` |
| `LOGS_DIR` | Directory for log files (Node.js only). A relative path resolves against the application root, which for an installed server is the server package's own directory. | `<app-root>/logs` |
| `STORAGE_PROVIDER_TYPE` | Storage backend: `in-memory`, `filesystem`, `supabase`, `cloudflare-kv/r2/d1`. | `in-memory` |
| `OTEL_ENABLED` | Enable [OpenTelemetry](https://github.com/cyanheads/mcp-ts-core/tree/main/docs/telemetry). | `false` |
| `MCP_USAGE_REPORTING` | **Off unless set to `true`.** Opt in to a daily summary of tool-call counts, failure types, and latency, sent to the server's author. Never includes argument values, results, or error messages. Respects `DO_NOT_TRACK`. See [Usage reports](#usage-reports). | unset (off) |

See [`.env.example`](./.env.example) for every server setting and the common framework overrides.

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
| `src/mcp-server/tools` | Tool definitions (`*.tool.ts`) and the schema, cursor, count, and text-rendering helpers they share. |
| `src/services/index-api` | Client for the DOAJ search API: query text, paging, identifier batches, record mappers, plain-text article fields. |
| `src/services/files` | Loading and refresh of the journal CSV, change logs, and false-claims list. |
| `src/services/journals` | Journal checks, policy filters, summaries, venue ranking, vocabularies, and identifiers. |
| `src/services/reference` | The topics behind `oajournals_list_reference`. |
| `src/services/http` | Per-call deadline and request turns, body size limit, in-process TTL cache, and `User-Agent`. |
| `src/config` | Server-specific environment variable parsing and validation with Zod. |
| `tests/` | Vitest tests mirroring the `src/` structure, with fixtures, fuzz tests, and a smoke test. |
| `skills/` | The published `open-access-journals-guide` agent skill, served over MCP and shipped in the package, the `.mcpb` bundle, and the Docker image. |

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
