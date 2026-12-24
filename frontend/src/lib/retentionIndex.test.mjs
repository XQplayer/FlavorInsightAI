import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import { gzipSync } from 'node:zlib';
import {
  RI_DATASET_VERSION,
  RI_EXPORT_HEADERS,
  buildRiDetailsCsv,
  buildRiExportValues,
  createRiClient,
  filterRiRecords,
  formatPolarRiSummary,
  groupRiRecords,
  riColumnKey,
  riShardKey,
} from './retentionIndex.js';

// All values and names in this file are synthetic software fixtures, not observations.
const CAS = '64-17-5';
const OTHER_CAS = '67-56-1';
const URL = `https://fixtures.test/data/retention-index/nist23-ri-20261224-v1/manifest.json`;
const sha = value => createHash('sha256').update(value).digest('hex');
const syntheticCas = first => {
  const body = `${first}00`;
  const check = [...body].reverse().reduce((sum, digit, index) => sum + Number(digit) * (index + 1), 0) % 10;
  return `${first}-00-${check}`;
};
const record = (patch = {}) => ({
  id: 'ri:100', cas: CAS, riId: 'C123', sourceOffset: '100', sourceInput: 0, sourceRow: 2,
  name: 'SYNTHETIC TEST ONLY', formula: 'TEST', ri: '1000.00', polarity: 'polar',
  columnClass: 'Standard polar', stationaryPhase: 'SYNTHETIC WAX', columnGroup: 'Test WAX',
  columnFormat: 'Capillary', conditionsRaw: ['SYNTHETIC condition, not assigned a meaning', ''], ...patch,
});
const profile = (records = [record()], patch = {}) => ({
  cas: CAS, status: records.length ? 'ready' : 'no_data', records, datasetVersion: 'nist23-ri-20261224-v1',
  sourceLabel: 'NIST23 RI · user-separated exports', sourceRightsNote: 'Synthetic fixture. Redistribution rights not asserted.', ...patch,
});

function fixture(records = [record()]) {
  const manifest = {
    schemaVersion: 1, datasetVersion: 'nist23-ri-20261224-v1', sourceLabel: 'NIST23 RI · user-separated exports',
    sourceRightsNote: 'SYNTHETIC TEST ONLY', sourceRiSha256: sha('synthetic source'),
    recordCount: records.length, casCount: new Set(records.map(row => row.cas)).size, shards: {},
  };
  const payloads = new Map();
  const grouped = new Map();
  for (const row of records) {
    const key = riShardKey(row.cas);
    if (!grouped.has(key)) grouped.set(key, {});
    const byCas = grouped.get(key);
    (byCas[row.cas] ??= []).push(row);
  }
  for (const [key, recordsByCas] of grouped) {
    const raw = Buffer.from(JSON.stringify({ schemaVersion: 1, datasetVersion: manifest.datasetVersion, recordsByCas }));
    const bytes = gzipSync(raw);
    payloads.set(`${key}.json.gz.bin`, bytes);
    manifest.shards[key] = {
      file: `${key}.json.gz.bin`, sha256: sha(bytes), bytes: bytes.length, uncompressedBytes: raw.length,
      records: Object.values(recordsByCas).flat().length, casCount: Object.keys(recordsByCas).length,
    };
  }
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url: String(url), options });
    const body = String(url).endsWith('/manifest.json') ? Buffer.from(JSON.stringify(manifest)) : payloads.get(String(url).split('/').at(-1));
    return new Response(body || 'not found', { status: body ? 200 : 404 });
  };
  return { manifest, payloads, calls, fetchImpl };
}

test('validates exact CAS format and checksum before making any request', async () => {
  let calls = 0;
  const client = createRiClient({ manifestUrl: URL, fetchImpl: async () => { calls += 1; } });
  for (const cas of ['', null, '64175', '64-17-4', '064-17-5', '../64-17-5', '64-17-5?x']) {
    await assert.rejects(client.loadRiRecords(cas), /RI_INVALID_CAS/);
  }
  assert.equal(calls, 0);
  assert.equal(riShardKey(CAS), (64175 % 256).toString(16).padStart(2, '0'));
  assert.equal(RI_DATASET_VERSION, 'nist23-ri-20261224-v1');
});

test('loads only the exact CAS, preserves blank/source fields and never changes source gzip bytes', async () => {
  const records = [record(), record({ id: 'ri:101', sourceOffset: '101', ri: '', columnGroup: '', stationaryPhase: '' }), record({ id: 'ri:102', sourceOffset: '102', cas: OTHER_CAS, polarity: 'nonpolar' })];
  const data = fixture(records);
  const before = new Map([...data.payloads].map(([key, bytes]) => [key, sha(bytes)]));
  const client = createRiClient({ manifestUrl: URL, fetchImpl: data.fetchImpl });
  const actual = await client.loadRiRecords(CAS);
  assert.equal(actual.cas, CAS);
  assert.equal(actual.status, 'ready');
  assert.equal(actual.records.length, 2);
  assert.deepEqual(actual.records[0], records[0]);
  assert.equal(actual.records[1].ri, '');
  assert.ok(Object.isFrozen(actual.records[0].conditionsRaw));
  assert.equal(data.calls.length, 2);
  assert.equal(data.calls[1].url, URL.replace('manifest.json', `${riShardKey(CAS)}.json.gz.bin`));
  assert.equal(data.calls[1].options.credentials, 'omit');
  assert.equal(data.calls[1].options.redirect, 'error');
  for (const [key, bytes] of data.payloads) assert.equal(sha(bytes), before.get(key));
});

test('missing shard and absent exact CAS are no_data, not another compound fallback', async () => {
  const data = fixture([record()]);
  const client = createRiClient({ manifestUrl: URL, fetchImpl: data.fetchImpl });
  const actual = await client.loadRiRecords(OTHER_CAS);
  assert.equal(actual.status, 'no_data');
  assert.deepEqual(actual.records, []);
  assert.equal(data.calls.length, 1);
});

test('a shard-key collision never returns a different CAS or fills an absent CAS', async () => {
  const collisions = [];
  for (let first = 100; collisions.length < 3; first += 1) {
    const cas = syntheticCas(first);
    if (riShardKey(cas) === riShardKey(CAS)) collisions.push(cas);
  }
  const data = fixture(collisions.slice(0, 2).map((cas, index) => record({ cas, id: `ri:${300 + index}`, sourceOffset: `${300 + index}` })));
  const client = createRiClient({ manifestUrl: URL, fetchImpl: data.fetchImpl });
  const first = await client.loadRiRecords(collisions[0]);
  const second = await client.loadRiRecords(collisions[1]);
  const absent = await client.loadRiRecords(collisions[2]);
  assert.equal(first.records[0].cas, collisions[0]);
  assert.equal(second.records[0].cas, collisions[1]);
  assert.equal(absent.status, 'no_data');
  assert.deepEqual(absent.records, []);
  assert.equal(data.calls.length, 2, 'manifest and one shared shard are sufficient');
});

test('shares manifest and shard flights while consumer cancellation is isolated', async () => {
  const data = fixture();
  let release;
  const held = new Promise(resolve => { release = resolve; });
  const client = createRiClient({ manifestUrl: URL, fetchImpl: async (...args) => {
    if (String(args[0]).endsWith('.gz.bin')) await held;
    return data.fetchImpl(...args);
  } });
  const controller = new AbortController();
  const cancelled = client.loadRiRecords(CAS, { signal: controller.signal });
  const surviving = client.loadRiRecords(CAS);
  const rejected = assert.rejects(cancelled, error => error.name === 'AbortError');
  controller.abort();
  release();
  await rejected;
  assert.equal((await surviving).records.length, 1);
  assert.equal(data.calls.filter(call => call.url.endsWith('/manifest.json')).length, 1);
  assert.equal(data.calls.filter(call => call.url.endsWith('.gz.bin')).length, 1);
});

test('already cancelled consumers start no shared work', async () => {
  const data = fixture();
  const client = createRiClient({ manifestUrl: URL, fetchImpl: data.fetchImpl });
  const controller = new AbortController(); controller.abort();
  await assert.rejects(client.loadRiRecords(CAS, { signal: controller.signal }), error => error.name === 'AbortError');
  assert.equal(data.calls.length, 0);
});

test('manifest validation rejects wrong versions, path traversal, bad hashes and count mismatches', async () => {
  const mutations = [
    manifest => { manifest.schemaVersion = 2; },
    manifest => { manifest.datasetVersion = 'another-dataset'; },
    manifest => { manifest.recordCount += 1; },
    manifest => { manifest.casCount += 1; },
    manifest => { manifest.shards[riShardKey(CAS)].file = '../private.json.gz'; },
    manifest => { manifest.shards[riShardKey(CAS)].file = 'https://elsewhere.test/aa.json.gz'; },
    manifest => { manifest.shards[riShardKey(CAS)].sha256 = 'not-a-sha'; },
    manifest => { manifest.shards[riShardKey(CAS)].uncompressedBytes = 1024 * 1024 * 1024; },
  ];
  for (const mutate of mutations) {
    const data = fixture(); mutate(data.manifest);
    await assert.rejects(createRiClient({ manifestUrl: URL, fetchImpl: data.fetchImpl }).loadRiRecords(CAS), /RI_/);
    assert.equal(data.calls.length, 1, 'bad manifests never choose a resource URL');
  }
});

test('compressed integrity and exact lengths fail closed and failed shards are not cached', async () => {
  const data = fixture();
  let corrupt = true;
  const client = createRiClient({ manifestUrl: URL, fetchImpl: async (...args) => {
    if (String(args[0]).endsWith('.gz.bin') && corrupt) {
      const bytes = Buffer.from(data.payloads.values().next().value);
      bytes[bytes.length - 1] ^= 1;
      return new Response(bytes);
    }
    return data.fetchImpl(...args);
  } });
  await assert.rejects(client.loadRiRecords(CAS), /RI_SHARD_HASH_MISMATCH/);
  corrupt = false;
  assert.equal((await client.loadRiRecords(CAS)).status, 'ready');
  const wrongLength = fixture(); wrongLength.manifest.shards[riShardKey(CAS)].bytes += 1;
  await assert.rejects(createRiClient({ manifestUrl: URL, fetchImpl: wrongLength.fetchImpl }).loadRiRecords(CAS), /RI_.*SIZE/);
  const wrongRawLength = fixture(); wrongRawLength.manifest.shards[riShardKey(CAS)].uncompressedBytes += 1;
  await assert.rejects(createRiClient({ manifestUrl: URL, fetchImpl: wrongRawLength.fetchImpl }).loadRiRecords(CAS), /RI_.*SIZE/);
});

test('failed manifest is retried rather than poisoning the shared client', async () => {
  const data = fixture(); data.manifest.schemaVersion = 2;
  const client = createRiClient({ manifestUrl: URL, fetchImpl: data.fetchImpl });
  await assert.rejects(client.loadRiRecords(CAS), /RI_/);
  data.manifest.schemaVersion = 1;
  assert.equal((await client.loadRiRecords(CAS)).status, 'ready');
  assert.equal(data.calls.filter(call => call.url.endsWith('/manifest.json')).length, 2);
});

test('shard validation rejects wrong identities, duplicate source IDs, and inconsistent row counts', async () => {
  for (const mutate of [
    payload => { payload.datasetVersion = 'wrong'; },
    payload => { payload.recordsByCas[CAS][0].cas = OTHER_CAS; },
    payload => { payload.recordsByCas[CAS].push(payload.recordsByCas[CAS][0]); },
    payload => { payload.recordsByCas[CAS][0].polarity = 'semi_polar'; },
    payload => { payload.recordsByCas[CAS][0].conditionsRaw = [null]; },
  ]) {
    const data = fixture(); const key = riShardKey(CAS);
    const payload = { schemaVersion: 1, datasetVersion: RI_DATASET_VERSION, recordsByCas: { [CAS]: [record()] } };
    mutate(payload);
    const raw = Buffer.from(JSON.stringify(payload)); const bytes = gzipSync(raw);
    data.payloads.set(`${key}.json.gz.bin`, bytes);
    Object.assign(data.manifest.shards[key], { sha256: sha(bytes), bytes: bytes.length, uncompressedBytes: raw.length });
    await assert.rejects(createRiClient({ manifestUrl: URL, fetchImpl: data.fetchImpl }).loadRiRecords(CAS), /RI_/);
  }
});

test('small shard LRU evicts old entries without caching failed loads', async () => {
  const data = fixture([record(), record({ id: 'ri:200', sourceOffset: '200', cas: OTHER_CAS })]);
  const client = createRiClient({ manifestUrl: URL, fetchImpl: data.fetchImpl, maxCachedShards: 1 });
  await client.loadRiRecords(CAS); await client.loadRiRecords(CAS);
  assert.equal(data.calls.length, 2);
  await client.loadRiRecords(OTHER_CAS); await client.loadRiRecords(CAS);
  assert.equal(data.calls.filter(call => call.url.endsWith('.gz.bin')).length, 3);
});

test('shared shard fetch concurrency is bounded independently of the number of CAS consumers', async () => {
  const cases = [];
  for (let first = 100; cases.length < 6; first += 1) {
    const cas = syntheticCas(first);
    if (!cases.some(current => riShardKey(current) === riShardKey(cas))) cases.push(cas);
  }
  const data = fixture(cases.map((cas, index) => record({ cas, id: `ri:${400 + index}`, sourceOffset: `${400 + index}` })));
  const releases = [];
  const started = cases.map(() => {
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    return { promise, resolve };
  });
  let active = 0;
  let maximum = 0;
  const client = createRiClient({ manifestUrl: URL, maxConcurrentRequests: 2, fetchImpl: async (...args) => {
    if (!String(args[0]).endsWith('.gz.bin')) return data.fetchImpl(...args);
    active += 1;
    maximum = Math.max(maximum, active);
    const index = releases.length;
    let release;
    const held = new Promise(resolve => { release = resolve; });
    releases.push(release);
    started[index].resolve();
    try { await held; return await data.fetchImpl(...args); }
    finally { active -= 1; }
  } });
  const pending = Promise.all(cases.map(cas => client.loadRiRecords(cas)));
  await started[1].promise;
  assert.equal(releases.length, 2);
  for (let index = 0; index < cases.length; index += 1) {
    await started[index].promise;
    releases[index]();
  }
  assert.equal((await pending).length, cases.length);
  assert.equal(maximum, 2);
});

test('unsupported gzip decoding fails explicitly rather than pretending the source is empty', async () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'DecompressionStream');
  try {
    Object.defineProperty(globalThis, 'DecompressionStream', { configurable: true, value: undefined });
    const data = fixture();
    await assert.rejects(createRiClient({ manifestUrl: URL, fetchImpl: data.fetchImpl }).loadRiRecords(CAS), /RI_GZIP_UNSUPPORTED/);
  } finally { Object.defineProperty(globalThis, 'DecompressionStream', descriptor); }
});

test('polar summary preserves individual original strings and has no nonpolar substitute', () => {
  const rows = [record(), record({ ri: '1001.50' }), record({ ri: '1002' }), record({ ri: '' }), record({ ri: '9999', polarity: 'nonpolar' })];
  const text = formatPolarRiSummary(rows, true);
  assert.match(text, /1000\.00.*Test WAX/);
  assert.match(text, /1001\.50/);
  assert.match(text, /1002/);
  assert.match(text, /1 more/);
  assert.doesNotMatch(text, /9999|median|mean|average/i);
  assert.equal(formatPolarRiSummary([record({ polarity: 'nonpolar', ri: '9999' })], true), 'No polar RI records');
  assert.match(formatPolarRiSummary([record({ ri: '' })], true), /not reported/i);
});

test('two grouping dimensions retain classes, unknown phases, original records and the default polar filter', () => {
  const rows = [record(), record({ id: 'ri:101', polarity: 'semi_nonpolar', columnClass: 'Semi-standard non-polar' }), record({ id: 'ri:102', polarity: 'unclassified', columnGroup: '', stationaryPhase: '' })];
  const snapshot = JSON.stringify(rows);
  assert.equal(filterRiRecords(rows).length, 1);
  assert.equal(filterRiRecords(rows, { polarity: 'all' }).length, 3);
  assert.equal(groupRiRecords(rows, 'polarity').length, 3);
  assert.equal(groupRiRecords(rows, 'column').length, 2);
  const unknown = riColumnKey(rows[2]);
  assert.equal(filterRiRecords(rows, { polarity: 'all', columnKey: unknown })[0].polarity, 'unclassified');
  assert.equal(JSON.stringify(rows), snapshot);
});

test('six RI export cells keep failure/unknown distinct from a real empty result', () => {
  assert.deepEqual(RI_EXPORT_HEADERS, ['RI来源状态', '极性RI摘要（逐条非均值）', '非极性RI摘要（逐条非均值）', '半标准非极性RI摘要（逐条非均值）', 'RI原始记录数', 'RI数据集版本']);
  const ready = buildRiExportValues(profile(), true);
  assert.equal(ready.length, 6); assert.equal(ready[0], 'ready'); assert.equal(ready[4], '1');
  assert.equal(buildRiExportValues(profile([]))[4], '0');
  for (const status of ['failed', 'loading', 'not_requested']) {
    const cells = buildRiExportValues({ cas: CAS, status, records: [] }, true);
    assert.equal(cells[0], status); assert.equal(cells[4], '');
    assert.equal(cells[1], '', 'unknown source does not masquerade as known absence of polar records');
  }
  assert.equal(buildRiExportValues(undefined)[0], 'not_requested');
  assert.ok(buildRiExportValues(profile([record({ ri: '=1+1' })]))[1].startsWith("'="), 'compact RI cells protect raw-text formula prefixes too');
  assert.throws(() => buildRiExportValues({ cas: CAS, status: 'ready' }), /RI_PROFILE_RECORDS_MISSING/);
});

test('details CSV emits one RI row, explicit no-data/failure rows and protects spreadsheet formulas', () => {
  const csv = buildRiDetailsCsv([
    profile([record({ name: '=HYPERLINK("bad")', stationaryPhase: '+formula', conditionsRaw: ['line one\nline two', 'comma,quote"'] })]),
    profile([], { cas: OTHER_CAS }),
    { cas: '75-07-0', status: 'failed', records: [] },
  ]);
  assert.ok(csv.startsWith('\uFEFF'));
  assert.match(csv, /"CAS","id","riId","ri"/);
  assert.match(csv, /"'=HYPERLINK\(""bad""\)"/);
  assert.match(csv, /"'\+formula"/);
  assert.match(csv, /"no_data"/); assert.match(csv, /"failed"/);
  assert.match(csv, /conditionsRaw_JSON/);
  assert.equal((csv.match(/"ri:100"/g) || []).length, 1);
  assert.throws(() => buildRiDetailsCsv([profile([record({ cas: OTHER_CAS })])]), /RI_PROFILE_CAS_MISMATCH/);
});

test('details CSV retains the original CAS text separately from the exact lookup key', () => {
  const csv = buildRiDetailsCsv([profile([record({ casOriginal: ' 64-17-5 ' })])]);
  assert.match(csv, /"CAS_original"/);
  assert.match(csv, /" 64-17-5 "/);
});

test('timeout limits an unavailable shared fetch and does not become a cached failure', async () => {
  let calls = 0;
  const client = createRiClient({ manifestUrl: URL, timeoutMs: 5, fetchImpl: async (_url, { signal }) => {
    calls += 1;
    return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
  } });
  await assert.rejects(client.loadRiRecords(CAS), /RI_REQUEST_TIMEOUT/);
  await setImmediate();
  await assert.rejects(client.loadRiRecords(CAS), /RI_REQUEST_TIMEOUT/);
  assert.equal(calls, 2);
});
