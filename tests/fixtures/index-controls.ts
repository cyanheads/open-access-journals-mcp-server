/**
 * @fileoverview Records a lookup by ISSN asks for beside the caller's own, to
 * show that the index understood the query. A simulated index has to hold them.
 * @module tests/fixtures/index-controls
 */

import { fixtureRecord } from '../helpers/fixtures.js';
import { sparseRecord } from '../helpers/simulated-index.js';

/** A listed journal every ISSN lookup also asks for. */
export const PLOS_ONE = fixtureRecord('index-api/journal-search-one-issn.json');

/** Names a predecessor every successor lookup also asks for. */
export const CONTROL_SUCCESSOR = sparseRecord('successor-control', { replaces: ['1304-9399'] });
