<div align="center">
  <h1>@cyanheads/open-access-journals-mcp-server</h1>
  <p><b>Vet open-access journals, find venues by fees and policy, track withdrawals, search DOAJ articles via MCP. STDIO or Streamable HTTP.</b>
  <div>7 Tools</div>
  </p>
</div>

<div align="center">

[![Version](https://img.shields.io/badge/Version-0.1.0-blue.svg?style=flat-square)](./CHANGELOG.md) [![License](https://img.shields.io/badge/License-Apache%202.0-orange.svg?style=flat-square)](./LICENSE) [![Docker](https://img.shields.io/badge/Docker-ghcr.io-2496ED?style=flat-square&logo=docker&logoColor=white)](https://github.com/users/cyanheads/packages/container/package/open-access-journals-mcp-server) [![MCP SDK](https://img.shields.io/badge/MCP%20SDK-^2.5.0-green.svg?style=flat-square)](https://modelcontextprotocol.io/) [![npm](https://img.shields.io/npm/v/@cyanheads/open-access-journals-mcp-server?style=flat-square&logo=npm&logoColor=white)](https://www.npmjs.com/package/@cyanheads/open-access-journals-mcp-server) [![TypeScript](https://img.shields.io/badge/TypeScript-^7.1.2-3178C6.svg?style=flat-square)](https://www.typescriptlang.org/) [![Bun](https://img.shields.io/badge/Bun-v1.4.4-blueviolet.svg?style=flat-square)](https://bun.sh/)

</div>

<div align="center">

[![Install in Claude Desktop](https://img.shields.io/badge/Install_in-Claude_Desktop-D97757?style=for-the-badge&logo=anthropic&logoColor=white)](https://github.com/cyanheads/open-access-journals-mcp-server/releases/latest/download/open-access-journals-mcp-server.mcpb) [![Install in Codex](https://img.shields.io/badge/Install_in-Codex-000000?style=for-the-badge&logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyByb2xlPSJpbWciIHZpZXdCb3g9IjAgMCAyNCAyNCIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj48dGl0bGU%2BT3BlbkFJPC90aXRsZT48cGF0aCBmaWxsPSJ3aGl0ZSIgZD0iTTIyLjI4MTkgOS44MjExYTUuOTg0NyA1Ljk4NDcgMCAwIDAtLjUxNTctNC45MTA4IDYuMDQ2MiA2LjA0NjIgMCAwIDAtNi41MDk4LTIuOUE2LjA2NTEgNi4wNjUxIDAgMCAwIDQuOTgwNyA0LjE4MThhNS45ODQ3IDUuOTg0NyAwIDAgMC0zLjk5NzcgMi45IDYuMDQ2MiA2LjA0NjIgMCAwIDAgLjc0MjcgNy4wOTY2IDUuOTggNS45OCAwIDAgMCAuNTExIDQuOTEwNyA2LjA1MSA2LjA1MSAwIDAgMCA2LjUxNDYgMi45MDAxQTUuOTg0NyA1Ljk4NDcgMCAwIDAgMTMuMjU5OSAyNGE2LjA1NTcgNi4wNTU3IDAgMCAwIDUuNzcxOC00LjIwNTggNS45ODk0IDUuOTg5NCAwIDAgMCAzLjk5NzctMi45MDAxIDYuMDU1NyA2LjA1NTcgMCAwIDAtLjc0NzUtNy4wNzI5em0tOS4wMjIgMTIuNjA4MWE0LjQ3NTUgNC40NzU1IDAgMCAxLTIuODc2NC0xLjA0MDhsLjE0MTktLjA4MDQgNC43NzgzLTIuNzU4MmEuNzk0OC43OTQ4IDAgMCAwIC4zOTI3LS42ODEzdi02LjczNjlsMi4wMiAxLjE2ODZhLjA3MS4wNzEgMCAwIDEgLjAzOC4wNTJ2NS41ODI2YTQuNTA0IDQuNTA0IDAgMCAxLTQuNDk0NSA0LjQ5NDR6bS05LjY2MDctNC4xMjU0YTQuNDcwOCA0LjQ3MDggMCAwIDEtLjUzNDYtMy4wMTM3bC4xNDIuMDg1MiA0Ljc4MyAyLjc1ODJhLjc3MTIuNzcxMiAwIDAgMCAuNzgwNiAwbDUuODQyOC0zLjM2ODV2Mi4zMzI0YS4wODA0LjA4MDQgMCAwIDEtLjAzMzIuMDYxNUw5Ljc0IDE5Ljk1MDJhNC40OTkyIDQuNDk5MiAwIDAgMS02LjE0MDgtMS42NDY0ek0yLjM0MDggNy44OTU2YTQuNDg1IDQuNDg1IDAgMCAxIDIuMzY1NS0xLjk3MjhWMTEuNmEuNzY2NC43NjY0IDAgMCAwIC4zODc5LjY3NjVsNS44MTQ0IDMuMzU0My0yLjAyMDEgMS4xNjg1YS4wNzU3LjA3NTcgMCAwIDEtLjA3MSAwbC00LjgzMDMtMi43ODY1QTQuNTA0IDQuNTA0IDAgMCAxIDIuMzQwOCA3Ljg3MnptMTYuNTk2MyAzLjg1NThMMTMuMTAzOCA4LjM2NCAxNS4xMTkyIDcuMmEuMDc1Ny4wNzU3IDAgMCAxIC4wNzEgMGw0LjgzMDMgMi43OTEzYTQuNDk0NCA0LjQ5NDQgMCAwIDEtLjY3NjUgOC4xMDQydi01LjY3NzJhLjc5Ljc5IDAgMCAwLS40MDctLjY2N3ptMi4wMTA3LTMuMDIzMWwtLjE0Mi0uMDg1Mi00Ljc3MzUtMi43ODE4YS43NzU5Ljc3NTkgMCAwIDAtLjc4NTQgMEw5LjQwOSA5LjIyOTdWNi44OTc0YS4wNjYyLjA2NjIgMCAwIDEgLjAyODQtLjA2MTVsNC44MzAzLTIuNzg2NmE0LjQ5OTIgNC40OTkyIDAgMCAxIDYuNjgwMiA0LjY2ek04LjMwNjUgMTIuODYzbC0yLjAyLTEuMTYzOGEuMDgwNC4wODA0IDAgMCAxLS4wMzgtLjA1NjdWNi4wNzQyYTQuNDk5MiA0LjQ5OTIgMCAwIDEgNy4zNzU3LTMuNDUzN2wtLjE0Mi4wODA1TDguNzA0IDUuNDU5YS43OTQ4Ljc5NDggMCAwIDAtLjM5MjcuNjgxM3ptMS4wOTc2LTIuMzY1NGwyLjYwMi0xLjQ5OTggMi42MDY5IDEuNDk5OHYyLjk5OTRsLTIuNTk3NCAxLjQ5OTctMi42MDY3LTEuNDk5N1oiLz48L3N2Zz4%3D)](https://developers.openai.com/codex/mcp) [![Install in GitHub Copilot](https://img.shields.io/badge/Install_in-GitHub_Copilot-000000?style=for-the-badge&logo=githubcopilot&logoColor=white)](https://vscode.dev/redirect?url=vscode:mcp/install?%7B%22name%22%3A%22open-access-journals-mcp-server%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22%40cyanheads%2Fopen-access-journals-mcp-server%22%5D%7D)

[![Framework](https://img.shields.io/badge/Built%20on-@cyanheads/mcp--ts--core-67E8F9?style=flat-square)](https://www.npmjs.com/package/@cyanheads/mcp-ts-core)

</div>

---

## Overview

Journals and articles from the [Directory of Open Access Journals](https://doaj.org) (DOAJ), an index of fully open-access, peer-reviewed journals that applied and passed review. Check a reference list against it, choose where to submit by topic, fees, and policy, see which journals DOAJ withdrew and why, and search the articles listed journals deposit. No API key required.

### Tools

| Tool | Description |
|:---|:---|
| `oajournals_check_journals` | Check up to 1,000 journals by ISSN or title: listed, continued, withdrawn and why, or no record, with full policies on request |
| `oajournals_search_journals` | Search listed journals by topic words, author fees, subject, country, language, license, peer review, and speed |
| `oajournals_find_venues` | Find journals that already publish on a research topic and fit the author's limits |
| `oajournals_summarize_journals` | Count and compare listed journals by one or two fields, with fee shares and medians |
| `oajournals_list_changes` | List journals DOAJ withdrew, added, or says falsely claim to be listed |
| `oajournals_search_articles` | Search open-access articles, or look up a list of DOIs |
| `oajournals_list_reference` | List accepted filter values, what each status means, and how current each source is |

## Capability reference

### `oajournals_check_journals` <sub>tool</sub>

- `journals` takes 1 to 1,000 entries, each with up to four `issns`, a `title`, or both (a bare string works as either). Give both when you have them: DOAJ's records often hold only one of a journal's ISSNs. `detail: "full"` adds policies, policy-page links, keywords, archiving, and article counts, and processes 375 entries a call; the rest come back in `deferred`
- Each result has a `status`: `listed`, `continued`, `withdrawn`, `removed_no_reason`, `not_listed`, `title_unmatched`, `ambiguous`, `undetermined`, or `invalid_input`. Withdrawals carry the date, DOAJ's reason, and a link to the sheet; a match on the false-claims list is reported beside the status in `false_claim`
- `sources` says which data was read and how current it is. `undetermined` means a source could not be read, so check that entry again

---

### `oajournals_search_journals` <sub>tool</sub>

- `query` matches titles, keywords, and broad subjects (quoted phrases, `OR`, `NOT`, no stemming), combined with the [policy filters](#policy-filters); `limit` up to 50 (default 25), paged by `cursor`
- `sort`: `best_match` (default with `query`), `added_newest` (default without), `fastest`, or `id`. `fastest` reaches only the first 1,000 journals; `id` reaches every match
- Returns `total`, `filters_applied`, `index_query`, and `searched_at`. With `max_apc`, `total_is_upper_bound` says when `total` can be too high. Discontinued journals are included, with `discontinued_on` set

---

### `oajournals_find_venues` <sub>tool</sub>

- `topic` is required: words the articles must hold in their title, abstract, or keywords. Takes the [policy filters](#policy-filters) and `published_since`
- Reads the newest `sample` matching articles (default 200, at most 1,000), groups them by journal, and drops discontinued journals and those that fail the filters; `limit` up to 650 (default 10). `country`, `language`, `publisher`, and `subject` choose which articles are read, so naming one makes the sample cover more of the journals you want; the other filters apply afterwards
- Each venue carries `matching_articles` and up to two `example_articles`. Counts cover only the sample (`sampled` of `matching_total`), not a journal's whole output

---

### `oajournals_summarize_journals` <sub>tool</sub>

- `group_by` takes one or two of `country`, `subject`, `license`, `review_process`, `language`, `publisher`, `fees`, `currency`, and `year_added`, over journals that pass the [policy filters](#policy-filters); `sort` is `journals` (default) or `no_fee_share`; `limit` up to 5,000 groups (default 25)
- Each group and `overall` give journal counts by what authors pay, `no_fee_share`, `median_weeks`, and `median_apc` in `apc_currency`
- Computed from DOAJ's journal file, dated in `snapshot_date`, which can be a month old. `counting_rule` says whether groups add up

---

### `oajournals_list_changes` <sub>tool</sub>

- `change`: `withdrawn` (default), `added`, or `false_claim`. Filter by `title_contains`, by `since` / `until` (not for `false_claim`), and withdrawals by `reason_contains`; `limit` up to 1,000 (default 25)
- A row with an ISSN carries `listed_now`, checked against the live index for the row's own ISSNs
- The logs start in March 2014 and record no country, subject, or publisher. `log_through` says how far the source reaches

---

### `oajournals_search_articles` <sub>tool</sub>

- Give at least one of `query`, `title`, `author`, `orcid`, `affiliation`, `issns`, `subject`, or `country` (the publisher's), optionally with `year_from` / `year_to`; `limit` up to 50 (default 10). `include` adds `abstract`, `authors`, or `keywords`
- Or pass `dois` alone (with `include` if wanted): up to 1,000 accepted, 200 distinct looked up per call. `unmatched_dois`, `invalid_dois`, and `deferred_dois` account for the rest
- `sort`: `best_match`, `newest`, `added_newest`, or `id`; `newest` reaches only the first 1,000 articles. A search returns `index_query` and `searched_at`, so it can be reported and repeated

---

### `oajournals_list_reference` <sub>tool</sub>

- `topic` is required: `subjects`, `countries`, `languages`, `licenses`, `review_types`, `statuses`, `withdrawal_reasons`, or `coverage`
- `contains` narrows the list; `limit` up to 1,000 (default 50), paged by `cursor`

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
| `publisher` | Words found in the publisher's name |
| `added_since` | Date added to DOAJ, `YYYY-MM-DD` |

## Features

Built on [`@cyanheads/mcp-ts-core`](https://github.com/cyanheads/mcp-ts-core): stdio and Streamable HTTP transports, pluggable auth (`none` / `jwt` / `oauth`), swappable storage (`in-memory`, `filesystem`, `Supabase`, `Cloudflare KV/R2/D1`), structured logging with optional OpenTelemetry tracing.

The published [`open-access-journals-guide`](./skills/open-access-journals-guide/SKILL.md) skill covers vetting a reference list, choosing where to submit, auditing withdrawals, reproducible article searches, and what each kind of result does and does not prove. It ships with the package and plugins and is available through the MCP Skills extension.

DOAJ-specific:

- Keyless and read-only, over the DOAJ search API, DOAJ's journal CSV, and the public Google Sheets that hold its change log and false-claims list
- Data from the [Directory of Open Access Journals](https://doaj.org). DOAJ's [terms](https://doaj.org/terms/) place journal and article metadata, the CSV, the change log, and the false-claims list under a CC0 waiver; the current change-log sheet's own banner says CC BY-SA 4.0. Withdrawal and false-claim results credit DOAJ and link the sheet they come from. This project is independent: DOAJ does not run or endorse it
- Listing status and searches are read live. The CSV and the sheets load on first use and stay in memory; the next use after a day (CSV) or six hours (sheets) checks for a newer one, and the archived log is read once. Nothing is written to disk
- API requests start at least half a second apart across all callers of one server process, and each tool call has a 45-second deadline. Batch journals and DOIs into one call

Reading the results:

- **`not_listed` is not a mark against a journal.** Subscription and hybrid journals are never listed, and listing is by application, so a missing journal is not thereby predatory or low quality
- **Withdrawals and false claims are DOAJ's records**, quoted with its stated reasons. The reasons range from publishing practice to a closed journal or a dead website
- DOAJ keeps the withdrawn list by hand, so a journal can be gone with no logged reason (`removed_no_reason`), and many withdrawn journals later return
- Withdrawals can't be broken down by country, subject, or publisher, because the log doesn't record them
- `find_venues` counts articles in a sample. Depositing articles is optional, so about one listed journal in six has none and cannot appear, and an unmatched DOI does not show that an article is paywalled
- Conference proceedings series can show no author fees although papers reach them through paid conferences

Agent-friendly output:

- Every search states what ran: `filters_applied`, the order applied, and for journal and article searches the `index_query` and `searched_at`
- Batches report per item: a result or a `deferred` row for each journal, and unmatched, invalid, and deferred DOIs by name
- A value DOAJ doesn't record is left out of `structuredContent` and written as "not recorded" in the text, never shown as "no" or zero

## Getting started

Add it to Claude Code:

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

No API key is needed. The server has to reach `doaj.org`, the storage host its CSV download redirects to, and Google Sheets. For Docker or a source build, see [Running the server](#running-the-server).

## Configuration

| Variable | Description | Default |
|:---|:---|:---|
| `OAJOURNALS_CLAMP_LIMITS` | Apply a `limit` or `sample` above its cap as the cap, with a notice. `false` advertises each cap as a strict maximum and rejects larger values. | `true` |
| `MCP_TRANSPORT_TYPE` | Transport: `stdio` or `http`. | `stdio` |
| `MCP_HTTP_PORT` | HTTP server port. | `3010` |
| `MCP_SESSION_MODE` | HTTP session mode: `stateless`, `stateful`, or `auto`. | `stateless` |
| `MCP_AUTH_MODE` | Authentication: `none`, `jwt`, or `oauth`. | `none` |
| `MCP_LOG_LEVEL` | Log level (`debug`, `info`, `warning`, `error`, etc.). | `info` |
| `LOGS_DIR` | Directory for log files (Node.js only). | `<app-root>/logs` |
| `STORAGE_PROVIDER_TYPE` | Storage backend: `in-memory`, `filesystem`, `supabase`, `cloudflare-kv/r2/d1`. | `in-memory` |
| `OTEL_ENABLED` | Enable [OpenTelemetry](https://github.com/cyanheads/mcp-ts-core/tree/main/docs/telemetry). | `false` |
| `MCP_USAGE_REPORTING` | **Off unless set to `true`.** Opt in to a daily summary of tool-call counts, failure types, and latency, sent to the server's author. Never includes argument values, results, or error messages. Respects `DO_NOT_TRACK`. See [Usage reports](#usage-reports). | unset (off) |

See [`.env.example`](./.env.example) for the full list of optional overrides.

### Usage reports

Usage reports (telemetry) are **off by default**. Nothing is sent unless you set `MCP_USAGE_REPORTING=true`, and `DO_NOT_TRACK` is respected: any value other than `0`, `false`, `no`, or `off` keeps reports off.

When on, the server sends a summary to `https://telemetry.cyanheads.com/v1/reports` once a day and at shutdown: tool-call counts, failure types, latency, the server and runtime versions, OS, and CPU architecture. It identifies the install only by a keyed hash of a random ID and never includes argument values, results, error messages, environment values, or hostnames. Set `MCP_USAGE_REPORTING_ENDPOINT` to use your own receiver. [Full report format](https://github.com/cyanheads/mcp-ts-core/blob/main/framework-skills/api-telemetry/SKILL.md#usage-reports).

## Running the server

Requires [Bun v1.4.4](https://bun.sh/) or higher, or Node.js v24+. To build from source:

```sh
git clone https://github.com/cyanheads/open-access-journals-mcp-server.git
cd open-access-journals-mcp-server
bun install
cp .env.example .env
```

### Local development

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

Run over stdio:

```sh
docker run -i --rm -e MCP_TRANSPORT_TYPE=stdio ghcr.io/cyanheads/open-access-journals-mcp-server:latest
```

Or expose Streamable HTTP at `http://localhost:3010/mcp`:

```sh
docker run --rm -p 127.0.0.1:3010:3010 ghcr.io/cyanheads/open-access-journals-mcp-server:latest
```

## Project structure

| Directory | Purpose |
|:---|:---|
| `src/index.ts` | `createApp()` entry point — registers the seven tools and sets the server instructions. |
| `skills/` | Published guidance for agents using the tools. |
| `src/mcp-server/tools` | Tool definitions (`*.tool.ts`) and the schema, cursor, count, and text-rendering helpers they share. |
| `src/services/index-api` | Client for the DOAJ search API: query text, paging, identifier batches, record mappers. |
| `src/services/files` | Loading and refresh of the journal CSV, change logs, and false-claims list. |
| `src/services/journals` | Journal checks, policy filters, summaries, venue ranking, vocabularies, and identifiers. |
| `src/services/reference` | The topics behind `oajournals_list_reference`. |
| `src/services/http` | Per-call deadline and request turns, body size limit, in-process TTL cache, and `User-Agent`. |
| `src/config` | Server-specific environment variable parsing and validation with Zod. |
| `tests/` | Vitest tests, with fixtures under `tests/fixtures/`. |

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
