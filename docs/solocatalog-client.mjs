export function vehicleSelection(vehicle) {
  const status = vehicle?.specificationStatus || 'unknown';
  return {
    status,
    fitment: 'not_confirmed',
    warning: status === 'candidate' ? 'Подобран каталог-кандидат. Перед заказом проверьте условия применимости: двигатель, коробку передач и PR-коды.' : '',
    catalogueNotice: typeof vehicle?.catalogueNotice === 'string' ? vehicle.catalogueNotice : '',
  };
}

/** Public client; API keys belong only in the backend's environment. */
export function createSoloCatalogClient({ baseUrl, fetchImpl = globalThis.fetch } = {}) {
  let base;
  try { base = new URL(baseUrl); } catch { throw new Error('Сначала настройте адрес HTTPS-сервера SoloCatalog.'); }
  if (base.protocol !== 'https:' || base.username || base.password || base.pathname !== '/' || base.search || base.hash) {
    throw new Error('Нужен HTTPS-адрес сервера без пути, ключей и параметров.');
  }
  async function request(route, payload) {
    const response = await fetchImpl(new URL(route, base), {
      method: 'POST', credentials: 'omit', cache: 'no-store', redirect: 'error',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.message || 'Ошибка запроса SoloCatalog.');
    return { data: result.data, usage: result.usage ?? null, cached: result.cached === true };
  }
  async function decodeVinDetails(vin, lang = 'en') {
    const normalized = String(vin ?? '').toUpperCase().replace(/\s/g, '');
    if (!/^[A-HJ-NPR-Z0-9]{17}$/.test(normalized)) throw new Error('VIN должен содержать 17 латинских букв и цифр без I, O, Q.');
    const result = await request('/api/solo/vin/decode', { vin: normalized, lang });
    return { vehicle: result.data, selection: vehicleSelection(result.data), usage: result.usage, cached: result.cached };
  }
  function vehicleParams(vehicle) {
    if ((vehicle?.catalogueProvider === 'etka' || vehicle?.source === 'etka') && !vehicle?.figuresUrl) {
      throw new Error('Для этого каталога ETKA маршрут схем не подтверждён. Нужна документация SoloCatalog для VW Group/ETKA; повторять расшифровку VIN не требуется.');
    }
    if (!vehicle?.catalogueRegion || !vehicle?.catalogueGroupCode || !vehicle?.vin) throw new Error('Сначала расшифруйте VIN и выберите каталог автомобиля.');
    return { region: vehicle.catalogueRegion, groupCode: vehicle.catalogueGroupCode, vin: vehicle.vin };
  }
  const catalogue = payload => request('/api/solo/catalogue', payload);
  return {
    decodeVinDetails,
    async decodeVin(vin, lang = 'en') { return (await decodeVinDetails(vin, lang)).vehicle; },
    listToyotaModels: () => catalogue({ operation: 'toyotaModels' }),
    listToyotaSpecifications: model => catalogue({ operation: 'toyotaSpecifications', model }),
    listBmwModels: () => catalogue({ operation: 'bmwModels' }),
    openBmwModel: modelId => catalogue({ operation: 'bmwOpenModel', modelId }),
    searchBmwParts: (modelId, q) => catalogue({ operation: 'bmwSearchParts', modelId, q }),
    listFigures: vehicle => catalogue({ operation: 'figures', ...vehicleParams(vehicle) }),
    getFigureParts: (vehicle, figureNumber) => catalogue({ operation: 'figureParts', ...vehicleParams(vehicle), figureNumber }),
    getPartApplicability: (vehicle, partId) => catalogue({ operation: 'applicability', ...vehicleParams(vehicle), partId }),
  };
}
