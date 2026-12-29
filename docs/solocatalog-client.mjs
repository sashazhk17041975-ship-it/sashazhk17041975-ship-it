/** Public client; API keys belong only in the backend's environment. */
export function createSoloCatalogClient({ baseUrl, fetchImpl = globalThis.fetch } = {}) {
  let base;
  try { base = new URL(baseUrl); } catch { throw new Error('Сначала настройте адрес HTTPS-сервера SoloCatalog.'); }
  if (base.protocol !== 'https:' || base.username || base.password || base.pathname !== '/' || base.search || base.hash) {
    throw new Error('Нужен HTTPS-адрес сервера без пути, ключей и параметров.');
  }
  return {
    async decodeVin(vin, lang = 'en') {
      const normalized = String(vin ?? '').toUpperCase().replace(/\s/g, '');
      if (!/^[A-HJ-NPR-Z0-9]{17}$/.test(normalized)) throw new Error('VIN должен содержать 17 латинских букв и цифр без I, O, Q.');
      const response = await fetchImpl(new URL('/api/solo/vin/decode', base), {
        method: 'POST', credentials: 'omit', cache: 'no-store', redirect: 'error',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ vin: normalized, lang }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || 'Ошибка запроса SoloCatalog.');
      return result.data;
    },
  };
}
