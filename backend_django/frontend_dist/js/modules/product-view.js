import { isOneSize } from './catalog.js?v=744eff0948';
import { waLink } from './whatsapp.js?v=af413551b0';

const defaultCurrency = (value) =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(value);

const defaultEscape = (value) =>
  String(value).replace(/[&<>"']/g, (character) => {
    const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
    return entities[character];
  });

/** Peça de tamanho único: não há o que escolher. */
export const hasSingleSize = (product) =>
  product.allSizes?.length === 1 && product.sizes.length === 1 && isOneSize(product.sizes[0]);

/** Conversa no WhatsApp pedindo aviso de reposição. */
export const notifyLink = (product) =>
  waLink(`Olá! Quero ser avisada quando esta peça da MYLLER voltar: ${product.name}`);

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
      `<span class="badge-off">${discount}% de desconto no Pix</span></div>`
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

  /** Comprar, escolher tamanho ou pedir aviso, conforme o estoque da peça. */
  function buyButton(product, extra) {
    if (product.soldOut) {
      return `<a class="btn btn--ghost ${extra}" href="${escape(notifyLink(product))}" target="_blank" rel="noopener noreferrer" aria-label="Avise-me quando chegar: ${escape(product.name)}">Avise-me quando chegar</a>`;
    }
    return `<button type="button" class="btn btn--primary ${extra}" data-quick="${escape(product.id)}">${hasSingleSize(product) ? 'Comprar' : 'Escolher tamanho'}</button>`;
  }

  function card(product, index, variant = '') {
    const modifier = variant ? ` card--${variant}` : '';
    const imageSizes =
      variant === 'drop'
        ? '(min-width: 1024px) 320px, (min-width: 700px) 38vw, 72vw'
        : '(min-width: 1024px) 25vw, (min-width: 700px) 33vw, 80vw';
    const badge = variant === 'drop'
        ? '<span class="badge-launch badge-launch--soft">Novidade</span>'
        : '';
    return `<div class="card-wrap reveal" style="--d:${Math.min(index, 6) * 100}ms">
    <article class="card${modifier}">
      <div class="card__media">${media(product, index, false, { sizes: imageSizes })}${product.soldOut ? '<span class="badge-launch badge-launch--out">Esgotado</span>' : badge}${favButton(product, ' card__fav')}</div>
      <div class="card__body">
        <p class="card__cat">${escape(product.category)}</p>
        <h3 class="card__name"><button type="button" class="card__open" data-open="${escape(product.id)}">${escape(product.name)}</button></h3>
        <p class="card__desc">${escape(product.description || '')}</p>
        ${price(product)}
        ${buyButton(product, 'btn--sm card__add')}
      </div>
    </article></div>`;
  }

  function cartThumbnail(product) {
    if (product.image) {
      return `<img class="zoom" src="${escape(product.localImage || product.image)}" alt="${escape(product.name)}" width="600" height="800" loading="lazy" decoding="async">`;
    }
    return `<div class="ph ph--mini" role="img" aria-label="${escape(product.name)}"><svg class="ico" aria-hidden="true"><use href="#i-hanger"/></svg></div>`;
  }

  /* Vitrine dos lançamentos */
  function spotlightPhoto(product) {
    const badge = product.soldOut
      ? '<span class="badge-launch badge-launch--out">Esgotado</span>'
      : '<span class="badge-launch">Lançamento</span>';
    return `<button type="button" class="spot__open" data-open="${escape(product.id)}" aria-label="Ver detalhes de ${escape(product.name)}">${media(product, 0, false, { sizes: '(min-width: 900px) 460px, 100vw' })}</button>${badge}${favButton(product, ' card__fav')}`;
  }

  function spotlightInfo(product, index, total) {
    return `<p class="spot__count">${index + 1} de ${total}</p>
      <p class="card__cat">${escape(product.category)}</p>
      <h3 class="spot__name">${escape(product.name)}</h3>
      ${product.description ? `<p class="spot__desc">${escape(product.description)}</p>` : ''}
      ${price(product)}
      <div class="spot__actions">${buyButton(product, 'spot__buy')}<a class="more-btn more-btn--plain" href="#categorias"><span>Ver todas as peças</span><span class="more-btn__ico" aria-hidden="true"><svg class="ico"><use href="#i-right"/></svg></span></a></div>`;
  }

  function spotlightThumb(product, index) {
    const picture = product.image
      ? `<img src="${escape(product.localImage || product.image)}" alt="" width="90" height="120" loading="lazy" decoding="async">`
      : '<svg class="ico" aria-hidden="true"><use href="#i-hanger"/></svg>';
    return `<button type="button" class="spot__thumb" data-spot-index="${index}" aria-pressed="false" aria-label="${escape(product.name)}">${picture}</button>`;
  }

  return Object.freeze({
    price, media, card, cartThumbnail, favButton, spotlightPhoto, spotlightInfo, spotlightThumb,
  });
}
