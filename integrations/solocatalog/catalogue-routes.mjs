const ROOT = 'https://solocatalog.com';
function segment(value, name) {
  const text = typeof value === 'string' || typeof value === 'number' ? String(value) : '';
  if (!text || text.length > 128 || ['.', '..'].includes(text) || /[\s\\?#\u0000-\u001f]/.test(text)) throw new Error(`Проверьте поле ${name}.`);
  if (name === 'region') {
    // Provider example uses CZ/SVW as a single region value, not two URL segments.
    if (!/^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/.test(text)) throw new Error('Проверьте поле region.');
  } else if (text.includes('/')) throw new Error(`Проверьте поле ${name}.`);
  return encodeURIComponent(text);
}
function vin(value) {
  const text = typeof value === 'string' ? value.toUpperCase().replace(/\s/g, '') : '';
  if (!/^[A-HJ-NPR-Z0-9]{17}$/.test(text)) throw new Error('Проверьте VIN из 17 символов.');
  return text;
}
/** Only routes explicitly supplied in the provider documentation are supported. */
export function catalogueUrl(input) {
  let path, query;
  switch (input?.operation) {
    case 'toyotaModels': path = '/api/v1/catalogue/catalogues/toyota/models'; break;
    case 'toyotaSpecifications': {
      if (typeof input.model !== 'string' || !input.model.trim() || input.model.length > 128) throw new Error('Укажите модель Toyota.');
      path = '/api/v1/catalogue/catalogues/toyota/specifications'; query = { model: input.model.trim() }; break;
    }
    case 'bmwModels': path = '/api/v1/catalogue/catalogues/bmw/models'; break;
    case 'bmwOpenModel': path = `/api/v1/catalogue/catalogues/bmw/models/${segment(input.modelId, 'modelId')}/open`; break;
    case 'bmwSearchParts': {
      if (typeof input.q !== 'string' || !input.q.trim() || input.q.length > 160) throw new Error('Введите название детали.');
      path = `/api/v1/catalogue/catalogues/bmw/models/${segment(input.modelId, 'modelId')}/parts/search`;
      query = { q: input.q.trim() }; break;
    }
    case 'figures': case 'figureParts': case 'applicability': {
      const base = `/api/v1/catalogue/epc/${segment(input.region, 'region')}/${segment(input.groupCode, 'groupCode')}`;
      if (input.operation === 'applicability') {
        path = `${base}/parts/${segment(input.partId, 'partId')}/applicability`;
      } else {
        path = `${base}/figures` + (input.operation === 'figureParts' ? `/${segment(input.figureNumber, 'figureNumber')}` : '');
        query = { vin: vin(input.vin) };
      }
      break;
    }
    default: throw new Error('Неизвестная операция каталога.');
  }
  const url = new URL(path, ROOT);
  if (query) url.search = new URLSearchParams(query).toString();
  return url.href;
}
