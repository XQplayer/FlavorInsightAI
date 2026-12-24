import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { requestShimadzuJson, checkShimadzuProxyHealth, createShimadzuProxyWarmup } from './shimadzuDataRequest.js'

test('retries a rate-limited request and returns the successful data', async () => {
  let attempts = 0
  const result = await requestShimadzuJson('https://example.test/pubchem', { fetchImpl: async () => {
    attempts += 1
    return attempts === 1 ? { ok: false, status: 429 } : { ok: true, json: async () => ({ title: 'Ethanol' }) }
  } })
  assert.equal(attempts, 2)
  assert.equal(result.title, 'Ethanol')
})

test('times out stalled fetches rather than leaving analysis running indefinitely', async () => {
  let aborted = 0
  await assert.rejects(requestShimadzuJson('https://example.test/pubchem', {
    timeoutMs: 5,
    fetchImpl: async (_url, { signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => { aborted += 1; reject(new Error('timed out')) }, { once: true })
    }),
  }), /timed out/)
  assert.equal(aborted, 2)
})

test('does not issue or retry requests after cancellation', async () => {
  const controller = new AbortController()
  controller.abort()
  let calls = 0
  await assert.rejects(requestShimadzuJson('https://example.test/pubchem', { signal: controller.signal, fetchImpl: async () => { calls += 1 } }))
  assert.equal(calls, 0)
})

test('allows a cold-start HTML response to recover before parsing the real API data', async () => {
  let calls = 0
  const result = await requestShimadzuJson('https://example.test/health', {
    attempts: 3, retryDelayMs: 0,
    fetchImpl: async () => ({ ok: true, json: async () => {
      calls += 1
      if (calls < 3) throw new SyntaxError('Render service waking up HTML')
      return { ok: true }
    } }),
  })
  assert.equal(calls, 3)
  assert.equal(result.ok, true)
})

const healthy = { ok: true, service: 'flavor_data_proxy', api_version: '1.1.0' }

test('health checks remain fresh, uncached, single-attempt requests by default', async () => {
  const requests = []
  const fetchImpl = async (url, options) => {
    requests.push({ url, cache: options.cache })
    return { ok: true, json: async () => healthy }
  }
  assert.deepEqual(await checkShimadzuProxyHealth({ fetchImpl }), healthy)
  assert.deepEqual(await checkShimadzuProxyHealth({ fetchImpl }), healthy)
  assert.equal(requests.length, 2)
  assert.ok(requests.every(request => request.url.endsWith('/health') && request.cache === 'no-store'))

  let calls = 0
  await assert.rejects(checkShimadzuProxyHealth({ fetchImpl: async () => {
    calls += 1
    return { ok: false, status: 503 }
  } }), /HTTP_503/)
  assert.equal(calls, 1)
})

test('warmup health requests can recover from Render 503 and loading HTML', async () => {
  let calls = 0
  const result = await checkShimadzuProxyHealth({
    attempts: 4, retryDelayMs: 0, timeoutMs: 50,
    fetchImpl: async () => {
      calls += 1
      if (calls <= 2) return { ok: false, status: 503 }
      if (calls === 3) return { ok: true, json: async () => { throw new SyntaxError('Render loading HTML') } }
      return { ok: true, json: async () => healthy }
    },
  })
  assert.deepEqual(result, healthy)
  assert.equal(calls, 4)
})

test('warmup health attempts are bounded and do not retry a permanent HTTP error', async () => {
  for (const [status, expected] of [[503, 4], [403, 1]]) {
    let calls = 0
    await assert.rejects(checkShimadzuProxyHealth({
      attempts: 4, retryDelayMs: 0,
      fetchImpl: async () => { calls += 1; return { ok: false, status } },
    }), new RegExp(`HTTP_${status}`))
    assert.equal(calls, expected)
  }
})

test('HTTP 200 is not healthy unless the payload names the expected ready service', async () => {
  for (const payload of [{ ok: true }, { ok: false, service: 'flavor_data_proxy' }, { ok: true, service: 'other_service' }]) {
    await assert.rejects(checkShimadzuProxyHealth({
      fetchImpl: async () => ({ ok: true, json: async () => payload }),
    }), /INVALID_SHIMADZU_PROXY_HEALTH/)
  }
})

test('page warmup is nonblocking and shares one bounded operation across repeated mounts', async () => {
  let calls = 0
  let finish
  let options
  const warmup = createShimadzuProxyWarmup(received => {
    calls += 1
    options = received
    return new Promise(resolve => { finish = resolve })
  })
  const first = warmup()
  const second = warmup()
  assert.equal(first, second)
  assert.equal(calls, 0, 'starting warmup does not synchronously block the render effect')
  await Promise.resolve()
  assert.equal(calls, 1)
  assert.deepEqual(options, { attempts: 4, retryDelayMs: 20000, timeoutMs: 35000 })
  finish(healthy)
  assert.deepEqual(await first, healthy)
  assert.equal(warmup(), first, 'navigation/remount does not turn warmup into keepalive')
  assert.equal(calls, 1)
})

test('failed page warmup resolves harmlessly and is not restarted by rerenders', async () => {
  let calls = 0
  const warmup = createShimadzuProxyWarmup(() => {
    calls += 1
    throw new Error('network unavailable')
  })
  assert.equal(await warmup(), null)
  assert.equal(await warmup(), null)
  assert.equal(calls, 1)
})

test('stalled warmup attempts abort after 35s and stop after the fourth attempt', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let calls = 0
  let aborted = 0
  const pending = checkShimadzuProxyHealth({
    attempts: 4, timeoutMs: 35000, retryDelayMs: 20000,
    fetchImpl: async (_url, { signal }) => {
      calls += 1
      return new Promise((_resolve, reject) => signal.addEventListener('abort', () => {
        aborted += 1
        reject(new Error('timed out'))
      }, { once: true }))
    },
  })
  const failed = assert.rejects(pending, /timed out/)
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    assert.equal(calls, attempt)
    t.mock.timers.tick(34999)
    assert.equal(aborted, attempt - 1)
    t.mock.timers.tick(1)
    await setImmediate()
    assert.equal(aborted, attempt)
    if (attempt < 4) {
      t.mock.timers.tick(19999)
      assert.equal(calls, attempt)
      t.mock.timers.tick(1)
      await setImmediate()
    }
  }
  await failed
  t.mock.timers.tick(600000)
  assert.equal(calls, 4)
})
