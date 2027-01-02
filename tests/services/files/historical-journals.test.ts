/**
 * @fileoverview Historical journals archive: lazy loading, compact gzip
 * serialization, ISSN pairing, title-verified change-log joins with live
 * snapshot overlay, offline and merged subject indexes, and real-asset checks.
 * @module tests/services/files/historical-journals.test
 */

import { Buffer } from 'node:buffer';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  createHistoricalJournalsArchive,
  HISTORICAL_ARCHIVE_URL,
  type HistoricalArchiveData,
  loadHistoricalJournals,
  mergeSubjectIndexes,
  parseHistoricalJournals,
  parseHistoricalJournalsGzip,
  recordMatchesTitle,
} from '@/services/files/historical-journals.js';
import { parseJournalCsv } from '@/services/files/journal-snapshot.js';
import { countryCode, resolveSubjects } from '@/services/journals/vocabulary.js';
import { journalCsv } from './support.js';

function liveSnapshot(dateCompact: string, rows: readonly Readonly<Record<string, string>>[]) {
  return parseJournalCsv(journalCsv(rows), `doaj_journalcsv_${dateCompact}_1200_utf8.csv`);
}

describe('fixture archive: ISSN pairing and title-verified joins', () => {
  const archive = createHistoricalJournalsArchive(
    [
      {
        asOf: '2026-10-27',
        country: 'CA',
        issns: ['2371-8366', '2371-8374'],
        publisher: 'Growing Science',
        subjects: [
          'Social Sciences: Industries. Land use. Labor: Management. Industrial management',
          'Social Sciences: Commerce: Business',
        ],
        title: 'Journal of Project Management',
      },
      {
        alternativeTitles: ['Revista Antiga', 'Old Journal Name'],
        asOf: '2024-03-28',
        country: 'Brazil',
        issns: ['1988-7116', '2045-2322'],
        publisher: 'Editora Exemplo',
        subjects: ['Medicine: Nursing'],
        title: 'Revista Globalización',
      },
      {
        asOf: '2026-10-27',
        country: 'Russian Federation',
        issns: ['2227-2925', '2500-154X'],
        publisher: 'Irkutsk National Research Technical University',
        subjects: ['Technology: Chemical technology: Biotechnology'],
        title: 'Applied Chemistry Journal',
      },
      {
        asOf: '2026-10-27',
        country: 'Russian Federation',
        issns: ['2227-2917', '2500-154X'],
        publisher: 'Irkutsk National Research Technical University',
        subjects: ['Social Sciences: Commerce: Business'],
        title: 'Investments and Construction Journal',
      },
    ],
    {
      asOf: '2026-10-27',
      snapshots: ['2015-09-09', '2024-03-28', '2026-10-27'],
      subjectCodes: {
        Medicine: 'R',
        'Medicine: Nursing': 'RT1-120',
        'Social Sciences': 'H',
        'Social Sciences: Commerce: Business': 'HF5001-6182',
        'Social Sciences: Industries. Land use. Labor: Management. Industrial management':
          'HD28-70',
        'Technology: Chemical technology: Biotechnology': 'TP248.13-248.65',
      },
    },
  );

  it('normalizes ISSNs on pairedIssnsFor and rejects invalid check digits', () => {
    const byPrint = archive.pairedIssnsFor('2371-8366');
    const byUnformatted = archive.pairedIssnsFor('ISSN 23718374 (online)');
    expect(byPrint).toHaveLength(1);
    expect(byUnformatted).toEqual(byPrint);
    expect(byPrint[0]).toMatchObject({
      asOf: '2026-10-27',
      country: 'Canada',
      countryCode: 'CA',
      issns: ['2371-8366', '2371-8374'],
      publisher: 'Growing Science',
      subjectCodes: ['HD28-70', 'HF5001-6182'],
      title: 'Journal of Project Management',
    });

    // Invalid check digit and unknown ISSN return empty arrays.
    expect(archive.pairedIssnsFor('2371-8365')).toEqual([]);
    expect(archive.pairedIssnsFor('0000-0000')).toEqual([]);
  });

  it('keeps distinct journals sharing one ISSN separate and disambiguates by titleKey', () => {
    const shared = archive.pairedIssnsFor('2500-154x');
    expect(shared).toHaveLength(2);

    const chem = archive.matchLogEntry(['2500-154X'], 'Applied Chemistry Journal');
    expect(chem).toMatchObject({
      issns: ['2227-2925', '2500-154X'],
      subjects: ['Technology: Chemical technology: Biotechnology'],
      title: 'Applied Chemistry Journal',
    });

    const finance = archive.matchLogEntry(['2500-154X'], 'Investments and Construction Journal');
    expect(finance).toMatchObject({
      issns: ['2227-2917', '2500-154X'],
      subjects: ['Social Sciences: Commerce: Business'],
      title: 'Investments and Construction Journal',
    });

    expect(archive.matchLogEntry(['2500-154X'], 'Unrelated Journal')).toBeUndefined();
  });

  it('joins on shared normalized ISSN and folded titleKey, including historical titles', () => {
    const withNewline = archive.matchLogEntry(['2371-8374'], 'Journal of Project Management\n');
    expect(withNewline).toEqual({
      asOf: '2026-10-27',
      country: 'Canada',
      countryCode: 'CA',
      issns: ['2371-8366', '2371-8374'],
      publisher: 'Growing Science',
      source: 'archive',
      subjectCodes: ['HD28-70', 'HF5001-6182'],
      subjects: [
        'Social Sciences: Industries. Land use. Labor: Management. Industrial management',
        'Social Sciences: Commerce: Business',
      ],
      title: 'Journal of Project Management',
    });

    // Leading "The", case, and accents fold identically.
    expect(archive.matchLogEntry(['23718374'], 'The Journal of Project Management')?.title).toBe(
      'Journal of Project Management',
    );
    expect(archive.matchLogEntry(['1988-7116'], 'Revista Globalizacion')?.title).toBe(
      'Revista Globalización',
    );
    // Older historical title still joins.
    expect(archive.matchLogEntry(['2045-2322'], 'Old Journal Name')).toMatchObject({
      country: 'Brazil',
      issns: ['1988-7116', '2045-2322'],
      source: 'archive',
      title: 'Revista Globalización',
    });
  });

  it('rejects mistyped ISSNs, missing titles, and invalid check digits', () => {
    expect(
      archive.matchLogEntry(['2371-8374'], 'Canadian Journal of Biotechnology'),
    ).toBeUndefined();
    expect(archive.matchLogEntry(['2371-8374'], undefined)).toBeUndefined();
    expect(archive.matchLogEntry(['2371-8374'], '   ')).toBeUndefined();
    expect(archive.matchLogEntry(['2371-8374'], '---')).toBeUndefined();
    expect(archive.matchLogEntry([], 'Journal of Project Management')).toBeUndefined();
    expect(archive.matchLogEntry(['2371-8370'], 'Journal of Project Management')).toBeUndefined();
  });

  it('evaluates recordMatchesTitle against primary and alternative titles', () => {
    const rec = archive.pairedIssnsFor('1988-7116')[0]!;
    expect(recordMatchesTitle(rec, 'Revista Globalizacion')).toBe(true);
    expect(recordMatchesTitle(rec, 'revista antiga')).toBe(true);
    expect(recordMatchesTitle(rec, 'Different Title')).toBe(false);
    expect(recordMatchesTitle(rec, undefined)).toBe(false);
    expect(recordMatchesTitle(rec, '???')).toBe(false);
  });

  it('overlays live JournalSnapshot when live as_of is newer and adds post-archive journals', () => {
    const newerLive = liveSnapshot('20261202', [
      {
        'Country of publisher': 'United States',
        'Journal EISSN (online version)': '2371-8374',
        'Journal ISSN (print version)': '2371-8366',
        'Journal title': 'Journal of Project Management',
        'LCC Codes': 'HF5001-6182',
        Publisher: 'Updated Science Press',
        Subjects: 'Social Sciences: Commerce: Business',
      },
      {
        'Country of publisher': 'Germany',
        'Journal EISSN (online version)': '2693-5759',
        'Journal title': 'Brand New Post-Archive Journal',
        'LCC Codes': 'Q',
        Publisher: 'Neue Verlag',
        Subjects: 'Science',
      },
      {
        'Country of publisher': 'Brazil',
        'Journal ISSN (print version)': '1988-7116',
        'Journal EISSN (online version)': '2045-2322',
        'Journal title': 'Revista Globalización',
        'LCC Codes': 'RT1-120',
        Publisher: 'Editora Renovada',
        Subjects: 'Medicine: Nursing',
      },
    ]);

    // Newer live snapshot beats older archive record.
    expect(
      archive.matchLogEntry(['2371-8374'], 'Journal of Project Management', newerLive),
    ).toEqual({
      asOf: '2026-12-02',
      country: 'United States',
      countryCode: 'US',
      issns: ['2371-8366', '2371-8374'],
      publisher: 'Updated Science Press',
      source: 'live_snapshot',
      subjectCodes: ['HF5001-6182'],
      subjects: ['Social Sciences: Commerce: Business'],
      title: 'Journal of Project Management',
    });

    // Post-archive addition not in bundled archive joins from live snapshot.
    expect(
      archive.matchLogEntry(['2693-5759'], 'Brand New Post-Archive Journal', newerLive),
    ).toMatchObject({
      asOf: '2026-12-02',
      country: 'Germany',
      countryCode: 'DE',
      issns: ['2693-5759'],
      publisher: 'Neue Verlag',
      source: 'live_snapshot',
      subjectCodes: ['Q'],
      subjects: ['Science'],
    });

    // Log entry under older historical title still receives newer live metadata when same journal.
    expect(archive.matchLogEntry(['1988-7116'], 'Old Journal Name', newerLive)).toMatchObject({
      asOf: '2026-12-02',
      publisher: 'Editora Renovada',
      source: 'live_snapshot',
      title: 'Revista Globalización',
    });

    // Mistyped ISSN against a live snapshot row still fails titleKey check.
    expect(archive.matchLogEntry(['2693-5759'], 'Wrong Journal Title', newerLive)).toBeUndefined();

    // Older live snapshot does NOT overwrite a newer archive record.
    const olderLive = liveSnapshot('20250101', [
      {
        'Country of publisher': 'United States',
        'Journal EISSN (online version)': '2371-8374',
        'Journal title': 'Journal of Project Management',
        Publisher: 'Stale Publisher',
      },
    ]);
    expect(
      archive.matchLogEntry(['2371-8374'], 'Journal of Project Management', olderLive),
    ).toMatchObject({
      asOf: '2026-10-27',
      country: 'Canada',
      publisher: 'Growing Science',
      source: 'archive',
    });
  });

  it('picks newest asOf when two archive records share ISSN and titleKey', () => {
    const dupArchive = createHistoricalJournalsArchive([
      {
        asOf: '2020-10-01',
        country: 'US',
        issns: ['1932-6203'],
        publisher: 'Old Pub',
        title: 'Duplicate Journal',
      },
      {
        asOf: '2025-09-24',
        country: 'GB',
        issns: ['1932-6203', '2045-2322'],
        publisher: 'New Pub',
        title: 'Duplicate Journal',
      },
    ]);
    expect(dupArchive.matchLogEntry(['1932-6203'], 'Duplicate Journal')).toMatchObject({
      asOf: '2025-09-24',
      country: 'United Kingdom',
      issns: ['1932-6203', '2045-2322'],
      publisher: 'New Pub',
    });
  });
});

describe('SubjectIndex offline and merged with live snapshot', () => {
  const historical = createHistoricalJournalsArchive(
    [
      {
        asOf: '2026-01-01',
        issns: ['1932-6203'],
        subjects: ['Fine Arts: Painting', 'General Works'],
        title: 'Street Art Review',
      },
      {
        asOf: '2026-01-01',
        issns: ['2045-2322'],
        subjects: [
          'Medicine: Medicine (General): General works',
          'Social Sciences: Societies: secret, benevolent, etc.',
        ],
        title: 'Medical Notes',
      },
      {
        asOf: '2026-01-01',
        issns: ['2371-8366'],
        subjects: ['Law: History', 'Science: History'],
        title: 'Ambiguous History Journal',
      },
    ],
    {
      subjectCodes: {
        'Fine Arts': 'N',
        'Fine Arts: Painting': 'ND25-3416',
        'General Works': 'A',
        'Law: History': 'K1-10',
        Medicine: 'R',
        'Medicine: Medicine (General): General works': 'R5-130.5',
        'Science: History': 'Q1-10',
        'Social Sciences: Societies: secret, benevolent, etc.': 'HS1-3371',
      },
    },
  );

  it('resolves terms, paths, codes, case-distinct General Works, and separator-in-term tails offline', () => {
    const idx = historical.subjects;
    expect(resolveSubjects(['Painting'], idx).resolved).toEqual([
      { entry: idx.byPath.get('Fine Arts: Painting'), kind: 'listed' },
    ]);
    expect(resolveSubjects(['ND25-3416'], idx).resolved).toEqual([
      { entry: idx.byPath.get('Fine Arts: Painting'), kind: 'listed' },
    ]);
    expect(resolveSubjects(['General Works'], idx).resolved).toEqual([
      { entry: idx.byPath.get('General Works'), kind: 'listed' },
    ]);
    expect(resolveSubjects(['General works'], idx).resolved).toEqual([
      { entry: idx.byPath.get('Medicine: Medicine (General): General works'), kind: 'listed' },
    ]);
    // Ambiguous term on two paths is omitted from byKey, so folded lookup requires path or code.
    expect(idx.byKey.has('history')).toBe(false);
    expect(resolveSubjects(['history'], idx).unknown).toHaveLength(1);
    expect(resolveSubjects(['Law: History'], idx).resolved).toHaveLength(1);
    // Separator inside term name resolves cleanly by tail.
    expect(resolveSubjects(['Societies: secret, benevolent, etc.'], idx).resolved).toEqual([
      {
        entry: idx.byPath.get('Social Sciences: Societies: secret, benevolent, etc.'),
        kind: 'listed',
      },
    ]);
  });

  it('merges retired historical subjects with live snapshot subjects and memoizes the result', () => {
    expect(mergeSubjectIndexes(historical.subjects, undefined)).toBe(historical.subjects);

    const live = liveSnapshot('20261202', [
      {
        'Journal EISSN (online version)': '2693-5759',
        'Journal title': 'Live Medicine Journal',
        'LCC Codes': 'R|RT1-120',
        Subjects: 'Medicine | Medicine: Nursing',
      },
      {
        'Journal EISSN (online version)': '1988-7116',
        'Journal title': 'Live Fine Arts Journal',
        'LCC Codes': '',
        Subjects: 'Fine Arts',
      },
    ]);

    const merged = mergeSubjectIndexes(historical.subjects, live.subjects);
    expect(mergeSubjectIndexes(historical.subjects, live.subjects)).toBe(merged);

    // Retired historical path absent from live remains resolvable.
    expect(resolveSubjects(['Fine Arts: Painting'], merged).resolved).toHaveLength(1);
    // Live-only path is resolvable.
    expect(resolveSubjects(['Nursing'], merged).resolved).toHaveLength(1);
    // Shared path without code in live inherits historical code.
    expect(merged.byPath.get('Fine Arts')?.code).toBe('N');
    // Shared path keeps live's journal count.
    expect(merged.byPath.get('Medicine')?.journals).toBe(1);
  });
});

describe('gzip round-trip and validation', () => {
  it('round-trips sparse and populated tuples through gzipped JSON', async () => {
    const raw: HistoricalArchiveData = {
      asOf: '2026-10-27',
      countries: ['CA'],
      dates: ['2026-10-27'],
      journals: [
        ['Full Journal', ['Old Title'], ['2371-8366', '2371-8374'], 0, 0, [0], 0],
        ['Sparse Journal', [], ['1932-6203'], -1, -1, [], 0],
      ],
      publishers: ['Example Press'],
      snapshots: ['2026-10-27'],
      subjectCodes: [[0, 'R']],
      subjects: ['Medicine'],
      v: 1,
    };

    const viaGzip = await parseHistoricalJournalsGzip(gzipSync(Buffer.from(JSON.stringify(raw))));
    const viaSync = parseHistoricalJournals(raw);
    expect(viaGzip.records).toEqual(viaSync.records);
    expect(viaGzip.records[1]).toStrictEqual({
      asOf: '2026-10-27',
      issns: ['1932-6203'],
      subjects: [],
      title: 'Sparse Journal',
      titles: ['Sparse Journal'],
    });
    expect('publisher' in viaGzip.records[1]!).toBe(false);
    expect('country' in viaGzip.records[1]!).toBe(false);
    expect('subjectCodes' in viaGzip.records[1]!).toBe(false);
  });

  it('rejects unsupported schema versions and corrupted gzip buffers', async () => {
    const badVersion = gzipSync(Buffer.from(JSON.stringify({ v: 99 })));
    await expect(parseHistoricalJournalsGzip(badVersion)).rejects.toThrow(/malformed|unsupported/i);
    await expect(parseHistoricalJournalsGzip(Buffer.from('not-gzip'))).rejects.toThrow();
    await expect(
      loadHistoricalJournals(new URL('./nonexistent-historical-archive.json.gz', import.meta.url)),
    ).rejects.toThrow();
  });
});

describe('committed asset: assets/historical-journals.json.gz', () => {
  it('loads lazily, caches concurrent callers, and satisfies acceptance invariants', async () => {
    const [first, second] = await Promise.all([loadHistoricalJournals(), loadHistoricalJournals()]);

    expect(first).toBe(second);
    expect(HISTORICAL_ARCHIVE_URL.pathname.endsWith('/assets/historical-journals.json.gz')).toBe(
      true,
    );
    expect(first.asOf).toBe('2026-10-27');
    expect(first.snapshots).toHaveLength(15);
    expect(first.snapshots[0]).toBe('2014-11-12');
    expect(first.records.length).toBeGreaterThan(30_000);

    // Journal of Project Management: paired ISSNs 2371-8366 <-> 2371-8374.
    const jpmByPrint = first.pairedIssnsFor('2371-8366');
    expect(jpmByPrint).toHaveLength(1);
    expect(jpmByPrint[0]).toMatchObject({
      asOf: '2026-10-27',
      country: 'Canada',
      countryCode: 'CA',
      issns: ['2371-8366', '2371-8374'],
      publisher: 'Growing Science',
      title: 'Journal of Project Management',
    });
    expect(first.matchLogEntry(['2371-8374'], 'Journal of Project Management\n')).toMatchObject({
      asOf: '2026-10-27',
      country: 'Canada',
      issns: ['2371-8366', '2371-8374'],
      publisher: 'Growing Science',
      source: 'archive',
      title: 'Journal of Project Management',
    });

    // Canadian Journal of Biotechnology mistyped under 2371-8374 MUST NOT join.
    expect(first.matchLogEntry(['2371-8374'], 'Canadian Journal of Biotechnology')).toBeUndefined();
    expect(first.pairedIssnsFor('2560-8304')[0]).toMatchObject({
      country: 'Canada',
      issns: ['2560-8304'],
      title: 'Canadian Journal of Biotechnology',
    });

    // Windows-1253 mojibake repaired (GlobalizaciΓ³n -> Globalización).
    expect(first.pairedIssnsFor('1988-7116')[0]).toMatchObject({
      title: 'Revista Globalización, Competitividad y Gobernabilidad',
    });

    // Two distinct journals sharing 2500-154X remain separate records.
    expect(first.pairedIssnsFor('2500-154X')).toHaveLength(2);

    // Offline SubjectIndex covers active and retired LCC paths.
    expect(first.subjects.entries.length).toBeGreaterThan(500);
    expect(first.subjects.byCode.size).toBeGreaterThan(500);
    expect(
      resolveSubjects(['Medicine', 'QA1-939', 'Fine Arts: Painting'], first.subjects).resolved,
    ).toHaveLength(3);

    // Data hygiene invariants across every archived record.
    for (const record of first.records) {
      expect(/[\uF8F9-\uF8FB]/.test(record.title)).toBe(false);
      if (record.publisher) expect(/[\uF8F9-\uF8FB]/.test(record.publisher)).toBe(false);
      if (record.country) {
        expect(record.countryCode).toBeDefined();
        expect(countryCode(record.country)).toBe(record.countryCode);
      }
    }
  });
});
