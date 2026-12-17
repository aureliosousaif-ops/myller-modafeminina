export function createCart({ products, storage, storageKey }) {
  const productById = (id) => products.find((product) => product.id === id);

  function normalize(items) {
    if (!Array.isArray(items)) return [];
    return items
      .filter((item) => {
        const product = item && productById(item.id);
        return (
          product && product.sizes.includes(item.size) && Number.isInteger(item.qty) && item.qty > 0
        );
      })
      .map(({ id, size, qty }) => ({ id, size, qty: Math.min(qty, 99) }));
  }

  let items = normalize(storage.get(storageKey, []));

  function persist() {
    storage.set(storageKey, items);
  }

  function change(id, size, delta) {
    const item = items.find((entry) => entry.id === id && entry.size === size);
    if (!item) return false;
    item.qty = Math.min(99, Math.max(1, item.qty + delta));
    persist();
    return true;
  }

  return Object.freeze({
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
      if (existing) existing.qty = Math.min(99, existing.qty + quantity);
      else items.push({ id, size, qty: Math.min(99, quantity) });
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
