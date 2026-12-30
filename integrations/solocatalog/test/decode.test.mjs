import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHandler } from '../worker.mjs';
import { createSoloCatalogClient } from '../../../docs/solocatalog-client.mjs';
const origin = 'https://sashazhk17041975-ship-it.github.io';
const env = { SOLOCATALOG_API_KEY: 'test-secret-not-a-real-key', ALLOWED_ORIGINS: origin };
const vin = 'JTNBF4FK0D3000000';
function req(body = { vin, lang: 'en' }, options = {}) {
  return new Request('https://proxy.example.test/api/solo/vin/decode', {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(body), ...options,
  });
}

test('VIN request matches supplied URL, authorization and JSON; arbitrary provider schema is preserved', async () => {
  let captured;
  const handler = createHandler(async (url, init) => { captured = { url, init }; return Response.json({ fixture: 'provider-json' }); });
  const response = await handler(req({ vin: vin.toLowerCase(), lang: 'en', ignored: 'not forwarded' }), env);
  assert.equal(captured.url, 'https://solocatalog.com/api/v1/vin/decode');
  assert.equal(captured.init.headers.Authorization, 'Bearer ' + env.SOLOCATALOG_API_KEY);
  assert.deepEqual(JSON.parse(captured.init.body), { vin, lang: 'en' });
  assert.equal(captured.init.redirect, 'error');
  const payload = await response.json();
  assert.deepEqual(payload.data, { fixture: 'provider-json' });
  assert.deepEqual(payload.usage, { charged: null, remaining: null, remainingIsSnapshot: false });
  assert.equal(payload.cached, false);
  assert.equal(response.headers.get('access-control-allow-origin'), origin);
  assert.equal(response.headers.get('cache-control'), 'no-store');
});

test('invalid VIN, denied origin and missing key never reach provider', async () => {
  const handler = createHandler(() => { throw new Error('must not fetch'); });
  assert.equal((await handler(req({ vin: 'BAD' }), env)).status, 400);
  assert.equal((await handler(req(), { ...env, SOLOCATALOG_API_KEY: '' })).status, 503);
  const forbidden = req(undefined, { headers: { Origin: 'https://other.example', 'Content-Type': 'application/json' } });
  assert.equal((await handler(forbidden, env)).status, 403);
});

test('malformed, non-JSON and oversized bodies are rejected', async () => {
  const handler = createHandler(() => { throw new Error('must not fetch'); });
  assert.equal((await handler(req(undefined, { body: '{broken' }), env)).status, 400);
  assert.equal((await handler(req(undefined, { headers: { Origin: origin, 'Content-Type': 'text/plain' } }), env)).status, 415);
  assert.equal((await handler(req({ vin, padding: 'x'.repeat(3000) }), env)).status, 413);
});

test('CORS preflight works; unknown and OEM routes are not invented', async () => {
  const handler = createHandler();
  const preflight = await handler(new Request('https://proxy.example.test/api/solo/vin/decode', { method: 'OPTIONS', headers: { Origin: origin } }), env);
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-headers'), 'Content-Type');
  assert.equal((await handler(new Request('https://proxy.example.test/api/solo/parts'), env)).status, 404);
  const health = await handler(new Request('https://proxy.example.test/health'), env);
  assert.equal((await health.json()).oemSearchAvailable, false);
});

test('upstream failures are explicit and cannot echo the secret', async () => {
  for (const [upstream, expected] of [[401, 502], [403, 502], [429, 429], [422, 422], [500, 502]]) {
    const response = await createHandler(async () => new Response(env.SOLOCATALOG_API_KEY, { status: upstream }))(req(), env);
    assert.equal(response.status, expected);
    assert.equal((await response.text()).includes(env.SOLOCATALOG_API_KEY), false);
  }
  const reflected = await createHandler(async () => Response.json({ echo: env.SOLOCATALOG_API_KEY }))(req(), env);
  assert.equal((await reflected.text()).includes(env.SOLOCATALOG_API_KEY), false);
  const failed = await createHandler(async () => { throw new Error(env.SOLOCATALOG_API_KEY); })(req(), env);
  assert.equal(failed.status, 502);
  assert.equal((await failed.text()).includes(env.SOLOCATALOG_API_KEY), false);
});

test('browser client uses only proxy and returns its provider data', async () => {
  let captured;
  const client = createSoloCatalogClient({ baseUrl: 'https://proxy.example.test', fetchImpl: async (url, init) => {
    captured = { url: String(url), init }; return Response.json({ provider: 'solocatalog', data: { fixture: true } });
  } });
  assert.deepEqual(await client.decodeVin(vin.toLowerCase()), { fixture: true });
  assert.equal(captured.url, 'https://proxy.example.test/api/solo/vin/decode');
  assert.equal(captured.init.headers.Authorization, undefined);
  assert.equal(captured.init.credentials, 'omit');
  await assert.rejects(() => client.decodeVin('BAD'), /VIN/);
  assert.throws(() => createSoloCatalogClient({ baseUrl: 'http://example.test' }), /HTTPS/);
  assert.throws(() => createSoloCatalogClient({ baseUrl: 'https://proxy.example.test/?key=secret' }), /HTTPS/);
});

const decodeExample = {
  vin, manufacturer: 'Toyota', model: 'Camry', catalogueRegion: 'US', catalogueGroupCode: '283410',
  productionDate: '2013-02', engine: '2ARFE', figuresUrl: '/api/v1/catalogue/epc/US/283410/figures?vin=' + vin,
};

test('provided decode example and quota headers reach the browser intact', async () => {
  const handler = createHandler(async () => Response.json(decodeExample, {
    headers: { 'X-Search-Charged': '1', 'X-Search-Remaining': '99' },
  }));
  const client = createSoloCatalogClient({ baseUrl: 'https://proxy.example.test', fetchImpl: (url, init) =>
    handler(new Request(url, { ...init, headers: { ...init.headers, Origin: origin } }), env) });
  const result = await client.decodeVinDetails(vin);
  assert.deepEqual(result.vehicle, decodeExample);
  assert.deepEqual(result.usage, { charged: 1, remaining: 99, remainingIsSnapshot: false });
  assert.equal(result.cached, false);
});

test('repeated VIN uses short-lived cache; remaining balance is marked as a snapshot', async () => {
  let calls = 0, clock = 0;
  const handler = createHandler(async () => { calls++; return Response.json(decodeExample, {
    headers: { 'X-Search-Charged': '1', 'X-Search-Remaining': '99' },
  }); }, { now: () => clock, cacheTtlMs: 100 });
  await handler(req(), env);
  const second = await (await handler(req(), env)).json();
  assert.equal(calls, 1);
  assert.equal(second.cached, true);
  assert.deepEqual(second.usage, { charged: 0, remaining: 99, remainingIsSnapshot: true });
  clock = 101;
  await handler(req(), env);
  assert.equal(calls, 2);
  await handler(req(), { ...env, SOLOCATALOG_API_KEY: 'another-test-key' });
  assert.equal(calls, 3);
});

test('concurrent identical decodes share one request; provider failures are not cached', async () => {
  let calls = 0;
  let unblock;
  const gate = new Promise(resolve => { unblock = resolve; });
  const handler = createHandler(async () => { calls++; await gate; return Response.json(decodeExample); });
  const first = handler(req(), env), second = handler(req(), env);
  await new Promise(resolve => setImmediate(resolve));
  unblock();
  await Promise.all([first, second]);
  assert.equal(calls, 1);
  let failures = 0;
  const failed = createHandler(async () => { failures++; return new Response('', { status: 429 }); });
  await failed(req(), env); await failed(req(), env);
  assert.equal(failures, 2);
});
