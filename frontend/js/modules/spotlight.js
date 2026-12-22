/* Vitrine dos lançamentos: uma peça grande por vez, escolhida pelas miniaturas,
   pelas setas ou deslizando a foto. A lista completa fica em "Todas as peças". */

export const SPOTLIGHT_LIMIT = 8;
const SWIPE_MIN = 40;

/** Primeiras peças disponíveis; se tudo esgotou, mostra as esgotadas. */
export function spotlightItems(products, limit = SPOTLIGHT_LIMIT) {
  const available = products.filter((p) => !p.soldOut);
  return (available.length ? available : products).slice(0, limit);
}

export function createSpotlight({ root, view, isReduced = () => false, onChange = () => {} }) {
  const $ = (selector) => root.querySelector(selector);
  const photo = $('[data-spot="photo"]');
  const info = $('[data-spot="info"]');
  const thumbs = $('[data-spot="thumbs"]');
  let items = [];
  let index = 0;

  function show(next) {
    if (!items.length) return;
    index = (next + items.length) % items.length;
    const product = items[index];
    photo.innerHTML = view.spotlightPhoto(product);
    info.innerHTML = view.spotlightInfo(product, index, items.length);
    [...thumbs.children].forEach((button, i) => {
      button.setAttribute('aria-pressed', String(i === index));
      // Rola só a faixa de miniaturas, nunca a página.
      if (i === index)
        thumbs.scrollTo({
          left: button.offsetLeft - (thumbs.clientWidth - button.offsetWidth) / 2,
          behavior: isReduced() ? 'auto' : 'smooth',
        });
    });
    onChange();
  }

  root.addEventListener('click', (e) => {
    const step = e.target.closest('[data-spot-step]');
    if (step) show(index + Number(step.dataset.spotStep));
    const thumb = e.target.closest('[data-spot-index]');
    if (thumb) show(Number(thumb.dataset.spotIndex));
  });

  let start = null;
  photo.addEventListener('touchstart', (e) => {
    start = e.touches.length === 1 ? { x: e.touches[0].clientX, y: e.touches[0].clientY } : null;
  }, { passive: true });
  photo.addEventListener('touchend', (e) => {
    if (!start) return;
    const dx = e.changedTouches[0].clientX - start.x;
    const dy = e.changedTouches[0].clientY - start.y;
    start = null;
    if (Math.abs(dx) >= SWIPE_MIN && Math.abs(dx) > Math.abs(dy) * 1.5) show(index + (dx < 0 ? 1 : -1));
  }, { passive: true });

  return Object.freeze({
    render(products) {
      items = spotlightItems(products);
      root.hidden = !items.length;
      root.classList.toggle('is-single', items.length < 2);
      thumbs.innerHTML = items.map((p, i) => view.spotlightThumb(p, i)).join('');
      show(0);
    },
  });
}
