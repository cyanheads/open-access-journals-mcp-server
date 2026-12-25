/**
 * @fileoverview The values the filters accept: countries, languages, licenses,
 * peer-review types, and subjects. Resolves a caller's spelling to the form the
 * index matches, and names close terms for one it doesn't know.
 * @module services/journals/vocabulary
 */

import { validationError } from '@cyanheads/mcp-ts-core/errors';
import type { SubjectEntry, SubjectIndex } from '@/services/files/snapshot-types.js';
import { foldText, titleKey } from './title-key.js';

export const LICENSES = [
  'CC BY',
  'CC BY-SA',
  'CC BY-ND',
  'CC BY-NC',
  'CC BY-NC-SA',
  'CC BY-NC-ND',
  'CC0',
  'Public domain',
  "Publisher's own license",
] as const;

export type License = (typeof LICENSES)[number];

export const REVIEW_TYPES = [
  'Double anonymous peer review',
  'Single anonymous peer review',
  'Open peer review',
  'Editorial review',
  'Post-publication peer review',
  'Unspecified peer review',
] as const;

export type ReviewType = (typeof REVIEW_TYPES)[number];

/** Every country in the journal CSV, named as the source prints it. */
const COUNTRIES: readonly (readonly [code: string, name: string])[] = [
  ['AE', 'United Arab Emirates'],
  ['AF', 'Afghanistan'],
  ['AL', 'Albania'],
  ['AM', 'Armenia'],
  ['AO', 'Angola'],
  ['AR', 'Argentina'],
  ['AT', 'Austria'],
  ['AU', 'Australia'],
  ['AX', 'Åland Islands'],
  ['AZ', 'Azerbaijan'],
  ['BA', 'Bosnia and Herzegovina'],
  ['BB', 'Barbados'],
  ['BD', 'Bangladesh'],
  ['BE', 'Belgium'],
  ['BF', 'Burkina Faso'],
  ['BG', 'Bulgaria'],
  ['BH', 'Bahrain'],
  ['BN', 'Brunei Darussalam'],
  ['BO', 'Bolivia, Plurinational State of'],
  ['BR', 'Brazil'],
  ['BT', 'Bhutan'],
  ['BY', 'Belarus'],
  ['CA', 'Canada'],
  ['CD', 'Congo, The Democratic Republic of the'],
  ['CH', 'Switzerland'],
  ['CI', "Côte d'Ivoire"],
  ['CL', 'Chile'],
  ['CM', 'Cameroon'],
  ['CN', 'China'],
  ['CO', 'Colombia'],
  ['CR', 'Costa Rica'],
  ['CU', 'Cuba'],
  ['CY', 'Cyprus'],
  ['CZ', 'Czechia'],
  ['DE', 'Germany'],
  ['DK', 'Denmark'],
  ['DO', 'Dominican Republic'],
  ['DZ', 'Algeria'],
  ['EC', 'Ecuador'],
  ['EE', 'Estonia'],
  ['EG', 'Egypt'],
  ['ES', 'Spain'],
  ['ET', 'Ethiopia'],
  ['FI', 'Finland'],
  ['FR', 'France'],
  ['GA', 'Gabon'],
  ['GB', 'United Kingdom'],
  ['GE', 'Georgia'],
  ['GH', 'Ghana'],
  ['GM', 'Gambia'],
  ['GR', 'Greece'],
  ['GT', 'Guatemala'],
  ['GU', 'Guam'],
  ['HK', 'Hong Kong'],
  ['HN', 'Honduras'],
  ['HR', 'Croatia'],
  ['HU', 'Hungary'],
  ['ID', 'Indonesia'],
  ['IE', 'Ireland'],
  ['IL', 'Israel'],
  ['IN', 'India'],
  ['IQ', 'Iraq'],
  ['IR', 'Iran, Islamic Republic of'],
  ['IS', 'Iceland'],
  ['IT', 'Italy'],
  ['JO', 'Jordan'],
  ['JP', 'Japan'],
  ['KE', 'Kenya'],
  ['KG', 'Kyrgyzstan'],
  ['KR', 'Korea, Republic of'],
  ['KW', 'Kuwait'],
  ['KZ', 'Kazakhstan'],
  ['LB', 'Lebanon'],
  ['LK', 'Sri Lanka'],
  ['LT', 'Lithuania'],
  ['LU', 'Luxembourg'],
  ['LV', 'Latvia'],
  ['LY', 'Libya'],
  ['MA', 'Morocco'],
  ['MD', 'Moldova, Republic of'],
  ['ME', 'Montenegro'],
  ['MK', 'North Macedonia'],
  ['ML', 'Mali'],
  ['MN', 'Mongolia'],
  ['MT', 'Malta'],
  ['MU', 'Mauritius'],
  ['MW', 'Malawi'],
  ['MX', 'Mexico'],
  ['MY', 'Malaysia'],
  ['MZ', 'Mozambique'],
  ['NA', 'Namibia'],
  ['NE', 'Niger'],
  ['NG', 'Nigeria'],
  ['NI', 'Nicaragua'],
  ['NL', 'Netherlands'],
  ['NO', 'Norway'],
  ['NP', 'Nepal'],
  ['NZ', 'New Zealand'],
  ['OM', 'Oman'],
  ['PA', 'Panama'],
  ['PE', 'Peru'],
  ['PH', 'Philippines'],
  ['PK', 'Pakistan'],
  ['PL', 'Poland'],
  ['PR', 'Puerto Rico'],
  ['PS', 'Palestine, State of'],
  ['PT', 'Portugal'],
  ['PY', 'Paraguay'],
  ['QA', 'Qatar'],
  ['RO', 'Romania'],
  ['RS', 'Serbia'],
  ['RU', 'Russian Federation'],
  ['RW', 'Rwanda'],
  ['SA', 'Saudi Arabia'],
  ['SE', 'Sweden'],
  ['SG', 'Singapore'],
  ['SI', 'Slovenia'],
  ['SK', 'Slovakia'],
  ['SN', 'Senegal'],
  ['SO', 'Somalia'],
  ['SS', 'South Sudan'],
  ['SV', 'El Salvador'],
  ['SY', 'Syrian Arab Republic'],
  ['TG', 'Togo'],
  ['TH', 'Thailand'],
  ['TJ', 'Tajikistan'],
  ['TL', 'Timor-Leste'],
  ['TN', 'Tunisia'],
  ['TR', 'Türkiye'],
  ['TT', 'Trinidad and Tobago'],
  ['TW', 'Taiwan, Province of China'],
  ['TZ', 'Tanzania, United Republic of'],
  ['UA', 'Ukraine'],
  ['UG', 'Uganda'],
  ['US', 'United States'],
  ['UY', 'Uruguay'],
  ['VE', 'Venezuela, Bolivarian Republic of'],
  ['VN', 'Viet Nam'],
  ['XK', 'Kosovo'],
  ['YE', 'Yemen'],
  ['ZA', 'South Africa'],
  ['ZW', 'Zimbabwe'],
];

/** Every language in the journal CSV, named as the source prints it. */
const LANGUAGES: readonly (readonly [code: string, name: string])[] = [
  ['AE', 'Avestan'],
  ['AF', 'Afrikaans'],
  ['AM', 'Amharic'],
  ['AN', 'Aragonese'],
  ['AR', 'Arabic'],
  ['AZ', 'Azerbaijani'],
  ['BE', 'Belarusian'],
  ['BG', 'Bulgarian'],
  ['BN', 'Bengali'],
  ['BS', 'Bosnian'],
  ['CA', 'Catalan'],
  ['CS', 'Czech'],
  ['CV', 'Chuvash'],
  ['DA', 'Danish'],
  ['DE', 'German'],
  ['EL', 'Modern Greek (1453-)'],
  ['EN', 'English'],
  ['ES', 'Spanish'],
  ['ET', 'Estonian'],
  ['EU', 'Basque'],
  ['FA', 'Persian'],
  ['FI', 'Finnish'],
  ['FR', 'French'],
  ['GA', 'Irish'],
  ['GD', 'Scottish Gaelic'],
  ['GL', 'Galician'],
  ['GN', 'Guarani'],
  ['GU', 'Gujarati'],
  ['HA', 'Hausa'],
  ['HE', 'Hebrew'],
  ['HI', 'Hindi'],
  ['HR', 'Croatian'],
  ['HT', 'Haitian'],
  ['HU', 'Hungarian'],
  ['HY', 'Armenian'],
  ['ID', 'Indonesian'],
  ['IS', 'Icelandic'],
  ['IT', 'Italian'],
  ['JA', 'Japanese'],
  ['KA', 'Georgian'],
  ['KK', 'Kazakh'],
  ['KO', 'Korean'],
  ['KU', 'Kurdish'],
  ['KY', 'Kirghiz'],
  ['LA', 'Latin'],
  ['LT', 'Lithuanian'],
  ['LV', 'Latvian'],
  ['MI', 'Maori'],
  ['MK', 'Macedonian'],
  ['MN', 'Mongolian'],
  ['MS', 'Malay (macrolanguage)'],
  ['NB', 'Norwegian Bokmål'],
  ['NE', 'Nepali (macrolanguage)'],
  ['NL', 'Dutch'],
  ['NN', 'Norwegian Nynorsk'],
  ['NO', 'Norwegian'],
  ['OC', 'Occitan (post 1500)'],
  ['PL', 'Polish'],
  ['PS', 'Pushto'],
  ['PT', 'Portuguese'],
  ['QU', 'Quechua'],
  ['RM', 'Romansh'],
  ['RO', 'Romanian'],
  ['RU', 'Russian'],
  ['SA', 'Sanskrit'],
  ['SE', 'Northern Sami'],
  ['SH', 'Serbo-Croatian'],
  ['SI', 'Sinhala'],
  ['SK', 'Slovak'],
  ['SL', 'Slovenian'],
  ['SQ', 'Albanian'],
  ['SR', 'Serbian'],
  ['ST', 'Southern Sotho'],
  ['SV', 'Swedish'],
  ['SW', 'Swahili (macrolanguage)'],
  ['TA', 'Tamil'],
  ['TH', 'Thai'],
  ['TK', 'Turkmen'],
  ['TL', 'Tagalog'],
  ['TR', 'Turkish'],
  ['TT', 'Tatar'],
  ['UG', 'Uighur'],
  ['UK', 'Ukrainian'],
  ['UR', 'Urdu'],
  ['UZ', 'Uzbek'],
  ['VE', 'Venda'],
  ['VI', 'Vietnamese'],
  ['WA', 'Walloon'],
  ['XH', 'Xhosa'],
  ['YO', 'Yoruba'],
  ['ZH', 'Chinese'],
  ['ZU', 'Zulu'],
];

/**
 * Spellings that neither the table nor `Intl.DisplayNames` holds in every
 * runtime, and the parts of the United Kingdom, which no journal is filed under.
 */
const COUNTRY_ALIASES: readonly (readonly [spelling: string, code: string])[] = [
  ['UK', 'GB'],
  ['Great Britain', 'GB'],
  ['Britain', 'GB'],
  ['England', 'GB'],
  ['Scotland', 'GB'],
  ['Wales', 'GB'],
  ['Northern Ireland', 'GB'],
  ['USA', 'US'],
  ['United States of America', 'US'],
  ['Turkey', 'TR'],
  ['Czech Republic', 'CZ'],
  ['Holland', 'NL'],
  ['Ivory Coast', 'CI'],
  ['Palestine', 'PS'],
  ['DR Congo', 'CD'],
  ['UAE', 'AE'],
  ['Macau', 'MO'],
  ['Macao', 'MO'],
  ['Burma', 'MM'],
  ['Swaziland', 'SZ'],
  ['Macedonia', 'MK'],
  ['Cabo Verde', 'CV'],
  ['East Timor', 'TL'],
  ['DRC', 'CD'],
  ['Republic of the Congo', 'CG'],
  ['Vatican', 'VA'],
  ['Holy See', 'VA'],
  ['Zaire', 'CD'],
];

/**
 * English names that neither the table nor `Intl.DisplayNames` holds in every
 * runtime, then the ISO 639-2 codes `Intl.getCanonicalLocales` leaves alone or
 * maps elsewhere: the bibliographic ones, `tgl`, and `hbs`.
 */
const LANGUAGE_ALIASES: readonly (readonly [spelling: string, code: string])[] = [
  ['Farsi', 'FA'],
  ['Castilian', 'ES'],
  ['Slovene', 'SL'],
  ['Azeri', 'AZ'],
  ['Flemish', 'NL'],
  ['Valencian', 'CA'],
  ['Moldovan', 'RO'],
  ['Moldavian', 'RO'],
  ['Sinhalese', 'SI'],
  ['Panjabi', 'PA'],
  ['Chichewa', 'NY'],
  ['Chewa', 'NY'],
  ['Oriya', 'OR'],
  ['Greenlandic', 'KL'],
  ['Bokmål', 'NB'],
  ['Nynorsk', 'NN'],
  ['alb', 'SQ'],
  ['arm', 'HY'],
  ['baq', 'EU'],
  ['bur', 'MY'],
  ['chi', 'ZH'],
  ['cze', 'CS'],
  ['dut', 'NL'],
  ['fre', 'FR'],
  ['geo', 'KA'],
  ['ger', 'DE'],
  ['gre', 'EL'],
  ['ice', 'IS'],
  ['mac', 'MK'],
  ['mao', 'MI'],
  ['may', 'MS'],
  ['per', 'FA'],
  ['rum', 'RO'],
  ['slo', 'SK'],
  ['tib', 'BO'],
  ['wel', 'CY'],
  ['tgl', 'TL'],
  ['hbs', 'SH'],
];

/**
 * The ISO 3166-1 and ISO 639-1 codes outside the tables. They are listed because
 * `Intl.DisplayNames` also names withdrawn codes, groupings such as the EU, and
 * test regions, and which ones differs by runtime.
 */
const OTHER_COUNTRIES =
  'AD AG AI AQ AS AW BI BJ BL BM BQ BS BV BW BZ CC CF CG CK CV CW CX DJ DM EH ER FJ FK FM FO GD GF GG GI GL GN GP GQ GS GW GY HM HT IM IO JE JM KH KI KM KN KP KY LA LC LI LR LS MC MF MG MH MM MO MP MQ MR MS MV NC NF NR NU PF PG PM PN PW RE SB SC SD SH SJ SL SM SR ST SX SZ TC TD TF TK TM TO TV UM UZ VA VC VG VI VU WF WS YT ZM';
const OTHER_LANGUAGES =
  'AA AB AK AS AV AY BA BI BM BO BR CE CH CO CR CU CY DV DZ EE EO FF FJ FO FY GV HO HZ IA IE IG II IK IO IU JV KG KI KJ KL KM KN KR KS KV KW LB LG LI LN LO LU MG MH ML MR MT MY NA ND NG NR NV NY OJ OM OR OS PA PI RN RW SC SD SG SM SN SO SS SU TE TG TI TN TO TS TW TY VO WO YI ZA';

/** All 249 ISO 3166-1 alpha-3 codes plus `XKX` for Kosovo, paired as `alpha2:alpha3`. */
const COUNTRY_ALPHA3 =
  'AD:AND AE:ARE AF:AFG AG:ATG AI:AIA AL:ALB AM:ARM AO:AGO AQ:ATA AR:ARG AS:ASM AT:AUT AU:AUS AW:ABW AX:ALA AZ:AZE BA:BIH BB:BRB BD:BGD BE:BEL BF:BFA BG:BGR BH:BHR BI:BDI BJ:BEN BL:BLM BM:BMU BN:BRN BO:BOL BQ:BES BR:BRA BS:BHS BT:BTN BV:BVT BW:BWA BY:BLR BZ:BLZ CA:CAN CC:CCK CD:COD CF:CAF CG:COG CH:CHE CI:CIV CK:COK CL:CHL CM:CMR CN:CHN CO:COL CR:CRI CU:CUB CV:CPV CW:CUW CX:CXR CY:CYP CZ:CZE DE:DEU DJ:DJI DK:DNK DM:DMA DO:DOM DZ:DZA EC:ECU EE:EST EG:EGY EH:ESH ER:ERI ES:ESP ET:ETH FI:FIN FJ:FJI FK:FLK FM:FSM FO:FRO FR:FRA GA:GAB GB:GBR GD:GRD GE:GEO GF:GUF GG:GGY GH:GHA GI:GIB GL:GRL GM:GMB GN:GIN GP:GLP GQ:GNQ GR:GRC GS:SGS GT:GTM GU:GUM GW:GNB GY:GUY HK:HKG HM:HMD HN:HND HR:HRV HT:HTI HU:HUN ID:IDN IE:IRL IL:ISR IM:IMN IN:IND IO:IOT IQ:IRQ IR:IRN IS:ISL IT:ITA JE:JEY JM:JAM JO:JOR JP:JPN KE:KEN KG:KGZ KH:KHM KI:KIR KM:COM KN:KNA KP:PRK KR:KOR KW:KWT KY:CYM KZ:KAZ LA:LAO LB:LBN LC:LCA LI:LIE LK:LKA LR:LBR LS:LSO LT:LTU LU:LUX LV:LVA LY:LBY MA:MAR MC:MCO MD:MDA ME:MNE MF:MAF MG:MDG MH:MHL MK:MKD ML:MLI MM:MMR MN:MNG MO:MAC MP:MNP MQ:MTQ MR:MRT MS:MSR MT:MLT MU:MUS MV:MDV MW:MWI MX:MEX MY:MYS MZ:MOZ NA:NAM NC:NCL NE:NER NF:NFK NG:NGA NI:NIC NL:NLD NO:NOR NP:NPL NR:NRU NU:NIU NZ:NZL OM:OMN PA:PAN PE:PER PF:PYF PG:PNG PH:PHL PK:PAK PL:POL PM:SPM PN:PCN PR:PRI PS:PSE PT:PRT PW:PLW PY:PRY QA:QAT RE:REU RO:ROU RS:SRB RU:RUS RW:RWA SA:SAU SB:SLB SC:SYC SD:SDN SE:SWE SG:SGP SH:SHN SI:SVN SJ:SJM SK:SVK SL:SLE SM:SMR SN:SEN SO:SOM SR:SUR SS:SSD ST:STP SV:SLV SX:SXM SY:SYR SZ:SWZ TC:TCA TD:TCD TF:ATF TG:TGO TH:THA TJ:TJK TK:TKL TL:TLS TM:TKM TN:TUN TO:TON TR:TUR TT:TTO TV:TUV TW:TWN TZ:TZA UA:UKR UG:UGA UM:UMI US:USA UY:URY UZ:UZB VA:VAT VC:VCT VE:VEN VG:VGB VI:VIR VN:VNM VU:VUT WF:WLF WS:WSM XK:XKX YE:YEM YT:MYT ZA:ZAF ZM:ZMB ZW:ZWE';

/** A run of single letters joined by periods, such as `U.S.A.`, `U.K.`, or `D.R.`. */
const DOTTED_INITIALISM = /(?<!\p{L})[A-Za-z](?:\.[A-Za-z])+\.?(?!\p{L})/gu;

/** BCP 47 primary language subtag with an optional 4-letter script and 2-letter or UN M.49 region. */
const BCP47_LANGUAGE = /^([a-z]{2,3})(?:-([a-z]{4}))?(?:-([a-z]{2}|\d{3}))?$/i;

/** ISO 15924 special/meta-script codes that name no writing system. */
const NON_WRITING_SCRIPTS: ReadonlySet<string> = new Set([
  'Zinh',
  'Zmth',
  'Zsye',
  'Zsym',
  'Zxxx',
  'Zyyy',
  'Zzzz',
]);

/** ISO 15924 private-use script range (`Qaaa`–`Qabx`), some of which ICU names (e.g. `Qaag`). */
const PRIVATE_USE_SCRIPT = /^Qa(?:a[a-z]|b[a-x])$/;

function collapseInitialisms(text: string): string {
  return text.replace(DOTTED_INITIALISM, (match) => match.replaceAll('.', ''));
}

/** Most values one list input takes, counted after a comma-separated string is split. */
export const MAX_LIST_VALUES = 50;

export interface CodedName {
  code: string;
  name: string;
}

/** A value shown when the list of accepted values is asked for. */
export interface VocabularyEntry {
  code?: string;
  value: string;
}

/** A value that names nothing in its vocabulary. */
export interface UnknownValue {
  /** Up to five accepted terms spelled like it, closest first. */
  suggestions: readonly string[];
  value: string;
}

/** Distinct values in the order given, and every one that wasn't recognized. */
export interface Resolution<T> {
  resolved: readonly T[];
  unknown: readonly UnknownValue[];
}

export type ResolvedSubject =
  | { kind: 'listed'; entry: SubjectEntry }
  /** A code taken as given, because no subject list was there to check it against. */
  | { kind: 'unchecked'; code: string };

export interface SubjectResolution extends Resolution<ResolvedSubject> {
  /** Terms that only the subject list can resolve. Always empty when one was given. */
  unlisted: readonly string[];
}

/**
 * Most comma-separated pieces tried as one term. The longest subject path holds
 * three commas; the bound keeps a long list from costing quadratic time.
 */
const MAX_TERM_PIECES = 8;

/**
 * Looks each value up whole, then split at commas with the longest join first,
 * so a term that contains commas can stand in a comma-separated list. `missed`
 * holds each piece that matched nothing. Throws `ValidationError` past
 * {@link MAX_LIST_VALUES} values, and past the most pieces that many can have,
 * so that a value repeated without end isn't looked up without end.
 */
export function resolveList<T>(
  values: readonly string[],
  lookup: (text: string) => T | undefined,
): { missed: string[]; resolved: T[] } {
  const resolved = new Set<T>();
  const missed = new Set<string>();
  const tooLong = (first: string) =>
    validationError(
      `A list takes at most ${MAX_LIST_VALUES} values, and the one starting with "${first}" holds more. Split it over several calls.`,
    );
  let piecesLeft = MAX_LIST_VALUES * MAX_TERM_PIECES;
  for (const value of values) {
    const pieces = value
      .split(',')
      .map((piece) => piece.trim())
      .filter(Boolean);
    // Commas alone name nothing. Left out, they would turn the filter into an empty group.
    if (pieces.length === 0) missed.add(value);
    const first = pieces[0] ?? value;
    piecesLeft -= Math.max(1, pieces.length);
    if (piecesLeft < 0) throw tooLong(first);
    let start = 0;
    while (start < pieces.length) {
      let end = Math.min(pieces.length, start + MAX_TERM_PIECES);
      let match: T | undefined;
      for (; end > start; end--) {
        match = lookup(pieces.slice(start, end).join(', '));
        if (match !== undefined) break;
      }
      if (match === undefined) {
        missed.add(pieces[start] as string);
        start++;
      } else {
        resolved.add(match);
        start = end;
      }
      if (resolved.size + missed.size > MAX_LIST_VALUES) throw tooLong(first);
    }
  }
  return { missed: [...missed], resolved: [...resolved] };
}

/** An accepted term, prepared for comparing against a misspelled one. */
interface CloseTerm {
  key: string;
  pairs: ReadonlySet<string>;
  term: string;
}

function letterPairs(key: string): Set<string> {
  const pairs = new Set<string>();
  for (let i = 0; i < key.length - 1; i++) pairs.add(key.slice(i, i + 2));
  return pairs;
}

/** The spelling as a whole, then each longer word of it, so "Oncolgy" is close to a term that lists Oncology. */
function closeTerms(term: string, spelling = term): CloseTerm[] {
  const whole = foldText(spelling);
  const words = whole.split(' ').filter((word) => word.length > 3 && word !== whole);
  return [whole, ...words].map((key) => ({ key, pairs: letterPairs(key), term }));
}

/** Share of letter pairs two spellings must have in common to count as close. */
const CLOSE_ENOUGH = 0.5;

/** Shared letter pairs as a share of both spellings' average, 0 when their lengths rule out a match. */
function pairOverlap(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  const total = a.size + b.size;
  if (total === 0 || (2 * Math.min(a.size, b.size)) / total < CLOSE_ENOUGH) return 0;
  return (2 * a.intersection(b).size) / total;
}

/**
 * Up to five terms: first those where one spelling starts a word of the other,
 * then those sharing the most letter pairs.
 */
function closestTerms(value: string, terms: readonly CloseTerm[]): string[] {
  const key = foldText(value);
  if (!key) return [];
  const pairs = letterPairs(key);
  const best = new Map<string, number>();
  for (const { key: other, pairs: otherPairs, term } of terms) {
    const alike = pairOverlap(pairs, otherPairs);
    const contained =
      ` ${other}`.includes(` ${key}`) || (other.length > 2 && ` ${key} `.includes(` ${other} `));
    if (!contained && alike < CLOSE_ENOUGH) continue;
    const score = contained ? 1 + alike : alike;
    if (score > (best.get(term) ?? 0)) best.set(term, score);
  }
  return [...best]
    .sort(([termA, a], [termB, b]) => b - a || (termA < termB ? -1 : 1))
    .slice(0, 5)
    .map(([term]) => term);
}

function withSuggestions(
  missed: readonly string[],
  terms: () => readonly CloseTerm[],
): UnknownValue[] {
  return missed.map((value) => ({ suggestions: closestTerms(value, terms()), value }));
}

function once<T>(create: () => T): () => T {
  let value: { created: T } | undefined;
  return () => {
    value ??= { created: create() };
    return value.created;
  };
}

/** Countries or languages: codes with one returned name and many accepted spellings. */
interface CodedVocabulary {
  byCode: ReadonlyMap<string, CodedName>;
  /** Keyed by `titleKey` of each accepted spelling. */
  bySpelling: ReadonlyMap<string, CodedName>;
  terms: readonly CloseTerm[];
}

/**
 * The table's own names win every collision, then the aliases, then the names
 * `Intl.DisplayNames` gives, which differ by runtime.
 */
function codedVocabulary(
  table: readonly (readonly [code: string, name: string])[],
  aliases: readonly (readonly [spelling: string, code: string])[],
  otherCodes: string,
  intlType: 'language' | 'region',
): CodedVocabulary {
  const byCode = new Map(table.map(([code, name]) => [code, { code, name }]));
  const intlNames = new Intl.DisplayNames(['en'], { type: intlType });
  for (const code of otherCodes.split(' ')) {
    byCode.set(code, { code, name: intlNames.of(code) ?? code });
  }

  const bySpelling = new Map<string, CodedName>();
  const accept = (spelling: string, code: string) => {
    const entry = byCode.get(code);
    const key = titleKey(spelling);
    if (entry && !bySpelling.has(key)) bySpelling.set(key, entry);
  };
  for (const [code, name] of table) accept(name, code);
  for (const [spelling, code] of aliases) accept(spelling, code);
  for (const [code, { name }] of byCode) {
    // "Iran, Islamic Republic of" is also "Islamic Republic of Iran".
    const comma = name.indexOf(', ');
    if (comma > 0) accept(`${name.slice(comma + 2)} ${name.slice(0, comma)}`, code);
    // "Malay (macrolanguage)" is also "Malay".
    accept(name.replace(/ \([^)]*\)$/, ''), code);
    accept(name, code);
  }
  for (const code of byCode.keys()) {
    const intlName = intlNames.of(code) ?? code;
    accept(intlName, code);
    if (intlType === 'region' && intlName.includes('.')) {
      accept(collapseInitialisms(intlName), code);
    }
  }

  return {
    byCode,
    bySpelling,
    // Codes and abbreviations are too short to be a useful near miss.
    terms: [...bySpelling]
      .filter(([spelling]) => spelling.length > 3)
      .flatMap(([spelling, { name }]) => closeTerms(name, spelling)),
  };
}

const countries = once(() => {
  const vocab = codedVocabulary(COUNTRIES, COUNTRY_ALIASES, OTHER_COUNTRIES, 'region');
  const byAlpha3 = new Map<string, CodedName>();
  for (const pair of COUNTRY_ALPHA3.split(' ')) {
    const [alpha2, alpha3] = pair.split(':');
    const entry = alpha2 === undefined ? undefined : vocab.byCode.get(alpha2);
    if (entry && alpha3 !== undefined) byAlpha3.set(alpha3, entry);
  }
  return { ...vocab, byAlpha3 };
});
const languages = once(() =>
  codedVocabulary(LANGUAGES, LANGUAGE_ALIASES, OTHER_LANGUAGES, 'language'),
);
const scriptDisplayNames = once(
  () => new Intl.DisplayNames(['en'], { fallback: 'none', type: 'script' }),
);
const regionDisplayNames = once(
  () => new Intl.DisplayNames(['en'], { fallback: 'none', type: 'region' }),
);

function lookupCountry(text: string): CodedName | undefined {
  const { byAlpha3, byCode, bySpelling } = countries();
  const upper = text.trim().toUpperCase();
  return byCode.get(upper) ?? byAlpha3.get(upper) ?? bySpelling.get(titleKey(text));
}

function findCountry(text: string): CodedName | undefined {
  const direct = lookupCountry(text);
  if (direct || !text.includes('.')) return direct;
  const collapsed = collapseInitialisms(text);
  return collapsed === text ? undefined : lookupCountry(collapsed);
}

function isValidScript(script: string): boolean {
  const titleCased = `${script.slice(0, 1).toUpperCase()}${script.slice(1).toLowerCase()}`;
  return (
    !NON_WRITING_SCRIPTS.has(titleCased) &&
    !PRIVATE_USE_SCRIPT.test(titleCased) &&
    scriptDisplayNames().of(titleCased) !== undefined
  );
}

function isValidRegion(region: string): boolean {
  if (/^\d{3}$/.test(region)) return regionDisplayNames().of(region) !== undefined;
  return countries().byCode.has(region.toUpperCase());
}

function findBareLanguage(trimmed: string): CodedName | undefined {
  const { byCode, bySpelling } = languages();
  const known = byCode.get(trimmed.toUpperCase()) ?? bySpelling.get(titleKey(trimmed));
  if (known || !/^[a-z]{2,3}$/i.test(trimmed)) return known;
  const canonical = Intl.getCanonicalLocales(trimmed)[0];
  return canonical === undefined ? undefined : byCode.get(canonical.toUpperCase());
}

function findLanguage(text: string): CodedName | undefined {
  const trimmed = text.trim();
  const direct = findBareLanguage(trimmed);
  if (direct) return direct;
  const match = BCP47_LANGUAGE.exec(trimmed);
  if (!match) return undefined;
  const [, primary, script, region] = match;
  if (!primary || (!script && !region)) return undefined;
  const base = findBareLanguage(primary);
  if (!base) return undefined;
  if (script !== undefined && !isValidScript(script)) return undefined;
  if (region !== undefined && !isValidRegion(region)) return undefined;
  return base;
}

export function resolveCountries(values: readonly string[]): Resolution<CodedName> {
  const { missed, resolved } = resolveList(values, findCountry);
  return { resolved, unknown: withSuggestions(missed, () => countries().terms) };
}

export function resolveLanguages(values: readonly string[]): Resolution<CodedName> {
  const { missed, resolved } = resolveList(values, findLanguage);
  return { resolved, unknown: withSuggestions(missed, () => languages().terms) };
}

/** The country's name as the source prints it. A code nothing names comes back as given. */
export function countryName(code: string): string {
  return countries().byCode.get(code.toUpperCase())?.name ?? code;
}

/** The language's name as the source prints it. A code nothing names comes back as given. */
export function languageName(code: string): string {
  return languages().byCode.get(code.toUpperCase())?.name ?? code;
}

/** The two-letter code of a country name printed in the journal CSV. */
export function countryCode(name: string): string | undefined {
  return findCountry(name)?.code;
}

/** The two-letter code of a language name printed in the journal CSV. */
export function languageCode(name: string): string | undefined {
  return findLanguage(name)?.code;
}

const licensesByKey = once(
  () => new Map(LICENSES.map((value) => [foldText(value).replaceAll(' ', ''), value])),
);

/** ` 4.0 international` once folded. The zero of `CC0` is no version. */
const LICENSE_VERSION = / ?(?<!cc)v?\d(?: \d)?(?: (?:international|unported|generic|universal))?$/;

/** Reads `CC BY-NC 4.0`, `cc-by-nc`, and `https://creativecommons.org/licenses/by-nc/4.0/` alike. */
export function findLicense(text: string): License | undefined {
  const url = /creativecommons\.org\/(licenses|publicdomain)\/([a-z-]+)/.exec(text.toLowerCase());
  let name = foldText(text);
  if (url) {
    const [, kind, deed = ''] = url;
    if (kind === 'licenses') name = `cc ${deed.replaceAll('-', ' ')}`;
    else name = deed === 'zero' ? 'cc0' : 'public domain';
  }
  const byKey = licensesByKey();
  return (
    byKey.get(name.replaceAll(' ', '')) ??
    byKey.get(name.replace(LICENSE_VERSION, '').replaceAll(' ', ''))
  );
}

/** `Double-blind`, `double anonymous`, and `Double anonymous peer review` share one key. */
function reviewKey(text: string): string {
  return foldText(text)
    .replace(/\bblind(?:ed)?\b/g, 'anonymous')
    .replace(/(?: peer)?(?: review)?$/, '');
}

const reviewTypesByKey = once(
  () => new Map(REVIEW_TYPES.map((value) => [reviewKey(value), value])),
);

export function findReviewType(text: string): ReviewType | undefined {
  return reviewTypesByKey().get(reviewKey(text));
}

const LCC_PREFIX = /^lcc\s*:\s*/i;
const LCC_CODE = /^[A-Z]{1,3}[\d.]*(?:-[A-Z]{0,3}[\d.]*)?$/;
const DASHES = /[\u2010-\u2015\u2212]/g;

function subjectCode(text: string): string {
  return text.trim().replace(LCC_PREFIX, '').replace(DASHES, '-').toUpperCase();
}

/**
 * Without the subject list "Law" could be a term or a code, so a bare code
 * counts only when it holds a digit or is written in capitals.
 */
function uncheckedCode(text: string): string | undefined {
  const code = subjectCode(text);
  if (!LCC_CODE.test(code)) return;
  return LCC_PREFIX.test(text.trim()) || /\d/.test(code) || text === text.toUpperCase()
    ? code
    : undefined;
}

function commaCount(text: string): number {
  return text.split(',').length - 1;
}

function findSubject(text: string, index: SubjectIndex): SubjectEntry | undefined {
  const byCode = index.byCode.get(subjectCode(text));
  if (LCC_PREFIX.test(text.trim())) return byCode;
  // "General Works" and "General works" are two subjects, so the exact spelling goes first.
  const entry = subjectTerms(index).exact.get(text) ?? index.byKey.get(foldText(text)) ?? byCode;
  // Folded, the list "Medicine, Surgery" reads like the path "Medicine: Surgery".
  return entry && commaCount(text) <= commaCount(entry.path) ? entry : undefined;
}

interface SubjectTerms {
  close: readonly CloseTerm[];
  exact: ReadonlyMap<string, SubjectEntry>;
}

const subjectTermsByIndex = new WeakMap<SubjectIndex, SubjectTerms>();

function subjectTerms(index: SubjectIndex): SubjectTerms {
  let terms = subjectTermsByIndex.get(index);
  if (!terms) {
    terms = {
      close: index.entries.flatMap((entry) => closeTerms(entry.term)),
      exact: new Map(index.entries.map((entry) => [entry.term, entry])),
    };
    subjectTermsByIndex.set(index, terms);
  }
  return terms;
}

/** For a mistyped code, the subjects whose codes start with the same letters. */
function closestSubjects(value: string, index: SubjectIndex): string[] {
  const letters = uncheckedCode(value)?.match(/^[A-Z]+/)?.[0];
  const sameLetters = index.entries.filter(
    ({ code }) => letters !== undefined && code?.match(/^[A-Z]+/)?.[0] === letters,
  );
  if (sameLetters.length === 0) return closestTerms(value, subjectTerms(index).close);
  return sameLetters.slice(0, 5).map((entry) => entry.term);
}

/**
 * Resolves terms, full paths, and LCC codes. Without an index, codes come back
 * `unchecked` and everything else in `unlisted`.
 */
export function resolveSubjects(
  values: readonly string[],
  index: SubjectIndex | undefined,
): SubjectResolution {
  if (!index) {
    const { missed, resolved } = resolveList(values, uncheckedCode);
    return {
      resolved: resolved.map((code) => ({ code, kind: 'unchecked' })),
      unknown: [],
      unlisted: missed,
    };
  }
  const { missed, resolved } = resolveList(values, (text) => findSubject(text, index));
  return {
    resolved: resolved.map((entry) => ({ entry, kind: 'listed' })),
    unknown: missed.map((value) => ({ suggestions: closestSubjects(value, index), value })),
    unlisted: [],
  };
}

function codedEntries(
  table: readonly (readonly [code: string, name: string])[],
): VocabularyEntry[] {
  return table
    .map(([code, value]) => ({ code, value }))
    .sort((a, b) => a.value.localeCompare(b.value, 'en'));
}

/** What each list holds before the journal CSV has loaded, countries and languages by name. */
export const STATIC_ENTRIES = {
  countries: codedEntries(COUNTRIES),
  languages: codedEntries(LANGUAGES),
  licenses: LICENSES.map((value) => ({ value })),
  review_types: REVIEW_TYPES.map((value) => ({ value })),
} as const satisfies Record<string, readonly VocabularyEntry[]>;
