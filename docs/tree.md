# open-access-journals-mcp-server - Directory Structure

Generated on: 2027-01-02 05:41:59

```text
open-access-journals-mcp-server/
├── .claude-plugin/
│   └── plugin.json
├── .codex-plugin/
│   ├── mcp.json
│   └── plugin.json
├── .github/
│   ├── ISSUE_TEMPLATE/
│   │   ├── bug_report.yml
│   │   ├── config.yml
│   │   └── feature_request.yml
│   ├── workflows/
│   │   └── codeql.yml
│   ├── CODE_OF_CONDUCT.md
│   ├── CONTRIBUTING.md
│   ├── FUNDING.yml
│   └── SECURITY.md
├── .vscode/
│   ├── extensions.json
│   └── settings.json
├── assets/
│   └── historical-journals.json.gz
├── changelog/
│   ├── 0.1.x/
│   ├── 0.2.x/
│   └── template.md
├── docs/
│   └── design.md
├── framework-skills/
│   ├── add-app-tool/
│   │   └── SKILL.md
│   ├── add-prompt/
│   │   └── SKILL.md
│   ├── add-resource/
│   │   └── SKILL.md
│   ├── add-service/
│   │   └── SKILL.md
│   ├── add-skill/
│   │   └── SKILL.md
│   ├── add-test/
│   │   └── SKILL.md
│   ├── add-tool/
│   │   └── SKILL.md
│   ├── api-auth/
│   │   └── SKILL.md
│   ├── api-canvas/
│   │   └── SKILL.md
│   ├── api-config/
│   │   └── SKILL.md
│   ├── api-context/
│   │   └── SKILL.md
│   ├── api-errors/
│   │   └── SKILL.md
│   ├── api-linter/
│   │   └── SKILL.md
│   ├── api-mirror/
│   │   └── SKILL.md
│   ├── api-services/
│   │   ├── references/
│   │   │   ├── graph.md
│   │   │   ├── llm.md
│   │   │   └── speech.md
│   │   └── SKILL.md
│   ├── api-telemetry/
│   │   └── SKILL.md
│   ├── api-testing/
│   │   └── SKILL.md
│   ├── api-utils/
│   │   ├── references/
│   │   │   ├── formatting.md
│   │   │   ├── parsing.md
│   │   │   └── security.md
│   │   └── SKILL.md
│   ├── api-workers/
│   │   └── SKILL.md
│   ├── code-simplifier/
│   │   └── SKILL.md
│   ├── design-mcp-server/
│   │   └── SKILL.md
│   ├── field-test/
│   │   └── SKILL.md
│   ├── git-wrapup/
│   │   └── SKILL.md
│   ├── maintenance/
│   │   └── SKILL.md
│   ├── orchestrations/
│   │   ├── workflows/
│   │   │   ├── field-test-fix.md
│   │   │   ├── fix-wrapup-release.md
│   │   │   ├── greenfield-build.md
│   │   │   └── maintenance-release.md
│   │   └── SKILL.md
│   ├── polish-docs-meta/
│   │   ├── references/
│   │   │   ├── agent-protocol.md
│   │   │   ├── package-meta.md
│   │   │   ├── readme.md
│   │   │   └── server-json.md
│   │   └── SKILL.md
│   ├── release-and-publish/
│   │   └── SKILL.md
│   ├── release-pr-review/
│   │   └── SKILL.md
│   ├── report-issue-framework/
│   │   └── SKILL.md
│   ├── report-issue-local/
│   │   └── SKILL.md
│   ├── security-pass/
│   │   └── SKILL.md
│   ├── setup/
│   │   └── SKILL.md
│   ├── techniques/
│   │   ├── references/
│   │   │   └── outline-on-overflow.md
│   │   └── SKILL.md
│   └── tool-defs-analysis/
│       └── SKILL.md
├── scripts/
│   ├── build-changelog.ts
│   ├── build-historical-journals.ts
│   ├── build.ts
│   ├── check-dependency-specifiers.ts
│   ├── check-docs-sync.ts
│   ├── check-framework-antipatterns.ts
│   ├── check-skill-versions.ts
│   ├── check-skills-sync.ts
│   ├── clean-mcpb.ts
│   ├── clean.ts
│   ├── devcheck.ts
│   ├── install-otel.ts
│   ├── lint-mcp.ts
│   ├── lint-packaging.ts
│   ├── list-skills.ts
│   ├── release-github.ts
│   └── tree.ts
├── skills/
│   └── open-access-journals-guide/
│       └── SKILL.md
├── src/
│   ├── config/
│   │   └── server-config.ts
│   ├── mcp-server/
│   │   └── tools/
│   │       └── definitions/
│   │           ├── _applied-filters.ts
│   │           ├── _article-row.ts
│   │           ├── _counts.ts
│   │           ├── _cursor.ts
│   │           ├── _journal-row.ts
│   │           ├── _live-search.ts
│   │           ├── _notices.ts
│   │           ├── _schemas.ts
│   │           ├── _text.ts
│   │           ├── check-journals.tool.ts
│   │           ├── find-venues.tool.ts
│   │           ├── list-changes.tool.ts
│   │           ├── list-reference.tool.ts
│   │           ├── search-articles.tool.ts
│   │           ├── search-journals.tool.ts
│   │           └── summarize-journals.tool.ts
│   ├── services/
│   │   ├── files/
│   │   │   ├── change-log.ts
│   │   │   ├── csv-bytes.ts
│   │   │   ├── false-claims.ts
│   │   │   ├── file-store.ts
│   │   │   ├── historical-journals.ts
│   │   │   ├── journal-snapshot.ts
│   │   │   ├── snapshot-types.ts
│   │   │   ├── subject-path.ts
│   │   │   └── title-index.ts
│   │   ├── http/
│   │   │   ├── body.ts
│   │   │   ├── deadline.ts
│   │   │   ├── ttl-cache.ts
│   │   │   ├── turns.ts
│   │   │   └── user-agent.ts
│   │   ├── index-api/
│   │   │   ├── batches.ts
│   │   │   ├── caller-text.ts
│   │   │   ├── index-service.ts
│   │   │   ├── mappers.ts
│   │   │   ├── markup-tokens.ts
│   │   │   ├── markup.ts
│   │   │   ├── mathml.ts
│   │   │   ├── name-spellings.ts
│   │   │   ├── paging.ts
│   │   │   ├── query-text.ts
│   │   │   └── records.ts
│   │   ├── journals/
│   │   │   ├── author-initials.ts
│   │   │   ├── check-decision.ts
│   │   │   ├── check.ts
│   │   │   ├── describe-journal.ts
│   │   │   ├── filters.ts
│   │   │   ├── identifiers.ts
│   │   │   ├── issn-groups.ts
│   │   │   ├── month-name.ts
│   │   │   ├── prices.ts
│   │   │   ├── summary.ts
│   │   │   ├── title-key.ts
│   │   │   ├── venue-sample.ts
│   │   │   ├── venues.ts
│   │   │   └── vocabulary.ts
│   │   ├── reference/
│   │   │   └── topics.ts
│   │   └── init-services.ts
│   └── index.ts
├── tests/
│   ├── config/
│   │   └── server-config.test.ts
│   ├── fixtures/
│   │   ├── check/
│   │   │   └── sources.ts
│   │   ├── files/
│   │   │   ├── .gitattributes
│   │   │   ├── added-archived.csv
│   │   │   ├── added-current.csv
│   │   │   ├── false-claims.csv
│   │   │   ├── journals.csv
│   │   │   ├── removed-2016.csv
│   │   │   ├── withdrawn-archived.csv
│   │   │   └── withdrawn-current.csv
│   │   ├── index-api/
│   │   │   ├── article-search-orcid-two-forms.json
│   │   │   ├── article-search-topic-page.json
│   │   │   ├── errors.json
│   │   │   ├── journal-search-discontinued.json
│   │   │   ├── journal-search-one-issn.json
│   │   │   └── journal-search-replaces.json
│   │   ├── search/
│   │   │   ├── institution-names.ts
│   │   │   ├── live-tool-suite.ts
│   │   │   ├── records.ts
│   │   │   └── tool-calls.ts
│   │   ├── index-controls.ts
│   │   └── texts.ts
│   ├── fuzz/
│   │   └── query-text.fuzz.test.ts
│   ├── helpers/
│   │   ├── call-context.ts
│   │   ├── cpu-time.ts
│   │   ├── fake-clock.ts
│   │   ├── fixtures.ts
│   │   ├── lucene.ts
│   │   ├── markdown.ts
│   │   ├── oversized.ts
│   │   ├── simulated-index.test.ts
│   │   ├── simulated-index.ts
│   │   ├── tool-call.ts
│   │   └── upstream.ts
│   ├── mcp-server/
│   │   └── tools/
│   │       ├── helpers/
│   │       │   ├── applied-filters.test.ts
│   │       │   ├── article-row.test.ts
│   │       │   ├── counts.test.ts
│   │       │   ├── cursor.test.ts
│   │       │   ├── journal-row.test.ts
│   │       │   ├── schemas.test.ts
│   │       │   └── text.test.ts
│   │       ├── check-journals.tool.test.ts
│   │       ├── find-venues.tool.test.ts
│   │       ├── list-changes.tool.test.ts
│   │       ├── list-reference.tool.test.ts
│   │       ├── search-articles.tool.test.ts
│   │       ├── search-journals.tool.test.ts
│   │       └── summarize-journals.tool.test.ts
│   ├── services/
│   │   ├── files/
│   │   │   ├── change-log.test.ts
│   │   │   ├── csv-bytes.test.ts
│   │   │   ├── false-claims.test.ts
│   │   │   ├── file-store.test.ts
│   │   │   ├── historical-journals.test.ts
│   │   │   ├── journal-snapshot.test.ts
│   │   │   ├── support.ts
│   │   │   └── title-index.test.ts
│   │   ├── http/
│   │   │   ├── deadline.test.ts
│   │   │   ├── ttl-cache.test.ts
│   │   │   └── user-agent.test.ts
│   │   ├── index-api/
│   │   │   ├── batches.test.ts
│   │   │   ├── caller-text.test.ts
│   │   │   ├── index-service.lookups.test.ts
│   │   │   ├── index-service.requests.test.ts
│   │   │   ├── index-service.samples.test.ts
│   │   │   ├── index-service.search.test.ts
│   │   │   ├── mappers.test.ts
│   │   │   ├── markup.test.ts
│   │   │   ├── mathml.test.ts
│   │   │   ├── name-spellings.test.ts
│   │   │   ├── paging.test.ts
│   │   │   ├── query-text.test.ts
│   │   │   └── records.test.ts
│   │   ├── journals/
│   │   │   ├── author-initials.test.ts
│   │   │   ├── check-decision.test.ts
│   │   │   ├── check.test.ts
│   │   │   ├── describe-journal.test.ts
│   │   │   ├── filters.test.ts
│   │   │   ├── identifiers.test.ts
│   │   │   ├── issn-groups.test.ts
│   │   │   ├── summary.test.ts
│   │   │   ├── title-key.test.ts
│   │   │   ├── venues.test.ts
│   │   │   └── vocabulary.test.ts
│   │   ├── reference/
│   │   │   └── topics.test.ts
│   │   └── init-services.test.ts
│   └── smoke/
│       └── registration.smoke.test.ts
├── .dockerignore
├── .env.example
├── .gitattributes
├── .gitignore
├── .mcpbignore
├── AGENTS.md
├── biome.json
├── bun.lock
├── bunfig.toml
├── CHANGELOG.md
├── CLAUDE.md
├── devcheck.config.json
├── Dockerfile
├── LICENSE
├── manifest.json
├── mcp.json
├── package.json
├── plugin.json
├── README.md
├── server.json
├── tsconfig.build.json
├── tsconfig.json
├── tsconfig.scripts.json
└── vitest.config.ts
```

_Note: This tree excludes files and directories matched by .gitignore and default patterns._
