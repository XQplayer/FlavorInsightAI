import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const source = await readFile(new URL('./RetentionIndexEvidence.jsx', import.meta.url), 'utf8').catch(error => error.code === 'ENOENT' ? '' : Promise.reject(error));
const styles = await readFile(new URL('./RetentionIndexEvidence.css', import.meta.url), 'utf8').catch(error => error.code === 'ENOENT' ? '' : Promise.reject(error));

test('RI component owns CAS-scoped filters with polar defaults and incremental disclosure', () => {
  assert.match(source, /function RetentionIndexEvidence\(\{ profile, isEnglish = false \}\)/);
  assert.match(source, /polarity: 'polar'/);
  assert.match(source, /dimension: 'polarity'/);
  assert.match(source, /columnKey: 'all'/);
  assert.match(source, /limit: 25/);
  assert.match(source, /view\.cas === cas \? view : defaultView\(cas\)/);
  assert.match(source, /<RetentionIndexEvidenceBody key=\{profile\?\.cas \|\| 'not_requested'\}/);
  assert.match(source, /\.slice\(0, selection\.limit\)/);
});

test('RI dimensions and filters expose keyboard-native controls with retained source terminology', () => {
  assert.match(source, /By source polarity class/);
  assert.match(source, /By stationary phase \/ column/);
  assert.match(source, /aria-pressed=\{/);
  assert.match(source, /<select/);
  assert.match(source, /Semi-standard non-polar/);
  assert.doesNotMatch(source, /半极性|semi-polar/i);
  assert.match(source, /formatPolarRiSummary\(records, isEnglish\)/);
});

test('RI states and source restrictions remain explicit and no stale mismatched CAS is displayed', () => {
  for (const status of ['loading', 'ready', 'no_data', 'failed']) assert.match(source, new RegExp(`(?:['"]${status}['"]|\\b${status}:)`));
  assert.match(source, /data-status=\{status\}/);
  assert.match(source, /record\.cas !== cas/);
  assert.match(source, /sourceRightsNote/);
  assert.match(source, /not an official NIST curated standard/);
  assert.match(source, /not averaged/);
  assert.doesNotMatch(source, /dangerouslySetInnerHTML|\.innerHTML|fetch\(/);
});

test('RI source disclosure preserves raw conditions, identity and lineage without interpreting array positions', () => {
  assert.match(source, /<details/);
  assert.match(source, /record\.conditionsRaw\.map/);
  for (const field of ['sourceOffset', 'sourceInput', 'sourceRow', 'riId', 'columnClass', 'stationaryPhase', 'columnFormat']) assert.match(source, new RegExp(`record\.${field}`));
  assert.match(source, /Original condition fields/);
  assert.match(source, /No experimental conditions are merged/);
});

test('RI CSV download is labelled as current filtered records instead of pretending to export the entire search', () => {
  assert.match(source, /Download current filtered RI CSV/);
  assert.match(source, /buildRiDetailsCsv\(/);
  assert.match(source, /records: filtered/);
  assert.match(source, /URL\.revokeObjectURL/);
  assert.match(source, /current-filter\.csv/);
});

test('an empty current filter exports headers, not a false dataset-level no_data assertion', () => {
  assert.match(source, /buildRiDetailsCsv\(filtered\.length \? \[\{ \.\.\.profile, status: 'ready', records: filtered \}\] : \[\]\)/);
  assert.doesNotMatch(source, /status: filtered\.length \? 'ready' : 'no_data'/);
});

test('RI tables contain horizontal overflow and long source names at mobile sizes', () => {
  assert.match(source, /ri-evidence__table-scroll/);
  assert.match(styles, /overflow-x: auto/);
  assert.match(styles, /overflow-wrap: anywhere/);
  assert.match(styles, /min-width: 0/);
  assert.match(styles, /:focus-visible/);
  assert.match(styles, /@media \(max-width: 640px\)/);
});
