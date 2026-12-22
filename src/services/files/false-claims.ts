/**
 * @fileoverview DOAJ's list of journals and publishers that claim, now or in the
 * past, to be listed when they were not.
 * @module services/files/false-claims
 */

import {
  cellText,
  issnsInText,
  parseSheetDate,
  readSheet,
  type Sheet,
  sheet,
} from '@/services/files/change-log.js';
import { SourceFileError } from '@/services/files/csv-bytes.js';
import { RowIndex, TitleIndex } from '@/services/files/title-index.js';

export const FALSE_CLAIMS_SHEET: Sheet = sheet(
  'DOAJ false-claims list',
  '1Y_Sza4rPDkf-NNX9kwiErGrKeNTM75md9B63A_gVpaQ',
  0,
);

export interface FalseClaim {
  /** As `NNNN-NNNC`. Empty for about a fifth of the rows, some of which name a publisher. */
  issns: readonly string[];
  /** Absent when the list leaves it blank. */
  title?: string;
}

export interface FalseClaimsList {
  /** In the list's own order. */
  readonly entries: readonly FalseClaim[];
  /** Rows by ISSN, as `NNNN-NNNC`. */
  readonly issns: RowIndex<FalseClaim>;
  readonly sheet: Sheet;
  readonly titles: TitleIndex<FalseClaim>;
  /** Day the list says it was last updated, `YYYY-MM-DD`. Absent when it doesn't say. */
  readonly updatedOn?: string;
}

const LAST_UPDATED = /last updated:?\s*(.+)/i;

/** Throws a `columns_missing` {@link SourceFileError} when the header row isn't found. */
export function parseFalseClaims(bytes: Uint8Array): FalseClaimsList {
  const entries: FalseClaim[] = [];
  const issns = new RowIndex<FalseClaim>();
  const titles = new TitleIndex<FalseClaim>();
  let updatedOn: string | undefined;

  readSheet(bytes, 'Journal Title', {
    heading: (row) => {
      for (let i = 0; i < row.length; i++) {
        const [, written] = row.text(i).match(LAST_UPDATED) ?? [];
        if (written) updatedOn = parseSheetDate(written) ?? updatedOn;
      }
    },
    header: (columnOf) => {
      const issnColumn = columnOf(/^ISSN$/i);
      if (issnColumn < 0) {
        throw new SourceFileError('columns_missing', 'The sheet lacks its ISSN column.');
      }
      return (row) => {
        const title = cellText(row, 0);
        const claim: FalseClaim = {
          issns: issnsInText(row.text(issnColumn)),
          ...(title && { title }),
        };
        entries.push(claim);
        for (const issn of claim.issns) issns.add(issn, claim);
        if (title) titles.add(title, claim);
      };
    },
  });

  return {
    entries,
    issns,
    sheet: FALSE_CLAIMS_SHEET,
    titles,
    ...(updatedOn && { updatedOn }),
  };
}
