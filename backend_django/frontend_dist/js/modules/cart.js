import { isOneSize } from './catalog.js?v=8cf8d0588b';

export function createCart({ products, storage, storageKey }) {
  const productById = (id) => products.find((product) => product.id === id);
  // Limite por tamanho vindo do backend (estoque disponível, no máximo 10); 99 sem informação.
  const limitFor = (product, size) => {
    const max = product?.stock?.[size];
    return Number.isInteger(max) && max > 0 ? Math.min(max, 99) : 99;
  };

  function normalize(items) {
    if (!Array.isArray(items)) return [];
    return items
      // "U", "Único" e "Tamanho único" são o mesmo tamanho: a sacola salva continua valendo.
      .map((item) => {
        const sizes = (item && productById(item.id)?.sizes) || [];
        if (!item || sizes.includes(item.size) || !isOneSize(item.size)) return item;
        const current = sizes.find(isOneSize);
        return current ? { ...item, size: current } : item;
      })
      .filter((item) => {
        const product = item && productById(item.id);
        return (
          product && product.sizes.includes(item.size) && Number.isInteger(item.qty) && item.qty > 0
        );
      })
      .map(({ id, size, qty }) => ({ id, size, qty: Math.min(qty, limitFor(productById(id), size)) }));
  }

  let items = normalize(storage.get(storageKey, []));

  function persist() {
    storage.set(storageKey, items);
  }

  function change(id, size, delta) {
    const item = items.find((entry) => entry.id === id && entry.size === size);
    if (!item) return false;
    item.qty = Math.min(limitFor(productById(id), size), Math.max(1, item.qty + delta));
    persist();
    return true;
  }

  return Object.freeze({
    /** Relê a sacola salva depois que o catálogo do servidor chega. */
    reload() {
      items = normalize(storage.get(storageKey, []));
      return items.length;
    },
    limit(id, size) {
      return limitFor(productById(id), size);
    },
    get items() {
      return items.map((item) => ({ ...item }));
    },
    count() {
      return items.reduce((total, item) => total + item.qty, 0);
    },
    total() {
      return (
        items.reduce((sum, item) => {
          const product = productById(item.id);
          return sum + Math.round(product.pricePix * 100) * item.qty;
        }, 0) / 100
      );
    },
    add(id, size, quantity) {
      const product = productById(id);
      if (!product || !product.sizes.includes(size) || !Number.isInteger(quantity) || quantity < 1)
        return false;
      const existing = items.find((item) => item.id === id && item.size === size);
      const limit = limitFor(product, size);
      if (existing) existing.qty = Math.min(limit, existing.qty + quantity);
      else items.push({ id, size, qty: Math.min(limit, quantity) });
      persist();
      return true;
    },
    change,
    remove(id, size) {
      const next = items.filter((item) => item.id !== id || item.size !== size);
      if (next.length === items.length) return false;
      items = next;
      persist();
      return true;
    },
  });
}
