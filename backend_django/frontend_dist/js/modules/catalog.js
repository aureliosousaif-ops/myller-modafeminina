export function createCatalog({ products, filters, initialFilter = 'Todos' }) {
  let activeFilter = filters.includes(initialFilter) ? initialFilter : filters[0];

  return Object.freeze({
    get filter() {
      return activeFilter;
    },
    get filters() {
      return [...filters];
    },
    select(filter) {
      if (!filters.includes(filter)) return false;
      activeFilter = filter;
      return true;
    },
    list(section) {
      return products.filter((product) => product.section === section);
    },
    visibleProducts() {
      return activeFilter === filters[0]
        ? [...products]
        : products.filter((product) => product.category === activeFilter);
    },
  });
}
