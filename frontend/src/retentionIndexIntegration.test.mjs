import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import vm from 'node:vm';

const appSource = (await readFile(new URL('./App.jsx', import.meta.url), 'utf8')).replace(/\r\n/g, '\n');
const workbenchSource = await readFile(new URL('./components/search-results/SearchResultsWorkbench.jsx', import.meta.url), 'utf8');
const overviewSource = await readFile(new URL('./components/search-results/chapters/OverviewChapter.jsx', import.meta.url), 'utf8');

// Execute the actual private pure batch helper without importing browser/JSX dependencies.
function batchLoader() {
  const source = appSource.match(/async function loadRiProfilesForCas\([\s\S]*?\n}\n(?=\nconst MatchModeControl)/)?.[0];
  assert.ok(source, 'App defines a testable, injected, finite RI profile batch loader');
  return vm.runInNewContext(`(${source})`);
}

const ready = cas => ({ cas, status: 'ready', records: [{ id: `synthetic:${cas}`, cas, ri: '1000' }], datasetVersion: 'synthetic-test-v1' });

function exportRunner() {
  const source = appSource.match(/const runRiExport = (async \(prepare\) => \{[\s\S]*?\n  \});/)?.[1];
  assert.ok(source, 'App wraps exports in an owned, cancellable asynchronous operation');
  const scope = { key: 'synthetic-scope', controller: new AbortController() };
  const riScopeRef = { current: scope };
  const riExportRef = { current: null };
  const states = [];
  const run = vm.runInNewContext(`(${source})`, {
    riScopeRef, riExportRef, riSearchScopeKey: scope.key, riQueryPending: false,
    AbortController, isEnglish: false, setRiExportState: state => states.push(state),
  });
  return { run, scope, riScopeRef, riExportRef, states };
}

test('RI batch loading deduplicates exact CAS and starts at most four concurrent requests', async () => {
  const load = batchLoader();
  const releases = new Map();
  const started = [];
  const published = [];
  const pending = load(['a', 'b', 'c', 'd', 'e', 'f', 'a'], {
    loadProfile: cas => { started.push(cas); return new Promise(resolve => releases.set(cas, () => resolve(ready(cas)))); },
    onProfile: profile => published.push(profile.cas),
  });
  assert.deepEqual(started, ['a', 'b', 'c', 'd']);
  releases.get('a')();
  await setImmediate();
  assert.deepEqual(started, ['a', 'b', 'c', 'd', 'e']);
  releases.get('b')();
  await setImmediate();
  assert.deepEqual(started, ['a', 'b', 'c', 'd', 'e', 'f']);
  for (const cas of ['c', 'd', 'e', 'f']) releases.get(cas)();
  const profiles = await pending;
  assert.deepEqual(Array.from(profiles, profile => profile.cas), ['a', 'b', 'c', 'd', 'e', 'f']);
  assert.equal(published.length, 6);
});

test('RI batch failures remain explicit and a mismatched identity is never accepted', async () => {
  const profiles = await batchLoader()(['valid', 'offline', 'wrong-profile', 'wrong-record'], {
    loadProfile: async cas => {
      if (cas === 'offline') throw new Error('synthetic network failure');
      if (cas === 'wrong-profile') return ready('another-cas');
      if (cas === 'wrong-record') return { ...ready(cas), records: ready('another-cas').records };
      return ready(cas);
    },
  });
  assert.equal(profiles[0].status, 'ready');
  for (const profile of profiles.slice(1)) {
    assert.equal(profile.status, 'failed');
    assert.equal(profile.records.length, 0);
    assert.ok(profile.error);
  }
  assert.equal(profiles[1].cas, 'offline');
});

test('RI cancellation blocks queued work and suppresses late profile publication', async () => {
  const controller = new AbortController();
  const releases = [];
  let calls = 0;
  let published = 0;
  const pending = batchLoader()(['a', 'b', 'c', 'd', 'must-not-start'], {
    signal: controller.signal,
    loadProfile: cas => { calls += 1; return new Promise(resolve => releases.push(() => resolve(ready(cas)))); },
    onProfile: () => { published += 1; },
  });
  const rejected = assert.rejects(pending, error => error.name === 'AbortError');
  controller.abort();
  for (const release of releases) release();
  await rejected;
  assert.equal(calls, 4);
  assert.equal(published, 0);
});

test('an already aborted RI batch never requests a profile', async () => {
  const controller = new AbortController();
  controller.abort();
  let calls = 0;
  await assert.rejects(batchLoader()(['a'], {
    signal: controller.signal,
    loadProfile: async cas => { calls += 1; return ready(cas); },
  }), error => error.name === 'AbortError');
  assert.equal(calls, 0);
});

test('changing query ownership suppresses a completed old export and stale status writes', async () => {
  const { run, riScopeRef, states } = exportRunner();
  let release;
  let downloads = 0;
  const pending = run(async ({ isCurrent }) => {
    await new Promise(resolve => { release = resolve; });
    if (isCurrent()) downloads += 1;
    return [ready('synthetic-cas')];
  });
  riScopeRef.current = { key: 'a-new-query', controller: new AbortController() };
  release();
  await pending;
  assert.equal(downloads, 0);
  assert.deepEqual(states.map(state => state.status), ['running']);
});

test('a newer export cancels the older operation without letting it clear the newer busy state', async () => {
  const { run, states } = exportRunner();
  let releaseOld;
  let releaseNew;
  let oldSignal;
  const old = run(async ({ signal }) => {
    oldSignal = signal;
    await new Promise(resolve => { releaseOld = resolve; });
    return [];
  });
  const newer = run(async () => {
    await new Promise(resolve => { releaseNew = resolve; });
    return [];
  });
  assert.equal(oldSignal.aborted, true);
  releaseOld();
  await old;
  assert.deepEqual(states.map(state => state.status), ['running', 'running']);
  releaseNew();
  await newer;
  assert.deepEqual(states.map(state => state.status), ['running', 'running', 'idle']);
});

test('RI export failures and partially unavailable profiles remain visible rather than reporting a silent success', async () => {
  const failed = exportRunner();
  let failedSignal;
  await failed.run(async ({ signal }) => { failedSignal = signal; throw new Error('synthetic export failure'); });
  assert.equal(failed.states.at(-1).status, 'failed');
  assert.match(failed.states.at(-1).error, /synthetic export failure/);
  assert.equal(failedSignal.aborted, true, 'a failed export also cancels its unfinished RI batch');
  const partial = exportRunner();
  await partial.run(async () => [{ cas: 'synthetic', status: 'failed', records: [] }]);
  assert.equal(partial.states.at(-1).status, 'idle');
  assert.match(partial.states.at(-1).notice, /失败/);
});

test('new RI summary CSV cells cannot turn raw RI text into spreadsheet formulas', () => {
  const source = appSource.match(/const csvRiCell = (value => \{[\s\S]*?\n    \});/)?.[1];
  assert.ok(source, 'new RI summary cells have a spreadsheet-safe text wrapper');
  const cell = vm.runInNewContext(`(${source})`, { csvCell: value => String(value) });
  for (const value of ['=HYPERLINK("synthetic")', '+1+1', '-1+1', '@SUM(1)', '\t=1', ' \r=1', `${String.fromCharCode(0)}=1`]) {
    assert.equal(cell(value), `'${value}`);
  }
  assert.equal(cell('950 · Synthetic polar column'), '950 · Synthetic polar column');
  assert.equal(cell(null), '');
});

test('RI profiles are owned by search scope and passed by exact identity into the overview', () => {
  assert.match(appSource, /riScopeRef\.current !== scope/);
  assert.match(appSource, /controller\.abort\(\)/);
  assert.match(appSource, /riProfiles=\{riProfiles\}/);
  assert.match(workbenchSource, /riProfile=\{riProfiles\[dossier\.identity\.cas\]\}/);
  assert.match(overviewSource, /<RetentionIndexEvidence profile=\{riProfile\} isEnglish=\{isEnglish\}/);
  assert.match(appSource, /formatPolarRiSummary\(/);
});

test('both threshold CSV modes append RI fields while the explicit RI export uses all matched CAS', () => {
  assert.equal((appSource.match(/\.\.\.RI_EXPORT_HEADERS/g) || []).length, 2);
  assert.equal((appSource.match(/buildRiExportValues\(riExportProfilesByCas\[item\.cas\], isEnglish\)\.map\(csvRiCell\)/g) || []).length, 2);
  assert.match(appSource, /loadRiProfilesForCas\(exportOrderedResults\.map\(item => item\.cas\)/);
  assert.match(appSource, /const exportRiDetails = \(\) => runRiExport\(async \(\{ signal, isCurrent \}\) =>/);
  assert.match(appSource, /loadRiProfilesForCas\(queryMatchedResults\.map\(item => item\.cas\)/);
  assert.match(appSource, /buildRiDetailsCsv\(profiles\)/);
  assert.match(appSource, /if \(!isCurrent\(\)\) return/);
  assert.match(appSource, /Export RI details CSV/);
  assert.match(appSource, /全部检索化合物/);
  assert.match(appSource, /thresholdRecords\.forEach\(threshold =>/);
});
