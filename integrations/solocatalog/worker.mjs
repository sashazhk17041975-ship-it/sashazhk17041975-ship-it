import { catalogueUrl } from './catalogue-routes.mjs';
const DECODE_URL = 'https://solocatalog.com/api/v1/vin/decode';
const VIN_PATTERN = /^[A-HJ-NPR-Z0-9]{17}$/;
const MAX_BODY_BYTES = 2048;

function json(payload, status = 200, origin = null) {
  const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Vary': 'Origin' };
  if (origin) headers['Access-Control-Allow-Origin'] = origin;
  return new Response(JSON.stringify(payload), { status, headers });
}

async function readJson(request) {
  if (!request.headers.get('content-type')?.toLowerCase().includes('application/json')) {
    throw Object.assign(new Error('Нужен Content-Type: application/json.'), { status: 415 });
  }
  if (!request.body) throw Object.assign(new Error('Нет тела запроса.'), { status: 400 });
  const reader = request.body.getReader();
  const chunks = []; let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) { await reader.cancel(); throw Object.assign(new Error('Слишком большой запрос.'), { status: 413 }); }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try { return JSON.parse(new TextDecoder().decode(bytes)); }
  catch { throw Object.assign(new Error('Некорректный JSON.'), { status: 400 }); }
}

function quotaHeader(headers, name) {
  const value = headers.get(name);
  return value !== null && /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : null;
}

export function createHandler(fetchImpl = globalThis.fetch, { now = Date.now, cacheTtlMs = 120000 } = {}) {
  // Best-effort, bounded per-instance cache. Neither failures nor other credentials are reused.
  const cache = new Map();
  const pending = new Map();
  return async function handle(request, env = {}) {
    const path = new URL(request.url).pathname;
    if (path === '/health' && request.method === 'GET') return json({ status: 'ok', provider: 'solocatalog', oemSearchAvailable: false });
    if (!['/api/solo/vin/decode', '/api/solo/catalogue'].includes(path)) return json({ error: 'NOT_FOUND' }, 404);
    const origin = request.headers.get('origin');
    const allowed = String(env.ALLOWED_ORIGINS || '').split(',').map(x => x.trim()).filter(Boolean);
    if (!origin || !allowed.includes(origin)) return json({ error: 'ORIGIN_NOT_ALLOWED' }, 403);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: {
      'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '600', 'Vary': 'Origin',
    } });
    if (request.method !== 'POST') return json({ error: 'METHOD_NOT_ALLOWED' }, 405, origin);
    if (!env.SOLOCATALOG_API_KEY?.trim()) return json({ error: 'SOLOCATALOG_NOT_CONFIGURED', message: 'Серверный ключ SoloCatalog ещё не настроен.' }, 503, origin);
    let input;
    try { input = await readJson(request); }
    catch (error) { return json({ error: 'INVALID_REQUEST', message: error.message }, error.status, origin); }
    let target, method, body;
    if (path === '/api/solo/vin/decode') {
      const vin = typeof input?.vin === 'string' ? input.vin.toUpperCase().replace(/\s/g, '') : '';
      const lang = input?.lang ?? 'en';
      if (!VIN_PATTERN.test(vin) || typeof lang !== 'string' || !/^[a-z]{2}$/.test(lang)) {
        return json({ error: 'INVALID_INPUT', message: 'Проверьте VIN из 17 символов и код языка.' }, 400, origin);
      }
      target = DECODE_URL; method = 'POST'; body = JSON.stringify({ vin, lang });
    } else {
      try { target = catalogueUrl(input); }
      catch (error) { return json({ error: 'INVALID_INPUT', message: error.message }, 400, origin); }
      method = 'GET';
    }
    const key = JSON.stringify([env.SOLOCATALOG_API_KEY, method, target, body]);
    const cached = cache.get(key);
    if (cached && cached.expires > now()) return json({
      ...cached.payload, usage: { ...cached.payload.usage, charged: 0, remainingIsSnapshot: true }, cached: true,
    }, 200, origin);
    cache.delete(key);
    const coalesced = pending.has(key);
    if (!coalesced) pending.set(key, (async () => {
      try {
        const response = await fetchImpl(target, {
          method, redirect: 'error', signal: AbortSignal.timeout(15000),
          headers: { Authorization: `Bearer ${env.SOLOCATALOG_API_KEY}`, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
          ...(body ? { body } : {}),
        });
        if (!response.ok) {
          const detail = await response.json().catch(() => null);
          if (typeof detail?.error === 'string' && /^Unknown catalogue operation\.?$/i.test(detail.error)) {
            return { status: 422, payload: { error: 'SOLOCATALOG_ROUTE_UNSUPPORTED', upstreamStatus: response.status,
              message: 'SoloCatalog не поддержал этот маршрут каталога. Нужен подтверждённый адрес запроса; повторный decode VIN не требуется.' } };
          }
          const status = response.status === 429 ? 429 : response.status >= 400 && response.status < 500 && ![401, 403].includes(response.status) ? 422 : 502;
          return { status, payload: { error: 'SOLOCATALOG_REQUEST_FAILED', upstreamStatus: response.status, message: 'SoloCatalog отклонил запрос. Проверьте доступ и лимиты в кабинете.' } };
        }
        const data = await response.json();
        // Preserve the supplied vehicle schema and never reflect the configured key.
        const safe = JSON.parse(JSON.stringify(data).replaceAll(env.SOLOCATALOG_API_KEY, '[redacted]'));
        const payload = { provider: 'solocatalog', data: safe, usage: {
          charged: quotaHeader(response.headers, 'X-Search-Charged'),
          remaining: quotaHeader(response.headers, 'X-Search-Remaining'),
          remainingIsSnapshot: false,
        }, cached: false };
        if (cache.size >= 100) cache.delete(cache.keys().next().value);
        cache.set(key, { payload, expires: now() + cacheTtlMs });
        return { status: 200, payload };
      } catch (error) {
        return { status: 502, payload: { error: error.name === 'TimeoutError' ? 'SOLOCATALOG_TIMEOUT' : 'SOLOCATALOG_UNAVAILABLE', message: 'Не удалось получить ответ SoloCatalog.' } };
      }
    })().finally(() => pending.delete(key)));
    const result = await pending.get(key);
    const payload = result.status === 200 && coalesced ? {
      ...result.payload, usage: { ...result.payload.usage, charged: 0, remainingIsSnapshot: true }, cached: true,
    } : result.payload;
    return json(payload, result.status, origin);
  };
}

export default { fetch: createHandler() };
