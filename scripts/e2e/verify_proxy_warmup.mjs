import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from '../../frontend/node_modules/playwright/index.mjs'
import { createServer, preview } from '../../frontend/node_modules/vite/dist/node/index.js'

// Local API fixtures only: never wake/restart a production service from this regression test.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const frontend = path.join(root, 'frontend')
const output = path.join(root, '_local', 'proxy-warmup')
const healthy = { ok: true, service: 'flavor_data_proxy', api_version: '1.1.0' }
const results = []
await fs.mkdir(output, { recursive: true })
let browser

async function contextWithHealth(handler, viewport) {
  const context = await browser.newContext({ viewport, reducedMotion: 'reduce' })
  await context.addInitScript(() => {
    window.__healthRequests = { started: 0, settled: 0 }
    window.__workerStarts = 0
    const originalFetch = window.fetch.bind(window)
    window.fetch = async (...args) => {
      const isHealth = /\/health(?:\?|$)/.test(String(args[0]))
      if (isHealth) window.__healthRequests.started += 1
      try { return await originalFetch(...args) }
      finally { if (isHealth) window.__healthRequests.settled += 1 }
    }
    const originalPost = Worker.prototype.postMessage
    Worker.prototype.postMessage = function (data, ...args) {
      if (data?.type === 'start') window.__workerStarts += 1
      return originalPost.call(this, data, ...args)
    }
  })
  await context.route('**/*', route => {
    const url = new URL(route.request().url())
    return ['127.0.0.1', 'localhost'].includes(url.hostname) ? route.continue() : route.abort()
  })
  await context.route(/\/health(?:\?.*)?$/, async route => {
    assert.equal(route.request().method(), 'GET')
    assert.equal(route.request().postData(), null)
    const response = await handler()
    await route.fulfill({
      headers: { 'access-control-allow-origin': '*', 'cache-control': 'no-store' },
      status: response.status,
      contentType: response.status === 200 ? 'application/json' : 'text/html',
      body: response.status === 200 ? JSON.stringify(healthy) : 'Render: Application loading',
    })
  })
  return context
}

async function settled(page, count) {
  await page.waitForFunction(n => window.__healthRequests.settled === n, count)
}

async function verifyColdStart(base, mode, viewport) {
  let requests = 0
  let release
  const first = new Promise(resolve => { release = resolve })
  const context = await contextWithHealth(async () => {
    requests += 1
    if (requests === 1) await first
    return { status: requests < 4 ? 503 : 200 }
  }, viewport)
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  try {
    await page.clock.install()
    await page.goto(base, { waitUntil: 'domcontentloaded' })
    await page.locator('h1').waitFor()
    await page.waitForFunction(() => window.__healthRequests.started === 1)
    assert.equal(requests, 1, `${mode}: StrictMode must not issue a second warmup`)
    assert.equal(await page.evaluate(() => window.__healthRequests.settled), 0)
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
    await page.keyboard.press('Tab')
    assert.equal(await page.evaluate(() => document.activeElement.tagName), 'A')
    await page.screenshot({ path: path.join(output, `${mode}-pending-${viewport.width}.png`) })
    // Navigate in the SPA while health is still pending: neither rendering nor navigation waits for it.
    await page.locator('main a[href$="/resources/"]').first().click()
    await page.waitForURL('**/resources/')
    assert.equal(requests, 1)
    release()
    await settled(page, 1)
    for (let attempt = 2; attempt <= 4; attempt += 1) {
      await page.clock.fastForward(20010)
      await settled(page, attempt)
      assert.equal(requests, attempt)
    }
    await page.clock.fastForward(600000)
    assert.equal(requests, 4, 'success must stop the finite warmup, not become keepalive')
    assert.deepEqual(errors, [])
    results.push({ mode, viewport, scenario: 'pending UI + SPA navigation + 503 recovery', requests, status: 'PASS' })
  } finally { release(); await context.close() }
}

async function verifyFreshPreflight(base, mode) {
  let requests = 0
  let status = 200
  const context = await contextWithHealth(async () => { requests += 1; return { status } }, { width: 1440, height: 1000 })
  const page = await context.newPage()
  try {
    await page.goto(base, { waitUntil: 'networkidle' })
    await settled(page, 1)
    await page.locator('main a[href$="/data-processing/"]').first().click()
    await page.waitForURL('**/data-processing/')
    await page.locator('.processing-preflight').waitFor()
    await settled(page, 2)
    const files = page.locator('input[type=file]')
    await files.nth(0).setInputFiles(path.join(root, 'resources/shimadzu/templates/Shimadzu_Raw_Workbook_Example.xlsx'))
    await files.nth(1).setInputFiles(path.join(root, 'resources/shimadzu/templates/Shimadzu_Sample_Internal_Standard_Template.xlsx'))
    await page.waitForFunction(() => !document.querySelector('.shimadzu-run-button')?.disabled)
    status = 503
    await page.getByRole('button', { name: 'Start analysis', exact: true }).click()
    await settled(page, 3)
    await page.locator('#shimadzu-proxy-status').filter({ hasText: 'Proxy check failed.' }).waitFor()
    assert.equal(requests, 3, 'starting analysis requires a fresh check after page warmup and page preflight')
    assert.equal(await page.evaluate(() => window.__workerStarts), 0, 'stale warmup PASS must not start a Worker task')
    await page.screenshot({ path: path.join(output, `${mode}-fresh-preflight.png`) })
    results.push({ mode, scenario: 'fresh health failure blocks task after earlier warmup success', requests, workerStarts: 0, status: 'PASS' })
  } finally { await context.close() }
}

async function verifyUnavailableDeepLink(base, mode) {
  let requests = 0
  let status = 503
  const context = await contextWithHealth(async () => { requests += 1; return { status } }, { width: 390, height: 844 })
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  try {
    await page.clock.install()
    await page.goto(`${base}resources/`, { waitUntil: 'domcontentloaded' })
    await page.locator('h1').waitFor()
    await settled(page, 1)
    for (let attempt = 2; attempt <= 4; attempt += 1) {
      await page.clock.fastForward(20010)
      await settled(page, attempt)
    }
    await page.clock.fastForward(600000)
    assert.equal(requests, 4, 'persistent failure must stop without polling forever')
    assert.deepEqual(errors, [])
    status = 200
    await page.reload({ waitUntil: 'networkidle' })
    await settled(page, 1)
    assert.equal(requests, 5, 'a full reload starts a new warmup even after a failed earlier document')
    results.push({ mode, scenario: 'deep-link failure is harmless and bounded; reload starts fresh', requests, status: 'PASS' })
  } finally { await context.close() }
}

try {
  try { browser = await chromium.launch({ headless: true }) }
  catch { browser = await chromium.launch({ headless: true, channel: 'chrome' }) }
  for (const mode of ['development', 'production']) {
    const options = { root: frontend, configFile: path.join(frontend, 'vite.config.js') }
    const server = mode === 'development'
      ? await createServer({ ...options, server: { host: '127.0.0.1', port: 0, hmr: false } })
      : await preview({ ...options, preview: { host: '127.0.0.1', port: 0 } })
    try {
      if (mode === 'development') await server.listen()
      const base = `http://127.0.0.1:${server.httpServer.address().port}/FlavorInsightAI/`
      for (const viewport of [{ width: 1440, height: 1000 }, { width: 390, height: 844 }]) {
        await verifyColdStart(base, mode, viewport)
      }
      await verifyFreshPreflight(base, mode)
      await verifyUnavailableDeepLink(base, mode)
    } finally {
      if (mode === 'development') await server.close()
      else await new Promise((resolve, reject) => server.httpServer.close(error => error ? reject(error) : resolve()))
    }
  }
  await fs.writeFile(path.join(output, 'browser-results.json'), JSON.stringify({ status: 'PASS', results }, null, 2))
  console.log(JSON.stringify({ status: 'PASS', results }, null, 2))
} finally { await browser?.close() }
