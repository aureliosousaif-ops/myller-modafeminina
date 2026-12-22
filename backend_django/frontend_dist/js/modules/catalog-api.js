/* Catálogo oficial: produtos ativos vindos da API Django (MySQL).
   Nenhum produto é definido no código: o painel administrativo controla a vitrine. */

import { isOneSize } from './catalog.js?v=744eff0948';

export const CATALOG_ENDPOINT = '/api/v1/public/catalog/products';
export const ALL_FILTER = 'Todos';

const SECTIONS = { DROP: 'drop', COLECAO: 'colecao', ESTOQUE: 'estoque' };
const toReais = (cents) => (Number.isFinite(cents) ? cents / 100 : null);

function safeImageUrl(url) {
  if (typeof url !== 'string' || !url.trim()) return null;
  try {
    const origin = globalThis.location?.origin || 'https://loja.invalid';
    const parsed = new globalThis.URL(url, origin);
    return parsed.protocol === 'https:' || parsed.origin === origin
      ? parsed.href
      : null;
  } catch {
    return null;
  }
}

/** Converte um produto da API para o formato usado pela vitrine, sacola e modal. */
export function adaptProduct(api) {
  if (!api || typeof api.externalKey !== 'string' || !api.externalKey) return null;
  const pricePix = toReais(api.pricePixCents);
  if (pricePix === null) return null;
  const images = Array.isArray(api.images) ? [...api.images] : [];
  images.sort((a, b) => Number(!!b.isPrimary) - Number(!!a.isPrimary) || (a.position ?? 0) - (b.position ?? 0));
  const active = (Array.isArray(api.variants) ? api.variants : []).filter(
    (v) => v && v.isActive !== false && typeof v.size === 'string' && v.size,
  );
  // "Único" e "Tamanho único" na mesma peça: mostra um só, de preferência o que tem estoque.
  const oneSizes = active.filter((v) => isOneSize(v.size));
  const oneSize = oneSizes.find((v) => v.inStock && Number(v.maxQuantity) > 0) || oneSizes[0];
  const variants = active.filter((v) => !isOneSize(v.size) || v === oneSize);
  const stock = Object.fromEntries(
    variants.map((v) => [v.size, Math.max(0, Math.min(Number(v.maxQuantity) || 0, 99))]),
  );
  const sizes = variants.filter((v) => v.inStock && stock[v.size] > 0).map((v) => v.size);
  const normal = toReais(api.priceNormalCents);
  return Object.freeze({
    id: api.externalKey,
    name: String(api.name || ''),
    category: api.category?.name || 'Outros',
    priceNormal: normal && normal > pricePix ? normal : null,
    pricePix,
    section: SECTIONS[api.section] || 'colecao',
    sizes,
    allSizes: variants.map((v) => v.size),
    stock,
    soldOut: sizes.length === 0,
    image: images.map((i) => safeImageUrl(i.url)).find(Boolean) || null,
    imageAlt: images[0]?.altText || null,
    description: String(api.description || ''),
  });
}

/** Busca o catálogo. Lança erro em falha de rede ou resposta inválida. */
export async function fetchCatalog({ fetchImpl = fetch, signal } = {}) {
  const res = await fetchImpl(CATALOG_ENDPOINT, {
    headers: { Accept: 'application/json' },
    credentials: 'same-origin',
    signal,
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.success || !Array.isArray(data?.data?.items)) {
    throw new Error(`CATALOG_UNAVAILABLE_${res.status}`);
  }
  const products = data.data.items.map(adaptProduct).filter(Boolean);
  const categories = [...new Set(products.map((p) => p.category))].sort((a, b) =>
    a.localeCompare(b, 'pt-BR'),
  );
  return { products, filters: [ALL_FILTER, ...categories] };
}
