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

export function createHandler(fetchImpl = globalThis.fetch) {
  return async function handle(request, env = {}) {
    const path = new URL(request.url).pathname;
    if (path === '/health' && request.method === 'GET') return json({ status: 'ok', provider: 'solocatalog', oemSearchAvailable: false });
    if (path !== '/api/solo/vin/decode') return json({ error: 'NOT_FOUND' }, 404);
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
    const vin = typeof input?.vin === 'string' ? input.vin.toUpperCase().replace(/\s/g, '') : '';
    const lang = input?.lang ?? 'en';
    if (!VIN_PATTERN.test(vin) || typeof lang !== 'string' || !/^[a-z]{2}$/.test(lang)) {
      return json({ error: 'INVALID_INPUT', message: 'Проверьте VIN из 17 символов и код языка.' }, 400, origin);
    }
    try {
      const response = await fetchImpl(DECODE_URL, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
        headers: { Authorization: `Bearer ${env.SOLOCATALOG_API_KEY}`, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ vin, lang }),
      });
      if (!response.ok) {
        const status = response.status === 429 ? 429 : response.status >= 400 && response.status < 500 && ![401, 403].includes(response.status) ? 422 : 502;
        return json({ error: 'SOLOCATALOG_REQUEST_FAILED', upstreamStatus: response.status, message: 'SoloCatalog отклонил запрос. Проверьте доступ и лимиты в кабинете.' }, status, origin);
      }
      const data = await response.json();
      // Preserve the undocumented provider schema, and never reflect the configured key.
      const safe = JSON.parse(JSON.stringify(data).replaceAll(env.SOLOCATALOG_API_KEY, '[redacted]'));
      return json({ provider: 'solocatalog', data: safe }, 200, origin);
    } catch (error) {
      return json({ error: error.name === 'TimeoutError' ? 'SOLOCATALOG_TIMEOUT' : 'SOLOCATALOG_UNAVAILABLE', message: 'Не удалось получить ответ SoloCatalog.' }, 502, origin);
    }
  };
}

export default { fetch: createHandler() };
