/**
 * @fileoverview The filter vocabulary: accepted spellings, comma-separated
 * lists, and what is said about a value that isn't recognized.
 * @module tests/services/journals/vocabulary.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { describe, expect, it } from 'vitest';
import { parseJournalCsv } from '@/services/files/journal-snapshot.js';
import {
  countryCode,
  countryName,
  findLicense,
  findReviewType,
  languageCode,
  languageName,
  MAX_LIST_VALUES,
  resolveCountries,
  resolveLanguages,
  resolveList,
  resolveSubjects,
  STATIC_ENTRIES,
} from '@/services/journals/vocabulary.js';
import { expectLinear } from '../../helpers/cpu-time.js';
import { CSV_NAME, sample, thrownBy } from '../files/support.js';

const { subjects } = parseJournalCsv(sample('journals'), CSV_NAME);

const codes = ({ resolved }: { resolved: readonly { code: string }[] }) =>
  resolved.map(({ code }) => code);
const values = ({ unknown }: { unknown: readonly { value: string }[] }) =>
  unknown.map(({ value }) => value);

describe('countries', () => {
  it.each([
    ['BR', 'BR', 'Brazil'],
    ['br', 'BR', 'Brazil'],
    ['Brazil', 'BR', 'Brazil'],
    ['  bRaZiL ', 'BR', 'Brazil'],
    ['Iran, Islamic Republic of', 'IR', 'Iran, Islamic Republic of'],
    ['Islamic Republic of Iran', 'IR', 'Iran, Islamic Republic of'],
    ['Iran', 'IR', 'Iran, Islamic Republic of'],
    ['Democratic Republic of the Congo', 'CD', 'Congo, The Democratic Republic of the'],
    ['UK', 'GB', 'United Kingdom'],
    ['Great Britain', 'GB', 'United Kingdom'],
    ['USA', 'US', 'United States'],
    ['Turkey', 'TR', 'Türkiye'],
    ['Turkiye', 'TR', 'Türkiye'],
    ['Czech Republic', 'CZ', 'Czechia'],
    ['Ivory Coast', 'CI', "Côte d'Ivoire"],
    ['South Korea', 'KR', 'Korea, Republic of'],
    ['Russia', 'RU', 'Russian Federation'],
    ['Vietnam', 'VN', 'Viet Nam'],
    ['Taiwan', 'TW', 'Taiwan, Province of China'],
    ['China', 'CN', 'China'],
    ['Aland Islands', 'AX', 'Åland Islands'],
    ['Kosovo', 'XK', 'Kosovo'],
  ])('reads %j as %s', (text, code, name) => {
    expect(resolveCountries([text])).toEqual({ resolved: [{ code, name }], unknown: [] });
  });

  it('accept a country that has no listed journal', () => {
    expect(codes(resolveCountries(['JM', 'Haiti', 'Cambodia']))).toEqual(['JM', 'HT', 'KH']);
  });

  it.each(['VD', 'EU', 'SU', 'ZZ', 'QO', 'UN'])('do not take %s, which is no country', (code) => {
    expect(values(resolveCountries([code]))).toEqual([code]);
  });

  it.each(['Korea', 'Congo', 'Czechoslovakia', 'Yugoslavia', 'Virgin Islands', '&'])(
    'do not take ambiguous or non-country input %j',
    (text) => {
      expect(values(resolveCountries([text]))).toEqual([text]);
    },
  );

  it('accept all 250 ISO 3166-1 alpha-3 codes plus XKX in any case, and keep them out of suggestions', () => {
    const alpha3Pairs: readonly (readonly [alpha2: string, alpha3: string])[] = [
      ['AD', 'AND'],
      ['AE', 'ARE'],
      ['AF', 'AFG'],
      ['AG', 'ATG'],
      ['AI', 'AIA'],
      ['AL', 'ALB'],
      ['AM', 'ARM'],
      ['AO', 'AGO'],
      ['AQ', 'ATA'],
      ['AR', 'ARG'],
      ['AS', 'ASM'],
      ['AT', 'AUT'],
      ['AU', 'AUS'],
      ['AW', 'ABW'],
      ['AX', 'ALA'],
      ['AZ', 'AZE'],
      ['BA', 'BIH'],
      ['BB', 'BRB'],
      ['BD', 'BGD'],
      ['BE', 'BEL'],
      ['BF', 'BFA'],
      ['BG', 'BGR'],
      ['BH', 'BHR'],
      ['BI', 'BDI'],
      ['BJ', 'BEN'],
      ['BL', 'BLM'],
      ['BM', 'BMU'],
      ['BN', 'BRN'],
      ['BO', 'BOL'],
      ['BQ', 'BES'],
      ['BR', 'BRA'],
      ['BS', 'BHS'],
      ['BT', 'BTN'],
      ['BV', 'BVT'],
      ['BW', 'BWA'],
      ['BY', 'BLR'],
      ['BZ', 'BLZ'],
      ['CA', 'CAN'],
      ['CC', 'CCK'],
      ['CD', 'COD'],
      ['CF', 'CAF'],
      ['CG', 'COG'],
      ['CH', 'CHE'],
      ['CI', 'CIV'],
      ['CK', 'COK'],
      ['CL', 'CHL'],
      ['CM', 'CMR'],
      ['CN', 'CHN'],
      ['CO', 'COL'],
      ['CR', 'CRI'],
      ['CU', 'CUB'],
      ['CV', 'CPV'],
      ['CW', 'CUW'],
      ['CX', 'CXR'],
      ['CY', 'CYP'],
      ['CZ', 'CZE'],
      ['DE', 'DEU'],
      ['DJ', 'DJI'],
      ['DK', 'DNK'],
      ['DM', 'DMA'],
      ['DO', 'DOM'],
      ['DZ', 'DZA'],
      ['EC', 'ECU'],
      ['EE', 'EST'],
      ['EG', 'EGY'],
      ['EH', 'ESH'],
      ['ER', 'ERI'],
      ['ES', 'ESP'],
      ['ET', 'ETH'],
      ['FI', 'FIN'],
      ['FJ', 'FJI'],
      ['FK', 'FLK'],
      ['FM', 'FSM'],
      ['FO', 'FRO'],
      ['FR', 'FRA'],
      ['GA', 'GAB'],
      ['GB', 'GBR'],
      ['GD', 'GRD'],
      ['GE', 'GEO'],
      ['GF', 'GUF'],
      ['GG', 'GGY'],
      ['GH', 'GHA'],
      ['GI', 'GIB'],
      ['GL', 'GRL'],
      ['GM', 'GMB'],
      ['GN', 'GIN'],
      ['GP', 'GLP'],
      ['GQ', 'GNQ'],
      ['GR', 'GRC'],
      ['GS', 'SGS'],
      ['GT', 'GTM'],
      ['GU', 'GUM'],
      ['GW', 'GNB'],
      ['GY', 'GUY'],
      ['HK', 'HKG'],
      ['HM', 'HMD'],
      ['HN', 'HND'],
      ['HR', 'HRV'],
      ['HT', 'HTI'],
      ['HU', 'HUN'],
      ['ID', 'IDN'],
      ['IE', 'IRL'],
      ['IL', 'ISR'],
      ['IM', 'IMN'],
      ['IN', 'IND'],
      ['IO', 'IOT'],
      ['IQ', 'IRQ'],
      ['IR', 'IRN'],
      ['IS', 'ISL'],
      ['IT', 'ITA'],
      ['JE', 'JEY'],
      ['JM', 'JAM'],
      ['JO', 'JOR'],
      ['JP', 'JPN'],
      ['KE', 'KEN'],
      ['KG', 'KGZ'],
      ['KH', 'KHM'],
      ['KI', 'KIR'],
      ['KM', 'COM'],
      ['KN', 'KNA'],
      ['KP', 'PRK'],
      ['KR', 'KOR'],
      ['KW', 'KWT'],
      ['KY', 'CYM'],
      ['KZ', 'KAZ'],
      ['LA', 'LAO'],
      ['LB', 'LBN'],
      ['LC', 'LCA'],
      ['LI', 'LIE'],
      ['LK', 'LKA'],
      ['LR', 'LBR'],
      ['LS', 'LSO'],
      ['LT', 'LTU'],
      ['LU', 'LUX'],
      ['LV', 'LVA'],
      ['LY', 'LBY'],
      ['MA', 'MAR'],
      ['MC', 'MCO'],
      ['MD', 'MDA'],
      ['ME', 'MNE'],
      ['MF', 'MAF'],
      ['MG', 'MDG'],
      ['MH', 'MHL'],
      ['MK', 'MKD'],
      ['ML', 'MLI'],
      ['MM', 'MMR'],
      ['MN', 'MNG'],
      ['MO', 'MAC'],
      ['MP', 'MNP'],
      ['MQ', 'MTQ'],
      ['MR', 'MRT'],
      ['MS', 'MSR'],
      ['MT', 'MLT'],
      ['MU', 'MUS'],
      ['MV', 'MDV'],
      ['MW', 'MWI'],
      ['MX', 'MEX'],
      ['MY', 'MYS'],
      ['MZ', 'MOZ'],
      ['NA', 'NAM'],
      ['NC', 'NCL'],
      ['NE', 'NER'],
      ['NF', 'NFK'],
      ['NG', 'NGA'],
      ['NI', 'NIC'],
      ['NL', 'NLD'],
      ['NO', 'NOR'],
      ['NP', 'NPL'],
      ['NR', 'NRU'],
      ['NU', 'NIU'],
      ['NZ', 'NZL'],
      ['OM', 'OMN'],
      ['PA', 'PAN'],
      ['PE', 'PER'],
      ['PF', 'PYF'],
      ['PG', 'PNG'],
      ['PH', 'PHL'],
      ['PK', 'PAK'],
      ['PL', 'POL'],
      ['PM', 'SPM'],
      ['PN', 'PCN'],
      ['PR', 'PRI'],
      ['PS', 'PSE'],
      ['PT', 'PRT'],
      ['PW', 'PLW'],
      ['PY', 'PRY'],
      ['QA', 'QAT'],
      ['RE', 'REU'],
      ['RO', 'ROU'],
      ['RS', 'SRB'],
      ['RU', 'RUS'],
      ['RW', 'RWA'],
      ['SA', 'SAU'],
      ['SB', 'SLB'],
      ['SC', 'SYC'],
      ['SD', 'SDN'],
      ['SE', 'SWE'],
      ['SG', 'SGP'],
      ['SH', 'SHN'],
      ['SI', 'SVN'],
      ['SJ', 'SJM'],
      ['SK', 'SVK'],
      ['SL', 'SLE'],
      ['SM', 'SMR'],
      ['SN', 'SEN'],
      ['SO', 'SOM'],
      ['SR', 'SUR'],
      ['SS', 'SSD'],
      ['ST', 'STP'],
      ['SV', 'SLV'],
      ['SX', 'SXM'],
      ['SY', 'SYR'],
      ['SZ', 'SWZ'],
      ['TC', 'TCA'],
      ['TD', 'TCD'],
      ['TF', 'ATF'],
      ['TG', 'TGO'],
      ['TH', 'THA'],
      ['TJ', 'TJK'],
      ['TK', 'TKL'],
      ['TL', 'TLS'],
      ['TM', 'TKM'],
      ['TN', 'TUN'],
      ['TO', 'TON'],
      ['TR', 'TUR'],
      ['TT', 'TTO'],
      ['TV', 'TUV'],
      ['TW', 'TWN'],
      ['TZ', 'TZA'],
      ['UA', 'UKR'],
      ['UG', 'UGA'],
      ['UM', 'UMI'],
      ['US', 'USA'],
      ['UY', 'URY'],
      ['UZ', 'UZB'],
      ['VA', 'VAT'],
      ['VC', 'VCT'],
      ['VE', 'VEN'],
      ['VG', 'VGB'],
      ['VI', 'VIR'],
      ['VN', 'VNM'],
      ['VU', 'VUT'],
      ['WF', 'WLF'],
      ['WS', 'WSM'],
      ['XK', 'XKX'],
      ['YE', 'YEM'],
      ['YT', 'MYT'],
      ['ZA', 'ZAF'],
      ['ZM', 'ZMB'],
      ['ZW', 'ZWE'],
    ];
    expect(alpha3Pairs).toHaveLength(250);
    for (const [alpha2, alpha3] of alpha3Pairs) {
      expect(codes(resolveCountries([alpha3]))).toEqual([alpha2]);
      expect(codes(resolveCountries([alpha3.toLowerCase()]))).toEqual([alpha2]);
      expect(countryCode(` ${alpha3[0]}${alpha3.slice(1).toLowerCase()} `)).toBe(alpha2);
    }
    // `AND` resolves Andorra, while `&` (which folds to "and") must never resolve to `AD`.
    expect(resolveCountries(['&'])).toMatchObject({
      resolved: [],
      unknown: [{ value: '&' }],
    });
    // Three-letter codes stay out of suggestions.
    const suggestions = resolveCountries(['BRZ']).unknown[0]?.suggestions ?? [];
    expect(suggestions.every((term) => term.length > 3)).toBe(true);
  });

  it.each([
    ['U.S.A.', 'US', 'United States'],
    ['u.s.a.', 'US', 'United States'],
    ['U.S.', 'US', 'United States'],
    ['U.K.', 'GB', 'United Kingdom'],
    ['U.A.E.', 'AE', 'United Arab Emirates'],
    ['D.R. Congo', 'CD', 'Congo, The Democratic Republic of the'],
    ['D.R.C.', 'CD', 'Congo, The Democratic Republic of the'],
    ['St. Lucia', 'LC', undefined],
    ['St.Lucia', 'LC', undefined],
    ['U.S. Virgin Islands', 'VI', undefined],
    ['US Virgin Islands', 'VI', undefined],
    ['U.S. Outlying Islands', 'UM', undefined],
    ['US Outlying Islands', 'UM', undefined],
  ])('reads dotted or collapsed name %j as %s', (text, code, name) => {
    const { resolved, unknown } = resolveCountries([text]);
    expect(unknown).toEqual([]);
    expect(codes({ resolved })).toEqual([code]);
    if (name !== undefined) expect(resolved[0]?.name).toBe(name);
  });

  it.each([
    ['UAE', 'AE', 'United Arab Emirates'],
    ['Macau', 'MO', undefined],
    ['Macao', 'MO', undefined],
    ['Burma', 'MM', undefined],
    ['Swaziland', 'SZ', undefined],
    ['Macedonia', 'MK', 'North Macedonia'],
    ['Cabo Verde', 'CV', undefined],
    ['East Timor', 'TL', 'Timor-Leste'],
    ['DRC', 'CD', 'Congo, The Democratic Republic of the'],
    ['Republic of the Congo', 'CG', undefined],
    ['Vatican', 'VA', undefined],
    ['Holy See', 'VA', undefined],
    ['Zaire', 'CD', 'Congo, The Democratic Republic of the'],
  ])('reads alias %j as %s', (text, code, name) => {
    const { resolved, unknown } = resolveCountries([text]);
    expect(unknown).toEqual([]);
    expect(codes({ resolved })).toEqual([code]);
    if (name !== undefined) expect(resolved[0]?.name).toBe(name);
  });

  it.each<[name: string, build: (chars: number) => string]>([
    ['repeated single-letter dots ending in a word', (chars) => `${'a.'.repeat(chars / 2)}ab`],
    ['repeated single-letter pairs without a closer', (chars) => `${'a.a.'.repeat(chars / 4)}z`],
    ['long dotted line ending in a newline', (chars) => `${'a.'.repeat(chars / 2)}\ny`],
    ['line breaks throughout dotted text', (chars) => `a.${'  \r\n'.repeat(chars / 4)}b.`],
  ])(
    'handles dotted lookup misses in linear time for %s',
    (_, build) => {
      expectLinear((chars) => {
        const text = build(chars);
        return () => countryCode(text);
      });
    },
    0,
  );

  it('list the 142 countries of the journal file, each accepted by its own name and code', () => {
    expect(STATIC_ENTRIES.countries).toHaveLength(142);
    for (const { code = '', value } of STATIC_ENTRIES.countries) {
      expect(codes(resolveCountries([value]))).toEqual([code]);
      expect(codes(resolveCountries([code]))).toEqual([code]);
      expect(countryName(code)).toBe(value);
      expect(countryCode(value)).toBe(code);
    }
  });
});

describe('languages', () => {
  it.each([
    ['es', 'ES', 'Spanish'],
    ['ES', 'ES', 'Spanish'],
    ['Spanish', 'ES', 'Spanish'],
    ['spa', 'ES', 'Spanish'],
    ['Farsi', 'FA', 'Persian'],
    ['Malay', 'MS', 'Malay (macrolanguage)'],
    ['Malay (macrolanguage)', 'MS', 'Malay (macrolanguage)'],
    ['Greek', 'EL', 'Modern Greek (1453-)'],
    ['Modern Greek (1453-)', 'EL', 'Modern Greek (1453-)'],
    ['Norwegian Bokmal', 'NB', 'Norwegian Bokmål'],
    // Node reads `tgl` as Filipino, and neither runtime maps `hbs`.
    ['tgl', 'TL', 'Tagalog'],
    ['hbs', 'SH', 'Serbo-Croatian'],
  ])('reads %j as %s', (text, code, name) => {
    expect(resolveLanguages([text])).toEqual({ resolved: [{ code, name }], unknown: [] });
  });

  /** The 20 languages with two ISO 639-2 codes: bibliographic, terminological, ISO 639-1. */
  it.each([
    ['alb', 'sqi', 'SQ'],
    ['arm', 'hye', 'HY'],
    ['baq', 'eus', 'EU'],
    ['bur', 'mya', 'MY'],
    ['chi', 'zho', 'ZH'],
    ['cze', 'ces', 'CS'],
    ['dut', 'nld', 'NL'],
    ['fre', 'fra', 'FR'],
    ['geo', 'kat', 'KA'],
    ['ger', 'deu', 'DE'],
    ['gre', 'ell', 'EL'],
    ['ice', 'isl', 'IS'],
    ['mac', 'mkd', 'MK'],
    ['mao', 'mri', 'MI'],
    ['may', 'msa', 'MS'],
    ['per', 'fas', 'FA'],
    ['rum', 'ron', 'RO'],
    ['slo', 'slk', 'SK'],
    ['tib', 'bod', 'BO'],
    ['wel', 'cym', 'CY'],
  ])('read %s and %s as %s', (bibliographic, terminological, code) => {
    expect(codes(resolveLanguages([bibliographic]))).toEqual([code]);
    expect(codes(resolveLanguages([terminological]))).toEqual([code]);
  });

  it('list the 92 languages of the journal file, each accepted by its own name and code', () => {
    expect(STATIC_ENTRIES.languages).toHaveLength(92);
    for (const { code = '', value } of STATIC_ENTRIES.languages) {
      expect(codes(resolveLanguages([value]))).toEqual([code]);
      expect(codes(resolveLanguages([code]))).toEqual([code]);
      expect(languageName(code)).toBe(value);
      expect(languageCode(value)).toBe(code);
    }
  });

  it.each([
    ['Castilian', 'ES', 'Spanish'],
    ['Slovene', 'SL', 'Slovenian'],
    ['Azeri', 'AZ', 'Azerbaijani'],
    ['Flemish', 'NL', 'Dutch'],
    ['Valencian', 'CA', 'Catalan'],
    ['Moldovan', 'RO', 'Romanian'],
    ['Moldavian', 'RO', 'Romanian'],
    ['Sinhalese', 'SI', 'Sinhala'],
    ['Panjabi', 'PA', undefined],
    ['Chichewa', 'NY', undefined],
    ['Chewa', 'NY', undefined],
    ['Oriya', 'OR', undefined],
    ['Greenlandic', 'KL', undefined],
    ['Bokmål', 'NB', 'Norwegian Bokmål'],
    ['Bokmal', 'NB', 'Norwegian Bokmål'],
    ['Nynorsk', 'NN', 'Norwegian Nynorsk'],
  ])('reads alias %j as %s', (text, code, name) => {
    const { resolved, unknown } = resolveLanguages([text]);
    expect(unknown).toEqual([]);
    expect(codes({ resolved })).toEqual([code]);
    if (name !== undefined) expect(resolved[0]?.name).toBe(name);
  });

  it.each([
    ['pt-BR', 'PT', 'Portuguese'],
    ['en-US', 'EN', 'English'],
    ['zh-CN', 'ZH', 'Chinese'],
    ['zh-Hans', 'ZH', 'Chinese'],
    ['zh-hans', 'ZH', 'Chinese'],
    ['ZH-HANS', 'ZH', 'Chinese'],
    ['zh-Hant', 'ZH', 'Chinese'],
    ['zh-Hant-TW', 'ZH', 'Chinese'],
    ['sr-Latn', 'SR', 'Serbian'],
    ['sr-Cyrl', 'SR', 'Serbian'],
    ['az-Arab', 'AZ', 'Azerbaijani'],
    ['mn-Zanb', 'MN', 'Mongolian'],
    ['sr-latn-rs', 'SR', 'Serbian'],
    ['es-419', 'ES', 'Spanish'],
    ['en-001', 'EN', 'English'],
    ['por-BR', 'PT', 'Portuguese'],
    ['ger-DE', 'DE', 'German'],
    ['tgl-PH', 'TL', 'Tagalog'],
    ['hbs-Latn', 'SH', 'Serbo-Croatian'],
    ['Serbo-Croatian', 'SH', 'Serbo-Croatian'],
  ])('reads BCP 47 tag or hyphenated name %j as %s', (text, code, name) => {
    expect(resolveLanguages([text])).toEqual({ resolved: [{ code, name }], unknown: [] });
  });

  it.each([
    'zz',
    'xyz',
    'Klingonese',
    'Gaelic',
    '&',
    'en-invalid',
    'xx-US',
    'en-ZZ',
    'en-1234',
    'no-NB',
    'en-Zzzz',
    'en-zzzz',
    'en-Zyyy',
    'en-Zinh',
    'en-Zxxx',
    'en-Zmth',
    'en-Zsym',
    'en-Zsye',
    'my-Qaag',
    'en-Qaaa',
    'en-Xxxx',
    'pt-BR-extra',
    'es-999',
    'es-000',
    'en-EU',
    'en-SU',
    'en-VD',
  ])('do not take %s', (text) => {
    expect(values(resolveLanguages([text]))).toEqual([text]);
  });
});

describe('licenses', () => {
  it.each([
    ['CC BY', 'CC BY'],
    ['cc-by', 'CC BY'],
    ['ccby', 'CC BY'],
    ['CC BY 4.0', 'CC BY'],
    ['CC-BY-NC-SA 3.0', 'CC BY-NC-SA'],
    ['cc by nc nd', 'CC BY-NC-ND'],
    ['CC0', 'CC0'],
    ['CC0 1.0', 'CC0'],
    ['public domain', 'Public domain'],
    ["publisher's own license", "Publisher's own license"],
    ['Publisher\u2019s own license', "Publisher's own license"],
    ['https://creativecommons.org/licenses/by/4.0/', 'CC BY'],
    ['http://creativecommons.org/licenses/by-nc-sa/3.0/deed.en', 'CC BY-NC-SA'],
    ['https://www.creativecommons.org/licenses/by-nd/4.0', 'CC BY-ND'],
    ['https://creativecommons.org/publicdomain/zero/1.0/', 'CC0'],
    ['https://creativecommons.org/publicdomain/mark/1.0/', 'Public domain'],
  ])('reads %j as %s', (text, license) => {
    expect(findLicense(text)).toBe(license);
  });

  it.each(['MIT', 'CC', 'CC BY-SA-NC', 'https://example.org/licenses/by/4.0/'])(
    'do not take %s',
    (text) => {
      expect(findLicense(text)).toBeUndefined();
    },
  );
});

describe('peer-review types', () => {
  it.each([
    ['Double anonymous peer review', 'Double anonymous peer review'],
    ['double-anonymous', 'Double anonymous peer review'],
    ['Double-blind', 'Double anonymous peer review'],
    ['double blind peer review', 'Double anonymous peer review'],
    ['SINGLE BLIND', 'Single anonymous peer review'],
    ['open', 'Open peer review'],
    ['Open peer-review', 'Open peer review'],
    ['Editorial review', 'Editorial review'],
    ['post publication', 'Post-publication peer review'],
    ['Post-publication peer review', 'Post-publication peer review'],
    ['unspecified', 'Unspecified peer review'],
  ])('reads %j as %s', (text, type) => {
    expect(findReviewType(text)).toBe(type);
  });

  it.each(['triple blind', 'peer review', 'anonymous'])('do not take %s', (text) => {
    expect(findReviewType(text)).toBeUndefined();
  });
});

describe('subjects', () => {
  const pathsOf = (...given: string[]) =>
    resolveSubjects(given, subjects).resolved.map((subject) =>
      subject.kind === 'listed' ? subject.entry.path : subject,
    );
  const secret = 'Social Sciences: Societies: secret, benevolent, etc.';

  it.each([
    ['a term', 'Nursing', 'Medicine: Nursing'],
    ['a term in another case', 'nURSING', 'Medicine: Nursing'],
    ['a full path', 'Medicine: Nursing', 'Medicine: Nursing'],
    ['a path without its punctuation', 'medicine nursing', 'Medicine: Nursing'],
    ['a code', 'RT1-120', 'Medicine: Nursing'],
    ['a code in lower case', 'rt1-120', 'Medicine: Nursing'],
    ['a code with its prefix', 'LCC:RT1-120', 'Medicine: Nursing'],
    ['a code with its prefix in another form', 'lcc: rt1-120', 'Medicine: Nursing'],
    ['a one-letter code', 'R', 'Medicine'],
    [
      'a term without a code',
      'Bibliography',
      'Bibliography. Library science. Information resources: Bibliography',
    ],
    ['a term that holds commas', 'secret, benevolent, etc.', secret],
    ['a path that holds commas', secret, secret],
  ])('reads %s', (_, text, path) => {
    expect(pathsOf(text)).toEqual([path]);
  });

  it('read a term as the index names it, the form journal records return', () => {
    // The record's own subject term is this text, not its last part.
    expect(pathsOf('Societies: secret, benevolent, etc.')).toEqual([secret]);
  });

  it.each([
    ['General Works', 'A'],
    ['General works', 'R5-130.5'],
    ['general works', 'A'],
    ['GENERAL WORKS', 'A'],
  ])('tell two terms that differ in case apart: %j is %s', (text, code) => {
    const [subject] = resolveSubjects([text], subjects).resolved;
    expect(subject).toMatchObject({ entry: { code }, kind: 'listed' });
  });

  it('read a comma-separated string as a list, not as a path', () => {
    // Without punctuation this equals the path `Medicine: Nursing`.
    expect(pathsOf('Medicine, Nursing')).toEqual(['Medicine', 'Medicine: Nursing']);
  });

  it('find a term with commas inside a comma-separated list', () => {
    expect(pathsOf('Nursing, secret, benevolent, etc., Fine Arts')).toEqual([
      'Medicine: Nursing',
      secret,
      'Fine Arts',
    ]);
  });

  it('answer an unknown code with subjects whose codes share its letters', () => {
    expect(resolveSubjects(['RT999'], subjects).unknown).toEqual([
      { suggestions: ['Nursing'], value: 'RT999' },
    ]);
  });

  it('do not read a prefixed code as a term', () => {
    expect(values(resolveSubjects(['LCC:Nursing'], subjects))).toEqual(['LCC:Nursing']);
  });

  it('have nothing unlisted while the list is loaded', () => {
    expect(resolveSubjects(['Nursing', 'Astrology'], subjects).unlisted).toEqual([]);
  });

  describe('before the list has loaded', () => {
    it.each([
      ['LCC:R', 'R'],
      ['lcc:qa1-939', 'QA1-939'],
      ['qa1-939', 'QA1-939'],
      ['HD5481-5630.7', 'HD5481-5630.7'],
      ['R', 'R'],
      ['QA', 'QA'],
    ])('take the code %j unchecked', (text, code) => {
      expect(resolveSubjects([text], undefined)).toEqual({
        resolved: [{ code, kind: 'unchecked' }],
        unknown: [],
        unlisted: [],
      });
    });

    it.each(['Law', 'r', 'Nursing', 'MEDICINE', 'LCC:Nursing'])(
      'leave %j for the list to resolve',
      (text) => {
        expect(resolveSubjects([text], undefined)).toEqual({
          resolved: [],
          unknown: [],
          unlisted: [text],
        });
      },
    );
  });
});

describe('lists', () => {
  it('try the whole string, then split it at commas with the longest join first', () => {
    expect(
      codes(resolveCountries(['Korea, Republic of, BR, Iran, Islamic Republic of', 'fr'])),
    ).toEqual(['KR', 'BR', 'IR', 'FR']);
    expect(
      codes(resolveCountries(['Korea, Republic of, BRA, U.K., U.S.A., Burma, US Virgin Islands'])),
    ).toEqual(['KR', 'BR', 'GB', 'US', 'MM', 'VI']);
    expect(
      codes(resolveLanguages(['pt-BR, Castilian, ger-DE, zh-Hans, Serbo-Croatian, es-419'])),
    ).toEqual(['PT', 'ES', 'DE', 'ZH', 'SH']);
  });

  it('keep each value once, in the order given', () => {
    expect(codes(resolveCountries(['UK', 'Brazil', 'GB', 'br, United Kingdom']))).toEqual([
      'GB',
      'BR',
    ]);
  });

  it('name every value that is not recognized, beside those that are', () => {
    const { resolved, unknown } = resolveCountries(['Brasil, BR, Narnia', 'Atlantis']);
    expect(codes({ resolved })).toEqual(['BR']);
    expect(values({ unknown })).toEqual(['Brasil', 'Narnia', 'Atlantis']);
  });

  it.each([',', ' , , '])('do not read commas alone (%j) as an empty list', (text) => {
    expect(values(resolveCountries([text]))).toEqual([text]);
  });

  const fifty = STATIC_ENTRIES.countries.slice(0, MAX_LIST_VALUES).map(({ code }) => code);

  it('take 50 values, counted after a string is split', () => {
    expect(MAX_LIST_VALUES).toBe(50);
    expect(resolveCountries([fifty.join(',')]).resolved).toHaveLength(50);
    expect(thrownBy(() => resolveCountries([`${fifty.join(',')},Zimbabwe`]))).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      message: expect.stringContaining('at most 50 values'),
    });
  });

  it('count values that are not recognized as well', () => {
    const strangers = Array.from({ length: 51 }, (_, i) => `Nowhere ${i}`).join(',');
    expect(thrownBy(() => resolveCountries([strangers]))).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
    });
  });
});

describe('a list that repeats itself', () => {
  it('is refused before its values are looked up without end', () => {
    let lookups = 0;
    const lookup = (text: string) => {
      lookups++;
      return text === 'a' ? 'A' : undefined;
    };
    const error = thrownBy(() => resolveList([Array(10_000).fill('q').join(',')], lookup));
    expect(error).toMatchObject({ code: JsonRpcErrorCode.ValidationError });
    expect(error).toHaveProperty('message', expect.stringContaining('at most 50 values'));
    expect(lookups).toBeLessThanOrEqual(3_200);
  });

  it('is read when it holds no more pieces than 50 of the longest terms', () => {
    const lookup = (text: string) => (text === 'a' ? 'A' : undefined);
    expect(resolveList([Array(400).fill('a').join(',')], lookup)).toEqual({
      missed: [],
      resolved: ['A'],
    });
  });
});

describe('suggestions', () => {
  it.each([
    ['a misspelling', resolveCountries(['Brasil']), 'Brazil'],
    ['a dropped letter', resolveLanguages(['Portugese']), 'Portuguese'],
    ['part of a name', resolveCountries(['Guinea Bissau Republic']), 'Guinea-Bissau'],
    ['a subject', resolveSubjects(['Nursin'], subjects), 'Nursing'],
    [
      'a word inside a longer term',
      resolveSubjects(['Computer scence'], subjects),
      'Electronic computers. Computer science',
    ],
  ])('put the closest term first for %s', (_, { unknown }, term) => {
    expect(unknown[0]?.suggestions[0]).toBe(term);
  });

  it('stop at five', () => {
    const [unknown] = resolveCountries(['Republic']).unknown;
    expect(unknown?.suggestions).toHaveLength(5);
  });

  it('are empty when nothing is close', () => {
    expect(resolveCountries(['Qwxzptk']).unknown).toEqual([{ suggestions: [], value: 'Qwxzptk' }]);
  });
});

describe('static lists', () => {
  it('hold the nine licenses and six review types as the filters take them', () => {
    expect(STATIC_ENTRIES.licenses.map(({ value }) => value)).toEqual([
      'CC BY',
      'CC BY-SA',
      'CC BY-ND',
      'CC BY-NC',
      'CC BY-NC-SA',
      'CC BY-NC-ND',
      'CC0',
      'Public domain',
      "Publisher's own license",
    ]);
    expect(STATIC_ENTRIES.review_types.map(({ value }) => value)).toEqual([
      'Double anonymous peer review',
      'Single anonymous peer review',
      'Open peer review',
      'Editorial review',
      'Post-publication peer review',
      'Unspecified peer review',
    ]);
  });
});
