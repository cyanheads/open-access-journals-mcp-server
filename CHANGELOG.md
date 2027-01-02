# Changelog

All notable changes to this project. Each entry links to its full per-version file in [changelog/](changelog/).

## [0.2.2](changelog/0.2.x/0.2.2.md) — 2027-01-01

Bundles DOAJ historical journal snapshots for change-log filters and sibling-ISSN pairing, adds title ISSN extraction and institution accent folding, renders deposited formula images as [image], exposes recorded-no policy flags, and fixes script, look-alike, and title-only withdrawal handling.

## [0.2.1](changelog/0.2.x/0.2.1.md) — 2026-12-28

Fixes title-only cross-title withdrawals and re-addition history in oajournals_check_journals, pre-filters institution before article sampling in oajournals_find_venues, avoids false field-tag and subtitle capital-A notices, and updates the runtime and container image to Bun 1.5.0.

## [0.2.0](changelog/0.2.x/0.2.0.md) — 2026-12-24 · ⚠️ Breaking

Adds institution filtering, similar and abbreviated journal candidates with homepages and live status, alpha-3 and BCP 47 filter codes, query-syntax notices, and 16 MB adaptive paging; moves article author affiliations to an article-level list (breaking).

## [0.1.2](changelog/0.1.x/0.1.2.md) — 2026-12-22

Journal search can return each journal's policies, article search can filter by date added, and text matching now handles curly quotes, decomposed accents, and other spellings of a name.

## [0.1.1](changelog/0.1.x/0.1.1.md) — 2026-12-22

First published release: seven read-only tools and a guide skill to check journals against DOAJ, choose where to submit, follow withdrawals and additions, and search open-access articles. No API key; stdio or Streamable HTTP.
