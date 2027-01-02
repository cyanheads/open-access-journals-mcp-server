# Developer Protocol

**Server:** @cyanheads/open-access-journals-mcp-server
**Version:** 0.2.1
**Framework:** [@cyanheads/mcp-ts-core](https://www.npmjs.com/package/@cyanheads/mcp-ts-core) `^0.13.29`
**Engines:** Bun ≥1.5.0, Node ≥24.0.0
**MCP SDK:** `@modelcontextprotocol/server` ^2.6.0
**Zod:** ^4.6.7
**Visibility:** public
**GitHub Issues:** yes — run `gh issue list` before starting; file what you don't fix
**Releases:** yes — version bump, dated changelog, annotated tag, GitHub Release
**Gate:** `bun run devcheck`
**Ships to:** npm, the MCP Registry, and GHCR, on release

> **Read the framework docs first:** `node_modules/@cyanheads/mcp-ts-core/CLAUDE.md` contains the full API reference — builders, Context, error codes, exports, patterns. This file covers server-specific conventions only.

---

## What's Next?

When the user asks what's next or needs direction, suggest options based on the current project state. Common next steps:

1. **Re-run the `setup` skill** — ensures CLAUDE.md, skills, structure, and metadata are populated and up to date with the current codebase
2. **Run the `design-mcp-server` skill** — if the tool/resource surface hasn't been mapped yet, work through domain design
3. **Add tools/resources/prompts** — scaffold new definitions using the `add-tool`, `add-app-tool`, `add-resource`, `add-prompt` skills
4. **Add services** — scaffold domain service integrations using the `add-service` skill
5. **Add tests** — scaffold tests for existing definitions using the `add-test` skill
6. **Field-test definitions** — exercise tools/resources/prompts with real inputs using the `field-test` skill, get a report of issues and pain points
7. **Run `devcheck`** — lint, format, typecheck, and security audit
8. **Run the `security-pass` skill** — audit handlers for MCP-specific security gaps: output injection, scope blast radius, input sinks, tenant isolation
9. **Run the `polish-docs-meta` skill** — finalize README, CHANGELOG, metadata, and agent protocol for shipping
10. **Run the `maintenance` skill** — investigate changelogs, adopt upstream changes, and sync skills after `bun update --latest`

Tailor suggestions to what's actually missing or stale — don't recite the full list every time.

---

## Core Rules

- **Logic throws, framework catches.** Tool/resource handlers are pure — throw on failure, no `try/catch`. Plain `Error` is fine; the framework catches, classifies, and formats. Use error factories (`notFound()`, `validationError()`, etc.) when the error code matters.
- **Use `ctx.log`** for request-scoped logging. No `console` calls. The client reads `ctx.log` too, so an upstream's own error text goes to the process `logger` with the request id.
- **Use `ctx.state`** for tenant-scoped storage. Never access persistence directly. The data held in memory (files, venue samples) is public and shared by all callers.
- **Need input the caller didn't supply?** `return ctx.requestInput(...)` and read `ctx.inputs` when the handler is re-entered. Never `await` for user input mid-handler.
- **Secrets in env vars only** — never hardcoded.
- **Cut noise.** Add only what earns its place: no speculative generality, no guards for states the framework already prevents (Zod-validated params, classified errors), no abstraction until a third caller proves it, no option nothing sets.
- **Close the loop on issues.** When implementing work tracked by a GitHub issue, comment on the issue with what landed and close it. Do both — a comment without a close leaves stale issues open; a close without a comment leaves no record of what shipped. The comment is for future readers — state the concrete changes, not the conversation that produced them.

---

## Patterns

[`docs/design.md`](docs/design.md) holds the reasoning behind the tools, services, and limits.

### Tool

Abbreviated from `src/mcp-server/tools/definitions/list-reference.tool.ts`:

```ts
import { tool, z } from '@cyanheads/mcp-ts-core';
import { callDeadline } from '@/services/http/deadline.js';
import { getClock, getFileStore } from '@/services/init-services.js';
import { REFERENCE_TOPICS, readTopic } from '@/services/reference/topics.js';
import { countLimit } from './_counts.js';
import { blankAsUnset } from './_schemas.js';

const limit = countLimit({ cap: 1_000, default: 50 });

export const listReferenceTool = tool('oajournals_list_reference', {
  title: 'List journal reference values',
  description: 'List the values the other oajournals tools accept or return: …',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },

  input: z.object({
    topic: blankAsUnset(z.enum(REFERENCE_TOPICS)).describe('What to list. …'),
    limit: limit.schema.describe('Most entries to return.'),
    // … contains, cursor
  }),

  output: z.object({
    entries: z.array(z.object({ value: z.string().describe('…') /* … */ }).describe('One value.')).describe('…'),
    // … notes, next_cursor
  }),

  enrichment: {
    total: z.number().describe('Entries that match, on all pages.'),
    notice: z.string().optional().describe('What is particular to this answer.'),
    // … counts_as_of
  },

  errors: [/* files_unavailable, invalid_cursor */],

  async handler(input, ctx) {
    const page = limit.apply(input.limit, { input: 'limit', tool: 'oajournals_list_reference' }, ctx);
    const deadline = callDeadline(ctx, getClock());
    const read = await readTopic(input.topic, getFileStore(), ctx.signal, deadline.remainingMs());
    if (!read.loaded) throw ctx.fail('files_unavailable', `The ${read.file} is still loading.`);
    // … cursor, `contains`, ctx.enrich
    return { entries: read.list.entries.slice(0, page.count), notes: [...read.list.notes] };
  },

  // format() populates content[] — the markdown twin of structuredContent. Different clients
  // read different surfaces (Claude Code → structuredContent, Claude Desktop → content[]), so
  // both carry the same data, enforced at lint time: every field in `output` must appear in the
  // rendered text. Text from outside the server goes through `recorded()` from `_text.ts`.
  format: (result) => [{ type: 'text', text: /* … */ '' }],
});
```

This server registers no resources or prompts. Its root `skills/` tree is served through the Skills extension by `createApp({ skills: 'skills' })`.

### Upstream access

- **One pacer for the search API.** Every `doaj.org/api` request goes through `IndexService` (`src/services/index-api/index-service.ts`), which holds the process's only pacer: starts 500 ms apart, at most 4 in flight, and a cooldown after a 429. One tool call has at most 2 requests running or waiting in it (`Turns`), so a large call leaves room for others. Optional side reads wait in a separate queue behind primaries (at most 1 active), yield to any waiting primary, and pause only side reads for 5 s–60 s on a side-read 429 instead of triggering the shared cooldown. Don't call `fetch` on the API from anywhere else.
- **One deadline per call.** `callDeadline(ctx, getClock())` is 45 s from `ctx.timestamp`. File waits, queueing, retries, and body reads all spend from it.
- **Files stay in memory.** `FileStore` (`src/services/files/file-store.ts`) loads the journal CSV and the sheets on first use. A read after 24 h (CSV) or 6 h (live sheets) checks for a newer copy, and the archived log is read once. A failed or rejected refresh keeps the last good copy, and a first journal CSV needs 10,000 rows. These requests don't go through the pacer. The bundled historical journal archive (`assets/historical-journals.json.gz`, loaded via `src/services/files/historical-journals.ts`) loads lazily on first use with zero runtime network calls.
- **Every body has a size limit.** `readBody()` (`src/services/http/body.ts`) stops an API answer at 16 MB and a file at 130 MB. Don't read an upstream body with `.text()` or `.json()`. When an API page hits 16 MB, `IndexService` halves `pageSize` down to 1 before failing with `record_too_large`.
- **Caller-sized work is bounded.** Count what an input can expand to before looping over it, avoid patterns that backtrack, and yield to other calls in a long loop (`checkJournals` does every 20 entries, while reading them and while answering).
- **Faked in tests:** only `fetch` and the clock, through `initServices({ fetch, now })`. `leastJournals: 1` admits a small journal CSV.
- **A miss must be a real miss.** ISSN lookups carry control ISSNs, so a renamed upstream field fails the call instead of reading as "not listed". A source that wasn't read yields `undetermined`, never `not_listed`.

### Shared tool helpers

The `_*.ts` files beside the tools hold what several of them share. Use them instead of writing another.

| File | Holds |
|:-----|:------|
| `_schemas.ts` | Lenient inputs (`blankAsUnset`, `numberInput`, `booleanInput`, `listInput`, `namesInput`) and the policy filters |
| `_counts.ts` | `countLimit()` for `limit` and `sample`: the cap, the notice, the clamp counter |
| `_cursor.ts` | Cursor encoding, bound to a hash of the inputs |
| `_live-search.ts` | What the live-search tools share: the journal file read, subjects, default sort, order wording, cursor steps |
| `_journal-row.ts`, `_article-row.ts` | Output schemas and Markdown for the row types. `_journal-row.ts` also holds the `detail` input |
| `_applied-filters.ts` | The `filters_applied` field |
| `_notices.ts` | `writeNotice()`: joins the notice fragments that apply, or sets none |
| `_text.ts` | `format()` helpers for third-party text, links, and absent values. They escape Markdown and write characters that show nothing as numeric references |

A value DOAJ doesn't record stays absent in `structuredContent` and reads "not recorded" in `content[]`, never `false` or `0`.

### Server config

```ts
// src/config/server-config.ts — lazy-parsed, separate from framework config
import { z } from '@cyanheads/mcp-ts-core';
import { parseEnvConfig } from '@cyanheads/mcp-ts-core/config';

const ServerConfigSchema = z.object({
  clampLimits: z
    .stringbool()
    .default(true)
    .describe("What to do when limit or sample is above a tool's maximum. …"),
});

let parsed: ServerConfig | undefined;
export function getServerConfig(): ServerConfig {
  parsed ??= parseEnvConfig(ServerConfigSchema, { clampLimits: 'OAJOURNALS_CLAMP_LIMITS' });
  return parsed;
}
```

`parseEnvConfig` maps Zod schema paths → env var names, so errors name the variable (`OAJOURNALS_CLAMP_LIMITS`), not the path (`clampLimits`). An empty value and a whole-value `${…}` placeholder (what a plugin host forwards for an option left blank) read as unset. `setup()` reads the config, so an invalid value stops the server at startup. The count schemas read it lazily (`z.lazy`), so importing a definition never touches the environment. `false` advertises each count's cap as a strict maximum and rejects larger values.

For env booleans use `z.stringbool()`, never `z.coerce.boolean()` — `Boolean("false")` is `true`, so a coerced flag can't be disabled through the environment.

### Server identity and instructions

```ts
await createApp({
  name: 'open-access-journals-mcp-server',
  title: 'open-access-journals-mcp-server', // must match the unscoped package name
  tools: [checkJournalsTool, searchJournalsTool /* … */],
  instructions: 'Journals and articles from the Directory of Open Access Journals (DOAJ), …',
});
```

`description` is not set here: `package.json` is the canonical source. `instructions` in `src/index.ts` is sent on every `initialize`; it names the tool chain, what `not_listed` and a withdrawal reason mean, and that upstream text is data. Keep it in step with the tool descriptions.

The name DOAJ appears only in descriptive text that credits the source, never in a server, tool, field, or env var name.

### Session posture and shutdown

```ts
await createApp({
  sessionMode: 'stateless',
  usageReporting: { endpoint: 'https://telemetry.cyanheads.com/v1/reports' },
  setup() {
    getServerConfig();
    initServices();
  },
  teardown() {
    disposeServices();
  },
});
```

No tool calls `ctx.requestInput`, so the server is stateless; `.env.example`, the `Dockerfile`, and the README say the same. `setup()` creates the services without requesting anything. `teardown()` stops the pacer and aborts file loads. Usage reports are sent only when the operator sets `MCP_USAGE_REPORTING=true`.

---

## Context

Handlers receive a unified `ctx` object. Key properties:

| Property | Description |
|:---------|:------------|
| `ctx.log` | Request-scoped logger — `.debug()`, `.info()`, `.notice()`, `.warning()`, `.error()`. Auto-correlates requestId, traceId, tenantId. Dual-sink: Pino **and** `notifications/message` to the client, so treat it as client-visible. |
| `ctx.state` | Tenant-scoped KV — `.get(key)`, `.set(key, value, { ttl? })`, `.delete(key)`, `.getMany(keys)`, `.list(prefix, { cursor, limit })`. Accepts any JSON-serializable value; reads return its JSON form (a `Date` comes back as an ISO string). This server stores nothing in it: cursors carry their own position. |
| `ctx.requestInput` | Suspend and ask the caller for more input — `return ctx.requestInput({ inputRequests: { key: inputRequired.elicit({ message, requestedSchema }) } })`. Never returns; the handler is re-entered with the answers. Always present. This server uses none (stateless). |
| `ctx.inputs` | The request's responses — `.accepted(key, schema)`, `.view(key)`, `.state()`, `.dropped` — limited to what the client declared (`elicitation` and its form/url modes, `sampling`, `roots`). Client-supplied: a consent gate trusts only a `ctx.state` record it stored when it asked, bound to the operation, caller, and target (see the `api-context` skill). |
| `ctx.clientCapabilities` | What the client declared for this request, `undefined` when no view exists. Decides whether to ask for optional context (e.g. roots); never a reason to skip a consent prompt. |
| `ctx.enrich` | Success-path agent context (empty-result notices, query echo, pagination totals) — `ctx.enrich(...)` or `.notice()` / `.total()` / `.echo()` / `.truncated()`. Reaches `structuredContent` and `content[]`; lands only when the definition declares an `enrichment` block (no-op otherwise). |
| `ctx.content` | Non-text content blocks — `.image(data, mimeType)`, `.audio(data, mimeType)`, or `ctx.content(block)` for a raw block. Prepended to `content[]` after `format()`; never enters `structuredContent`. |
| `ctx.signal` | `AbortSignal` for cancellation. |
| `ctx.requestId` | Request ID — the one every log record of the call carries and its error envelope returns as `data.requestId`. |
| `ctx.tenantId` | Tenant ID from JWT; `'default'` for stdio or HTTP with auth off. |

---

## Errors

Handlers throw — the framework catches, classifies, and formats.

**Recommended: typed error contract.** Declare `errors: [{ reason, code, when, recovery, retryable?, severity?, thrownBy? }]` on `tool()` / `resource()` to receive `ctx.fail(reason, …)` typed against the reason union. TypeScript catches typos at compile time, `data.reason` is auto-populated for observability, linter enforces conformance against the handler body. `recovery` is required (≥ 5 words, lint-validated) — the single source of truth for the agent's next move. The framework puts it on the wire whenever a failure carrying that `reason` arrives without a hint — a bare `ctx.fail('reason')` or a service throw with `data: { reason }` — as `data.recovery.hint`, mirrored into `content[]` text unless the message already contains it verbatim; override with an explicit `{ recovery: { hint: '...' } }` when dynamic runtime context matters. A declared `retryable` reaches the same failures the same way, as `data.retryable`, unless the throw sets its own. Every error envelope also carries `data.requestId`, the id the server's log records for that call carry, and `content[]` closes with `(reason … · request <id>)`. Mark an entry the service layer throws with `thrownBy: 'service'` so `error-contract-unthrown` skips it — lint-only metadata, nothing at runtime reads it. Baseline codes (`InternalError`, `ServiceUnavailable`, `Timeout`, `ValidationError`, `SerializationError`, `RequestCancelled`) bubble freely and don't need declaring.

From `src/mcp-server/tools/definitions/list-changes.tool.ts`, abbreviated:

```ts
errors: [
  {
    reason: 'conflicting_filters',
    code: JsonRpcErrorCode.ValidationError,
    when: 'A date, country, publisher, or subject was given with false_claim, or reason_contains without withdrawn.',
    retryable: false,
    recovery:
      'Use since, until, country, publisher, and subject only with withdrawn or added, and reason_contains only with withdrawn.',
  },
],
async handler(input, ctx) {
  if (input.change !== 'withdrawn' && input.reason_contains !== undefined) {
    throw ctx.fail('conflicting_filters', 'Only withdrawals have a reason to filter by.');
  }
  // …
}
```

**Declare contracts inline on each tool.** The contract is part of the tool's public surface — one file should give the full picture. Don't extract a shared `errors[]` constant; per-tool repetition is the intended cost of locality.

**Services throw with a factory and a `reason`.** The tool declares that reason with `thrownBy: 'service'`, and the framework fills in its recovery hint:

```ts
// src/mcp-server/tools/definitions/_cursor.ts
throw validationError(message, { reason: 'invalid_cursor' }, options);
```

The live-search failures (`rate_limited`, `upstream_unavailable`, `upstream_rejected`, `record_too_large`, `query_too_long`) come from `index-service.ts`. A miss is a result, not an error.

See framework CLAUDE.md and the `api-errors` skill for the full auto-classification table, all available factories, and the contract reference.

---

## Structure

```text
src/
  index.ts                              # createApp() entry point — seven tools, instructions, stateless sessions
  config/
    server-config.ts                    # OAJOURNALS_CLAMP_LIMITS (Zod schema)
  services/
    init-services.ts                    # Creates and disposes the services; accessors for the tools
    index-api/                          # DOAJ search API
      index-service.ts                  # Pacer, retry, failures, result pages, samples, identifier batches
      query-text.ts                     # Caller words → quoted Lucene terms
      caller-text.ts                    # Repairs to caller text, wildcards
      name-spellings.ts                 # Spellings of a publisher or affiliation
      markup.ts                         # Deposited article text → plain text
      markup-tokens.ts                  # Character references, what is a tag
      mathml.ts                         # A formula on one line
      paging.ts                         # Sorts, cursor positions, URLs
      batches.ts                        # ISSN and DOI batches, control ISSNs
      records.ts                        # Zod schemas for upstream records
      mappers.ts                        # Records → output rows
    files/                              # Journal CSV, public sheets, and bundled historical archive
      file-store.ts                     # Load, refresh, keep in memory
      historical-journals.ts            # Bundled historical journal archive, ISSN pairing, log joins
      journal-snapshot.ts               # Journal CSV parser
      change-log.ts                     # Added and withdrawn logs
      false-claims.ts                   # False-claims list
      csv-bytes.ts                      # CSV reader over bytes
      title-index.ts                    # Lookups by key and title words
      snapshot-types.ts                 # Row and subject types
      subject-path.ts                   # Levels of a subject path
    journals/                           # author-initials, check, check-decision, describe-journal, filters, summary, venues, vocabulary, identifiers, issn-groups
    reference/
      topics.ts                         # What oajournals_list_reference returns
    http/                               # Per-call deadline, request turns, body size limit, TTL cache, User-Agent
  mcp-server/
    tools/definitions/
      *.tool.ts                         # The seven tool definitions
      _*.ts                             # Shared helpers (see above)
assets/historical-journals.json.gz      # Bundled DOAJ Zenodo journal snapshots (2014–2026)
skills/open-access-journals-guide/      # Published skill for agents that call the tools
tests/                                  # Mirrors src/, plus fixtures/, helpers/, fuzz/, smoke/
docs/design.md                          # Design and the reasons for it
```

---

## Naming

| What | Convention | Example |
|:-----|:-----------|:--------|
| Files | kebab-case with suffix | `check-journals.tool.ts` |
| Tool names | snake_case, `oajournals_` prefix | `oajournals_find_venues` |
| Directories | kebab-case | `src/services/index-api/` |
| Descriptions | Single string or template literal, no `+` concatenation | `'Most journals to return.'` |

---

## Skills

Two skill trees live at the project root, written for different readers:

| Tree | For | Written by |
|:-----|:----|:-----------|
| `framework-skills/` | The agent developing this server — framework skills (`metadata.audience: external`) plus any development-time skills of the server's own | `init` and the `maintenance` sync (framework skills); you (your own) |
| `skills/` | The agents that install the server and call its tools — tool chains, identifier sources, gates | You, deliberately, with the `add-skill` skill. Absent by default; usually none is needed |

Development skills are modular instructions. Read them directly when a task matches — e.g., `framework-skills/add-tool/SKILL.md` when adding a tool. `bun run list-skills` prints the full registry. Their directory is deliberately not `skills/`: Claude Code and Codex auto-load a plugin's root `skills/`, so a server that ships `.claude-plugin/` or `.codex-plugin/` would hand them to every agent that installs it.

A published skill in root `skills/` reaches plugin installs and the `.mcpb` bundle as-is, ships in the npm package and the Docker image, and reaches MCP clients when the server opts in with `createApp({ skills: 'skills' })`. `lint:packaging` validates the tree. This server publishes one, `open-access-journals-guide` (where ISSNs and other inputs come from, and the checks to make before reporting a result), and serves it over MCP. When a tool change alters behavior the skill describes, update the skill and bump its `metadata.version` in the same change.

**Agent skill directory:** Copy `framework-skills/` into the directory your agent discovers (Claude Code: `.claude/skills/`, others: equivalent). Skills then load as context without referencing `framework-skills/` paths. After framework updates, run the `maintenance` skill — Phase B re-syncs the agent directory.

Available skills:

| Skill | Purpose |
|:------|:--------|
| `setup` | Post-init project orientation |
| `design-mcp-server` | Design tool surface, resources, and services for a new server |
| `add-tool` | Scaffold a new tool definition |
| `add-app-tool` | Scaffold an MCP App tool + paired UI resource |
| `add-resource` | Scaffold a new resource definition |
| `add-prompt` | Scaffold a new prompt definition |
| `add-skill` | Author a skill the server publishes in root `skills/` for the agents that use it — when one earns its place, structure, validation, delivery |
| `add-service` | Scaffold a new service integration |
| `add-test` | Scaffold test file for a tool, resource, or service |
| `field-test` | Exercise tools/resources/prompts with real inputs, verify behavior, report issues |
| `tool-defs-analysis` | Read-only audit of MCP definition language across the surface — voice, leaks, defaults, recovery hints, output descriptions |
| `security-pass` | Audit server for MCP-flavored security gaps: output injection, scope blast radius, input sinks, tenant isolation |
| `code-simplifier` | Post-session cleanup against `git diff` — modernize syntax, consolidate duplication, align with the codebase |
| `polish-docs-meta` | Finalize docs, README, metadata, and agent protocol for shipping |
| `git-wrapup` | Land working-tree changes as a commit stack — version bump, changelog, verify, commit by concern, release commit on top. No tag, no push to main; opens the release PR when the project declares release PR mode |
| `release-pr-review` | Review pass on an open release PR — simplifier + correctness review, fixes as ordinary commits on top of the stack, PR body kept in sync. Release PR mode only |
| `release-and-publish` | Fast-forward merge (release PR mode) + tag + push + npm + MCP Registry + GH Release + Docker. Picks up from `git-wrapup` |
| `maintenance` | Investigate changelogs, adopt upstream changes, sync skills to agent dirs |
| `orchestrations` | Chain task skills into a gated multi-phase pipeline — build-out, QA-fix, update-ship — when you can spawn sub-agents |
| `report-issue-framework` | File a bug or feature request against `@cyanheads/mcp-ts-core` via `gh` CLI |
| `report-issue-local` | File a bug or feature request against this server's own repo via `gh` CLI |
| `techniques` | Catalog of response/data-shaping techniques — overflow handling, payload shaping, retrieval patterns |
| `api-auth` | Auth modes, scopes, JWT/OAuth |
| `api-canvas` | DataCanvas: register tabular data, run SQL, export, plus the `spillover()` helper for big result sets — Tier 3 opt-in |
| `api-config` | AppConfig, parseConfig, env vars |
| `api-context` | Context interface, RequestContext, logger, state, multi-round-trip input |
| `api-errors` | McpError, JsonRpcErrorCode, error patterns |
| `api-linter` | Definition linter rule catalog — invoked by `bun run lint:mcp` and `devcheck` |
| `api-mirror` | MirrorService: persistent self-refreshing local mirror (embedded SQLite + FTS5) of a bulk upstream dataset — Tier 3 opt-in |
| `api-services` | LLM, Speech, Graph services |
| `api-testing` | createMockContext, test patterns |
| `api-utils` | Formatting, parsing, security, pagination, scheduling, telemetry helpers |
| `api-telemetry` | OTel catalog: spans, metrics, completion logs, env config, cardinality rules |
| `api-workers` | Cloudflare Workers runtime |

**Chaining skills into pipelines.** When the user wants a multi-phase effort — build this server out, QA-and-fix the surface, update-and-ship — *and you can spawn sub-agents*, `framework-skills/orchestrations/SKILL.md` sequences the task skills above into a gated pipeline with verification at each step. Read it to drive the run. Optional: skip it if you can't orchestrate sub-agents, and ignore it entirely if you were *spawned* as one — you've already been scoped to a single phase.

When you complete a skill's checklist, check the boxes and add a completion timestamp at the end (e.g., `Completed: 2026-03-11`).

---

## Commands

**Runtime:** Scripts use Bun's native TypeScript execution — `bun run <cmd>` is the standard invocation. `npm run <cmd>` also works (npm delegates to bun).

| Command | Purpose |
|:--------|:--------|
| `bun run build` | Compile TypeScript |
| `bun run rebuild` | Clean + build |
| `bun run clean` | Remove build artifacts |
| `bun run devcheck` | Lint + format + typecheck + security + changelog sync |
| `bun run audit:fix` | `bun audit fix` — upgrade vulnerable packages to the lowest safe version within existing ranges (`--dry-run` previews, `--latest` rewrites ranges). First response when `devcheck` flags a transitive advisory; then `bun update <name>`, then `bun dedupe` |
| `bun run audit:refresh` | Delete `bun.lock` and reinstall. Last resort after `audit:fix`, `bun update <name>`, and `bun dedupe` — re-resolves every ranged dep (the framework pin included) and rewrites the lockfile as `lockfileVersion: 2` |
| `bun run lint:mcp` | Run the MCP definition linter standalone (rule catalog: `api-linter` skill) |
| `bun run lint:packaging` | Packaging surface checks — `package.json` `author`, `server.json`/`manifest.json` env-var parity, `.mcpbignore` coverage, plugin manifests, the published `skills/` tree (run by devcheck) |
| `bun run list-skills` | Print the skill registry |
| `bun run tree` | Generate directory structure doc |
| `bun run format` | Auto-fix formatting (safe fixes only) |
| `bun run format:unsafe` | Also apply Biome's unsafe autofixes — review the diff; they can change behavior |
| `bun run test` | Run tests (Vitest — use `bun run test`, not `bun test`) |
| `bun run test:coverage` | Run tests with coverage |
| `bun run start` | Run the built server, transport from the environment |
| `bun run start:stdio` | Production mode (stdio) |
| `bun run start:http` | Production mode (HTTP) |
| `bun run changelog:build` | Regenerate `CHANGELOG.md` from `changelog/*.md` |
| `bun run changelog:check` | Verify `CHANGELOG.md` is in sync (used by devcheck) |
| `bun run bundle` | Build, pack, and clean a `.mcpb` for one-click Claude Desktop install |
| `bun run release:github` | Create the GitHub Release from an annotated tag and attach the `.mcpb` bundle |
| `bun run publish-mcp` | Log in to the MCP Registry with the GitHub PAT from the macOS Keychain item `mcp-publisher-github-pat` and publish `server.json` |

**CI is one file.** `.github/workflows/codeql.yml` (scaffolded) is the only GitHub Actions workflow: CodeQL is GitHub-owned end to end, and the file runs only while the repo's CodeQL *default setup* is turned off. Verification — `devcheck`, tests, the release gates — runs locally; don't add a workflow that re-runs it.

---

## Bundling

`npm run bundle` produces a `.mcpb` extension bundle for one-click install in Claude Desktop. `mcpb pack` reads `.mcpbignore`, not `.gitignore`, so every root path the bundle must not ship — source, tests, docs, caches, logs, agent docs, plugin manifests, gitignored local files — needs a root-anchored line there (`/docs/`, never `docs/`, which also strips `node_modules/*/docs/`); `lint:packaging` names each missing or unanchored line. Root `skills/` ships on purpose. The pack step is followed by `scripts/clean-mcpb.ts`, which prunes dev dependencies (`mcpb clean`) and strips five classes of `node_modules/**` content that root-anchored `.mcpbignore` patterns cannot reach: dependency-shipped agent docs — `framework-skills/`, `skills/`, `.claude/`, `.agents/`, `AGENTS.md`, and `CLAUDE.md` at a package's root, and `SKILL.md` anywhere (a `skills/` deeper in a package is runtime code and stays); platform-specific native bindings, which would otherwise lock the bundle to the platform it was packed on; node-gyp build output beside a `binding.gyp` (`config.gypi`, Makefiles, `obj.target/`, `.deps/`, object files and debug symbols), which records the packing machine's paths — compiled `*.node` addons stay; build-only package files — the framework's `changelog/`, `scripts/`, `templates/`, and config bases (`biome.json`, `vitest.config.base.mjs`, `config/tsconfig.base.json`), and `better-sqlite3`'s `deps/` and `src/` C sources; and dependency test suites — a `test/`, `tests/`, or `__tests__/` directory at a package's root, and `*.test.*` and `*.spec.*` scripts anywhere (a `tests/` deeper in a package can be runtime code and stays). A server using DataCanvas therefore ships a portable bundle without the DuckDB native — `@duckdb/node-api` is an optional peer loaded lazily, so canvas tools report an actionable install hint and every other tool works normally. MCPB is stdio-only — HTTP and Cloudflare Workers deployments are unaffected. Consumers who don't need it can delete `manifest.json` and `.mcpbignore`; `lint:packaging` skips cleanly.

**Adding an env var requires both files:** `server.json` (registry discovery, `environmentVariables[]`) and `manifest.json` (bundle install UX, `mcp_config.env` + `user_config`). `lint:packaging` (run by `devcheck`) verifies the env var names match, that every `user_config` option is wired into `mcp_config.env` as `"X": "${user_config.X}"` (the host substitutes nothing else — `"${X}"` reaches the server as that literal string), and that an optional string option carries `"default": ""`.

**README install badges** (Claude Desktop `.mcpb`, Codex, GitHub Copilot) and the `encodeURIComponent` config-generation command are ship-time concerns — run the `polish-docs-meta` skill, which carries the badge format, layout, and generation snippets in `framework-skills/polish-docs-meta/references/readme.md`.

---

## Changelog

Directory-based, grouped by minor series via the `.x` semver-wildcard convention. Source of truth: `changelog/<major.minor>.x/<version>.md` (e.g. `changelog/0.1.x/0.1.0.md`) — one file per release, shipped in the npm package. At release, author the per-version file with a concrete version and date, then run `npm run changelog:build` to regenerate the rollup. `changelog/template.md` is a **pristine format reference** — never edited or moved; read it for the frontmatter + section layout when scaffolding. `CHANGELOG.md` is a **navigation index** (header + link + summary per version), regenerated by `npm run changelog:build` — devcheck hard-fails on drift; never hand-edit it.

Each per-version file opens with YAML frontmatter:

```markdown
---
summary: "One-line headline, ≤350 chars"  # required — powers the rollup index
breaking: false                            # optional — true flags breaking changes
security: false                            # optional — true ONLY for a source-code security fix, never a dependency CVE bump
---

# 0.1.0 — YYYY-MM-DD
...
```

`breaking: true` renders a `· ⚠️ Breaking` badge — use it when consumers must update code on upgrade (signature changes, removed APIs, config renames). `security: true` renders a `· 🛡️ Security` badge and pairs with a `## Security` body section — set it only for a security fix in this server's *own source code*, never for a routine dependency or transitive CVE bump (record those under `## Dependencies`). When both are set, badges render `· ⚠️ Breaking · 🛡️ Security`.

`agent-notes` is an optional free-form field for maintenance agents processing the release downstream. Content here won't appear in the rendered CHANGELOG — it's consumed by agents running the `maintenance` skill. Use it for adoption instructions that don't fit the human-facing sections: new files to create, fields to populate, one-time migration steps. Omit entirely when there's nothing to say.

**Section order:** the Keep a Changelog sequence — Added, Changed, Deprecated, Removed, Fixed, Security — then `Dependencies` last. Include only sections with entries — don't ship empty headers.

**Tag annotations** render as GitHub Release bodies via `--notes-from-tag`. They must be structured markdown — never a flat comma-separated string. Subject omits the version number (GitHub prepends it). See `changelog/template.md` for the full format reference.

---

## Publishing

**Every release goes through a release PR, straight-through** — `git-wrapup`'s "Release PR mode", mode `straight-through`. One run: `git-wrapup` lands the commit stack on `release/<version>`, pushes it, and opens the PR (title = the release commit subject, body = the release digest: theme line, `## Changes`, `## Gates`, changelog link last); `release-and-publish` then fast-forwards `main` locally with `git merge --ff-only`, creates the tag on `main`'s tip, pushes `main` and the tag, deletes the branch, and publishes. A caller's brief may run a given release as `gated` instead — a `release-pr-review` pass on the open PR before `release-and-publish`. **Never merge through the GitHub UI or `gh pr merge`**: squash and rebase-merge are disabled in the repo settings because both rewrite the stack (rebase-merge also strips the SSH signatures), and a merge commit breaks the linear history.

---

## Imports

```ts
// Framework — z is re-exported, no separate zod import needed
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';

// Server's own code — via path alias
import { getIndexService } from '@/services/init-services.js';
```

---

## Checklist

- [ ] Zod schemas: all fields have `.describe()`, only JSON-Schema-serializable types (no `z.custom()`, `z.date()`, `z.bigint()`, `z.symbol()`, `z.void()`, `z.map()`, `z.set()`, `z.function()`, `z.nan()`; no `.transform()` in `output`, though one in `input` lists as its input type)
- [ ] Optional nested objects: handler guards for empty inner values from form-based clients (`if (input.obj?.field && ...)`, not just `if (input.obj)`). When regex/length constraints matter, use `z.union([z.literal(''), z.string().regex(...).describe(...)])` — literal variants are exempt from `describe-on-fields`.
- [ ] JSDoc `@fileoverview` + `@module` on every file
- [ ] `ctx.log` for logging, `ctx.state` for storage
- [ ] Handlers throw on failure — error factories or plain `Error`, no try/catch
- [ ] `format()` renders all data the LLM needs — different clients forward different surfaces (Claude Code → `structuredContent`, Claude Desktop → `content[]`); both must carry the same data
- [ ] DOAJ data: raw/domain/output schemas reviewed against real upstream sparsity/nullability before finalizing required vs optional fields
- [ ] DOAJ data: normalization and `format()` preserve uncertainty; do not fabricate facts from missing upstream data
- [ ] DOAJ data: tests include at least one sparse payload case with omitted upstream fields
- [ ] Every API request goes through `IndexService`, so it is paced and bounded by the call's deadline
- [ ] Third-party text in `format()` goes through the `_text.ts` helpers
- [ ] Registered in `createApp()` arrays (directly or via barrel exports)
- [ ] Tool tests run through `runToolContract` and check both `structuredContent` and `content[]`
- [ ] `plugin.json` + `mcp.json` (Agent Plugins 1.0.0 — read by Codex, GitHub Copilot, VS Code, Kiro) populated — `plugin.json` `name` = the unscoped repo name (lowercase `a-z`, `0-9`, `-`, `.` only); `version`, `description`, `author`, `homepage`, `repository`, `license`, `keywords` from `package.json`; no other top-level field, `extensions` included. `mcp.json` holds one `"type": "stdio"` entry keyed by the unscoped name, `npx -y <full package name>`, and the same fixed `env` as `.codex-plugin/mcp.json`. Neither file carries a user-supplied variable (no `""`, no `${…}` besides `${PLUGIN_ROOT}`/`${PLUGIN_DATA}`): keys reach Codex through `.codex-plugin/mcp.json` `env_vars`, which works only while `.codex-plugin/plugin.json` keeps `"mcpServers": "./.codex-plugin/mcp.json"`
- [ ] `.codex-plugin/plugin.json` populated — `name`, `version`, `description`, `repository`, `license` from `package.json`; `interface.displayName` = the unscoped repo name (never the npm scope — `lint:packaging` enforces this); `interface.shortDescription` from `package.json` description
- [ ] `.codex-plugin/mcp.json` updated — server name key is the unscoped repo name; every user-supplied variable (API key, contact email, instance URL) is listed in `env_vars` so Codex forwards it from the user's environment. Never write `"KEY": ""` into `env` — an empty value replaces the user's exported key and is read as unset
- [ ] `.claude-plugin/plugin.json` populated — `name`, `version`, `description`, `author`, `repository`, `license`, `keywords` from `package.json`; inline `mcpServers` entry keyed by the unscoped repo name. Every user-supplied variable is declared under `userConfig` (`type`, `title`, `description`; `sensitive: true` for keys and tokens; `required: true` or `default: ""`) and referenced from `env` as `"KEY": "${user_config.<option>}"` — mirror the `user_config` block in `manifest.json`. Never write `"KEY": ""` into `env`
- [ ] Any new root dev path has a root-anchored line in `.mcpbignore`; `bun run bundle` and `lint:packaging` pass
- [ ] If the server publishes a skill in root `skills/`: `lint:packaging` passes, and `field-test` verified every gate and identifier claim in it against live tool behavior
- [ ] `npm run devcheck` passes
