import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { chromium } from '../../frontend/node_modules/playwright/index.mjs';
import { preview } from '../../frontend/node_modules/vite/dist/node/index.js';
import { RI_EXPORT_HEADERS, RI_POLARITIES, formatPolarRiSummary, riShardKey } from '../../frontend/src/lib/retentionIndex.js';

// Real, already-validated static RI observations; all dynamic APIs are local synthetic fixtures.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const frontend = path.join(root, 'frontend');
const output = path.join(root, '_local/ri-release/browser');
const dataRoot = path.join(frontend, 'public/data/retention-index/nist23-ri-20261224-v1');
await fs.mkdir(output, { recursive: true });
const manifest = JSON.parse(await fs.readFile(path.join(dataRoot, 'manifest.json'), 'utf8'));
const observations = async cas => {
  const metadata = manifest.shards[riShardKey(cas)];
  const payload = JSON.parse(gunzipSync(await fs.readFile(path.join(dataRoot, metadata.file))).toString('utf8'));
  return payload.recordsByCas[cas] || [];
};
const cases = ['141-78-6', '64-17-5'];
const expected = Object.fromEntries(await Promise.all(cases.map(async cas => [cas, await observations(cas)])));
const results = [];
const startedAt = new Date().toISOString();
await fs.writeFile(path.join(output, 'results.json'), JSON.stringify({ status: 'RUNNING', startedAt }, null, 2));

function parseCsv(input) {
  const rows = [];
  let row = [], cell = '', quoted = false;
  const source = input.replace(/^\uFEFF/, '');
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (char === '"' && quoted && source[index + 1] === '"') { cell += '"'; index += 1; }
    else if (char === '"') quoted = !quoted;
    else if (!quoted && char === ',') { row.push(cell); cell = ''; }
    else if (!quoted && (char === '\r' || char === '\n')) {
      if (char === '\r' && source[index + 1] === '\n') index += 1;
      row.push(cell); if (row.some(value => value !== '')) rows.push(row); row = []; cell = '';
    } else cell += char;
  }
  assert.equal(quoted, false, 'CSV must not contain unterminated quoted fields');
  if (cell || row.length) { row.push(cell); rows.push(row); }
  assert.ok(rows.length);
  assert.ok(rows.every(values => values.length === rows[0].length), 'CSV headers and every row align');
  return rows;
}

async function downloadedCsv(page, action, filename) {
  const pending = page.waitForEvent('download');
  await action();
  const download = await pending;
  const target = path.join(output, filename);
  await download.saveAs(target);
  assert.equal(await download.failure(), null);
  return parseCsv(await fs.readFile(target, 'utf8'));
}

async function installApiFixtures(context, port, riHandler) {
  await context.addInitScript(() => { localStorage.setItem('flavorinsight:language', 'en'); localStorage.setItem('flavorinsight:theme', 'light'); });
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.hostname === '127.0.0.1' && url.port === String(port)) {
      if (riHandler && url.pathname.includes('/data/retention-index/') && url.pathname.endsWith('.json.gz.bin')) return riHandler(route, url);
      return route.continue();
    }
    const headers = { 'access-control-allow-origin': '*' };
    const cas = url.searchParams.get('cas');
    if (url.pathname === '/health') return route.fulfill({ headers, json: { ok: true, service: 'flavor_data_proxy' } });
    if (url.pathname === '/fema') return route.fulfill({ headers, json: { found: true, name: `SYNTHETIC API identity ${cas}`, flavor_profile: 'SYNTHETIC API fixture' } });
    if (url.pathname === '/compound') return route.fulfill({ headers, json: {
      pubchem: { found: true, cid: cas === '64-17-5' ? 702 : 8857, molecular_formula: cas === '64-17-5' ? 'C2H6O' : 'C4H8O2' },
      flavordb: { found: false }, flavordb2_entities: { found: false, entities: [] },
    } });
    return route.abort();
  });
}

let browser, server;
try {
  try { browser = await chromium.launch({ headless: true }); }
  catch { browser = await chromium.launch({ headless: true, channel: 'chrome' }); }
  server = await preview({ root: frontend, configFile: path.join(frontend, 'vite.config.js'), preview: { host: '127.0.0.1', port: 0 } });
  const port = server.httpServer.address().port;
  const base = `http://127.0.0.1:${port}/FlavorInsightAI/aroma-threshold/`;

  for (const width of [1440, 820, 390]) {
    const context = await browser.newContext({ viewport: { width, height: 1000 }, reducedMotion: 'reduce', acceptDownloads: true });
    const page = await context.newPage();
    const errors = [];
    const dataRequests = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => { if (request.url().includes('/data/retention-index/')) dataRequests.push(request.url()); });
    await installApiFixtures(context, port);
    try {
      await page.goto(base, { waitUntil: 'domcontentloaded' });
      await page.locator('#compound-search').fill(cases[0]);
      const ri = page.locator('.ri-evidence').first();
      await ri.locator('[aria-pressed=true]').filter({ hasText: 'Standard polar' }).waitFor();
      const profileRecords = expected[cases[0]];
      assert.ok(profileRecords.length > 25);
      const polar = profileRecords.filter(record => record.polarity === 'polar');
      assert.ok(polar.length);
      assert.equal(await ri.locator('.ri-evidence__polar-summary p').innerText(), formatPolarRiSummary(profileRecords, true));
      assert.equal(await ri.locator('.ri-evidence__value').first().innerText(), polar[0].ri);
      assert.ok(await ri.locator('.ri-evidence__value').count() <= 25);
      const dimension = ri.getByRole('button', { name: 'By stationary phase / column', exact: true });
      await dimension.focus();
      await page.keyboard.press('Enter');
      assert.equal(await dimension.getAttribute('aria-pressed'), 'true');
      await ri.getByRole('button', { name: /^All source classes/ }).click();
      const group = profileRecords.find(record => record.columnGroup === 'DB-Wax')?.columnGroup || profileRecords[0].columnGroup;
      await ri.locator('select').selectOption(`phase:${group}`);
      const matching = profileRecords.filter(record => (record.columnGroup || record.stationaryPhase) === group);
      const filtered = await downloadedCsv(page, () => ri.getByRole('button', { name: /^Download current filtered RI CSV/ }).click(), `filtered-${width}.csv`);
      assert.equal(filtered.length - 1, matching.length);
      assert.ok(filtered.slice(1).every(row => row[0] === cases[0] && row[6] === group));
      const emptyClass = RI_POLARITIES.find(polarity => !matching.some(record => record.polarity === polarity));
      assert.ok(emptyClass, 'real selected phase has an empty source-class intersection for the regression');
      await ri.getByRole('group', { name: 'Source class filter', exact: true }).getByRole('button').nth(RI_POLARITIES.indexOf(emptyClass) + 1).click();
      const empty = await downloadedCsv(page, () => ri.getByRole('button', { name: /^Download current filtered RI CSV/ }).click(), `empty-filter-${width}.csv`);
      assert.equal(empty.length, 1, 'an empty current filter must not assert dataset-level CAS no_data');
      const all = await downloadedCsv(page, () => page.getByRole('button', { name: 'Export RI details CSV (all matched compounds)', exact: true }).click(), `all-${width}.csv`);
      assert.equal(all.length - 1, profileRecords.length);
      const sourceById = new Map(profileRecords.map(record => [record.id, record]));
      for (const row of all.slice(1)) {
        const source = sourceById.get(row[1]);
        assert.ok(source);
        assert.equal(row[3], source.ri);
        assert.equal(row[0], source.cas);
        assert.deepEqual(JSON.parse(row[14]), source.conditionsRaw);
      }
      for (const mode of ['Compact', 'Detailed']) {
        await page.locator('.search-toolbar-export > button').click();
        const csv = await downloadedCsv(page, () => page.getByRole('menuitem').filter({ hasText: `${mode} CSV` }).click(), `${mode.toLowerCase()}-${width}.csv`);
        for (const header of RI_EXPORT_HEADERS) assert.ok(csv[0].includes(header));
        const countAt = csv[0].indexOf('RI原始记录数');
        const summaryAt = csv[0].indexOf('极性RI摘要（逐条非均值）');
        assert.ok(csv.slice(1).length > 0);
        assert.ok(csv.slice(1).every(row => row[countAt] === String(profileRecords.length)));
        assert.ok(csv.slice(1).every(row => row[summaryAt] === formatPolarRiSummary(profileRecords, true)));
      }
      await page.locator('#compound-search').fill(cases[1]);
      await page.waitForFunction(cas => document.querySelector('.ri-evidence')?.textContent.includes(`CAS: ${cas}`), cases[1]);
      await ri.locator('.ri-evidence__polar-summary p').waitFor();
      assert.equal(await ri.locator('.ri-evidence__polar-summary p').innerText(), formatPolarRiSummary(expected[cases[1]], true));
      assert.equal(await ri.getByRole('button', { name: /^By source polarity class$/ }).getAttribute('aria-pressed'), 'true');
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `no whole-page overflow at ${width}px`);
      await ri.evaluate(element => element.scrollIntoView({ block: 'start' }));
      await page.screenshot({ path: path.join(output, `ri-${width}.png`), fullPage: false });
      if (width === 390) {
        await page.locator('.platform-shell__menu-button').click();
        await page.locator('.platform-shell__language [data-language="zh"]').click();
        await page.locator('.platform-shell__drawer-close').click();
        assert.equal(await ri.locator('.ri-evidence__polar-summary p').innerText(), formatPolarRiSummary(expected[cases[1]], false));
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
        await ri.evaluate(element => element.scrollIntoView({ block: 'start' }));
        await page.screenshot({ path: path.join(output, 'ri-390-zh.png'), fullPage: false });
      }
      if (width === 1440) {
        await page.getByRole('button', { name: 'Classic', exact: true }).click();
        await page.getByText(formatPolarRiSummary(expected[cases[1]], true), { exact: true }).first().waitFor();
        const activeMedia = page.locator('[data-filter-key^="medium:"][aria-pressed="true"]');
        while (await activeMedia.count()) await activeMedia.first().click();
        const classic = await downloadedCsv(page, () => page.getByRole('button', { name: 'Export RI details CSV (all matched compounds)', exact: true }).click(), 'classic-no-media.csv');
        assert.equal(classic.length - 1, expected[cases[1]].length, 'legacy media selection must not hide the all-matched RI export');
      }
      assert.deepEqual(errors, []);
      assert.ok(new Set(dataRequests.filter(url => url.endsWith('.json.gz.bin'))).size <= 2, 'exact CAS lookup must not preload the entire dataset');
      results.push({ width, status: 'PASS', sourceRecords: profileRecords.length, filteredRecords: matching.length, dataRequests: dataRequests.length, exports: 5, emptyFilterDoesNotImplyNoData: true });
    } catch (error) {
      await fs.writeFile(path.join(output, `failure-${width}.json`), JSON.stringify({ error: error.message, errors, dataRequests, body: await page.locator('body').innerText() }, null, 2));
      await page.screenshot({ path: path.join(output, `failure-${width}.png`), fullPage: false });
      throw error;
    } finally { await context.close(); }
  }

  {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, acceptDownloads: true });
    try {
      await installApiFixtures(context, port, route => route.fulfill({ status: 503, body: 'SYNTHETIC RI transport failure' }));
      const page = await context.newPage();
      await page.goto(base, { waitUntil: 'domcontentloaded' });
      await page.locator('#compound-search').fill(cases[0]);
      await page.locator('.ri-evidence[data-status="failed"]').waitFor();
      assert.match(await page.locator('.ri-evidence').innerText(), /not evidence that no records exist/);
      const failed = await downloadedCsv(page, () => page.getByRole('button', { name: 'Export RI details CSV (all matched compounds)', exact: true }).click(), 'failed-ri.csv');
      assert.equal(failed.length, 2);
      assert.equal(failed[1][0], cases[0]);
      assert.equal(failed[1][17], 'failed');
      assert.equal(failed[1][3], '');
      await page.locator('.search-toolbar-export > button').click();
      const compact = await downloadedCsv(page, () => page.getByRole('menuitem').filter({ hasText: 'Compact CSV' }).click(), 'failed-ri-compact.csv');
      assert.ok(compact.slice(1).every(row => row[compact[0].indexOf('RI来源状态')] === 'failed'));
      assert.ok(compact.slice(1).every(row => row[compact[0].indexOf('RI原始记录数')] === ''), 'transport failures are not zero observations');
      results.push({ scenario: 'transport failure', status: 'PASS', explicitFailure: true, noFalseZeroOrNoData: true });
    } finally { await context.close(); }
  }
  {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, acceptDownloads: true });
    let release;
    const held = new Promise(resolve => { release = resolve; });
    let markRequested;
    const requested = new Promise(resolve => { markRequested = resolve; });
    try {
      await installApiFixtures(context, port, async (route, url) => {
        if (url.pathname.endsWith(`/${riShardKey(cases[0])}.json.gz.bin`)) { markRequested(); await held; }
        return route.continue();
      });
      const page = await context.newPage();
      let downloadCount = 0;
      page.on('download', () => { downloadCount += 1; });
      await page.goto(base, { waitUntil: 'domcontentloaded' });
      await page.locator('#compound-search').fill(cases[0]);
      await requested;
      await page.getByRole('button', { name: 'Export RI details CSV (all matched compounds)', exact: true }).click();
      await page.locator('.search-export-status').filter({ hasText: 'Preparing CSV' }).waitFor();
      const oldResponse = page.waitForResponse(response => response.url().endsWith(`/${riShardKey(cases[0])}.json.gz.bin`));
      await page.locator('#compound-search').fill(cases[1]);
      release();
      await (await oldResponse).finished();
      await page.waitForFunction(cas => document.querySelector('.ri-evidence[data-status="ready"]')?.textContent.includes(`CAS: ${cas}`), cases[1]);
      await page.waitForTimeout(200);
      assert.equal(downloadCount, 0, 'a late response must not download the previous query');
      assert.equal(await page.locator('.ri-evidence__polar-summary p').innerText(), formatPolarRiSummary(expected[cases[1]], true));
      results.push({ scenario: 'query changes during pending export', status: 'PASS', staleDownloadCount: downloadCount, exactNewCas: cases[1] });
    } finally { release(); await context.close(); }
  }
  await fs.writeFile(path.join(output, 'results.json'), JSON.stringify({ status: 'PASS', startedAt, source: 'real static RI observations with synthetic dynamic API fixtures', results }, null, 2));
  console.log(JSON.stringify({ status: 'PASS', results }, null, 2));
} catch (error) {
  await fs.writeFile(path.join(output, 'results.json'), JSON.stringify({ status: 'FAIL', startedAt, error: error.message, results }, null, 2));
  throw error;
} finally {
  await browser?.close();
  if (server) await new Promise((resolve, reject) => server.httpServer.close(error => error ? reject(error) : resolve()));
}
