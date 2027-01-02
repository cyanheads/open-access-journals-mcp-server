#!/usr/bin/env bun
/**
 * @fileoverview Builds `assets/historical-journals.json.gz` from DOAJ's dated
 * Zenodo Journal CSV snapshots (`2014-11-12` onward). Supports both offline
 * `--from-dir <dir>` builds and online DataCite + Zenodo fetches with polite
 * pacing, non-`curl` User-Agent, and MD5 verification. Zero external runtime
 * dependencies: includes an embedded ZIP + OOXML `.xlsx` reader alongside the
 * server's own CSV reader.
 *
 * Usage:
 *   bun run scripts/build-historical-journals.ts --from-dir <cache-dir> [--out assets/historical-journals.json.gz]
 *   bun run scripts/build-historical-journals.ts [--cache-dir .cache/doaj-zenodo] [--datacite-file <json>] [--out assets/historical-journals.json.gz]
 *
 * @module scripts/build-historical-journals
 */

import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { gzipSync, inflateRawSync } from 'node:zlib';
import { readCsv } from '@/services/files/csv-bytes.js';
import type {
  HistoricalArchiveData,
  HistoricalJournalTuple,
} from '@/services/files/historical-journals.js';
import { isWithin, LEVEL_SEPARATOR, parentOf } from '@/services/files/subject-path.js';
import { normalizeIssn } from '@/services/journals/identifiers.js';
import { foldText, titleKey } from '@/services/journals/title-key.js';
import { countryCode } from '@/services/journals/vocabulary.js';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const DEFAULT_OUT = join(REPO_ROOT, 'assets', 'historical-journals.json.gz');
const DEFAULT_CACHE_DIR = join(REPO_ROOT, '.cache', 'doaj-zenodo');
const DEFAULT_MIN_DATE = '2014-11-12';
const DATACITE_QUERY_URL =
  'https://api.datacite.org/dois?query=creators.name%3A%22Directory%20of%20Open%20Access%20Journals%22%20AND%20titles.title%3A%22DOAJ%20Journal%20CSV%22&page%5Bsize%5D=100';
const ZENODO_PACE_MS = 1800;
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;

/** Legacy ISO 3166-1 / DOAJ country spellings present in 2014–2019 snapshots. */
const LEGACY_COUNTRY_CODES: ReadonlyMap<string, string> = new Map([
  ['Macedonia, the Former Yugoslav Republic of', 'MK'],
  ['Kosova', 'XK'],
  ["Korea, Democratic People's Republic of", 'KP'],
]);

/** Historical DOAJ LCC spelling typos in 2016–2017 snapshots, normalized to canonical paths. */
const SUBJECT_PATH_FIXES: ReadonlyMap<string, string> = new Map([
  [
    'Language and Literature: Languages and literature of Eastern Asia, Africa, Oceania: Japanese language and litterature',
    'Language and Literature: Languages and literature of Eastern Asia, Africa, Oceania: Japanese language and literature',
  ],
  [
    'Social Sciences: Industries. Land use. Labor: Special industries and trades: Engery industries. Energy policy. Fuel trade',
    'Social Sciences: Industries. Land use. Labor: Special industries and trades: Energy industries. Energy policy. Fuel trade',
  ],
  [
    'Technology: Mechanical engineering and machinery: Control engineering systems. Automatic machinerey (General)',
    'Technology: Mechanical engineering and machinery: Control engineering systems. Automatic machinery (General)',
  ],
  [
    'Technology: Chemical technology: Oils, fats, and waxes: Petroleum refining. Petrolueum products',
    'Technology: Chemical technology: Oils, fats, and waxes: Petroleum refining. Petroleum products',
  ],
]);

const MONTHS: ReadonlyMap<string, string> = new Map([
  ['january', '01'],
  ['february', '02'],
  ['march', '03'],
  ['april', '04'],
  ['may', '05'],
  ['june', '06'],
  ['july', '07'],
  ['august', '08'],
  ['september', '09'],
  ['october', '10'],
  ['november', '11'],
  ['december', '12'],
]);

interface CliOptions {
  cacheDir: string;
  dataciteFile?: string;
  fromDir?: string;
  minDate: string;
  outPath: string;
}

interface SnapshotSource {
  date: string;
  filePath: string;
  label: string;
}

interface CachedManifestEntry {
  checksum: string;
  date: string;
  doi: string;
  fileName: string;
  localFile: string;
  recid: string;
  size: number;
  title: string;
}

interface DataCiteRecord {
  attributes: {
    dates?: { date?: string; dateType?: string }[];
    relatedIdentifiers?: { relatedIdentifier?: string; relationType?: string }[];
    titles?: { title?: string }[];
  };
  id: string;
}

interface DataCiteResponse {
  data: DataCiteRecord[];
  links?: { next?: string };
}

interface ZenodoRecordResponse {
  doi?: string;
  files?: {
    checksum?: string;
    key: string;
    links?: { self?: string };
    size: number;
  }[];
  id: number;
  metadata?: { title?: string };
}

function packageUserAgent(): string {
  const pkgPath = join(REPO_ROOT, 'package.json');
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { version?: string };
  return `open-access-journals-mcp-server/${pkg.version ?? '0.0.0'}`;
}

function parseCliArgs(argv: readonly string[]): CliOptions {
  let fromDir: string | undefined;
  let cacheDir = DEFAULT_CACHE_DIR;
  let dataciteFile: string | undefined;
  let outPath = DEFAULT_OUT;
  let minDate = DEFAULT_MIN_DATE;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = argv[i + 1];
    switch (arg) {
      case '--from-dir':
        if (!next) throw new Error('--from-dir requires a directory path');
        fromDir = resolve(next);
        i++;
        break;
      case '--cache-dir':
        if (!next) throw new Error('--cache-dir requires a directory path');
        cacheDir = resolve(next);
        i++;
        break;
      case '--datacite-file':
        if (!next) throw new Error('--datacite-file requires a file path');
        dataciteFile = resolve(next);
        i++;
        break;
      case '--out':
        if (!next) throw new Error('--out requires an output file path');
        outPath = resolve(next);
        i++;
        break;
      case '--min-date':
        if (!next || !/^\d{4}-\d{2}-\d{2}$/.test(next)) {
          throw new Error('--min-date requires YYYY-MM-DD');
        }
        minDate = next;
        i++;
        break;
      case '--help':
      case '-h':
        console.log(
          'Usage: bun run scripts/build-historical-journals.ts [--from-dir <dir>] [--cache-dir <dir>] [--datacite-file <json>] [--min-date YYYY-MM-DD] [--out <path>]',
        );
        process.exit(0);
        break;
      default:
        throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return {
    cacheDir,
    ...(dataciteFile !== undefined && { dataciteFile }),
    ...(fromDir !== undefined && { fromDir }),
    minDate,
    outPath,
  };
}

// ---------------------------------------------------------------------------
// Zero-dependency ZIP + OOXML (.xlsx) reader
// ---------------------------------------------------------------------------

interface ZipEntry {
  compressedSize: number;
  localHeaderOffset: number;
  method: number;
  name: string;
  uncompressedSize: number;
}

function readZipDirectory(buf: Buffer): Map<string, ZipEntry> {
  let eocd = -1;
  const minPos = Math.max(0, buf.length - 65_557);
  for (let i = buf.length - 22; i >= minPos; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('ZIP end-of-central-directory record not found.');

  let entryCount = buf.readUInt16LE(eocd + 10);
  let cdOffset = buf.readUInt32LE(eocd + 16);

  if (entryCount === 0xffff || cdOffset === 0xffffffff) {
    const loc = eocd - 20;
    if (loc < 0 || buf.readUInt32LE(loc) !== 0x07064b50) {
      throw new Error('ZIP64 end-of-central-directory locator not found.');
    }
    const z64Off = Number(buf.readBigUInt64LE(loc + 8));
    if (buf.readUInt32LE(z64Off) !== 0x06064b50) {
      throw new Error('ZIP64 end-of-central-directory record not found.');
    }
    entryCount = Number(buf.readBigUInt64LE(z64Off + 32));
    cdOffset = Number(buf.readBigUInt64LE(z64Off + 48));
  }

  const entries = new Map<string, ZipEntry>();
  let pos = cdOffset;
  for (let i = 0; i < entryCount; i++) {
    if (buf.readUInt32LE(pos) !== 0x02014b50) {
      throw new Error(`Invalid ZIP central-directory header at offset ${pos}.`);
    }
    const method = buf.readUInt16LE(pos + 10);
    let compressedSize = buf.readUInt32LE(pos + 20);
    let uncompressedSize = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    let localHeaderOffset = buf.readUInt32LE(pos + 42);
    const name = buf.toString('utf8', pos + 46, pos + 46 + nameLen);

    if (
      compressedSize === 0xffffffff ||
      uncompressedSize === 0xffffffff ||
      localHeaderOffset === 0xffffffff
    ) {
      let ex = pos + 46 + nameLen;
      const exEnd = ex + extraLen;
      while (ex + 4 <= exEnd) {
        const tag = buf.readUInt16LE(ex);
        const len = buf.readUInt16LE(ex + 2);
        ex += 4;
        if (tag === 0x0001) {
          let p = ex;
          if (uncompressedSize === 0xffffffff) {
            uncompressedSize = Number(buf.readBigUInt64LE(p));
            p += 8;
          }
          if (compressedSize === 0xffffffff) {
            compressedSize = Number(buf.readBigUInt64LE(p));
            p += 8;
          }
          if (localHeaderOffset === 0xffffffff) {
            localHeaderOffset = Number(buf.readBigUInt64LE(p));
          }
          break;
        }
        ex += len;
      }
    }

    entries.set(name, { compressedSize, localHeaderOffset, method, name, uncompressedSize });
    pos += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function readZipEntry(buf: Buffer, entry: ZipEntry): Buffer {
  const off = entry.localHeaderOffset;
  if (buf.readUInt32LE(off) !== 0x04034b50) {
    throw new Error(`Invalid ZIP local file header for ${entry.name}.`);
  }
  const nameLen = buf.readUInt16LE(off + 26);
  const extraLen = buf.readUInt16LE(off + 28);
  const dataStart = off + 30 + nameLen + extraLen;
  const slice = buf.subarray(dataStart, dataStart + entry.compressedSize);
  if (entry.method === 0) return Buffer.from(slice);
  if (entry.method === 8) return inflateRawSync(slice);
  throw new Error(`Unsupported ZIP compression method ${entry.method} for ${entry.name}.`);
}

function decodeXmlText(text: string): string {
  let out = text;
  if (out.includes('&')) {
    out = out.replace(
      /&(?:#(\d+)|#x([0-9a-fA-F]+)|(amp|lt|gt|quot|apos));/g,
      (match, dec?: string, hex?: string, named?: string) => {
        if (dec !== undefined) return String.fromCodePoint(Number.parseInt(dec, 10));
        if (hex !== undefined) return String.fromCodePoint(Number.parseInt(hex, 16));
        switch (named) {
          case 'amp':
            return '&';
          case 'lt':
            return '<';
          case 'gt':
            return '>';
          case 'quot':
            return '"';
          case 'apos':
            return "'";
          default:
            return match;
        }
      },
    );
  }
  if (out.includes('_x')) {
    out = out.replace(/_x([0-9A-Fa-f]{4})_/g, (_, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    );
  }
  return out;
}

function extractTextRuns(xml: string): string {
  const cleaned = xml.includes('<rPh') ? xml.replace(/<rPh\b[^>]*>[\s\S]*?<\/rPh>/g, '') : xml;
  let out = '';
  let idx = 0;
  while (idx < cleaned.length) {
    const start = cleaned.indexOf('<t', idx);
    if (start < 0) break;
    const after = cleaned[start + 2];
    if (after !== '>' && after !== ' ' && after !== '/') {
      idx = start + 2;
      continue;
    }
    const gt = cleaned.indexOf('>', start + 2);
    if (gt < 0) break;
    if (cleaned[gt - 1] === '/') {
      idx = gt + 1;
      continue;
    }
    const end = cleaned.indexOf('</t>', gt + 1);
    if (end < 0) break;
    out += decodeXmlText(cleaned.slice(gt + 1, end));
    idx = end + 4;
  }
  return out;
}

function parseSharedStrings(xml: string): string[] {
  const strings: string[] = [];
  let pos = 0;
  while (pos < xml.length) {
    const start = xml.indexOf('<si', pos);
    if (start < 0) break;
    const after = xml[start + 3];
    if (after !== '>' && after !== ' ' && after !== '/') {
      pos = start + 3;
      continue;
    }
    const gt = xml.indexOf('>', start + 3);
    if (gt < 0) break;
    if (xml[gt - 1] === '/') {
      strings.push('');
      pos = gt + 1;
      continue;
    }
    const end = xml.indexOf('</si>', gt + 1);
    if (end < 0) break;
    strings.push(extractTextRuns(xml.slice(gt + 1, end)));
    pos = end + 5;
  }
  return strings;
}

function colRefToIndex(ref: string): number {
  let col = 0;
  for (let i = 0; i < ref.length; i++) {
    const code = ref.charCodeAt(i);
    if (code >= 65 && code <= 90) col = col * 26 + (code - 64);
    else if (code >= 97 && code <= 122) col = col * 26 + (code - 96);
    else break;
  }
  return col - 1;
}

function readXmlAttr(tag: string, attr: string): string | undefined {
  const needle = `${attr}="`;
  let pos = 0;
  while (pos < tag.length) {
    const idx = tag.indexOf(needle, pos);
    if (idx < 0) return;
    const before = idx > 0 ? tag[idx - 1] : '';
    if (before === ' ' || before === '\t' || before === '\n' || before === '\r') {
      const valStart = idx + needle.length;
      const valEnd = tag.indexOf('"', valStart);
      if (valEnd >= 0) return tag.slice(valStart, valEnd);
    }
    pos = idx + needle.length;
  }
  return;
}

function parseXlsxRows(buf: Buffer): { headers: string[]; rows: string[][] } {
  const zip = readZipDirectory(buf);
  const wbEntry = zip.get('xl/workbook.xml');
  const relsEntry = zip.get('xl/_rels/workbook.xml.rels');
  if (!wbEntry || !relsEntry) {
    throw new Error('XLSX archive lacks xl/workbook.xml or xl/_rels/workbook.xml.rels.');
  }
  const wbXml = readZipEntry(buf, wbEntry).toString('utf8');
  const relsXml = readZipEntry(buf, relsEntry).toString('utf8');

  const relTargets = new Map<string, string>();
  for (const match of relsXml.matchAll(/<Relationship\b[^>]*>/g)) {
    const id = readXmlAttr(match[0], 'Id');
    const target = readXmlAttr(match[0], 'Target');
    if (id && target) relTargets.set(id, target.replace(/^\//, ''));
  }

  const firstSheetTag = /<sheet\b[^>]*>/.exec(wbXml)?.[0];
  const sheetRid = firstSheetTag ? readXmlAttr(firstSheetTag, 'r:id') : undefined;
  const target = sheetRid ? relTargets.get(sheetRid) : undefined;
  const sheetPath = target
    ? target.startsWith('xl/')
      ? target
      : `xl/${target}`
    : 'xl/worksheets/sheet1.xml';

  const sheetEntry = zip.get(sheetPath);
  if (!sheetEntry) throw new Error(`XLSX worksheet entry not found: ${sheetPath}`);

  const ssEntry = zip.get('xl/sharedStrings.xml');
  const sharedStrings = ssEntry
    ? parseSharedStrings(readZipEntry(buf, ssEntry).toString('utf8'))
    : [];
  const sheetXml = readZipEntry(buf, sheetEntry).toString('utf8');

  const allRows: string[][] = [];
  let pos = sheetXml.indexOf('<sheetData');
  if (pos < 0) return { headers: [], rows: [] };
  const limit = sheetXml.indexOf('</sheetData>', pos);
  const sheetEnd = limit >= 0 ? limit : sheetXml.length;

  while (pos < sheetEnd) {
    const rowStart = sheetXml.indexOf('<row', pos);
    if (rowStart < 0 || rowStart >= sheetEnd) break;
    const afterRow = sheetXml[rowStart + 4];
    if (afterRow !== '>' && afterRow !== ' ' && afterRow !== '/') {
      pos = rowStart + 4;
      continue;
    }
    const rowGt = sheetXml.indexOf('>', rowStart + 4);
    if (rowGt < 0 || rowGt >= sheetEnd) break;
    if (sheetXml[rowGt - 1] === '/') {
      pos = rowGt + 1;
      continue;
    }
    const rowEnd = sheetXml.indexOf('</row>', rowGt + 1);
    if (rowEnd < 0 || rowEnd > sheetEnd) break;

    const row: string[] = [];
    let cPos = rowGt + 1;
    let nextCol = 0;
    while (cPos < rowEnd) {
      const cStart = sheetXml.indexOf('<c', cPos);
      if (cStart < 0 || cStart >= rowEnd) break;
      const afterC = sheetXml[cStart + 2];
      if (afterC !== '>' && afterC !== ' ' && afterC !== '/') {
        cPos = cStart + 2;
        continue;
      }
      const cGt = sheetXml.indexOf('>', cStart + 2);
      if (cGt < 0 || cGt > rowEnd) break;
      const cTag = sheetXml.slice(cStart, cGt + 1);
      const rAttr = readXmlAttr(cTag, 'r');
      const col = rAttr ? colRefToIndex(rAttr) : nextCol;
      nextCol = col + 1;

      if (sheetXml[cGt - 1] === '/') {
        cPos = cGt + 1;
        continue;
      }
      const cEnd = sheetXml.indexOf('</c>', cGt + 1);
      if (cEnd < 0 || cEnd > rowEnd) break;

      const cellBody = sheetXml.slice(cGt + 1, cEnd);
      const tAttr = readXmlAttr(cTag, 't');
      let val = '';
      if (tAttr === 's') {
        const vStart = cellBody.indexOf('<v>');
        const vEnd = vStart >= 0 ? cellBody.indexOf('</v>', vStart + 3) : -1;
        if (vStart >= 0 && vEnd >= 0) {
          val = sharedStrings[Number.parseInt(cellBody.slice(vStart + 3, vEnd), 10)] ?? '';
        }
      } else if (tAttr === 'inlineStr') {
        val = extractTextRuns(cellBody);
      } else {
        const vStart = cellBody.indexOf('<v');
        if (vStart >= 0) {
          const vGt = cellBody.indexOf('>', vStart + 2);
          const vEnd = vGt >= 0 ? cellBody.indexOf('</v>', vGt + 1) : -1;
          if (vGt >= 0 && vEnd >= 0) {
            val = decodeXmlText(cellBody.slice(vGt + 1, vEnd));
          }
        }
      }

      if (val !== '') {
        while (row.length < col) row.push('');
        row[col] = val;
      }
      cPos = cEnd + 4;
    }

    if (row.some((cell) => cell.trim() !== '')) allRows.push(row);
    pos = rowEnd + 6;
  }

  const [headerRow = [], ...rows] = allRows;
  return { headers: headerRow.map((h) => h.trim()), rows };
}

function parseCsvRows(buf: Buffer): { headers: string[]; rows: string[][] } {
  let headers: string[] = [];
  const rows: string[][] = [];
  let isFirst = true;
  readCsv(buf, (rec) => {
    const cells = Array.from({ length: rec.length }, (_, i) => rec.text(i));
    if (isFirst) {
      isFirst = false;
      headers = cells.map((h) => h.trim());
    } else if (cells.some((c) => c.trim() !== '')) {
      rows.push(cells);
    }
  });
  return { headers, rows };
}

function parseTabularFile(filePath: string): { headers: string[]; rows: string[][] } {
  const buf = readFileSync(filePath);
  const ext = extname(filePath).toLowerCase();
  if (ext === '.xlsx') return parseXlsxRows(buf);
  if (ext === '.csv') return parseCsvRows(buf);
  throw new Error(`Unsupported snapshot extension "${ext}" for ${filePath}.`);
}

// ---------------------------------------------------------------------------
// Encoding repair (UTF-8 misread as windows-1253 with PUA U+F8F9..U+F8FB)
// ---------------------------------------------------------------------------

const WIN1253_TO_BYTE: ReadonlyMap<number, number> = (() => {
  const decoder = new TextDecoder('windows-1253');
  const map = new Map<number, number>();
  for (let byte = 0; byte < 256; byte++) {
    const ch = decoder.decode(Uint8Array.of(byte));
    if (ch.length === 1 && ch.charCodeAt(0) !== 0xfffd) {
      map.set(ch.charCodeAt(0), byte);
    }
  }
  // Unmapped windows-1253 bytes that Excel mapped into Private Use Area U+F8F9..U+F8FB.
  map.set(0xf8f9, 0xaa);
  map.set(0xf8fa, 0xd2);
  map.set(0xf8fb, 0xff);
  return map;
})();

const utf8FatalDecoder = new TextDecoder('utf-8', { fatal: true });

function hasNonAscii(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) >= 0x80) return true;
  }
  return false;
}

/**
 * Reverses UTF-8-read-as-windows-1253 mojibake. MUST be called BEFORE `.trim()`
 * so a trailing `U+00A0` (`0xA0`, e.g. second byte of UTF-8 `à` or NBSP) is not
 * stripped prior to UTF-8 re-decoding.
 */
function repairWin1253Mojibake(raw: string): { changed: boolean; text: string } {
  if (!hasNonAscii(raw)) return { changed: false, text: raw };
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) {
    const byte = WIN1253_TO_BYTE.get(raw.charCodeAt(i));
    if (byte === undefined) return { changed: false, text: raw };
    bytes[i] = byte;
  }
  try {
    const decoded = utf8FatalDecoder.decode(bytes);
    return { changed: decoded !== raw, text: decoded };
  } catch {
    return { changed: false, text: raw };
  }
}

/**
 * Detects `?`-corrupted text from lossy exports (`2019-12-03` replaced non-Latin
 * scripts with `?`, e.g. `"?????????"`, and `2018-01-09` replaced modifier primes
 * inside words with `?`, e.g. `"Deatel?nost?"`).
 */
function isQuestionCorrupted(text: string): boolean {
  return /\?{2,}|\p{L}\?\p{L}/u.test(text);
}

// ---------------------------------------------------------------------------
// DataCite + Zenodo snapshot discovery & polite download
// ---------------------------------------------------------------------------

function parseDateFromTitle(title: string): string | undefined {
  const match = title.match(/(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})/);
  if (!match) return;
  const [, day = '', monthName = '', year = ''] = match;
  const month = MONTHS.get(monthName.toLowerCase());
  if (!month) return;
  return `${year}-${month}-${day.padStart(2, '0')}`;
}

function parseDateFromFileName(name: string): string | undefined {
  const iso = name.match(/(\d{4}-\d{2}-\d{2})/);
  if (iso?.[1]) return iso[1];
  const compact = name.match(/(?:^|[_-])(\d{4})(\d{2})(\d{2})(?:[_.-]|$)/);
  if (compact?.[1] && compact[2] && compact[3]) {
    return `${compact[1]}-${compact[2]}-${compact[3]}`;
  }
  return parseDateFromTitle(name);
}

let lastZenodoFetchAt = 0;

async function fetchPaced(url: string, userAgent: string, paceMs: number): Promise<Response> {
  for (let attempt = 1; attempt <= 4; attempt++) {
    if (paceMs > 0) {
      const waitMs = lastZenodoFetchAt + paceMs - Date.now();
      if (waitMs > 0) await new Promise((r) => setTimeout(r, waitMs));
      lastZenodoFetchAt = Date.now();
    }
    const response = await fetch(url, {
      headers: { Accept: '*/*', 'User-Agent': userAgent },
    });
    if (response.status === 429 || (response.status >= 500 && response.status < 600)) {
      const retryHeader = Number(response.headers.get('retry-after') ?? '10');
      const delayMs = Math.max(
        (Number.isFinite(retryHeader) ? retryHeader : 10) * 1000,
        attempt * 5000,
      );
      console.error(
        `  [retry ${attempt}/4] HTTP ${response.status} on ${url}; waiting ${delayMs}ms`,
      );
      await response.body?.cancel();
      await new Promise((r) => setTimeout(r, delayMs));
      continue;
    }
    return response;
  }
  throw new Error(`Exhausted retries fetching ${url}`);
}

async function loadDataCiteRecords(
  userAgent: string,
  dataciteFile?: string,
): Promise<DataCiteRecord[]> {
  if (dataciteFile) {
    const raw = JSON.parse(readFileSync(dataciteFile, 'utf8')) as DataCiteResponse;
    return raw.data;
  }
  const records: DataCiteRecord[] = [];
  let nextUrl: string | undefined = DATACITE_QUERY_URL;
  while (nextUrl) {
    const response = await fetchPaced(nextUrl, userAgent, 0);
    if (!response.ok) {
      throw new Error(`DataCite query failed with HTTP ${response.status}`);
    }
    const page = (await response.json()) as DataCiteResponse;
    records.push(...page.data);
    nextUrl = page.links?.next;
  }
  return records;
}

async function resolveSourcesOnline(options: CliOptions): Promise<SnapshotSource[]> {
  const ua = packageUserAgent();
  mkdirSync(options.cacheDir, { recursive: true });
  const dcRecords = await loadDataCiteRecords(ua, options.dataciteFile);

  const byDate = new Map<
    string,
    { date: string; doi: string; hasCollected: boolean; recid: string; title: string }
  >();
  for (const record of dcRecords) {
    const rels = record.attributes.relatedIdentifiers ?? [];
    if (!rels.some((rel) => rel.relationType === 'IsVersionOf')) continue;
    const title = record.attributes.titles?.[0]?.title ?? '';
    const collected = record.attributes.dates?.find((d) => d.dateType === 'Collected')?.date;
    const date = collected ?? parseDateFromTitle(title);
    if (!date || date < options.minDate) continue;
    const recid = record.id.split('.').pop();
    if (!recid || !/^\d+$/.test(recid)) continue;

    const existing = byDate.get(date);
    const hasCollected = collected !== undefined;
    const preferNew =
      !existing ||
      (hasCollected && !existing.hasCollected) ||
      (hasCollected === existing.hasCollected && Number(recid) < Number(existing.recid));
    if (preferNew) {
      byDate.set(date, { date, doi: record.id, hasCollected, recid, title });
    }
  }

  const targets = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
  const manifest: CachedManifestEntry[] = [];
  const sources: SnapshotSource[] = [];

  for (const target of targets) {
    const metaPath = join(options.cacheDir, `${target.date}__${target.recid}.meta.json`);
    let meta: ZenodoRecordResponse;
    if (existsSync(metaPath)) {
      meta = JSON.parse(readFileSync(metaPath, 'utf8')) as ZenodoRecordResponse;
    } else {
      const response = await fetchPaced(
        `https://zenodo.org/api/records/${target.recid}`,
        ua,
        ZENODO_PACE_MS,
      );
      if (!response.ok) {
        throw new Error(`Zenodo record ${target.recid} failed with HTTP ${response.status}`);
      }
      meta = (await response.json()) as ZenodoRecordResponse;
      writeFileSync(metaPath, JSON.stringify(meta, null, 2));
    }

    const file = meta.files?.find((entry) => /\.(csv|xlsx)$/i.test(entry.key));
    if (!file?.links?.self) {
      throw new Error(`Zenodo record ${target.recid} has no .csv/.xlsx file.`);
    }
    const ext = extname(file.key).toLowerCase();
    const localFile = `${target.date}__${target.recid}${ext}`;
    const localPath = join(options.cacheDir, localFile);
    const expectedMd5 = file.checksum?.startsWith('md5:') ? file.checksum.slice(4) : undefined;

    let cachedValid = false;
    if (existsSync(localPath)) {
      const existingBytes = readFileSync(localPath);
      const md5 = createHash('md5').update(existingBytes).digest('hex');
      cachedValid = existingBytes.length === file.size && (!expectedMd5 || md5 === expectedMd5);
    }

    if (!cachedValid) {
      const response = await fetchPaced(file.links.self, ua, ZENODO_PACE_MS);
      if (!response.ok) {
        throw new Error(`Download failed (${response.status}) for ${file.links.self}`);
      }
      const bytes = Buffer.from(await response.arrayBuffer());
      const md5 = createHash('md5').update(bytes).digest('hex');
      if (bytes.length !== file.size) {
        throw new Error(
          `Size mismatch for ${localFile}: got ${bytes.length}, expected ${file.size}`,
        );
      }
      if (expectedMd5 && md5 !== expectedMd5) {
        throw new Error(`MD5 mismatch for ${localFile}: got ${md5}, expected ${expectedMd5}`);
      }
      writeFileSync(localPath, bytes);
    }

    manifest.push({
      checksum: file.checksum ?? '',
      date: target.date,
      doi: target.doi,
      fileName: file.key,
      localFile,
      recid: target.recid,
      size: file.size,
      title: target.title,
    });
    sources.push({
      date: target.date,
      filePath: localPath,
      label: `${target.date} (${target.recid})`,
    });
  }

  writeFileSync(join(options.cacheDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  return sources;
}

function resolveSourcesFromDir(fromDir: string, minDate: string): SnapshotSource[] {
  const manifestPath = join(fromDir, 'manifest.json');
  if (existsSync(manifestPath)) {
    const entries = JSON.parse(readFileSync(manifestPath, 'utf8')) as CachedManifestEntry[];
    const byDate = new Map<string, SnapshotSource>();
    for (const entry of entries) {
      if (entry.date < minDate) continue;
      if (!byDate.has(entry.date)) {
        byDate.set(entry.date, {
          date: entry.date,
          filePath: join(fromDir, entry.localFile),
          label: `${entry.date} (${entry.recid})`,
        });
      }
    }
    return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
  }

  const byDate = new Map<string, SnapshotSource>();
  for (const name of readdirSync(fromDir).sort()) {
    const ext = extname(name).toLowerCase();
    if (ext !== '.csv' && ext !== '.xlsx') continue;
    const date = parseDateFromFileName(name);
    if (!date || date < minDate) continue;
    if (!byDate.has(date)) {
      byDate.set(date, { date, filePath: join(fromDir, name), label: `${date} (${name})` });
    }
  }
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

// ---------------------------------------------------------------------------
// Snapshot parsing, quirk detection, subject normalization, and merging
// ---------------------------------------------------------------------------

interface ParsedSnapshotRow {
  altTitle: string;
  country?: string;
  issns: string[];
  lccCodes: string[];
  publisher: string;
  rawSubjects: string;
  subjects: string[];
  title: string;
}

interface ParsedSnapshot {
  date: string;
  droppedShifted: number;
  flatSubjects: boolean;
  label: string;
  lossyText: boolean;
  mojibakeRepaired: number;
  rows: ParsedSnapshotRow[];
  totalRows: number;
}

function resolveSnapshotCountry(raw: string): string | undefined {
  if (!raw) return;
  return countryCode(raw) ?? LEGACY_COUNTRY_CODES.get(raw);
}

function normalizeSubjectPath(path: string): string {
  return SUBJECT_PATH_FIXES.get(path) ?? path;
}

function parseSnapshot(source: SnapshotSource): ParsedSnapshot {
  const { headers, rows } = parseTabularFile(source.filePath);
  if (headers.length === 0 || rows.length === 0) {
    throw new Error(`Snapshot ${source.label} parsed with 0 headers or 0 rows.`);
  }

  const colOf = (patterns: readonly RegExp[]) =>
    headers.findIndex((header) => patterns.some((pattern) => pattern.test(header)));

  const cTitle = colOf([/^Journal title$/i, /^Title$/i]);
  const cAlt = colOf([/^Alternative title$/i]);
  const cPissn = colOf([/^Journal ISSN \(print version\)$/i, /^ISSN$/i]);
  const cEissn = colOf([/^Journal EISSN \(online version\)$/i, /^EISSN$/i]);
  const cPub = colOf([/^Publisher$/i]);
  const cCountry = colOf([/^Country of publisher$/i, /^Country$/i]);
  const cSubj = colOf([/^Subjects$/i]);
  const cLcc = colOf([/^LCC Codes$/i]);
  const cAdded = colOf([/^Added on Date$/i]);

  if (cTitle < 0 || (cPissn < 0 && cEissn < 0)) {
    throw new Error(
      `Snapshot ${source.label} lacks required title/ISSN headers: [${headers.slice(0, 12).join(', ')}]`,
    );
  }

  // Detect Windows-1253 UTF-8 mojibake empirically across titles and publishers.
  let probeRepaired = 0;
  let probeFailed = 0;
  for (const row of rows) {
    for (const col of [cTitle, cPub]) {
      if (col < 0) continue;
      const raw = row[col] ?? '';
      if (!hasNonAscii(raw)) continue;
      if (repairWin1253Mojibake(raw).changed) probeRepaired++;
      else probeFailed++;
    }
  }
  const hasMojibake = probeRepaired >= 50 && probeRepaired > probeFailed * 10;

  let mojibakeRepaired = 0;
  const cleanCell = (raw: string | undefined): string => {
    const value = raw ?? '';
    if (!hasMojibake) return value.trim();
    const fixed = repairWin1253Mojibake(value);
    if (fixed.changed) mojibakeRepaired++;
    return fixed.text.trim();
  };

  // Detect flat comma-separated subjects (2014-11-12 format: no `: ` or ` | ` anywhere).
  let colonSubjects = 0;
  let nonEmptySubjects = 0;
  if (cSubj >= 0) {
    for (const row of rows) {
      const cell = (row[cSubj] ?? '').trim();
      if (!cell) continue;
      nonEmptySubjects++;
      if (cell.includes(LEVEL_SEPARATOR) || cell.includes('|')) colonSubjects++;
    }
  }
  const flatSubjects = nonEmptySubjects > 0 && colonSubjects === 0;

  const parsedRows: ParsedSnapshotRow[] = [];
  let droppedShifted = 0;
  let nonAsciiTitles = 0;

  for (const row of rows) {
    // Reject shifted rows via ISO Added-on-Date check and country validation.
    if (cAdded >= 0) {
      const addedRaw = (row[cAdded] ?? '').trim();
      if (addedRaw !== '' && !ISO_INSTANT.test(addedRaw)) {
        droppedShifted++;
        continue;
      }
    }

    const rawCountry = cCountry >= 0 ? cleanCell(row[cCountry]) : '';
    const resolvedCountry = resolveSnapshotCountry(rawCountry);
    if (rawCountry !== '' && resolvedCountry === undefined) {
      droppedShifted++;
      continue;
    }

    const title = cleanCell(row[cTitle]);
    const pIssn = cPissn >= 0 ? normalizeIssn(cleanCell(row[cPissn])) : undefined;
    const eIssn = cEissn >= 0 ? normalizeIssn(cleanCell(row[cEissn])) : undefined;
    const issns = [...new Set([pIssn, eIssn].filter((value) => value !== undefined))];
    if (!title || issns.length === 0) continue;

    if (hasNonAscii(title)) nonAsciiTitles++;
    const altTitle = cAlt >= 0 ? cleanCell(row[cAlt]) : '';
    const publisher = cPub >= 0 ? cleanCell(row[cPub]) : '';
    const rawSubjects = cSubj >= 0 ? cleanCell(row[cSubj]) : '';
    const rawLcc = cLcc >= 0 ? cleanCell(row[cLcc]) : '';

    const subjects =
      !flatSubjects && rawSubjects
        ? [
            ...new Set(
              rawSubjects
                .split(' | ')
                .map((part) => normalizeSubjectPath(part.trim()))
                .filter(Boolean),
            ),
          ]
        : [];
    const lccCodes = rawLcc
      ? rawLcc
          .split('|')
          .map((code) => code.trim())
          .filter(Boolean)
      : [];

    parsedRows.push({
      altTitle,
      ...(resolvedCountry !== undefined && { country: resolvedCountry }),
      issns,
      lccCodes,
      publisher,
      rawSubjects,
      subjects,
      title,
    });
  }

  // Clean DOAJ snapshots have ~17-23% non-ASCII titles; accent-stripped copies drop under 0.5%.
  const lossyText = parsedRows.length >= 1000 && nonAsciiTitles / parsedRows.length < 0.02;

  return {
    date: source.date,
    droppedShifted,
    flatSubjects,
    label: source.label,
    lossyText,
    mojibakeRepaired,
    rows: parsedRows,
    totalRows: rows.length,
  };
}

/**
 * Resolves 2014-11-12 flat comma-separated subject terms (e.g. `Heat,Physics,Science`)
 * onto canonical LCC paths learned from 2016–2026 snapshots.
 */
function mapFlatSubjects(
  raw: string,
  pathByTerm: ReadonlyMap<string, ReadonlySet<string>>,
): string[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  if (trimmed === 'General Works') return ['General Works'];

  const pieces = trimmed
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  const allFolded = new Set(pieces.map(foldText));
  const matched: string[] = [];

  let i = 0;
  while (i < pieces.length) {
    let found: ReadonlySet<string> | undefined;
    let span = Math.min(pieces.length - i, 5);
    for (; span >= 1; span--) {
      const candidate = pieces.slice(i, i + span).join(', ');
      if (candidate === 'General Works') {
        found = new Set(['General Works']);
        break;
      }
      const hits = pathByTerm.get(foldText(candidate));
      if (hits) {
        found = hits;
        break;
      }
    }
    if (found) {
      if (found.size === 1) {
        const [only] = found;
        if (only) matched.push(only);
      } else {
        const narrowed = [...found].filter((path) =>
          path
            .split(LEVEL_SEPARATOR)
            .slice(0, -1)
            .some((level) => allFolded.has(foldText(level))),
        );
        if (narrowed.length > 0) matched.push(...narrowed);
        else if (found.has('General Works')) matched.push('General Works');
      }
      i += span;
    } else {
      i++;
    }
  }

  const unique = [...new Set(matched)];
  // Keep leaf-most paths so ancestor terms listed beside their child are not duplicated.
  return unique.filter((path) => !unique.some((other) => other !== path && isWithin(other, path)));
}

interface TitleSpelling {
  clean: boolean;
  text: string;
}

interface JournalBuilder {
  asOf: string;
  country?: string;
  issns: string[];
  primaryClean: boolean;
  primaryTitle: string;
  publisher?: string;
  publisherClean: boolean;
  subjects: string[];
  /** Keyed by `titleKey`, preferring clean accented spellings over lossy ones. */
  titlesByKey: Map<string, TitleSpelling>;
}

function isSubset(sub: readonly string[], sup: readonly string[]): boolean {
  return sub.every((item) => sup.includes(item));
}

function mergeBuilderInto(target: JournalBuilder, source: JournalBuilder): void {
  for (const issn of source.issns) {
    if (!target.issns.includes(issn)) target.issns.push(issn);
  }
  for (const [key, spelling] of source.titlesByKey) {
    const existing = target.titlesByKey.get(key);
    if (!existing || (spelling.clean && !existing.clean)) {
      target.titlesByKey.set(key, spelling);
    }
  }
  if (!target.primaryClean && source.primaryClean && source.primaryTitle) {
    target.primaryTitle = source.primaryTitle;
    target.primaryClean = true;
  }
  if (!target.publisher && source.publisher) {
    target.publisher = source.publisher;
    target.publisherClean = source.publisherClean;
  } else if (!target.publisherClean && source.publisherClean && source.publisher) {
    if (foldText(target.publisher ?? '') === foldText(source.publisher)) {
      target.publisher = source.publisher;
      target.publisherClean = true;
    }
  }
  if (!target.country && source.country) target.country = source.country;
  if (target.subjects.length === 0 && source.subjects.length > 0) {
    target.subjects = [...source.subjects];
  }
  if (source.asOf > target.asOf) target.asOf = source.asOf;
}

function recordTitleSpelling(builder: JournalBuilder, text: string, clean: boolean): void {
  if (!text) return;
  if (!clean && isQuestionCorrupted(text)) return;
  const key = titleKey(text);
  if (!key) return;
  const existing = builder.titlesByKey.get(key);
  if (existing?.clean && !clean) return;
  builder.titlesByKey.set(key, { clean, text });
}

function applyRowToBuilder(
  builder: JournalBuilder,
  row: ParsedSnapshotRow,
  date: string,
  lossyText: boolean,
): void {
  const clean = !lossyText;
  builder.asOf = date;

  // Keep latest row's print-first ISSN order, appending any earlier ISSNs of this journal.
  const mergedIssns = [...row.issns];
  for (const existingIssn of builder.issns) {
    if (!mergedIssns.includes(existingIssn)) mergedIssns.push(existingIssn);
  }
  builder.issns = mergedIssns;

  // Primary title update: never overwrite a clean accented or non-Latin title with lossy text.
  if (clean) {
    builder.primaryTitle = row.title;
    builder.primaryClean = true;
  } else if (!isQuestionCorrupted(row.title)) {
    const newKey = titleKey(row.title);
    const oldKey = titleKey(builder.primaryTitle);
    if (!builder.primaryTitle || !builder.primaryClean || (newKey !== '' && newKey !== oldKey)) {
      builder.primaryTitle = row.title;
      builder.primaryClean = false;
    }
  } else if (!builder.primaryTitle) {
    builder.primaryTitle = row.title;
    builder.primaryClean = false;
  }

  recordTitleSpelling(builder, row.title, clean);
  if (row.altTitle) recordTitleSpelling(builder, row.altTitle, clean);

  // Publisher update: preserve clean accents when lossy folded spelling matches.
  if (row.publisher) {
    if (clean) {
      builder.publisher = row.publisher;
      builder.publisherClean = true;
    } else if (!isQuestionCorrupted(row.publisher)) {
      if (
        !builder.publisher ||
        !builder.publisherClean ||
        foldText(row.publisher) !== foldText(builder.publisher)
      ) {
        builder.publisher = row.publisher;
        builder.publisherClean = false;
      }
    } else if (!builder.publisher) {
      builder.publisher = row.publisher;
      builder.publisherClean = false;
    }
  }

  if (row.country) builder.country = row.country;
  if (row.subjects.length > 0) builder.subjects = [...row.subjects];
}

function buildArchiveData(snapshots: readonly ParsedSnapshot[]): HistoricalArchiveData {
  // Pass 1: learn canonical LCC subject tree and code mappings from all structured snapshots.
  const codeByPath = new Map<string, string>();
  const pathByCode = new Map<string, string>();
  const allSubjectPaths = new Set<string>();

  for (const snapshot of snapshots) {
    if (snapshot.flatSubjects) continue;
    for (const row of snapshot.rows) {
      if (row.lccCodes.length > 0 && row.lccCodes.length === row.subjects.length) {
        row.subjects.forEach((path, idx) => {
          const code = row.lccCodes[idx];
          if (code) {
            codeByPath.set(path, code);
            pathByCode.set(code, path);
          }
        });
      }
      for (const path of row.subjects) {
        let current: string | undefined = path;
        while (current !== undefined) {
          allSubjectPaths.add(current);
          current = parentOf(current);
        }
      }
    }
  }

  // Restore any path DOAJ omitted beside a longer path containing its name (mirrors journal-snapshot.ts).
  for (const snapshot of snapshots) {
    if (snapshot.flatSubjects) continue;
    for (const row of snapshot.rows) {
      for (const code of row.lccCodes) {
        const path = pathByCode.get(code);
        if (path && !row.subjects.some((held) => isWithin(held, path))) {
          row.subjects.push(path);
        }
      }
    }
  }

  // Build term -> canonical path map for resolving 2014-11-12 flat subjects.
  const pathByTerm = new Map<string, Set<string>>();
  for (const path of allSubjectPaths) {
    const parent = parentOf(path);
    const term = parent === undefined ? path : path.slice(parent.length + LEVEL_SEPARATOR.length);
    const key = foldText(term);
    let hits = pathByTerm.get(key);
    if (!hits) {
      hits = new Set();
      pathByTerm.set(key, hits);
    }
    hits.add(path);
  }

  // Pass 2: map flat-subject snapshots onto canonical LCC paths.
  let flatMapped = 0;
  let flatUnmapped = 0;
  for (const snapshot of snapshots) {
    if (!snapshot.flatSubjects) continue;
    for (const row of snapshot.rows) {
      if (!row.rawSubjects) continue;
      row.subjects = mapFlatSubjects(row.rawSubjects, pathByTerm);
      if (row.subjects.length > 0) flatMapped++;
      else flatUnmapped++;
    }
  }
  if (flatMapped > 0 || flatUnmapped > 0) {
    console.log(
      `Flat subject mapping (2014 format): mapped=${flatMapped}, unmapped=${flatUnmapped}`,
    );
  }

  // Pass 3: merge journal identities chronologically across all snapshots.
  const builders = new Set<JournalBuilder>();
  const byIssn = new Map<string, Set<JournalBuilder>>();

  const indexBuilder = (builder: JournalBuilder): void => {
    for (const issn of builder.issns) {
      let set = byIssn.get(issn);
      if (!set) {
        set = new Set();
        byIssn.set(issn, set);
      }
      set.add(builder);
    }
  };

  const reindexReplacement = (removed: JournalBuilder, kept: JournalBuilder): void => {
    builders.delete(removed);
    for (const issn of removed.issns) {
      const set = byIssn.get(issn);
      if (set) {
        set.delete(removed);
        set.add(kept);
      }
    }
  };

  for (const snapshot of snapshots) {
    const updatedThisSnapshot = new Set<JournalBuilder>();

    for (const row of snapshot.rows) {
      const rowKeys = new Set(
        [titleKey(row.title), row.altTitle ? titleKey(row.altTitle) : ''].filter(Boolean),
      );
      const candidates = new Set<JournalBuilder>();
      for (const issn of row.issns) {
        const set = byIssn.get(issn);
        if (set) {
          for (const candidate of set) candidates.add(candidate);
        }
      }

      const titleMatched = [...candidates].filter((candidate) =>
        [...rowKeys].some((key) => candidate.titlesByKey.has(key)),
      );

      let target: JournalBuilder | undefined;
      const [firstMatched, ...restMatched] = titleMatched;
      if (firstMatched) {
        target = firstMatched;
        for (const other of restMatched) {
          mergeBuilderInto(target, other);
          reindexReplacement(other, target);
        }
      } else if (candidates.size === 1) {
        const [only] = candidates;
        if (
          only &&
          !updatedThisSnapshot.has(only) &&
          (isSubset(row.issns, only.issns) || isSubset(only.issns, row.issns))
        ) {
          target = only;
        }
      }

      if (!target) {
        target = {
          asOf: snapshot.date,
          issns: [],
          primaryClean: false,
          primaryTitle: '',
          publisherClean: false,
          subjects: [],
          titlesByKey: new Map(),
        };
        builders.add(target);
      }

      applyRowToBuilder(target, row, snapshot.date, snapshot.lossyText);
      indexBuilder(target);
      updatedThisSnapshot.add(target);
    }
  }

  // Build interned, sorted tables for compact deterministic serialization.
  const dateSet = new Set<string>();
  const countrySet = new Set<string>();
  const publisherSet = new Set<string>();
  const subjectSet = new Set<string>(codeByPath.keys());

  for (const builder of builders) {
    dateSet.add(builder.asOf);
    if (builder.country) countrySet.add(builder.country);
    if (builder.publisher) publisherSet.add(builder.publisher);
    for (const path of builder.subjects) subjectSet.add(path);
  }

  const dates = [...dateSet].sort();
  const countries = [...countrySet].sort();
  const publishers = [...publisherSet].sort();
  const subjects = [...subjectSet].sort();

  const dateIdx = new Map(dates.map((v, i) => [v, i]));
  const countryIdx = new Map(countries.map((v, i) => [v, i]));
  const publisherIdx = new Map(publishers.map((v, i) => [v, i]));
  const subjectIdx = new Map(subjects.map((v, i) => [v, i]));

  const subjectCodes: [number, string][] = [];
  for (const [path, code] of codeByPath) {
    const idx = subjectIdx.get(path);
    if (idx !== undefined) subjectCodes.push([idx, code]);
  }
  subjectCodes.sort((a, b) => a[0] - b[0]);

  const sortedBuilders = [...builders].sort((a, b) => {
    const aKey = `${a.issns[0] ?? ''}\0${a.primaryTitle}`;
    const bKey = `${b.issns[0] ?? ''}\0${b.primaryTitle}`;
    return aKey < bKey ? -1 : aKey > bKey ? 1 : 0;
  });

  const journals: HistoricalJournalTuple[] = sortedBuilders.map((builder) => {
    const primaryKey = titleKey(builder.primaryTitle);
    const altTitles: string[] = [];
    for (const [key, spelling] of builder.titlesByKey) {
      if (key === primaryKey || spelling.text === builder.primaryTitle) continue;
      altTitles.push(spelling.text);
    }
    altTitles.sort();

    const pIdx = builder.publisher ? (publisherIdx.get(builder.publisher) ?? -1) : -1;
    const cIdx = builder.country ? (countryIdx.get(builder.country) ?? -1) : -1;
    const sIdxs = builder.subjects
      .map((path) => subjectIdx.get(path))
      .filter((idx) => idx !== undefined);
    const dIdx = dateIdx.get(builder.asOf) ?? 0;

    return [builder.primaryTitle, altTitles, builder.issns, pIdx, cIdx, sIdxs, dIdx];
  });

  const snapshotDates = snapshots.map((snapshot) => snapshot.date);
  return {
    asOf: snapshotDates.at(-1) ?? '',
    countries,
    dates,
    journals,
    publishers,
    snapshots: snapshotDates,
    subjectCodes,
    subjects,
    v: 1,
  };
}

async function main(): Promise<void> {
  const options = parseCliArgs(process.argv.slice(2));
  const sources = options.fromDir
    ? resolveSourcesFromDir(options.fromDir, options.minDate)
    : await resolveSourcesOnline(options);

  if (sources.length === 0) {
    throw new Error('No DOAJ snapshots found to ingest.');
  }

  console.log(
    `Ingesting ${sources.length} DOAJ snapshots (${sources[0]?.date} .. ${sources.at(-1)?.date}):`,
  );
  const parsedSnapshots: ParsedSnapshot[] = [];
  for (const source of sources) {
    const parsed = parseSnapshot(source);
    parsedSnapshots.push(parsed);
    const flags = [
      parsed.mojibakeRepaired > 0 ? `win1253-repaired=${parsed.mojibakeRepaired}` : '',
      parsed.lossyText ? 'lossy-text' : '',
      parsed.flatSubjects ? 'flat-subjects' : '',
      parsed.droppedShifted > 0 ? `dropped-shifted=${parsed.droppedShifted}` : '',
    ]
      .filter(Boolean)
      .join(', ');
    console.log(
      `  ${parsed.label}: ${parsed.rows.length}/${parsed.totalRows} rows${flags ? ` [${flags}]` : ''}`,
    );
  }

  const archiveData = buildArchiveData(parsedSnapshots);
  const json = JSON.stringify(archiveData);
  const jsonBytes = Buffer.from(json, 'utf8');
  const gzBytes = gzipSync(jsonBytes, { level: 9 });

  mkdirSync(dirname(options.outPath), { recursive: true });
  writeFileSync(options.outPath, gzBytes);

  console.log(
    `\nWrote ${options.outPath}: ${archiveData.journals.length} journals, ${archiveData.countries.length} countries, ${archiveData.publishers.length} publishers, ${archiveData.subjects.length} subjects (${archiveData.subjectCodes.length} LCC codes), as_of=${archiveData.asOf}.`,
  );
  console.log(
    `Size: ${(jsonBytes.length / (1024 * 1024)).toFixed(2)} MB JSON -> ${(gzBytes.length / (1024 * 1024)).toFixed(2)} MB gzipped (${gzBytes.length} bytes).`,
  );
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? (error.stack ?? error.message) : String(error));
  process.exit(1);
});
