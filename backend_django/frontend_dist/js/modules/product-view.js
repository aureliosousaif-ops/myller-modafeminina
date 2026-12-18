const defaultCurrency = (value) =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(value);

const defaultEscape = (value) =>
  String(value).replace(/[&<>"']/g, (character) => {
    const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
    return entities[character];
  });

export function createProductView({
  formatCurrency = defaultCurrency,
  escape = defaultEscape,
} = {}) {
  function price(product) {
    const discount =
      product.priceNormal && product.priceNormal > product.pricePix
        ? Math.round((1 - product.pricePix / product.priceNormal) * 100)
        : 0;
    if (!discount) {
      return `<div class="price"><span class="price__pix">${formatCurrency(product.pricePix)}</span><span class="price__tag">no Pix</span></div>`;
    }
    return (
      `<div class="price"><del class="price__old"><span class="sr-only">Preço normal </span>${formatCurrency(product.priceNormal)}</del>` +
      `<span class="price__pix"><span class="sr-only">Preço no Pix </span>${formatCurrency(product.pricePix)}</span>` +
      `<span class="badge-off">${discount}% OFF no Pix</span></div>`
    );
  }

  function media(product, index = 0, large = false, options = {}) {
    if (product.image) {
      const source = product.localImage || product.image;
      const srcset = product.srcset
        ? ` srcset="${escape(product.srcset)}" sizes="${escape(options.sizes || (large ? '(min-width: 900px) 40vw, 50vw' : '(min-width: 1024px) 25vw, (min-width: 700px) 33vw, 100vw'))}"`
        : '';
      const loading = options.loading || (large ? 'eager' : 'lazy');
      const priority = options.fetchPriority
        ? ` fetchpriority="${escape(options.fetchPriority)}"`
        : '';
      return `<img class="zoom" src="${escape(source)}"${srcset} alt="${escape(product.name)}" width="600" height="800" loading="${escape(loading)}" decoding="async"${priority}>`;
    }
    return (
      `<div class="zoom ph ph--${(index % 3) + 1}${large ? ' ph--lg' : ''}" role="img" aria-label="${escape(product.name)}">` +
      `<svg class="ico" aria-hidden="true"><use href="#i-hanger"/></svg><span class="ph__name">${escape(product.name)}</span></div>`
    );
  }

  function favButton(product, extra = '') {
    return `<button type="button" class="fav-btn${extra}" data-fav="${escape(product.id)}" data-fav-name="${escape(product.name)}" aria-pressed="false" aria-label="Favoritar ${escape(product.name)}"><svg class="ico" aria-hidden="true"><use href="#i-heart"/></svg></button>`;
  }

  function card(product, index, variant = '') {
    const modifier = variant ? ` card--${variant}` : '';
    const imageSizes =
      variant === 'drop'
        ? '(min-width: 1024px) 320px, (min-width: 700px) 38vw, 72vw'
        : variant === 'feature'
          ? '(min-width: 720px) 100vw, 100vw'
          : variant === 'row'
            ? '(min-width: 720px) 50vw, (min-width: 700px) 33vw, 100vw'
            : '(min-width: 1024px) 25vw, (min-width: 700px) 33vw, 100vw';
    const badge = ['feature', 'row'].includes(variant)
      ? '<span class="badge-launch">Lançamento</span>'
      : variant === 'drop'
        ? '<span class="badge-launch badge-launch--soft">New drop</span>'
        : '';
    return `<div class="card-wrap reveal" style="--d:${Math.min(index, 6) * 100}ms">
    <article class="card${modifier}">
      <div class="card__media">${media(product, index, false, { sizes: imageSizes })}${badge}${favButton(product, ' card__fav')}</div>
      <div class="card__body">
        <p class="card__cat">${escape(product.category)}</p>
        <h3 class="card__name"><button type="button" class="card__open" data-open="${escape(product.id)}">${escape(product.name)}</button></h3>
        <p class="card__desc">${escape(product.description || '')}</p>
        ${price(product)}
        ${product.soldOut
          ? '<button type="button" class="btn btn--ghost btn--sm card__add" disabled>Esgotado</button>'
          : `<button type="button" class="btn btn--primary btn--sm card__add" data-quick="${escape(product.id)}">Escolher tamanho</button>`}
      </div>
    </article></div>`;
  }

  function cartThumbnail(product) {
    if (product.image) {
      return `<img class="zoom" src="${escape(product.localImage || product.image)}" alt="${escape(product.name)}" width="600" height="800" loading="lazy" decoding="async">`;
    }
    return `<div class="ph ph--mini" role="img" aria-label="${escape(product.name)}"><svg class="ico" aria-hidden="true"><use href="#i-hanger"/></svg></div>`;
  }

  return Object.freeze({ price, media, card, cartThumbnail, favButton });
}
