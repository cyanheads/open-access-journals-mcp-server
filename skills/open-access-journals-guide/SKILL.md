---
name: open-access-journals-guide
description: Use with oajournals_* tools to vet journals in a reference list, invitation, or CV, choose where to submit, audit journals withdrawn from the Directory of Open Access Journals, profile a country's open-access journals, or run a reproducible article search. Covers what an unlisted, withdrawn, or falsely claimed journal does and does not prove.
license: Apache-2.0
metadata:
  author: "cyanheads"
  version: "1.2"
---

## Scope

The Directory of Open Access Journals (DOAJ) lists fully open-access, peer-reviewed journals that applied and passed review. It says nothing about subscription or hybrid journals. It holds no impact factors, rankings, or citation counts, and article records carry no license of their own and do not mark retractions.

## Identifiers

- **ISSNs** come from the caller, a journal row, an article row, or a DOI's registry record. Most journals have two, print and electronic, and DOAJ's logs usually hold only one of them. Pass every ISSN you have for a journal, and its title.
- **DOIs and ORCID iDs** come from the caller or an article row.
- **Countries, languages, subjects, licenses, and review types** are names or codes that `oajournals_list_reference` lists. Countries also accept three-letter ISO 3166-1 codes (`BRA`) and dotted initialisms (`U.S.A.`, `U.K.`); languages also accept BCP 47 regional or script tags (`pt-BR`, `zh-Hans`), where a region tag matches the language and not the publisher country. A value that isn't recognized fails, naming close matches or the accepted values, instead of matching nothing.
- No tool takes a DOAJ record ID. Use `record_url` to link to a record.

## Gates

**Before saying a journal is not in DOAJ**

- Read `deferred` and `invalid_issns` first: those inputs were not checked. Send deferred entries again.
- Repeat anything `undetermined`. A source could not be read, so an earlier listing or a withdrawal is still possible.
- If only an ISSN was given, check again with the title. The logs may hold the journal under its other ISSN.
- Abbreviated titles are suggested as candidates rather than treated as exact matches: send the full title or an ISSN to match directly. Both `title_unmatched` and `not_listed` (when a title was given) can carry similar-title or abbreviated-title `candidates`. Candidates are suggestions, not matches: compare publisher, ISSNs, and `homepage`. Candidates carry `homepage` when recorded and live `listed_now` (up to 500 new candidate ISSNs checked per call; when any with an ISSN went unchecked, `guidance` says so and its `listed_now` is absent), and candidate `added_on`/`withdrawn_on` follow ISSNs across title spellings.
- `continued` means a listed journal replaced this one. Report it as listed under its successor, named in `journal`, or in `candidates` when there are several.
- Never report an unlisted journal as predatory or low quality. Listing is by application, and subscription and hybrid journals are never eligible.

**Before reporting a withdrawal**

- Quote the reason as written. Some reasons concern publishing practice; others are a closed journal, a dead website, or a missed reapplication deadline, as for the 2,859 journals removed on 9 May 2016.
- Check for a current listing: `listed` with past withdrawals means the journal came back, unless `guidance` says the withdrawal is for an ISSN not on its record, which can be another journal. `candidates` can hold the same title under other ISSNs, with live `listed_now` (up to 500 new ISSNs checked per call; `guidance` notes any unchecked) and `added_on`/`withdrawn_on` following ISSNs across title spellings. `listed_now: false` in `oajournals_list_changes` covers only the ISSNs on that log entry.
- Credit DOAJ and link the sheet given as the source.

**Before treating two records as one journal**

- When `title_matches` is false, or an unlisted ISSN comes back `ambiguous` or `not_listed` with `candidates`, compare publisher, ISSNs, and `homepage` (for log-only candidates without one, check the ISSN if listed). Unrelated journals share titles, and a site can print another journal's ISSN.

**Before repeating a false-claims entry**

- Compare `issns` in the entry with the journal's own when `matched_by` is `title`. When `guidance` says the list has the title under another ISSN, the entry may be about a different journal.
- With status `listed`, the entry is a past claim. With any other status the list gives no date, so say the journal is on DOAJ's false-claims list, not that it is making the claim today.

**Before describing a venue or comparing venues**

- "No APC" is not "free". Use `fees: none` when authors must pay nothing at all. `no_apc` allows submission, page, or other charges.
- Check a proceedings series on its own site: its record can show no fees while papers arrive through a paid conference.
- Counts from `oajournals_find_venues` cover the sampled articles, not a journal's output. About one listed journal in six deposits no articles and never appears there.
- A value rendered as "not recorded" is unknown. Don't report it as "no".

**Before dating or splitting the history**

- For a withdrawn or removed journal with nothing in `unchecked`, a missing `added_on` usually means the addition is older than the logs, which start in March 2014. A listed journal has its date in `journal.added_on`. On a `not_listed` result a missing date means nothing.
- The withdrawal log records no country, subject, or publisher. To report withdrawals for a country, take the country from another source and match by ISSN.

**Before saying an article is not open access**

- Depositing articles is optional. An unmatched DOI says nothing about the article: check its journal's ISSN with `oajournals_check_journals`.

**Before relying on an article**

- DOAJ article records do not mark retractions. Check a DOI with Crossref before relying on an article.

**Before calling a list complete**

- Sort by `id` and follow `next_cursor` to the end. `fastest` and `newest` reach only the first 1,000 records.

## Core chain

For a reference list or a CV: collect every ISSN and title, send them all to `oajournals_check_journals` in one call, repeat what was deferred or undetermined, retry misses with a title, then report by status with reasons quoted.

## Workflows

**Choosing where to submit.** For a specific research topic start with `oajournals_find_venues`, which looks at what journals publish. Use `oajournals_search_journals` when the need is a policy (fees, license, language, speed) within a broad subject: journal records hold only a title, a few keywords, and broad subjects, so narrow topic words find little there. For journals run by a university or society through a commercial publisher, filter by `institution` rather than `publisher` (accents count in `institution`, so `Universidade de São Paulo` differs from `Universidade de Sao Paulo`). Before recommending one, read its author instructions, fee pages, self-archiving, and waivers: set `detail: full` on `oajournals_search_journals`, or on `oajournals_check_journals` for venues found by topic. `policy.record_updated` is the day the record was last edited, not proof that the fees were confirmed then.

**Auditing withdrawals over a period.** List them by date with `oajournals_list_changes`, narrow by words in the reason, and group the reasons before summarizing. Rows whose date could not be read are left out by a date filter, and the notice counts those that could fall in the window.

**Profiling a country.** Call `oajournals_summarize_journals` once for each grouping of interest. Group by currency before quoting a median fee: a median in one currency covers only the journals that quote it. For recent growth, use `oajournals_search_journals` with `country` and `added_since`, which finds the journals still listed. The summary comes from a file that can be a month old, so its totals can differ from a live search.

**A reproducible literature search.** An author's country is not a field. Run one search with the place names in `query`, joined with `OR`, and one with them in `affiliation`, sort both by `id`, page both to the end, and merge by `record_url`: many articles have no `doi`, so a merge by DOI drops or collapses them. Then look for repeats by DOI among those that have one, and by title. Report `index_query` and `searched_at` with the counts. To update the search later, repeat its inputs with `added_since` set to the date of `searched_at`, and drop repeats by `record_url`. Changed or returned articles keep their first date and are not found this way.

**An author's open-access articles.** Search by `orcid` first, since one person appears under several name forms and several people share one. Only about one article in eight records any ORCID iD, so also search by family name in `author` together with `affiliation` (multi-letter initials in `author` match across dotted, spaced, and joined forms such as `P.A.`, `P. A.`, `P A`, and `PA`), and keep a row only when `matched_authors` names the right person. When `author`, `orcid`, or `affiliation` is set, `total` also counts articles where the matches are spread across different authors (`matched_authors` empty), so do not report `total` as that person's count without checking `matched_authors`. Say the list can be incomplete. Then check the journals' ISSNs with full detail for license and self-archiving terms. If a journal offers several licenses, the article's own license has to be read at the source.

## Query text

- Words are joined by AND. Put a phrase in quotes.
- `OR` and `NOT` work in capitals and join neighboring terms only: `malaria brazil OR peru` means malaria, and either country. In `query` and `topic`, `and/or` acts as `OR` (kept literal in article `title`). Parentheses are ignored.
- There is no stemming and no wildcard, so write the variants: `mangrove OR mangroves`. Accents count in keywords (`saude OR saúde`). Apostrophes expand in keywords, and `&`, `and`, and `&amp;` expand across text fields. A hyphen before a word does not exclude it.
- In article search, tags that publishers left in the text are indexed as words: write `CO2 OR "CO sub 2"`, and expect a phrase to miss a text with a tag inside it.
- Read `query_read_as` to confirm how the text was understood before reporting a count.
