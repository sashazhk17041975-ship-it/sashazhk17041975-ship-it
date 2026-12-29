import { test } from 'node:test';
import assert from 'node:assert/strict';
import { catalogueUrl } from '../catalogue-routes.mjs';
import { createHandler } from '../worker.mjs';
import { createSoloCatalogClient } from '../../../docs/solocatalog-client.mjs';
const vin = 'JTNBF4FK0D3000000';
const origin = 'https://sashazhk17041975-ship-it.github.io';
const env = { SOLOCATALOG_API_KEY: 'test-key-not-real', ALLOWED_ORIGINS: origin };
const cases = [
  [{ operation: 'toyotaModels' }, '/api/v1/catalogue/catalogues/toyota/models'],
  [{ operation: 'toyotaSpecifications', model: 'CAMRY' }, '/api/v1/catalogue/catalogues/toyota/specifications?model=CAMRY'],
  [{ operation: 'bmwModels' }, '/api/v1/catalogue/catalogues/bmw/models'],
  [{ operation: 'bmwOpenModel', modelId: '42' }, '/api/v1/catalogue/catalogues/bmw/models/42/open'],
  [{ operation: 'bmwSearchParts', modelId: '42', q: 'brake' }, '/api/v1/catalogue/catalogues/bmw/models/42/parts/search?q=brake'],
  [{ operation: 'figures', region: 'US', groupCode: '283410', vin }, `/api/v1/catalogue/epc/US/283410/figures?vin=${vin}`],
  [{ operation: 'figureParts', region: 'US', groupCode: '283410', figureNumber: '1001', vin }, `/api/v1/catalogue/epc/US/283410/figures/1001?vin=${vin}`],
  [{ operation: 'applicability', region: 'US', groupCode: '283410', partId: 'part_123' }, '/api/v1/catalogue/epc/US/283410/parts/part_123/applicability'],
];

test('all eight supplied catalogue operations map to fixed-host GET requests', async () => {
  const calls = [];
  const handler = createHandler(async (url, init) => { calls.push({ url, init }); return Response.json({ fixture: 'catalogue-response' }); });
  for (const [body, path] of cases) {
    assert.equal(catalogueUrl(body), 'https://solocatalog.com' + path);
    const response = await handler(new Request('https://proxy.example.test/api/solo/catalogue', {
      method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }), env);
    assert.equal(response.status, 200);
    const call = calls.at(-1);
    assert.equal(call.url, 'https://solocatalog.com' + path);
    assert.equal(call.init.method, 'GET');
    assert.equal(call.init.body, undefined);
    assert.equal(call.init.redirect, 'error');
    assert.equal(call.init.headers.Authorization, 'Bearer ' + env.SOLOCATALOG_API_KEY);
  }
  assert.equal(calls.length, 8);
});

test('unsupported routes and path injection are rejected; search is encoded', () => {
  for (const input of [
    { operation: 'other', url: 'https://other.example/' },
    { operation: 'bmwOpenModel', modelId: '..' },
    { operation: 'bmwOpenModel', modelId: '../private' },
    { operation: 'bmwOpenModel', modelId: 'x?api_key=bad' },
    { operation: 'figures', region: 'US', groupCode: '283410', vin: 'BAD' },
    { operation: 'applicability', region: 'US', groupCode: '283410', partId: null },
  ]) assert.throws(() => catalogueUrl(input));
  const url = new URL(catalogueUrl({ operation: 'bmwSearchParts', modelId: '42', q: 'brake & filter' }));
  assert.equal(url.searchParams.get('q'), 'brake & filter');
  assert.deepEqual([...url.searchParams.keys()], ['q']);
});

test('client uses confirmed decode fields to request figures, details and applicability', async () => {
  const bodies = [];
  const client = createSoloCatalogClient({ baseUrl: 'https://proxy.example.test', fetchImpl: async (url, init) => {
    assert.equal(String(url), 'https://proxy.example.test/api/solo/catalogue');
    assert.equal(init.headers.Authorization, undefined);
    bodies.push(JSON.parse(init.body)); return Response.json({ data: { fixture: true }, cached: false });
  } });
  const vehicle = { vin, catalogueRegion: 'US', catalogueGroupCode: '283410' };
  await client.listFigures(vehicle);
  await client.getFigureParts(vehicle, '1001');
  await client.getPartApplicability(vehicle, 'part_123');
  assert.deepEqual(bodies.map(x => x.operation), ['figures', 'figureParts', 'applicability']);
  for (const body of bodies) { assert.equal(body.region, 'US'); assert.equal(body.groupCode, '283410'); }
  assert.throws(() => client.listFigures({ vin }), /каталог/);
});
