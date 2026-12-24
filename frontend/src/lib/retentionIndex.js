const environment = typeof import.meta.env === 'object' ? import.meta.env : {};

export const RI_DATASET_VERSION = 'nist23-ri-20261224-v1';
export const RI_SOURCE_LABEL = 'NIST23 RI · user-separated exports';
export const RI_POLARITIES = Object.freeze(['polar', 'nonpolar', 'semi_nonpolar', 'unclassified']);
export const RI_EXPORT_HEADERS = Object.freeze([
  'RI来源状态', '极性RI摘要（逐条非均值）', '非极性RI摘要（逐条非均值）',
  '半标准非极性RI摘要（逐条非均值）', 'RI原始记录数', 'RI数据集版本',
]);

const BASE_URL = (environment.BASE_URL || '/').replace(/\/?$/, '/');
const DEFAULT_MANIFEST = `${BASE_URL}data/retention-index/${RI_DATASET_VERSION}/manifest.json`;
const MAX_MANIFEST_BYTES = 256 * 1024;
const MAX_COMPRESSED_BYTES = 16 * 1024 * 1024;
const MAX_UNCOMPRESSED_BYTES = 64 * 1024 * 1024;
const MAX_SHARD_RECORDS = 100000;
const SHA_PATTERN = /^[a-f0-9]{64}$/i;
const RECORD_TEXT_FIELDS = ['id', 'cas', 'riId', 'sourceOffset', 'name', 'formula', 'ri', 'polarity', 'columnClass', 'stationaryPhase', 'columnGroup', 'columnFormat'];

const fail = code => { throw new Error(code); };
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const integer = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max;
const text = (value, max = 32768) => typeof value === 'string' && value.length <= max;

function validCas(cas) {
  if (typeof cas !== 'string' || !/^[1-9]\d{1,6}-\d{2}-\d$/.test(cas)) return false;
  const digits = cas.replaceAll('-', '');
  const body = digits.slice(0, -1).split('').reverse();
  return body.reduce((sum, digit, index) => sum + Number(digit) * (index + 1), 0) % 10 === Number(digits.at(-1));
}

export function riShardKey(cas) {
  if (!validCas(cas)) fail('RI_INVALID_CAS');
  return (Number(cas.replaceAll('-', '')) % 256).toString(16).padStart(2, '0');
}

function abortReason(signal) {
  return signal.reason || new DOMException('RI request cancelled', 'AbortError');
}

function throwIfAborted(signal) {
  if (signal?.aborted) throw abortReason(signal);
}

function forConsumer(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) {
    // Keep a shared rejection observed even if cancellation happened while work was being started.
    promise.catch(() => {});
    return Promise.reject(abortReason(signal));
  }
  return new Promise((resolve, reject) => {
    const abort = () => { signal.removeEventListener('abort', abort); reject(abortReason(signal)); };
    signal.addEventListener('abort', abort, { once: true });
    promise.then(value => {
      signal.removeEventListener('abort', abort);
      if (!signal.aborted) resolve(value);
    }, error => { signal.removeEventListener('abort', abort); reject(error); });
    if (signal.aborted) abort();
  });
}

async function readStream(stream, limit) {
  const reader = stream.getReader();
  const parts = [];
  let length = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > limit) {
        await reader.cancel('RI_RESOURCE_SIZE_LIMIT');
        fail('RI_RESOURCE_SIZE_LIMIT');
      }
      parts.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) { bytes.set(part, offset); offset += part.byteLength; }
  return bytes;
}

function decodeJson(bytes) {
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
  catch { return fail('RI_INVALID_JSON'); }
}

function validateManifest(value) {
  if (!object(value) || value.schemaVersion !== 1 || value.datasetVersion !== RI_DATASET_VERSION) fail('RI_INVALID_MANIFEST_VERSION');
  if (value.sourceLabel !== RI_SOURCE_LABEL || !text(value.sourceRightsNote, 32768)
    || !text(value.sourceRiSha256, 64) || !SHA_PATTERN.test(value.sourceRiSha256)
    || !integer(value.recordCount, 0, 10000000) || !integer(value.casCount, 0, value.recordCount)
    || !object(value.shards) || Object.keys(value.shards).length > 256) fail('RI_INVALID_MANIFEST');
  let records = 0;
  let compounds = 0;
  for (const [key, entry] of Object.entries(value.shards)) {
    if (!/^[a-f0-9]{2}$/.test(key) || !object(entry) || entry.file !== `${key}.json.gz.bin`
      || !text(entry.sha256, 64) || !SHA_PATTERN.test(entry.sha256)
      || !integer(entry.bytes, 1, MAX_COMPRESSED_BYTES)
      || !integer(entry.uncompressedBytes, 1, MAX_UNCOMPRESSED_BYTES)
      || !integer(entry.records, 0, MAX_SHARD_RECORDS) || !integer(entry.casCount, 0, entry.records)) fail('RI_INVALID_SHARD_MANIFEST');
    records += entry.records;
    compounds += entry.casCount;
    Object.freeze(entry);
  }
  if (records !== value.recordCount || compounds !== value.casCount) fail('RI_MANIFEST_COUNT_MISMATCH');
  Object.freeze(value.shards);
  return Object.freeze(value);
}

function validateShard(value, key, entry) {
  if (!object(value) || value.schemaVersion !== 1 || value.datasetVersion !== RI_DATASET_VERSION || !object(value.recordsByCas)) fail('RI_INVALID_SHARD_VERSION');
  const identities = Object.entries(value.recordsByCas);
  if (identities.length !== entry.casCount) fail('RI_SHARD_CAS_COUNT_MISMATCH');
  const ids = new Set();
  let count = 0;
  for (const [cas, records] of identities) {
    if (!validCas(cas) || riShardKey(cas) !== key || !Array.isArray(records) || !records.length) fail('RI_SHARD_CAS_MISMATCH');
    for (const record of records) {
      if (!object(record) || !RECORD_TEXT_FIELDS.every(field => text(record[field]))
        || record.cas !== cas || !record.sourceOffset || record.id !== `ri:${record.sourceOffset}`
        || ids.has(record.id) || !RI_POLARITIES.includes(record.polarity)
        || !integer(record.sourceInput, 0, 3) || !integer(record.sourceRow, 1, Number.MAX_SAFE_INTEGER)
        || !Array.isArray(record.conditionsRaw) || record.conditionsRaw.length > 128
        || !record.conditionsRaw.every(item => text(item))
        || (Object.hasOwn(record, 'casOriginal') && !text(record.casOriginal))) fail('RI_INVALID_SOURCE_RECORD');
      ids.add(record.id);
      Object.freeze(record.conditionsRaw);
      Object.freeze(record);
      count += 1;
      if (count > entry.records) fail('RI_SHARD_RECORD_COUNT_MISMATCH');
    }
    Object.freeze(records);
  }
  if (count !== entry.records) fail('RI_SHARD_RECORD_COUNT_MISMATCH');
  Object.freeze(value.recordsByCas);
  return Object.freeze(value);
}

function staticManifestUrl(input) {
  let url;
  try { url = new URL(input, globalThis.location?.href || 'http://localhost/'); }
  catch { return fail('RI_INVALID_MANIFEST_URL'); }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || !url.pathname.endsWith('/manifest.json')) fail('RI_INVALID_MANIFEST_URL');
  return url;
}

/** Each client pins one immutable, versioned static dataset. No source field can select a URL. */
export function createRiClient({
  fetchImpl = globalThis.fetch?.bind(globalThis), manifestUrl = DEFAULT_MANIFEST,
  maxCachedShards = 8, maxCachedBytes = 64 * 1024 * 1024, maxConcurrentRequests = 4, timeoutMs = 35000,
} = {}) {
  if (typeof fetchImpl !== 'function') fail('RI_FETCH_UNSUPPORTED');
  if (!integer(maxCachedShards, 0, 16) || !integer(maxCachedBytes, 0, 128 * 1024 * 1024)
    || !integer(maxConcurrentRequests, 1, 8) || !integer(timeoutMs, 1, 120000)) fail('RI_INVALID_CLIENT_LIMITS');
  const manifestAddress = staticManifestUrl(manifestUrl);
  const cache = new Map();
  const flights = new Map();
  const queue = [];
  let cacheBytes = 0;
  let active = 0;
  let manifestFlight;

  const drain = () => {
    while (active < maxConcurrentRequests && queue.length) {
      const { task, resolve, reject } = queue.shift();
      active += 1;
      Promise.resolve().then(task).then(resolve, reject).finally(() => { active -= 1; drain(); });
    }
  };
  const limited = task => new Promise((resolve, reject) => { queue.push({ task, resolve, reject }); drain(); });

  async function fetchBytes(url, limit) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('RI_REQUEST_TIMEOUT')), timeoutMs);
    try {
      const response = await fetchImpl(url.href, { signal: controller.signal, cache: 'no-cache', credentials: 'omit', redirect: 'error' });
      if (!response?.ok) fail(`RI_HTTP_${response?.status || 'UNKNOWN'}`);
      if (response.redirected || (response.url && response.url !== url.href)) fail('RI_UNEXPECTED_REDIRECT');
      const announced = response.headers?.get('content-length');
      if (announced && (!/^\d+$/.test(announced) || Number(announced) > limit)) fail('RI_RESOURCE_SIZE_LIMIT');
      const bytes = response.body?.getReader
        ? await readStream(response.body, limit)
        : new Uint8Array(await response.arrayBuffer());
      if (bytes.byteLength > limit) fail('RI_RESOURCE_SIZE_LIMIT');
      return bytes;
    } finally { clearTimeout(timer); }
  }

  function getManifest() {
    if (!manifestFlight) {
      const pending = fetchBytes(manifestAddress, MAX_MANIFEST_BYTES).then(bytes => validateManifest(decodeJson(bytes))).catch(error => {
        if (manifestFlight === pending) manifestFlight = undefined;
        throw error;
      });
      manifestFlight = pending;
    }
    return manifestFlight;
  }

  function getShard(key, manifest) {
    if (cache.has(key)) {
      const hit = cache.get(key);
      cache.delete(key); cache.set(key, hit);
      return Promise.resolve(hit.value);
    }
    if (flights.has(key)) return flights.get(key);
    const entry = manifest.shards[key];
    const pending = limited(async () => {
      const bytes = await fetchBytes(new URL(entry.file, manifestAddress), entry.bytes);
      if (bytes.byteLength !== entry.bytes) fail('RI_SHARD_SIZE_MISMATCH');
      if (!globalThis.crypto?.subtle) fail('RI_INTEGRITY_UNSUPPORTED');
      const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
      const actualHash = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
      if (actualHash !== entry.sha256.toLowerCase()) fail('RI_SHARD_HASH_MISMATCH');
      if (typeof globalThis.DecompressionStream !== 'function') fail('RI_GZIP_UNSUPPORTED');
      const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
      const raw = await readStream(stream, entry.uncompressedBytes);
      if (raw.byteLength !== entry.uncompressedBytes) fail('RI_UNCOMPRESSED_SIZE_MISMATCH');
      const value = validateShard(decodeJson(raw), key, entry);
      if (maxCachedShards && entry.uncompressedBytes <= maxCachedBytes) {
        while (cache.size && (cache.size >= maxCachedShards || cacheBytes + entry.uncompressedBytes > maxCachedBytes)) {
          const oldest = cache.keys().next().value;
          cacheBytes -= cache.get(oldest).bytes;
          cache.delete(oldest);
        }
        cache.set(key, { value, bytes: entry.uncompressedBytes });
        cacheBytes += entry.uncompressedBytes;
      }
      return value;
    }).finally(() => { if (flights.get(key) === pending) flights.delete(key); });
    flights.set(key, pending);
    return pending;
  }

  async function loadRiRecords(cas, { signal } = {}) {
    const key = riShardKey(cas);
    throwIfAborted(signal);
    const manifest = await forConsumer(getManifest(), signal);
    throwIfAborted(signal);
    let records = Object.freeze([]);
    if (Object.hasOwn(manifest.shards, key)) {
      const shard = await forConsumer(getShard(key, manifest), signal);
      throwIfAborted(signal);
      if (Object.hasOwn(shard.recordsByCas, cas)) records = shard.recordsByCas[cas];
    }
    return Object.freeze({
      cas, status: records.length ? 'ready' : 'no_data', records,
      datasetVersion: manifest.datasetVersion, sourceLabel: manifest.sourceLabel, sourceRightsNote: manifest.sourceRightsNote,
    });
  }

  return Object.freeze({ loadRiRecords });
}

let defaultClient;
export function loadRiRecords(cas, options) {
  defaultClient ??= createRiClient();
  return defaultClient.loadRiRecords(cas, options);
}

export function riColumnKey(record) {
  const phase = record.columnGroup || record.stationaryPhase;
  return phase ? `phase:${phase}` : 'missing:';
}

export function filterRiRecords(records = [], { polarity = 'polar', columnKey = 'all' } = {}) {
  return records.filter(record => (polarity === 'all' || record.polarity === polarity) && (columnKey === 'all' || riColumnKey(record) === columnKey));
}

export function groupRiRecords(records = [], dimension = 'polarity') {
  const groups = new Map();
  for (const record of records) {
    const key = dimension === 'column' ? riColumnKey(record) : record.polarity;
    if (!groups.has(key)) groups.set(key, { key, label: dimension === 'column' ? record.columnGroup || record.stationaryPhase || '' : record.polarity, records: [] });
    groups.get(key).records.push(record);
  }
  return [...groups.values()];
}

function classSummary(records, polarity, isEnglish, limit = 3) {
  const selected = records.filter(record => record.polarity === polarity);
  if (!selected.length) {
    const labels = { polar: ['暂无极性 RI 记录', 'No polar RI records'], nonpolar: ['暂无非极性 RI 记录', 'No nonpolar RI records'], semi_nonpolar: ['暂无半标准非极性 RI 记录', 'No semi-standard non-polar RI records'] };
    return labels[polarity][isEnglish ? 1 : 0];
  }
  const count = Number.isFinite(limit) ? Math.max(1, Math.floor(limit)) : 3;
  const summary = selected.slice(0, count).map(record => [
    typeof record.ri === 'string' && record.ri.trim() ? record.ri : isEnglish ? 'RI not reported' : 'RI 未报告',
    record.columnGroup || record.stationaryPhase || (isEnglish ? 'Stationary phase not stated' : '固定相未说明'),
  ].join(' · ')).join(isEnglish ? '; ' : '；');
  const remaining = selected.length - count;
  return remaining > 0 ? `${summary}${isEnglish ? ` (+${remaining} more records)` : `（另 ${remaining} 条）`}` : summary;
}

export function formatPolarRiSummary(records = [], isEnglish = false, limit = 3) {
  return classSummary(records, 'polar', isEnglish, limit);
}

function ownedRecords(profile) {
  if (!Array.isArray(profile?.records)) fail('RI_PROFILE_RECORDS_MISSING');
  const records = profile.records;
  if (records.some(record => record.cas !== profile.cas)) fail('RI_PROFILE_CAS_MISMATCH');
  return records;
}

export function buildRiExportValues(profile, isEnglish = false) {
  const status = profile?.status || 'not_requested';
  const known = status === 'ready' || status === 'no_data';
  const records = known ? ownedRecords(profile) : [];
  return [
    status,
    ...['polar', 'nonpolar', 'semi_nonpolar'].map(polarity => known ? classSummary(records, polarity, isEnglish) : ''),
    known && Array.isArray(profile?.records) ? String(records.length) : '',
    typeof profile?.datasetVersion === 'string' ? profile.datasetVersion : '',
  ].map(spreadsheetText);
}

function spreadsheetText(value) {
  let cell = value == null ? '' : String(value);
  // Quote/CSV escaping alone does not prevent a spreadsheet from evaluating raw source text.
  let first = 0;
  while (first < cell.length && (cell.charCodeAt(first) <= 32 || /\s/u.test(cell[first]))) first += 1;
  const formula = first < cell.length && '=+-@'.includes(cell[first]);
  if (formula || [9, 10, 13].includes(cell.charCodeAt(0))) cell = `'${cell}`;
  return cell;
}

function csvCell(value) {
  return `"${spreadsheetText(value).replaceAll('"', '""')}"`;
}

export function buildRiDetailsCsv(profiles = []) {
  const headers = ['CAS', 'id', 'riId', 'ri', 'polarity', 'columnClass', 'columnGroup', 'stationaryPhase', 'columnFormat', 'name', 'formula', 'sourceOffset', 'sourceInput', 'sourceRow', 'conditionsRaw_JSON', 'datasetVersion', 'sourceLabel', 'status', 'CAS_original'];
  const rows = [headers];
  for (const profile of profiles) {
    const status = profile?.status || 'not_requested';
    const records = ['ready', 'no_data'].includes(status) ? ownedRecords(profile) : [];
    if (!records.length) {
      rows.push([profile?.cas, ...Array(14).fill(''), profile?.datasetVersion, profile?.sourceLabel, status, '']);
    } else {
      for (const record of records) rows.push([
        profile.cas, record.id, record.riId, record.ri, record.polarity, record.columnClass, record.columnGroup,
        record.stationaryPhase, record.columnFormat, record.name, record.formula, record.sourceOffset,
        record.sourceInput, record.sourceRow, JSON.stringify(record.conditionsRaw ?? []), profile.datasetVersion, profile.sourceLabel, status, record.casOriginal ?? record.cas,
      ]);
    }
  }
  return `\uFEFF${rows.map(row => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
}
