/* Estado da vitrine: categoria, busca, tamanho, disponibilidade e ordenação.
   Tudo roda no navegador sobre o catálogo já carregado (resposta instantânea). */

export const SORTS = Object.freeze({
  recent: 'Novidades',
  price_asc: 'Menor preço',
  price_desc: 'Maior preço',
});

const SIZE_ORDER = ['PP', 'P', 'M', 'G', 'GG', 'XG', 'XGG', 'U', 'ÚNICO', 'TAMANHO ÚNICO'];

/** Minúsculas e sem acento: "Saía" e "saia" se encontram. */
export function normalizeText(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

const ONE_SIZE = new Set(['u', 'unico', 'tamanho unico']);

/** "U", "Único" e "Tamanho único" são o mesmo tamanho, cadastrado de formas diferentes. */
export const isOneSize = (label) => ONE_SIZE.has(normalizeText(label));

/** Nome do tamanho para a cliente. O valor original continua indo para a sacola e o pedido. */
export const sizeLabel = (label) => (isOneSize(label) ? 'Tamanho único' : label);

/** Numeração que as peças de tamanho único vestem. */
export const ONE_SIZE_FIT = 'Veste do 36 ao 42';

/** Texto completo: "Tamanho M" ou "Tamanho único (veste do 36 ao 42)". */
export const sizeText = (label) =>
  isOneSize(label) ? `Tamanho único (${ONE_SIZE_FIT.toLowerCase()})` : `Tamanho ${label}`;

/** Peças esgotadas vão para o fim, mantendo a ordem entre as demais. */
const soldOutLast = (list) => list.sort((a, b) => Number(!!a.soldOut) - Number(!!b.soldOut));

function sizeRank(label) {
  const up = String(label).toUpperCase();
  const known = SIZE_ORDER.indexOf(up);
  if (known >= 0) return [0, known, up];
  const num = Number.parseFloat(up);
  return Number.isFinite(num) ? [1, num, up] : [2, 0, up];
}

export function sortSizes(labels) {
  return [...new Set(labels)].sort((a, b) => {
    const ra = sizeRank(a);
    const rb = sizeRank(b);
    return ra[0] - rb[0] || ra[1] - rb[1] || ra[2].localeCompare(rb[2], 'pt-BR');
  });
}

export function createCatalog({ products, filters, initialFilter = 'Todos' }) {
  let activeFilter = filters.includes(initialFilter) ? initialFilter : filters[0];
  let query = '';
  let size = '';
  let sort = 'recent';
  let onlyAvailable = false;

  const matchesQuery = (product, terms) => {
    if (!terms.length) return true;
    const haystack = normalizeText(`${product.name} ${product.category} ${product.description}`);
    return terms.every((t) => haystack.includes(t));
  };

  return Object.freeze({
    get filter() {
      return activeFilter;
    },
    get filters() {
      return [...filters];
    },
    get query() {
      return query;
    },
    get size() {
      return size;
    },
    get sort() {
      return sort;
    },
    get onlyAvailable() {
      return onlyAvailable;
    },
    /** Algum filtro além da categoria está ativo? */
    get isRefined() {
      return Boolean(query || size || onlyAvailable);
    },
    /** Tamanhos que existem nas peças (em ordem de grade: PP, P, M, G…). */
    get sizes() {
      return sortSizes(products.flatMap((p) => (p.allSizes || []).map(sizeLabel)));
    },
    select(filter) {
      if (!filters.includes(filter)) return false;
      activeFilter = filter;
      return true;
    },
    setQuery(value) {
      query = String(value ?? '').slice(0, 80);
    },
    setSize(value) {
      size = String(value ?? '');
    },
    setSort(value) {
      sort = Object.hasOwn(SORTS, value) ? value : 'recent';
    },
    setOnlyAvailable(value) {
      onlyAvailable = Boolean(value);
    },
    /** Volta busca, tamanho e disponibilidade ao padrão (mantém categoria e ordem). */
    clearRefinements() {
      query = '';
      size = '';
      onlyAvailable = false;
    },
    list(section) {
      return soldOutLast(products.filter((product) => product.section === section));
    },
    visibleProducts() {
      const terms = normalizeText(query).split(/\s+/).filter(Boolean);
      const list = products.filter(
        (p) =>
          (activeFilter === filters[0] || p.category === activeFilter) &&
          matchesQuery(p, terms) &&
          (!size || (onlyAvailable ? p.sizes : p.allSizes || []).map(sizeLabel).includes(size)) &&
          (!onlyAvailable || !p.soldOut),
      );
      if (sort === 'price_asc') list.sort((a, b) => a.pricePix - b.pricePix);
      else if (sort === 'price_desc') list.sort((a, b) => b.pricePix - a.pricePix);
      return soldOutLast(list); // "recent": ordem da API (mais novas primeiro)
    },
  });
}
